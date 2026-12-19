//! 桃桃音乐桌面（Tauri）Rust 侧。
//!
//! 传输加密（plans/009）采用「Rust 只做密码学、HTTP 留在 JS」的分层：
//! `crypto_bridge` 持有同仓 `taotao-crypto-core` 的 `ClientEngine`（与安卓/
//! 服务端同一份协议实现），通过 `crypto_seal` / `crypto_open` 等命令为前端
//! 加解密；取 PSK、握手上报与业务请求仍由前端经 `tauri-plugin-http` 直连后端。
//! 契约：AAD = method + pathAndQuery（含 query）；会话失效 409/4091、
//! 强制加密路径明文请求 426/4007；rekey = 重新建引擎 + 握手，无独立 API。
//!
//! ## 反调试
//!
//! 这是**真实 Windows 客户端的加密落点**（桌面端已由 Compose Desktop 换成
//! Tauri，不再经 `taotao_crypto.dll`）。本 crate 开启 core 的 `antidebug`
//! feature：进程启动时与每次 `crypto_session_new`（PSK 入口）都做一次检测，
//! 命中只记录到 `antidebug::detected()`、**不终止进程**（早期版本的 `abort()`
//! 因误伤已被移除）。检测逻辑在 `crypto-src/core/src/antidebug.rs`，本文件只
//! 负责接线。debug 构建自动跳过，所以 `tauri dev` 不受影响。

use std::sync::Mutex;

mod crypto_bridge;

/// 编译期断言：桌面端必须开启 core 的 `antidebug`。
///
/// 这是分发给用户的 Windows 客户端产物，防护「静默消失」比「编译失败」糟得多 ——
/// 删掉 `Cargo.toml` 里的 feature 之后构建与发布全都正常，只有真正去 attach
/// 调试器的人才会发现检测没了。见 `core/src/antidebug.rs` 的 `IS_ENABLED`。
const _: () = assert!(
    taotao_crypto_core::antidebug::IS_ENABLED,
    "taotao-desktop 必须给 taotao-crypto-core 开 antidebug feature（见 src-tauri/Cargo.toml）"
);

/// 反调试检测的统一出口。
///
/// 与 Android 侧（`crypto-src/jni/src/lib.rs`）同一个函数名与语义，便于两端
/// 对照阅读。未开启 `antidebug` 时它编译成空函数（core 里两个分支签名一致），
/// 所以调用点不需要条件编译。
///
/// debug 构建里 `enforce()` 直接返回，所以 `tauri dev` 与单测都不受影响。
/// 命中只记录信号（`antidebug::detected()`），**不会终止进程**；早期版本的
/// `abort()` 会误伤挂调试器/被安全软件 ptrace 的正常用户，已移除。
#[inline(always)]
fn enforce_antidebug() {
    taotao_crypto_core::antidebug::enforce();
}

