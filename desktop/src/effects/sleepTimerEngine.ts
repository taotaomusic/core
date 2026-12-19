/**
 * 睡眠定时引擎（桌面端）：倒计时结束暂停播放。
 *
 * ───────────────────────── 接线说明 ─────────────────────────
 * 【registerPauseHandler(fn)】fn 会由引擎在倒计时结束时调用一次（暂停播放）。
 * 主 agent 在 AppState/PlayerBar 能访问播放控制的同一层调用一次注册，例如：
 *   registerSleepPauseHandler(() => { /* 与暂停按钮等价的播放控制 *\/ });
 * 【播完当前歌停止】需要主 agent 把播放结束事件接进来：在播放器监听 <audio>
 * "ended" 事件的地方（AppState.tsx 的 handleEnded / audio 元素 onEnded 处）加一行：
 *   notifySongEnded();
 * 引擎在「已到时、正在等本首播完」状态下收到该通知就会调用 pause handler。
 * 【面板渲染】在需要入口的地方渲染 <SleepTimerSheet>（SleepTimerSheet.tsx）。
 * ─────────────────────────────────────────────────────────────
 */

import { useSyncExternalStore } from "react";

/** 预设档位（分钟），与需求一致：15/30/60/90。 */
export const SLEEP_TIMER_PRESET_MINUTES = [15, 30, 60, 90] as const;

/** 定时器状态：未激活 / 倒计时中 / 已到时等本首播完。 */
export interface SleepTimerState {
  /** 倒计时是否在跑。 */
  active: boolean;
  /** 剩余毫秒（active 时有效）。 */
  remainingMs: number;
  /** 是否已进入「等当前这首歌播完再停」状态。 */
  waitingSongEnd: boolean;
  /** 上次设定的分钟数（面板「上次定时」开关用）。 */
  lastMinutes: number | null;
  /** 「播完当前歌停止」勾选是否开着（计时中途可改，不重置倒计时）。 */
  waitForSongEnd: boolean;
}

interface SleepTimerInternal extends SleepTimerState {
  /** 本次倒计时的结束时间戳（performance.now 基准），用于精确剩余。 */
  deadlineAt: number | null;
  timerId: number | null;
}

let state: SleepTimerInternal = {
  active: false,
  remainingMs: 0,
  waitingSongEnd: false,
  lastMinutes: null,
  waitForSongEnd: false,
  deadlineAt: null,
  timerId: null,
};

/** 暂停回调：由主 agent 通过 registerSleepPauseHandler 注册。 */
let pauseHandler: (() => void) | null = null;

const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

/** 注册倒计时结束（含播完当前歌停止）时执行的暂停回调。重复注册覆盖旧回调。 */
export function registerSleepPauseHandler(fn: () => void): void {
  pauseHandler = fn;
}

/**
 * 「播完当前歌停止」事件入口：主 agent 在 <audio> ended 事件里调用。
 * 只有定时器已到时且在等本首播完时才会触发暂停。
 */
export function notifySongEnded(): void {
  if (state.waitingSongEnd) {
    firePause("songEnd");
  }
}

/** 触发暂停并复位状态；引擎不直接操作 PlayerBar，一切通过注册的回调。 */
function firePause(reason: "deadline" | "songEnd"): void {
  clearTick();
  state = { ...state, active: false, remainingMs: 0, waitingSongEnd: false, deadlineAt: null, timerId: null };
  notify();
  try {
    pauseHandler?.();
  } finally {
    // 暂停失败不影响定时器复位，用户可以重新设定。
  }
  void reason;
}

function clearTick(): void {
  if (state.timerId !== null) {
    window.clearInterval(state.timerId);
    state.timerId = null;
  }
}

/** 启动倒计时（minutes 为正整数分钟，1-1440）。 */
export function startSleepTimer(minutes: number): void {
  const safe = Math.max(1, Math.min(1440, Math.round(minutes)));
  clearTick();
  const deadlineAt = Date.now() + safe * 60_000;
  state = {
    ...state,
    active: true,
    waitingSongEnd: false,
    remainingMs: safe * 60_000,
    lastMinutes: safe,
    deadlineAt,
  };
  // 每秒刷新一次剩余时间，驱动面板倒计时显示。
  state.timerId = window.setInterval(tick, 1_000);
  notify();
}

/** 倒计时走针：更新剩余时间；到时后按「播完当前歌」开关决定立即停还是等本首结束。 */
function tick(): void {
  if (!state.active || state.deadlineAt === null) return;
  const remaining = Math.max(0, state.deadlineAt - Date.now());
  if (remaining <= 0) {
    if (state.waitForSongEnd) {
      // 到时但勾了「播完当前歌停止」：停表进入等待状态，等 notifySongEnded()。
      clearTick();
      state = { ...state, active: false, remainingMs: 0, waitingSongEnd: true, deadlineAt: null, timerId: null };
    } else {
      firePause("deadline");
      return;
    }
  } else {
    state = { ...state, remainingMs: remaining };
  }
  notify();
}

/** 取消定时（同时清除等待状态）。 */
export function cancelSleepTimer(): void {
  clearTick();
  state = { ...state, active: false, remainingMs: 0, waitingSongEnd: false, deadlineAt: null, timerId: null };
  notify();
}

/** 计时中途切换「播完当前歌停止」；只改到期行为，不重置正在跑的倒计时（与安卓一致）。 */
export function setWaitForSongEnd(on: boolean): void {
  state = { ...state, waitForSongEnd: on };
  notify();
}

/** 面板消费的只读状态快照。 */
export function getSleepTimerState(): SleepTimerState {
  const { deadlineAt: _d, timerId: _t, ...snapshot } = state;
  return snapshot;
}

/** 订阅状态变化（React useSyncExternalStore）。 */
export function subscribeSleepTimer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 面板用 hook：返回定时器状态与操作。 */
export function useSleepTimer(): {
  state: SleepTimerState;
  start: (minutes: number) => void;
  cancel: () => void;
  setWaitForSongEnd: (on: boolean) => void;
} {
  const snapshot = useSyncExternalStore(subscribeSleepTimer, getSleepTimerState);
  return {
    state: snapshot,
    start: startSleepTimer,
    cancel: cancelSleepTimer,
    setWaitForSongEnd,
  };
}

/** 剩余毫秒 → 倒计时文案：不足 1 小时 mm:ss，超过则 h:mm:ss（与安卓格式一致）。 */
export function formatSleepRemaining(remainingMs: number): string {
  const total = Math.max(0, Math.floor(remainingMs / 1000));
  const s = total % 60;
  const m = Math.floor((total % 3600) / 60);
  const h = Math.floor(total / 3600);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
