// Windows 系统媒体浮窗（SMTC）桥接：WebView2 会把 <audio> 的播放自动上报给系统，
// 但「未知应用 / 无歌名 / 无封面」的根因是没有写入 MediaSession 元数据。
// 本模块集中维护 navigator.mediaSession：元数据（歌名/歌手/封面）、播放态、
// 进度位置与硬件按钮（播放/暂停/上一首/下一首/拖进度）的回跳。
// 全部函数在无 mediaSession 支持的环境（老 WebView / 普通浏览器调试）下静默降级。

import { absoluteUrl } from "../api";
import type { Song } from "../api";

/** 是否具备 MediaSession 能力；不具备时所有操作都是空操作。 */
function ms(): MediaSession | null {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return null;
  return navigator.mediaSession;
}

/**
 * 把当前歌曲写入系统媒体浮窗：歌名、歌手、专辑名与封面。
 * song 为 null（停止播放）时清空元数据，浮窗回到无信息状态。
 */
export function updateMediaMetadata(song: Song | null): void {
  const session = ms();
  if (!session) return;
  if (!song) {
    session.metadata = null;
    return;
  }
  const artworkSrc = song.coverUrl ? absoluteUrl(song.coverUrl) : undefined;
  session.metadata = new MediaMetadata({
    title: song.title || "未知歌曲",
    artist: song.artist || "",
    album: song.album || "",
    // 封面给 512 方形声明，WebView2 按原图缩放；无封面时不带 artwork，浮窗显示应用图标
    artwork: artworkSrc ? [{ src: artworkSrc, sizes: "512x512" }] : [],
  });
}

/** 播放态同步：true=播放中、false=暂停/停止；系统浮窗按钮据此显示状态。 */
export function setMediaPlaybackState(playing: boolean): void {
  const session = ms();
  if (!session) return;
  session.playbackState = playing ? "playing" : "paused";
}

/**
 * 进度同步：把当前播放位置与总时长报给系统浮窗的进度条。
 * duration 非有效正值（流式未探明时长）时跳过，避免浮窗进度错乱。
 */
export function setMediaPositionState(position: number, duration: number): void {
  const session = ms();
  if (!session) return;
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return;
  const clamped = Math.min(Math.max(0, position), duration);
  try {
    session.setPositionState({
      duration,
      playbackRate: 1,
      position: clamped,
    });
  } catch {
    // 个别实现的 rate/position 校验异常：静默跳过，不影响播放
  }
}

/**
 * 注册系统浮窗硬件按钮的回调：播放/暂停、上一/下一首、进度拖动。
 * 只在应用启动后调用一次；重复调用以最后一次注册的回调为准。
 */
export function registerMediaActionHandlers(handlers: {
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeekTo: (sec: number) => void;
}): void {
  const session = ms();
  if (!session) return;
  try {
    session.setActionHandler("play", () => handlers.onTogglePlay());
    session.setActionHandler("pause", () => handlers.onTogglePlay());
    session.setActionHandler("previoustrack", () => handlers.onPrev());
    session.setActionHandler("nexttrack", () => handlers.onNext());
    session.setActionHandler("seekto", (details) => {
      if (typeof details.seekTime === "number") handlers.onSeekTo(details.seekTime);
    });
  } catch {
    // 个别 action 不受支持（如老版本不支持 seekto）：跳过该按钮
  }
}