/// 设备号：Windows 取注册表 MachineGuid；其它平台退回占位。折进握手密钥做设备绑定。
fn device_id() -> String {
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};
        use winreg::RegKey;
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        if let Ok(k) = hklm.open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Cryptography",
            KEY_READ | KEY_WOW64_64KEY,
        ) {
            if let Ok(v) = k.get_value::<String, _>("MachineGuid") {
                let t = v.trim();
                if !t.is_empty() {
                    return t.to_string();
                }
            }
        }
        "unknown-windows-device".to_string()
    }
    #[cfg(not(windows))]
    {
        "unknown-desktop-device".to_string()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 反调试：放在 Builder 构造**之前**，让检测信号尽早被记录
    // （命中不影响启动，见 core/src/antidebug.rs 的模块文档）。
    //
    // 放在这里而不是 setup 回调里：setup 是 Tauri 建好运行时之后才调的，那时
    // 已经有相当多的初始化跑完了；`run()` 的第一行是控制权最早的地方。
    enforce_antidebug();

    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // 单实例：必须最先注册。二次启动时回调在新进程里执行，
        // 通过 app 句柄通知已有实例把主窗口唤到前台；回调返回后新进程自动退出。
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        // 传输加密引擎的全局状态：由 crypto_bridge 的各命令维护（建/用/弃）。
        .manage(Mutex::new(crypto_bridge::CryptoState::empty()))
        .setup(|app| {
            // 系统托盘：图标用应用图标；左键单击唤起主窗口，右键菜单提供
            // 「显示主窗口 / 退出」。图标缺失时降级为仅菜单行为，不影响主功能。
            let mut tray_builder = tauri::tray::TrayIconBuilder::with_id("main-tray")
                .tooltip("桃桃音乐")
                .menu(&tray_menu(app.handle())?)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "tray-show" => show_main(app),
                    "tray-quit" => {
                        // 标准退出：不走 CloseRequested，隐藏逻辑不会拦住它
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            if let Err(e) = tray_builder.build(app) {
                // 托盘建不起来（极端环境）不影响主功能，记日志即可
                eprintln!("托盘初始化失败：{e}");
            }

            // 启动时静默检查更新：有新版本就下载安装并重启。失败只记日志，不打断使用。
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = check_update(handle).await {
                    eprintln!("更新检查失败：{e}");
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关窗 ≠ 退出：点 X 隐藏到托盘继续播放（后台播放），
            // 真正退出走托盘菜单「退出」。仅拦主窗口的关闭请求。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            crypto_bridge::crypto_session_new,
            crypto_bridge::crypto_client_hello,
            crypto_bridge::crypto_finish,
            crypto_bridge::crypto_seal,
            crypto_bridge::crypto_open,
            crypto_bridge::crypto_reset,
            crypto_bridge::crypto_device_id,
            // 下载模块（本文件末尾「下载命令」一节，纯追加实现）
            default_download_dir,
            download_file,
            cancel_download,
            write_text_file,
            delete_downloaded_file,
            open_path_in_explorer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 托盘菜单：显示主窗口 + 退出。
fn tray_menu(app: &tauri::AppHandle) -> Result<tauri::menu::Menu<tauri::Wry>, tauri::Error> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    let show = MenuItemBuilder::with_id("tray-show", "显示主窗口").build(app)?;
    let quit = MenuItemBuilder::with_id("tray-quit", "退出").build(app)?;
    MenuBuilder::new(app).items(&[&show, &quit]).build()
}

/// 把主窗口从隐藏/最小化状态唤回前台（托盘点击与单实例回调共用）。
fn show_main(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// 检查并安装更新（签名由 tauri.conf.json 的 pubkey 校验）。
async fn check_update(handle: tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri_plugin_updater::UpdaterExt;
    if let Some(update) = handle.updater()?.check().await? {
        update.download_and_install(|_, _| {}, || {}).await?;
        handle.restart();
    }
    Ok(())
}

// ======================================================================
// 下载命令（纯追加模块；不依赖既有代码，供前端 download/ 目录调用）
//
// 设计要点：
// - 下载直链（resolveLink 返回的上游 CDN 地址或 /play 代理）**不在**
//   http:default 白名单内，webview 里 fetch 必撞插件 403；因此下载 IO
//   全部留在 Rust 侧（复用已有 ureq 依赖），前端只发命令。
// - 进度经 Tauri ipc::Channel 推回前端（自定义命令 + Channel 不需要
//   capabilities 权限条目）。
// - 支持断点续传：中断留下 `<file>.part`，重试时带 Range 头接着下，
//   「暂停/取消」即中止（.part 保留或删除由 removePart 参数决定）。
// - 进度回报节奏与安卓 OfflineDownloadManager 一致：每 256KB 一次。
// ======================================================================

use std::collections::HashSet;
use std::io::{Read as _, Write as _};
use std::path::PathBuf;
use std::sync::OnceLock;

/// 下载任务的取消注册表：键 = 目标文件绝对路径。cancel_download 写入，
/// download_file 在每个读取分块前检查到即中止。OnceLock 包 Mutex 实现
/// 无 lazy 依赖的进程级单例。
static DOWNLOAD_CANCELLED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn cancelled_registry() -> &'static Mutex<HashSet<String>> {
    DOWNLOAD_CANCELLED.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 下载进度回报体：total 为 0 表示上游没给 Content-Length。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    downloaded: u64,
    total: u64,
}

/// 默认下载目录：系统音乐目录下的 TaoTaoMusic 子目录（没有则创建）。
/// 音乐目录取不到时退回用户主目录。
#[tauri::command]
fn default_download_dir() -> Result<String, String> {
    let base = dirs::audio_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "无法定位用户音乐目录".to_string())?;
    let dir = base.join("TaoTaoMusic");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建下载目录失败：{e}"))?;
    Ok(dir.to_string_lossy().into_owned())
}

/// 下载一个文件到指定目录。
///
/// - `dir_path` / `file_name` 分开传：路径拼接留在 Rust 侧，避免前端猜分隔符。
/// - `token` 为自家后端地址下载时附带的 Bearer（前端从 taotao.session 读取）。
/// - `on_progress` 为 Tauri ipc::Channel，每 256KB 推一次 {downloaded,total}。
/// - 断点续传：目标旁的 `<file_name>.part` 存在则带 Range 头接着写；
///   上游不支持 Range（回 200）时删掉旧 .part 从头来。
/// - 取消语义：返回 Err("DOWNLOAD_CANCELLED")，.part 是否保留看
///   cancel_download 的 removePart。
#[tauri::command]
async fn download_file(
    dir_path: String,
    file_name: String,
    url: String,
    token: Option<String>,
    on_progress: tauri::ipc::Channel<DownloadProgress>,
) -> Result<(), String> {
    // 进程内取消标记以完整目标路径为键：这里拼好后传给阻塞任务。
    let dir = PathBuf::from(&dir_path);
    let target = dir.join(&file_name);
    let key = target.to_string_lossy().into_owned();
    // 开始前清掉同名遗留的取消标记（上次取消/暂停留下的），否则刚开就被自己取消
    if let Ok(mut set) = cancelled_registry().lock() {
        set.remove(&key);
    }

    tauri::async_runtime::spawn_blocking(move || {
        use std::collections::HashMap;

        let target = dir.join(&file_name);
        let part_path = {
            let mut p = target.clone().into_os_string();
            p.push(".part");
            PathBuf::from(p)
        };

        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
        }
        // 目标已存在且非空：幂等返回，直接当作完成（与安卓 download() 行为一致）
        if let Ok(meta) = std::fs::metadata(&target) {
            if meta.len() > 0 {
                let _ = on_progress.send(DownloadProgress { downloaded: meta.len(), total: meta.len() });
                return Ok(());
            }
        }

        // 已有的 .part 长度 = 续传起点
        let resume_from: u64 = std::fs::metadata(&part_path)
            .map(|m| m.len())
            .unwrap_or(0);

        // 连接 20s / 读 60s 超时（与安卓 open() 的取值一致）；不设整体超时，
        // 大文件不会因总时长被掐断。
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(std::time::Duration::from_secs(20))
            .timeout_read(std::time::Duration::from_secs(60))
            .build();
        let mut headers: HashMap<&str, String> = HashMap::new();
        if let Some(t) = token.filter(|t| !t.trim().is_empty()) {
            headers.insert("Authorization", format!("Bearer {t}"));
        }
        if resume_from > 0 {
            headers.insert("Range", format!("bytes={resume_from}-"));
        }
        let mut req = agent.get(&url);
        for (k, v) in &headers {
            req = req.set(k, v);
        }
        let resp = req.call().map_err(|e| format!("下载请求失败：{e}"))?;
        let status = resp.status();

        // 续传仅认 206 Partial Content；上游回 200 说明不支持 Range，从头来
        let mut append = false;
        let mut total: u64 = 0;
        if status == 206 && resume_from > 0 {
            append = true;
            // Content-Range: bytes <start>-<end>/<total>；total 为 * 表示长度未知
            let cr = resp.header("content-range").unwrap_or("").to_string();
            if let Some(t) = cr.rsplit('/').next() {
                if let Ok(v) = t.trim().parse::<u64>() {
                    total = v;
                }
            }
        } else if resume_from > 0 {
            let _ = std::fs::remove_file(&part_path);
        }
        if total == 0 {
            total = resp
                .header("content-length")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
        }

        let mut file = std::fs::OpenOptions::new()
            .append(append)
            .create(!append)
            .write(true)
            .truncate(!append)
            .open(&part_path)
            .map_err(|e| format!("打开临时文件失败：{e}"))?;

        let mut reader = resp.into_reader();
        let mut buffer = [0u8; 64 * 1024];
        let mut downloaded: u64 = if append { resume_from } else { 0 };
        let mut last_reported: u64 = downloaded;
        let result: Result<(), String> = loop {
            // 每个分块前检查取消标记：命中即中止（.part 保留给重试续传）
            if cancelled_registry()
                .lock()
                .map(|s| s.contains(&key))
                .unwrap_or(false)
            {
                break Err("DOWNLOAD_CANCELLED".to_string());
            }
            match reader.read(&mut buffer) {
                Ok(0) => break Ok(()),
                Ok(n) => {
                    if file.write_all(&buffer[..n]).is_err() {
                        break Err("写入临时文件失败".to_string());
                    }
                    downloaded += n as u64;
                    // 每 256KB 报一次（与安卓一致的节奏）
                    if downloaded - last_reported >= 256 * 1024 {
                        last_reported = downloaded;
                        let _ = on_progress.send(DownloadProgress { downloaded, total });
                    }
                }
                Err(e) => break Err(format!("下载读取失败：{e}")),
            }
        };

        result?;
        let _ = on_progress.send(DownloadProgress { downloaded, total });
        if downloaded == 0 {
            let _ = std::fs::remove_file(&part_path);
            return Err("下载内容为空".to_string());
        }
        // total 已知时不做长度强校验：部分上游 Content-Length 不可靠，尺寸对不上
        // 让播放器自己兜底；只要求非空（与安卓口径一致）。
        std::fs::rename(&part_path, &target).map_err(|e| {
            let _ = std::fs::remove_file(&part_path);
            format!("保存下载文件失败：{e}")
        })?;
        Ok(())
    })
    .await
    .map_err(|e| format!("下载任务异常退出：{e}"))?
}

/// 取消（或暂停）一个下载任务：按目标文件路径登记取消标记。
/// removePart=true 时同时删除 .part 临时文件（用户明确取消）；false 仅中止，
/// .part 留给「重试」做断点续传。
#[tauri::command]
fn cancel_download(file_path: String, dir_path: Option<String>, remove_part: Option<bool>) -> Result<(), String> {
    let key = match dir_path {
        Some(dir) => PathBuf::from(dir).join(&file_path).to_string_lossy().into_owned(),
        // 兼容直接传完整路径的调用方式
        None => file_path,
    };
    if let Ok(mut set) = cancelled_registry().lock() {
        set.insert(key.clone());
    }
    if remove_part == Some(true) {
        let mut part = PathBuf::from(&key).into_os_string();
        part.push(".part");
        let _ = std::fs::remove_file(PathBuf::from(part));
    }
    Ok(())
}

/// 写一个 UTF-8 文本文件（歌词 lyric.txt / lyric.yrc、song.properties 等）。
/// 父目录不存在则自动创建。
#[tauri::command]
fn write_text_file(dir_path: String, file_name: String, content: String) -> Result<(), String> {
    let dir = PathBuf::from(&dir_path);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;
    std::fs::write(dir.join(&file_name), content).map_err(|e| format!("写入文件失败：{e}"))
}

/// 删除一首已下载歌曲目录里的一个文件；父目录因此变空时连同目录一起删掉
/// （对齐安卓「删歌删整个目录」的口径）。
#[tauri::command]
fn delete_downloaded_file(dir_path: String, file_name: String) -> Result<(), String> {
    let dir = PathBuf::from(&dir_path);
    let target = dir.join(&file_name);
    if target.is_file() {
        std::fs::remove_file(&target).map_err(|e| format!("删除文件失败：{e}"))?;
    }
    // 目录里还剩其他文件就不动；只剩空目录（含隐藏残留）时删除
    if let Ok(mut entries) = std::fs::read_dir(&dir) {
        if entries.next().is_none() {
            let _ = std::fs::remove_dir(&dir);
        }
    }
    Ok(())
}

/// 用系统文件管理器打开所在文件夹（Windows explorer）。路径无效时报错。
#[tauri::command]
fn open_path_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开文件夹失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(format!("当前平台不支持打开路径：{path}"))
    }
}
