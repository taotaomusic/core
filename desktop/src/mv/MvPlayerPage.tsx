/**
 * 接线说明（给负责最终接线的开发者）：
 *
 * 1. mvId 从哪来：
 *    - 搜索结果（视频类型）：`searchVideosPaged()` 返回的 `SearchVideo.id`
 *      —— api.ts 里注释写明「id 是关联歌曲的身份，点视频 = 播该歌的 MV」，
 *      直接传给 mvId；`SearchVideo.name` / `SearchVideo.artist` 作为兜底标题/歌手传入。
 *    - 歌手页：歌手歌曲列表 `Song.id`（酷我源远端歌曲 id），传给 mvId；
 *      `Song.title` / `Song.artist` 作兜底标题/歌手。
 * 2. 如何打开：MvPlayerPage 是 fixed 全屏浮层，挂在 MainScreen 任意层级的
 *    顶层即可，推荐做一个 state：
 *      const [mv, setMv] = useState<MvTarget | null>(null);
 *      {mv && <MvPlayerPage mvId={mv.id} fallbackTitle={mv.name}
 *        fallbackArtist={mv.artist} onClose={() => setMv(null)} />}
 *    搜索页视频卡点击时 setMv({ id: video.id, name: video.name, artist: video.artist })。
 * 3. 不需要路由改动：浮层自行吞掉指针事件、渲染时覆盖整个窗口，onClose 时卸载。
 *
 * 限制说明：后端只下发 mp4 直链（酷我 highUrl/lowUrl），HTML5 <video> 原生可播，
 * 无 hls.js 依赖；若将来上游改为 m3u8，WebView 原生 MSE 拼解不在本组件范围内，
 * 需另行评估。未新增任何 npm 依赖。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchMvInfo, mvReadableError, type MvInfo } from "./mvApi";
import "./mv.css";

/** 清晰度档位定义：由 MvInfo 的两条流派生，缺流置灰。 */
type QualityTier = {
  key: "high" | "low";
  label: string;
  bitrate: number;
  url?: string;
};

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * MV 播放页（桌面端）：全屏黑底浮层 + HTML5 <video>。
 * 竖向布局对齐安卓端：视频区 16:9 居中（封面模糊打底），下方标题/歌手与控制块；
 * 播放/暂停/进度拖动/音量/清晰度切换均可用，加载失败给错误态与重试。
 */
