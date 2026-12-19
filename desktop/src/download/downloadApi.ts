/**
 * 下载模块的 Tauri 命令封装：全部走 src-tauri/src/lib.rs 末尾「下载命令」一节的
 * 自定义命令（下载 IO 留在 Rust 侧 —— 上游直链不在 http:default 白名单内，
 * webview fetch 必撞插件 403）。进度经 ipc::Channel 推回。
 *
 * 自定义 invoke 命令与 Channel 不需要 capabilities 权限条目。
 */
import { Channel, invoke } from "@tauri-apps/api/core";

/** 下载进度：total 为 0 表示上游没给 Content-Length（与安卓口径一致）。 */
export type DownloadProgress = { downloaded: number; total: number };

/** 默认下载目录：系统音乐目录下的 TaoTaoMusic 子目录（Rust 侧创建后返回绝对路径）。 */
export function defaultDownloadDir(): Promise<string> {
  return invoke<string>("default_download_dir");
}

/**
 * 下载一个文件到指定目录（断点续传：残留 .part 时带 Range 接着下）。
 * 取消由 cancel_download 登记，本命令返回 Err("DOWNLOAD_CANCELLED")。
 */
export function downloadFile(
  dirPath: string,
  fileName: string,
  url: string,
  token: string | null,
  onProgress: (p: DownloadProgress) => void,
): Promise<void> {
  const channel = new Channel<DownloadProgress>();
  channel.onmessage = onProgress;
  return invoke("download_file", {
    dirPath,
    fileName,
    url,
    token,
    onProgress: channel,
  });
}

/**
 * 取消/暂停一个下载任务。
 * - removePart=true：删除 .part（用户明确取消，丢弃进度）；
 * - removePart=false：仅中止（暂停语义），.part 保留给重试续传。
 */
export function cancelDownload(dirPath: string, fileName: string, removePart: boolean): Promise<void> {
  return invoke("cancel_download", { dirPath, fileName, removePart });
}

/** 写 UTF-8 文本文件（歌词、song.properties）。 */
export function writeTextFile(dirPath: string, fileName: string, content: string): Promise<void> {
  return invoke("write_text_file", { dirPath, fileName, content });
}

/** 删除已下载的一个文件；父目录因此变空时连目录一起删（对齐安卓删歌口径）。 */
export function deleteDownloadedFile(dirPath: string, fileName: string): Promise<void> {
  return invoke("delete_downloaded_file", { dirPath, fileName });
}

/** 用系统文件管理器（explorer）打开路径。 */
export function openInExplorer(path: string): Promise<void> {
  return invoke("open_path_in_explorer", { path });
}

/**
 * 会话访问令牌：api.ts 不导出 accessToken，但登录态落盘在 localStorage
 * "taotao.session"（{accessToken,...}），这里直接读取。仅当下载地址是自家
 * 后端时附带（与安卓 OfflineDownloadManager 只对 own endpoint 带 token 一致）。
 */
export function sessionToken(): string | null {
  try {
    const raw = localStorage.getItem("taotao.session");
    if (!raw) return null;
    const s = JSON.parse(raw) as { accessToken?: string };
    return typeof s.accessToken === "string" && s.accessToken ? s.accessToken : null;
  } catch {
    return null;
  }
}

/** 是否自家后端地址（域名 music.xydaigua.cn 或 /api/v1/ 路径，含 /play 代理）。 */
export function isOwnEndpoint(url: string): boolean {
  return url.includes("music.xydaigua.cn") || url.includes("/api/v1/");
}
