/**
 * ============================================================================
 * 播放队列 store —— 独立自管理，不修改任何共享文件
 * ============================================================================
 *
 * 【接线说明】（给主 agent / MainScreen / PlayerBar 使用）
 *
 * 1. 本 store 是播放队列的「唯一事实来源」，但**不持有音频元素、也不做 resolveLink**。
 *    真正发声仍由共享的 AppState（`state/AppState.tsx`）承担。接线方式：
 *
 *    a. 在 MainScreen（或 AppProvider 所在层）渲染一次 `<QueuePanel />`
 *       （从本目录 import），面板侧边展开/收起由面板自管理。
 *
 *    b. 把 AppState 的播放器事件同步进本 store（建议在 MainScreen 内挂一个
 *       useEffect，随 useApp() 的状态变化调用）：
 *         - 播放器开始播某首歌时：`queueSyncPlaying(songKeyOf(song), app.index)`
 *           （让 store 知道真实下标，对面板高亮与 next/prev 计算负责）；
 *         - 不需要额外订阅 PlayerBar：PlayerBar 的播放完成/切歌最终都会落到
 *           AppState 的 index / queue 变化，上面一句即可覆盖。
 *
 *    c. 把本 store 的操作接到 AppState（同样在 MainScreen 的接线处注册）：
 *         - `onCurrentIndexChanged(cb)`：cb(newIndex) 里调 `app.playAt(newIndex)`
 *           —— 面板点歌 / store.next() / store.prev() 都经此回调真正发声；
 *         - `onQueueChanged(cb)`：cb(songs) 里调 `app.playList(songs, app.index)`
 *           或仅同步队列（推荐：队列内容变化时调 `app.playList(songs, currentIndex)`
 *           重新挂队列；当前曲被移除/清空时由调用方自行决定暂停行为）。
 *
 *    d. 「播放完成自动下一首」：AppState 的 audio onEnded 已调 app.next()；
 *       如希望循环节奏由本 store 接管，可在接线处把 AppState 的 next 事件
 *       （如 onEnded 后回调）转成 `store.next()`——非必需，默认不改共享文件。
 *
 * 2. 导出一览（签名见下方各导出处注释）：
 *    useQueueStore() / enqueue() / enqueueMany() / playAt() / remove() / move()
 *    clear() / next() / prev() / setRepeat() / currentIndex() / songs() /
 *    onCurrentIndexChanged() / onQueueChanged() / queueSyncPlaying()
 *
 * 3. 队列持久化到 localStorage 键 `taotao.queuePanel`（重启恢复）。
 * ============================================================================
 */

import { useSyncExternalStore } from "react";
import { songKeyOf, type Song } from "../api";

/** localStorage 持久化键。 */
const STORAGE_KEY = "taotao.queuePanel";

/** 循环模式（与 AppState.RepeatMode 同构）。 */
export type QueueRepeatMode = "off" | "all" | "one";

/** 持久化快照形状。 */
type PersistShape = { songs: Song[]; currentIndex: number };

/** 全量 store 状态。 */
type QueueStoreState = {
  songs: Song[];
  currentIndex: number; // -1 表示无当前曲
  repeat: QueueRepeatMode;
};

/** store 内部可变状态（单例，模块级持有）。 */
let state: QueueStoreState = { songs: [], currentIndex: -1, repeat: "off" };

/** React 订阅者集合（useSyncExternalStore 用）。 */
const listeners = new Set<() => void>();

/** currentIndexChanged 事件回调集合：切歌（下标变化）后逐一调用。 */
const indexChangeCallbacks = new Set<(newIndex: number, song: Song | null) => void>();

/** queueChanged 事件回调集合：队列内容变化后逐一调用。 */
const queueChangeCallbacks = new Set<(songs: Song[]) => void>();

/** 从 localStorage 恢复队列（模块加载时执行一次；坏数据静默丢弃）。 */
function loadPersisted(): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as PersistShape;
    if (!Array.isArray(parsed.songs)) return;
    const songs = parsed.songs.filter((s) => !!s && typeof s.title === "string");
    const idx = Number(parsed.currentIndex);
    state = {
      songs,
      currentIndex: Number.isInteger(idx) && idx >= 0 && idx < songs.length ? idx : -1,
      repeat: "off",
    };
  } catch {
    // localStorage 不可用或数据损坏：按空队列处理
  }
}
loadPersisted();