export function MvPlayerPage({
  mvId,
  source = "kuwo",
  fallbackTitle,
  fallbackArtist,
  onClose,
}: {
  /** MV 关联歌曲的远端数字 id（SearchVideo.id 或 Song.id），必填。 */
  mvId: number;
  /** 音源，默认酷我（MV 仅酷我源支持）。 */
  source?: string;
  /** MV 信息未到时的兜底标题（来自列表条目）。 */
  fallbackTitle?: string;
  /** MV 信息未到时的兜底歌手。 */
  fallbackArtist?: string;
  /** 关闭浮层回调（浮层渲染期间底层页面仍在，由外层决定是否暂停音乐）。 */
  onClose: () => void;
}) {
  const [mvInfo, setMvInfo] = useState<MvInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadGen, setLoadGen] = useState(0);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [ended, setEnded] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [preferHigh, setPreferHigh] = useState(true);
  const [durationMs, setDurationMs] = useState(0);
  const [positionMs, setPositionMs] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dragMs, setDragMs] = useState(0);
  const [volume, setVolume] = useState(1);
  const [controlsVisible, setControlsVisible] = useState(true);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsTimerRef = useRef<number | null>(null);

  // ---- 拉取 MV 解析信息 ----
  useEffect(() => {
    setLoadError(null);
    let alive = true;
    void (async () => {
      try {
        const info = await fetchMvInfo(mvId, source);
        if (alive) setMvInfo(info);
      } catch (e) {
        if (!alive) return;
        try {
          setLoadError(mvReadableError(e));
        } catch {
          /* SessionExpired 由全局层处理 */
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [mvId, source, loadGen]);

  // 有无高清流决定默认档位（对齐安卓：默认高清，缺流用标清）
  useEffect(() => {
    if (mvInfo) setPreferHigh(!!mvInfo.highUrl);
  }, [mvInfo]);

  const activeUrl = useMemo(() => {
    if (!mvInfo) return undefined;
    return (preferHigh ? mvInfo.highUrl : mvInfo.lowUrl) || mvInfo.lowUrl || mvInfo.highUrl;
  }, [mvInfo, preferHigh]);

  const playingHigh = !!mvInfo && activeUrl === mvInfo.highUrl;

  // ---- 视频事件 ----
  const togglePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (playError || ended) {
      video.currentTime = 0;
      setEnded(false);
      setPlayError(null);
      void video.play();
      return;
    }
    if (video.paused) void video.play();
    else video.pause();
  }, [playError, ended]);

  /** 装载指定清晰度并保留观看位置（换源不打断进度）。 */
  const switchQuality = useCallback(
    (high: boolean) => {
      if (!mvInfo) return;
      const target = high ? mvInfo.highUrl : mvInfo.lowUrl;
      if (!target || target === activeUrl) return;
      const video = videoRef.current;
      const resume = video?.currentTime ?? 0;
      setPreferHigh(high);
      setPlayError(null);
      setBuffering(true);
      // 换源重挂 src，loadedmetadata 后恢复进度
      setPendingSeekMs(resume);
      setEnded(false);
    },
    [mvInfo, activeUrl],
  );

  const [pendingSeekMs, setPendingSeekMs] = useState<number | null>(null);

  // src 变化（首次装载/切清晰度）后恢复进度并续播
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) return;
    if (video.src !== activeUrl) video.src = activeUrl;
    video.load();
    if (pendingSeekMs != null && pendingSeekMs > 0) {
      const onMeta = () => {
        try {
          video.currentTime = pendingSeekMs / 1000;
        } catch {
          /* 忽略越界 seek */
        }
        setPendingSeekMs(null);
        void video.play();
      };
      video.addEventListener("loadedmetadata", onMeta, { once: true });
      return () => video.removeEventListener("loadedmetadata", onMeta);
    }
    void video.play();
    // activeUrl 变化即重载；pendingSeekMs 只在触发时消费一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUrl]);

  // ---- 全屏时 3.5 秒无操作自动收起控制层 ----
  const scheduleHide = useCallback(() => {
    if (controlsTimerRef.current != null) window.clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = window.setTimeout(() => {
      if (playing && !dragging) setControlsVisible(false);
    }, 3500);
  }, [playing, dragging]);

  useEffect(() => {
    if (controlsVisible) scheduleHide();
    return () => {
      if (controlsTimerRef.current != null) window.clearTimeout(controlsTimerRef.current);
    };
  }, [controlsVisible, scheduleHide]);

  // Esc 关闭浮层
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === " " && videoRef.current) {
        e.preventDefault();
        togglePlayback();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, togglePlayback]);

  const qualityTiers: QualityTier[] = useMemo(() => {
    if (!mvInfo) return [];
    return [
      { key: "high", label: "高清", bitrate: mvInfo.highBitrate, url: mvInfo.highUrl },
      { key: "low", label: "标清", bitrate: mvInfo.lowBitrate, url: mvInfo.lowUrl },
    ];
  }, [mvInfo]);

  const showPos = dragging ? dragMs : positionMs;
  const showDur = durationMs || mvInfo?.durationMs || 0;
  const progress = showDur > 0 ? Math.min(1, Math.max(0, showPos / showDur)) : 0;

  const title = mvInfo?.name?.trim() || fallbackTitle || "未知 MV";
  const artist = fallbackArtist || "";

  return (
    <div className="mv-overlay" onMouseDown={(e) => e.stopPropagation()}>
      {/* 封面模糊打底（仅视频未铺满上方区域时有意义，作为氛围背景） */}
      {mvInfo?.coverUrl && (
        <div className="mv-backdrop" style={{ backgroundImage: `url(${mvInfo.coverUrl})` }} />
      )}

      <div className="mv-column">
        {/* 顶栏 */}
        <div className="mv-topbar">
          <button className="mv-icon-btn" onClick={onClose} title="返回">
            ←
          </button>
          <span className="mv-topbar-title">MV</span>
          <span className="mv-topbar-spacer" />
        </div>

        {/* 视频区 */}
        <div
          className="mv-video-area"
          onClick={() => {
            if (mvInfo) setControlsVisible((v) => !v);
          }}
        >
          {mvInfo && activeUrl ? (
            <div className="mv-video-frame">
              <video
                ref={videoRef}
                className="mv-video"
                playsInline
                onPlay={() => {
                  setPlaying(true);
                  setEnded(false);
                }}
                onPause={() => setPlaying(false)}
                onWaiting={() => setBuffering(true)}
                onPlaying={() => setBuffering(false)}
                onCanPlay={() => setBuffering(false)}
                onEnded={() => {
                  setEnded(true);
                  setPlaying(false);
                }}
                onError={() => {
                  setBuffering(false);
                  setPlayError("MV 播放失败，请检查网络后重试");
                }}
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) setDurationMs(Math.round(d * 1000));
                  setBuffering(false);
                }}
                onTimeUpdate={(e) => {
                  if (!dragging) setPositionMs(Math.round(e.currentTarget.currentTime * 1000));
                }}
                onVolumeChange={(e) => setVolume(e.currentTarget.volume)}
              />
              {buffering && !playError && <div className="mv-center-status">加载中…</div>}
              {playError && (
                <div className="mv-center-status">
                  <div>{playError}</div>
                  <button
                    className="mv-retry-btn"
                    onClick={() => {
                      setPlayError(null);
                      const video = videoRef.current;
                      if (video) void video.play();
                    }}
                  >
                    重试
                  </button>
                </div>
              )}
              {!playing && !buffering && !playError && (
                <button className="mv-center-play" onClick={togglePlayback} title="播放">
                  ▶
                </button>
              )}
              {/* 控制层：盖在画面上，controlsVisible 控制显隐 */}
              {controlsVisible && (
                <div className="mv-controls" onClick={(e) => e.stopPropagation()}>
                  <div className="mv-progress-row">
                    <span className="mv-time">{formatTime(showPos)}</span>
                    <input
                      className="mv-progress"
                      type="range"
                      min={0}
                      max={1000}
                      value={Math.round(progress * 1000)}
                      disabled={showDur <= 0}
                      onChange={(e) => {
                        setDragging(true);
                        setDragMs(Math.round((Number(e.target.value) / 1000) * showDur));
                      }}
                      onMouseUp={() => {
                        const video = videoRef.current;
                        if (video && dragging) {
                          video.currentTime = dragMs / 1000;
                          setPositionMs(dragMs);
                        }
                        setDragging(false);
                      }}
                    />
                    <span className="mv-time">{formatTime(showDur)}</span>
                  </div>
                  <div className="mv-buttons-row">
                    {qualityTiers.map((tier) => (
                      <button
                        key={tier.key}
                        className={
                          "mv-chip" + (playingHigh === (tier.key === "high") ? " mv-chip-active" : "")
                        }
                        disabled={!tier.url}
                        onClick={() => switchQuality(tier.key === "high")}
                      >
                        {tier.bitrate > 0 ? `${tier.label} ${tier.bitrate}K` : tier.label}
                      </button>
                    ))}
                    <span className="mv-flex" />
                    <span className="mv-volume-group">
                      <span className="mv-volume-icon">🔊</span>
                      <input
                        className="mv-volume"
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(volume * 100)}
                        onChange={(e) => {
                          const v = Number(e.target.value) / 100;
                          const video = videoRef.current;
                          if (video) video.volume = v;
                          setVolume(v);
                        }}
                      />
                    </span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="mv-video-frame mv-video-empty">
              {loadError ? (
                <div className="mv-center-status">
                  <div>{loadError}</div>
                  <button className="mv-retry-btn" onClick={() => setLoadGen((g) => g + 1)}>
                    重试
                  </button>
                </div>
              ) : (
                <div className="mv-center-status">加载中…</div>
              )}
            </div>
          )}
        </div>

        {/* 视频下方信息区 */}
        <div className="mv-info">
          <div className="mv-title-row">
            <span className="mv-title">{title}</span>
            <span className="mv-badge">MV</span>
          </div>
          {artist && <div className="mv-artist">{artist}</div>}
        </div>
      </div>
    </div>
  );
}
