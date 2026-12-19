import { useState } from "react";
import { authedRequest } from "../api";
import { useApp } from "../state/AppState";
import {
  APP_VERSION,
  QUALITY_CHOICES,
  type AppearanceMode,
  useSettingsStore,
} from "./settingsStore";
import "./settings.css";

/**
 * 设置中心页面（desktop/src/settings/SettingsPage.tsx）。
 *
 * 分组：播放（默认音质、移动网络提醒）、外观（深浅模式）、下载（目录占位）、
 * 其他（关于：版本号 + 检查更新）。设置持久化见 settingsStore.ts 顶部的
 * 调研结论：安卓端偏好均为本地存储，后端暂无偏好同步接口，桌面端同样只落
 * localStorage，将来后端提供偏好接口时在 settingsStore 的 updateSettings 处接入。
 */

/** 本端与远端版本比较：相等返回 0，本端更新返回正数，远端更新返回负数。 */
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

type CheckKind = "ok" | "warn" | "err" | null;

/** 检查更新结果文案与颜色语义。 */
function checkResultMessage(kind: CheckKind, remoteVersion: string): string {
  if (kind === "ok") return `已是最新版本（v${APP_VERSION}）。`;
  if (kind === "warn")
    return `发现新版本 v${remoteVersion}（当前 v${APP_VERSION}）。\n请到 GitHub Releases 的 desktop-latest 页手动下载安装包，应用不会自动安装。`;
  return `检查更新失败：无法获取版本清单，请稍后重试。`;
}

/** 外观选项（与安卓 AppearanceStore 的三态语义一致）。 */
const APPEARANCE_CHOICES: { value: AppearanceMode; label: string }[] = [
  { value: "follow", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

export function SettingsPage() {
  const [settings, update] = useSettingsStore();
  const app = useApp();
  const [checking, setChecking] = useState(false);
  const [checkKind, setCheckKind] = useState<CheckKind>(null);
  const [remoteVersion, setRemoteVersion] = useState("");

  /**
   * 检查更新：请求后端公开路由 /api/v1/desktop/updater/latest.json
   * （tauri-plugin-updater 清单格式，服务端转发 GitHub latest.json 并改写直链；
   * /api/v1/desktop/ 前缀永不加密，api.ts 的 authedRequest 会自动走明文通道）。
   * 仅提示新版本，不自动下载安装。
   */
  async function checkUpdate() {
    setChecking(true);
    try {
      const resp = await authedRequest("/api/v1/desktop/updater/latest.json", {
        headers: { Accept: "application/json" },
      });
      const json = (await resp.json().catch(() => null)) as { version?: string } | null;
      const latest = String(json?.version ?? "");
      if (!latest) throw new Error("清单缺少 version 字段");
      setRemoteVersion(latest);
      const diff = compareVersions(APP_VERSION, latest);
      if (diff < 0) {
        setCheckKind("warn");
      } else {
        setCheckKind("ok");
      }
    } catch {
      setCheckKind("err");
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="st-page">
      <h2 className="st-title">设置</h2>

      {/* 播放 */}
      <div className="st-group">
        <div className="st-group-label">播放</div>
        <div className="st-row">
          <div className="st-row-main">
            <span className="st-row-name">默认音质</span>
            <span className="st-row-desc">新歌曲开始播放时优先请求的档位；该档位缺失时服务端会自动降级。</span>
          </div>
          <select
            className="st-select"
            value={settings.playbackQuality}
            onChange={(e) => {
              // 双写：settings 页自己的偏好（taotao.settings）+ 播放链路真实 key
              // （taotao.quality，经 setPreferredQuality 同时对正在播的歌立即换档续播）
              const q = Number(e.target.value);
              update({ playbackQuality: q });
              app.setPreferredQuality(q);
            }}
          >
            {QUALITY_CHOICES.map((q) => (
              <option key={q.value} value={q.value}>
                {q.label}
              </option>
            ))}
          </select>
        </div>
        <div className="st-row">
          <div className="st-row-main">
            <span className="st-row-name">移动网络播放提醒</span>
            <span className="st-row-desc">检测到非 Wi-Fi 网络时提示；拦截时机由播放模块读取该偏好实现。</span>
          </div>
          <button
            type="button"
            className="st-switch"
            data-on={settings.meteredWarn}
            aria-pressed={settings.meteredWarn}
            aria-label="移动网络播放提醒"
            onClick={() => update({ meteredWarn: !settings.meteredWarn })}
          />
        </div>
      </div>

      {/* 外观 */}
      <div className="st-group">
        <div className="st-group-label">外观</div>
        <div className="st-row">
          <div className="st-row-main">
            <span className="st-row-name">深浅模式</span>
            <span className="st-row-desc">跟随系统时按 Windows 系统主题实时切换。</span>
          </div>
          <div className="st-seg" role="radiogroup" aria-label="深浅模式">
            {APPEARANCE_CHOICES.map((m) => (
              <button
                key={m.value}
                type="button"
                data-active={settings.appearance === m.value}
                onClick={() => update({ appearance: m.value })}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 下载 */}
      <div className="st-group">
        <div className="st-group-label">下载</div>
        <div className="st-row">
          <div className="st-row-main">
            <span className="st-row-name">下载目录</span>
            <span className="st-row-desc">占位设置项：目录选择对话框与实际落盘由下载模块负责，这里仅保存路径。</span>
          </div>
          <input
            className="st-input"
            type="text"
            placeholder="默认由下载模块决定"
            value={settings.downloadDir}
            onChange={(e) => update({ downloadDir: e.target.value })}
          />
        </div>
      </div>

      {/* 其他 / 关于 */}
      <div className="st-group">
        <div className="st-group-label">关于</div>
        <div className="st-row">
          <div className="st-row-main">
            <span className="st-row-name">桃桃音乐 · Windows</span>
            <span className="st-row-desc">版本 v{APP_VERSION}</span>
          </div>
          <button type="button" className="st-btn" disabled={checking} onClick={checkUpdate}>
            {checking ? "检查中…" : "检查更新"}
          </button>
        </div>
        {checkKind !== null && (
          <div className="st-check-result" data-kind={checkKind}>
            {checkResultMessage(checkKind, remoteVersion)}
          </div>
        )}
      </div>
    </div>
  );
}