/** 把当前 songs/currentIndex 落盘（localStorage 不可用时静默放弃）。 */
function persist(): void {
  try {
    const snapshot: PersistShape = { songs: state.songs, currentIndex: state.currentIndex };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // 忽略：仅影响重启恢复
  }
}

/** 通知 React 订阅者 + 触发对外事件 + 落盘。 */
function emit(opts: { indexChanged: boolean; queueChanged: boolean }): void {
  persist();
  if (opts.queueChanged) {
    for (const cb of queueChangeCallbacks) cb(state.songs);
  }
  if (opts.indexChanged) {
    const song = state.currentIndex >= 0 && state.currentIndex < state.songs.length
      ? state.songs[state.currentIndex]
      : null;
    for (const cb of indexChangeCallbacks) cb(state.currentIndex, song);
  }
  for (const l of listeners) l();
}

/** 浅拷贝状态（useSyncExternalStore 快照要求引用变化才重渲染；队列数组按内容比较调用方自便）。 */
function snapshot(): QueueStoreState {
  return state;
}

// ---- 对外只读查询 ----

/** 当前队列（快照，勿原地修改）。 */
export function songs(): Song[] {
  return state.songs;
}

/** 当前播放下标；-1 表示无。 */
export function currentIndex(): number {
  return state.currentIndex;
}

/** 当前循环模式。 */
export function repeatMode(): QueueRepeatMode {
  return state.repeat;
}

// ---- 事件注册 ----

/**
 * 注册「当前播放下标变化」回调，返回反注册函数。
 * 接线处应在 cb 里调 AppState 的 playAt(newIndex) 让播放器真正发声。
 */
export function onCurrentIndexChanged(cb: (newIndex: number, song: Song | null) => void): () => void {
  indexChangeCallbacks.add(cb);
  return () => indexChangeCallbacks.delete(cb);
}

/**
 * 注册「队列内容变化」回调，返回反注册函数。
 * 接线处应在 cb 里把新队列同步给 AppState（如 app.playList(songs, currentIndex())）。
 */
export function onQueueChanged(cb: (songs: Song[]) => void): () => void {
  queueChangeCallbacks.add(cb);
  return () => queueChangeCallbacks.delete(cb);
}

/**
 * 播放器侧 → store 的同步入口：播放器真正开始播某首歌时调用（接线用）。
 * key 用 songKeyOf(song) 口径；index 传播放器侧真实下标。只更新下标，不触发
 * currentIndexChanged（避免播放器 → store → 播放器回环）。
 */
export function queueSyncPlaying(_songKey: string, index: number): void {
  if (state.currentIndex === index) return;
  state = { ...state, currentIndex: index };
  persist();
  for (const l of listeners) l();
}

// ---- 队列操作 ----

/**
 * 加入队列尾部：同 key 的旧位置先移除保持唯一（播放中曲除外）。
 * 若队列为空则同时把 currentIndex 指向它并触发 indexChanged（让接线处开播）。
 * 返回新歌所在下标。
 */
export function enqueue(song: Song): number {
  const key = songKeyOf(song);
  const kept: Song[] = [];
  for (const it of state.songs) {
    // 当前播放中的那首不参与去重，避免移除正在播的歌
    if (songKeyOf(it) === key && state.songs.indexOf(it) !== state.currentIndex) continue;
    kept.push(it);
  }
  const list = [...kept, song];
  const wasEmpty = state.songs.length === 0;
  const newIndex = wasEmpty ? 0 : state.currentIndex;
  state = { ...state, songs: list, currentIndex: newIndex };
  emit({ indexChanged: wasEmpty, queueChanged: true });
  return list.length - 1;
}

