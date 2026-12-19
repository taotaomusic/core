import { authedRequest, readableError, SessionExpired } from "../api";

/**
 * MV 解析接口（与安卓端 TencentMusicApi.requestMv 逐字段对齐）：
 *
 * GET /api/v1/songs/:id/mv?source=kuwo
 *   - :id 是 MV 关联歌曲的远端数字 id（搜索视频条目 SearchVideo.id / 歌手歌曲 Song.id）。
 *   - 返回信封 { code, message, data }，data 即酷我上游的 MV 信息：
 *     { mid, name, coverUrl, highUrl, lowUrl, mvDuration, highBitrate, lowBitrate }。
 *   - highUrl / lowUrl 是酷我官方 mp4 直链（限时有效，不可持久化），WebView 的
 *     <video> 原生可播，无需 hls.js。
 */

/** 桌面端 MV 信息：安卓 TencentMusicApi.MvInfo 的 TS 同构版本。 */
export type MvInfo = {
  mid: string;
  name: string;
  coverUrl?: string;
  highUrl?: string;
  lowUrl?: string;
  /** MV 时长（毫秒，mvDuration 秒 * 1000）；上游给异常小值时按毫秒直通兜底。 */
  durationMs: number;
  highBitrate: number;
  lowBitrate: number;
};

/** 上游可能下发 http:// 明文直链，WebView 同样能播，但统一升级 https 避免混合内容被拦。 */
function httpsMediaUrl(url: unknown): string | undefined {
  const s = typeof url === "string" ? url.trim() : "";
  if (!s) return undefined;
  return s.startsWith("http://") ? `https://${s.slice("http://".length)}` : s;
}

/**
 * 拉取 MV 解析信息。失败抛错（会话过期 SessionExpired 由调用方按项目惯例交给
 * AppState 层处理，其余错误用 readableError 转人话）。
 */
export async function fetchMvInfo(mvId: number, source = "kuwo"): Promise<MvInfo> {
  if (!Number.isFinite(mvId) || mvId <= 0) throw new Error("缺少有效的 MV 歌曲 ID");
  const path = `/api/v1/songs/${mvId}/mv?source=${encodeURIComponent(source)}`;
  const resp = await authedRequest(path, { headers: { Accept: "application/json" } });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || (json && json.code !== undefined && json.code !== 0)) {
    throw new Error(json?.message || `HTTP ${resp.status}`);
  }
  const data = json?.data ?? json;
  if (!data || (Number(data.code) !== 0 && data.code !== undefined && data.data == null)) {
    // 兜底：上游透传了内层信封却拿不到 MV
    throw new Error("暂无 MV");
  }
  const mv = data.data ?? data;
  if (!mv || (mv.highUrl == null && mv.lowUrl == null)) throw new Error("暂无 MV");
  // 安卓端同款规整：mvDuration 以秒下发，小于 10 秒按秒转毫秒，否则按毫秒直通。
  const rawDuration = Number(mv.mvDuration);
  const durationMs = rawDuration > 0 ? (rawDuration < 10_000 ? rawDuration * 1000 : rawDuration) : 0;
  return {
    mid: String(mv.mid ?? ""),
    name: String(mv.name ?? "").trim() || "未知 MV",
    coverUrl: httpsMediaUrl(mv.coverUrl),
    highUrl: httpsMediaUrl(mv.highUrl),
    lowUrl: httpsMediaUrl(mv.lowUrl),
    durationMs,
    highBitrate: Number(mv.highBitrate) || 0,
    lowBitrate: Number(mv.lowBitrate) || 0,
  };
}

/** 把任意错误转成可展示文案；会话过期原样上抛由全局层处理。 */
export function mvReadableError(e: unknown): string {
  if (e instanceof SessionExpired) throw e;
  return readableError(e);
}
