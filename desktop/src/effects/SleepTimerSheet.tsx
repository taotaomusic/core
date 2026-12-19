/**
 * 睡眠定时面板（桌面端）：15/30/60/90 分钟档位、「播完当前歌停止」、剩余时间显示与取消。
 *
 * ───────────────────────── 接线说明 ─────────────────────────
 * 【暂停回调】主 agent 在能访问播放控制的一层调用一次（AppState 初始化处即可）：
 *   registerSleepPauseHandler(() => { /* 暂停播放，与 PlayerBar 暂停按钮等价 *\/ });
 * 引擎到时（或等本首播完）时调用该回调，面板不直接操作播放器。
 * 【播完当前歌停止】主 agent 在 <audio> 的 ended 事件处理里（AppState.tsx）加：
 *   notifySongEnded();
 * 【面板渲染】在需要入口的地方：
 *   {showTimer && <SleepTimerSheet onClose={() => setShowTimer(false)} />}
 * 状态由引擎订阅（useSleepTimer），无需额外 props。
 * ─────────────────────────────────────────────────────────────
 */

import { useEffect } from "react";
import {
  SLEEP_TIMER_PRESET_MINUTES,
  formatSleepRemaining,
  useSleepTimer,
} from "./sleepTimerEngine";
import { IconClose } from "../main/icons";
import "./effects.css";

/** 睡眠定时面板 props：只带关闭回调。 */
export function SleepTimerSheet({ onClose }: { onClose: () => void }) {
  const { state, start, cancel, setWaitForSongEnd } = useSleepTimer();

  // 等待「本首播完」状态下保持 1s 刷新由引擎负责；这里仅负责渲染。
  useEffect(() => {
    return () => undefined;
  }, []);

  return (
    <div className="fx-overlay" onClick={onClose}>
      <div className="fx-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="定时关闭">
        <div className="fx-header">
          <span className="fx-title">定时关闭</span>
          <button className="fx-close" title="关闭" onClick={onClose}>
            <IconClose size={18} />
          </button>
        </div>

        {/* 剩余时间 / 状态显示 */}
        {state.waitingSongEnd && (
          <div className="fx-hint" style={{ color: "#e0685c" }}>
            定时已到，本歌唱完后停止播放
          </div>
        )}
        {state.active ? (
          <div className="fx-timer-remaining">{formatSleepRemaining(state.remainingMs)}</div>
        ) : (
          !state.waitingSongEnd && <div className="fx-hint">选择时长后开始倒计时，到时自动暂停播放。</div>
        )}

        {/* 档位圆钮：15/30/60/90 分钟 */}
        <div className="fx-timer-grid">
          {SLEEP_TIMER_PRESET_MINUTES.map((minutes) => (
            <button
              key={minutes}
              className={`fx-timer-btn${state.active && state.lastMinutes === minutes ? " on" : ""}`}
              onClick={() => start(minutes)}
            >
              {minutes} 分钟
            </button>
          ))}
        </div>

        {/* 取消定时 */}
        {(state.active || state.waitingSongEnd) && (
          <button className="fx-timer-cancel" onClick={cancel}>
            取消定时
          </button>
        )}

        {/* 播完当前歌停止：只改到期行为，不重置正在跑的倒计时（与安卓一致） */}
        <div
          className="fx-check-row"
          role="checkbox"
          aria-checked={state.waitForSongEnd}
          onClick={() => setWaitForSongEnd(!state.waitForSongEnd)}
        >
          <span className={`fx-check-badge${state.waitForSongEnd ? " on" : ""}`} />
          <span style={{ fontSize: 14 }}>播完当前歌再停止播放</span>
        </div>
      </div>
    </div>
  );
}