/** 批量加入队列尾部（去重口径同 enqueue），返回追加后的总长度。 */
export function enqueueMany(list: Song[]): number {
  if (list.length === 0) return state.songs.length;
  const seen = new Set<string>();
  for (const it of state.songs) seen.add(songKeyOf(it));
  const additions: Song[] = [];
  for (const s of list) {
    const key = songKeyOf(s);
    if (seen.has(key)) continue;
    seen.add(key);
    additions.push(s);
  }
  if (additions.length === 0) return state.songs.length;
  const wasEmpty = state.songs.length === 0;
  state = { ...state, songs: [...state.songs, ...additions], currentIndex: wasEmpty ? 0 : state.currentIndex };
  emit({ indexChanged: wasEmpty, queueChanged: true });
  return state.songs.length;
}

/**
 * 切歌：把当前播放位置指向所选下标（越界忽略），触发 currentIndexChanged。
 * 接线处在该回调里调 AppState.playAt(newIndex) 完成真正发声。
 */
export function playAt(index: number): void {
  if (index < 0 || index >= state.songs.length || index === state.currentIndex) return;
  state = { ...state, currentIndex: index };
  emit({ indexChanged: true, queueChanged: false });
}

/**
 * 从队列移除单曲：越界忽略；移除的是当前播放曲时，下标指向下一首（无下一首则
 * 指向前一首，队列空则 -1），同样触发 indexChanged 让播放器切歌/停住。
 */
export function remove(index: number): void {
  if (index < 0 || index >= state.songs.length) return;
  const list = state.songs.slice();
  list.splice(index, 1);
  let newIndex = state.currentIndex;
  if (index === state.currentIndex) {
    if (list.length === 0) newIndex = -1;
    else newIndex = Math.min(index, list.length - 1);
  } else if (index < state.currentIndex) {
    newIndex = state.currentIndex - 1;
  }
  state = { ...state, songs: list, currentIndex: newIndex };
  emit({ indexChanged: index <= state.currentIndex || index === newIndex, queueChanged: true });
}

/** 拖拽重排：把 from 位置的歌移动到 to 位置；当前曲下标跟随算法与 AppState.moveQueueItem 一致。 */
export function move(from: number, to: number): void {
  const list = state.songs;
  if (from < 0 || from >= list.length) return;
  if (to < 0 || to >= list.length) return;
  if (from === to) return;
  const next = list.slice();
  const moved = next.splice(from, 1)[0];
  next.splice(to, 0, moved);
  const cur = state.currentIndex;
  let target = cur;
  if (from === cur) target = to;
  else if (from < cur && to >= cur) target = cur - 1;
  else if (from > cur && to <= cur) target = cur + 1;
  state = { ...state, songs: next, currentIndex: target };
  emit({ indexChanged: target !== cur, queueChanged: true });
}

/** 清空队列：下标归 -1，触发 indexChanged（接线处据此暂停播放）。 */
export function clear(): void {
  if (state.songs.length === 0 && state.currentIndex === -1) return;
  state = { ...state, songs: [], currentIndex: -1 };
  emit({ indexChanged: true, queueChanged: true });
}

/**
 * 下一首：按循环模式推进下标（all 到尾回 0；off 到尾停住；one 语义上由播放器
 * 重播，这里仍推进到下一首供手动点击）。无队列时忽略。
 */
export function next(): void {
  const n = state.songs.length;
  if (n === 0 || state.currentIndex < 0) return;
  if (state.currentIndex < n - 1) playAt(state.currentIndex + 1);
  else if (state.repeat === "all") playAt(0);
}

/** 上一首：all 在 0 时回末尾；其余在 0 时停住。 */
export function prev(): void {
  const n = state.songs.length;
  if (n === 0 || state.currentIndex < 0) return;
  if (state.currentIndex > 0) playAt(state.currentIndex - 1);
  else if (state.repeat === "all") playAt(n - 1);
}

/** 设置循环模式并通知订阅者（不触发对外事件）。 */
export function setRepeat(mode: QueueRepeatMode): void {
  if (state.repeat === mode) return;
  state = { ...state, repeat: mode };
  for (const l of listeners) l();
}

// ---- React hook ----

/**
 * 订阅 store 的 React hook。返回的快照在每次状态变化时都是新引用，
 * 组件按需取字段即可（songs/currentIndex/repeat）。
 */
export function useQueueStore(): QueueStoreState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    snapshot,
    snapshot,
  );
}
