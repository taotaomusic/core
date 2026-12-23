/**
 * 音效引擎（桌面端）：Web Audio API 十段 EQ + 预设，预设名与增益值原样对齐安卓端
 * （core/shared/src/commonMain/kotlin/com/taotao/music/model/SoundEffects.kt）。
 *
 * 只接入专供音效使用、已配置跨源读取的音频元素；原生直放元素不得交给本引擎。
 * MediaElementAudioSourceNode 创建后会永久接管该元素的输出，滤波器归零或
 * disconnect 都不能恢复原生输出。音频路由负责在跨源读取失败时切回独立的直放元素。
 * 播放时显式调用 resumeEffects 唤醒上下文，再通过 setEffectsPlaybackActive
 * 标记实际路由；链路已创建与音效正在播放是两个独立状态。
 *
 * 单位说明：安卓端增益单位是毫贝（100 mB = 1 dB），BiquadFilterNode 用 dB，
 * 引擎在应用时统一除以 100。
 */

import type { SoundEffectsSettings } from "./effectsState";

/** 十段倍频程控制点（Hz），与安卓 SoundEffectFrequenciesHz 一致。 */
export const EFFECT_FREQUENCIES_HZ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

/** 增益范围（毫贝）：±600 mB = ±6 dB，与安卓一致。 */
export const GAIN_MIN_MB = -600;
export const GAIN_MAX_MB = 600;

/** 播放器徽标是否生效的判定阈值：总开关打开且至少一个频段非零（对齐安卓 hasActiveEffects）。 */
export function hasActiveEffects(settings: SoundEffectsSettings): boolean {
  return settings.enabled && settings.equalizerEnabled && effectiveGains(settings).some((g) => g !== 0);
}

// ── 对数频率插值：与安卓 SoundEffects.kt 的 interpolateGain 同款 ──

function interpolateGain(frequencyHz: number, frequencies: readonly number[], gains: readonly number[]): number {
  if (frequencyHz <= frequencies[0]) return gains[0];
  if (frequencyHz >= frequencies[frequencies.length - 1]) return gains[gains.length - 1];
  const upper = frequencies.findIndex((f) => f >= frequencyHz);
  const lower = upper - 1;
  const fraction =
    Math.log(frequencyHz / frequencies[lower]) / Math.log(frequencies[upper] / frequencies[lower]);
  return Math.round(gains[lower] + (gains[upper] - gains[lower]) * fraction);
}

/** 旧五段曲线按对数频率迁移（安卓 migrateLegacySoundEffectGains 同款），毫贝单位。 */
function migrateLegacyGains(gains: number[]): number[] {
  const legacyFrequencies = [60, 230, 910, 3600, 14000];
  const clamped = gains.map((g) => Math.min(600, Math.max(-600, g)));
  return EFFECT_FREQUENCIES_HZ.map((f) => interpolateGain(f, legacyFrequencies, clamped));
}

/**
 * 听感预设：名称、描述与增益曲线（毫贝）原样取自安卓端 SoundEffectPreset 枚举。
 * ORIGINAL/CUSTOM 是全零曲线；其余由旧五段预设迁移而来，数值与安卓完全一致。
 */
export type SoundEffectPresetId = "ORIGINAL" | "POP" | "VOCAL" | "BASS" | "ROCK" | "CLASSICAL" | "CUSTOM";

export interface SoundEffectPresetDef {
  id: SoundEffectPresetId;
  label: string;
  description: string;
  /** 十段增益（毫贝）。 */
  gains: number[];
}

export const SOUND_EFFECT_PRESETS: SoundEffectPresetDef[] = [
  { id: "ORIGINAL", label: "原声", description: "保留原本的平衡", gains: Array(10).fill(0) },
  { id: "POP", label: "流行", description: "人声与节奏更鲜明", gains: migrateLegacyGains([100, 200, 100, 200, 100]) },
  { id: "VOCAL", label: "清澈人声", description: "让歌声靠近一点", gains: migrateLegacyGains([-200, -100, 300, 200, -100]) },
  { id: "BASS", label: "低音律动", description: "鼓点饱满有弹性", gains: migrateLegacyGains([400, 200, 0, -100, -100]) },
  { id: "ROCK", label: "摇滚", description: "吉他与鼓点更有力", gains: migrateLegacyGains([300, 100, -200, 200, 300]) },
  { id: "CLASSICAL", label: "古典", description: "舒展器乐的层次", gains: migrateLegacyGains([100, 0, -100, 100, 200]) },
  { id: "CUSTOM", label: "自定义", description: "调成自己的听感", gains: Array(10).fill(0) },
];

// ── localStorage 持久化 ──

const STORAGE_KEY = "taotao.desktop.soundEffects.v1";

/** 从 localStorage 读取设置；缺失或损坏时返回默认（关闭、原声）。 */
export function loadSettings(): SoundEffectsSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { enabled: false, equalizerEnabled: true, preset: "ORIGINAL", customGains: Array(10).fill(0) };
    const json = JSON.parse(raw) as Record<string, unknown>;
    const gains = Array.isArray(json.customGains)
      ? EFFECT_FREQUENCIES_HZ.map((_, i) => {
          const v = Number((json.customGains as unknown[])[i]);
          return Number.isFinite(v) ? Math.min(GAIN_MAX_MB, Math.max(GAIN_MIN_MB, Math.round(v))) : 0;
        })
      : Array(10).fill(0);
    const preset = SOUND_EFFECT_PRESETS.some((p) => p.id === json.preset) ? (json.preset as SoundEffectPresetId) : "ORIGINAL";
    return {
      enabled: json.enabled === true,
      equalizerEnabled: json.equalizerEnabled !== false,
      preset,
      customGains: gains,
    };
  } catch {
    return { enabled: false, equalizerEnabled: true, preset: "ORIGINAL", customGains: Array(10).fill(0) };
  }
}

/** 写回 localStorage（应用在每次设置变更时调用）。 */
export function saveSettings(settings: SoundEffectsSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // localStorage 不可用（隐私模式等）时静默失败，功能仍然本会话可用。
  }
}

// ── Web Audio 引擎 ──

interface EffectChain {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  filters: BiquadFilterNode[];
  /** 初始化失败后可能只保留直通连接，此时不能报告均衡器可用。 */
  ready: boolean;
}

/** 当前选择的 EQ 链，多个面板共享其设置与状态。 */
let chain: EffectChain | null = null;
// 同一媒体元素只能创建一次 source；保留已有链，兼容重复挂载和元素复用。
const elementChains = new WeakMap<HTMLAudioElement, EffectChain>();
let currentSettings: SoundEffectsSettings = loadSettings();
const listeners = new Set<() => void>();
let effectsPlaybackActive = false;
const playbackListeners = new Set<() => void>();

/** 通知所有订阅者（面板用 useSyncExternalStore 消费）。 */
function notify(): void {
  for (const fn of listeners) fn();
}

/** 订阅设置变化，返回取消订阅函数（React useSyncExternalStore 直接可用）。 */
export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 当前生效的设置快照。 */
export function getSettings(): SoundEffectsSettings {
  return currentSettings;
}

/** 更新设置：应用进 Web Audio 链路、持久化、并通知订阅者。 */
export function updateSettings(patch: Partial<SoundEffectsSettings>): void {
  currentSettings = normalize({ ...currentSettings, ...patch });
  saveSettings(currentSettings);
  applyToChain(currentSettings);
  notify();
}

/** 规范化：预设合法、自定义增益夹在 ±600 mB。 */
function normalize(settings: SoundEffectsSettings): SoundEffectsSettings {
  const preset = SOUND_EFFECT_PRESETS.some((p) => p.id === settings.preset) ? settings.preset : "ORIGINAL";
  const customGains = EFFECT_FREQUENCIES_HZ.map((_, i) => {
    const v = Number(settings.customGains[i]);
    return Number.isFinite(v) ? Math.min(GAIN_MAX_MB, Math.max(GAIN_MIN_MB, Math.round(v))) : 0;
  });
  return { ...settings, preset, customGains };
}

/** 当前实际应用的十段增益（毫贝）：自定义用 customGains，其余用预设曲线。 */
export function effectiveGains(settings: SoundEffectsSettings): number[] {
  if (settings.preset === "CUSTOM") return [...settings.customGains];
  return [...(SOUND_EFFECT_PRESETS.find((p) => p.id === settings.preset)?.gains ?? Array(10).fill(0))];
}

/**
 * 接入音效专用元素，返回均衡器链是否可用；重复传入同一元素会复用已有链。
 * 此操作不保证 AudioContext 已运行，播放入口还必须调用 resumeEffects。
 * 已创建 source 的元素不能恢复原生输出，调用方必须保留独立的直放元素作为回退。
 */
export function attachEffects(audioElement: HTMLAudioElement): boolean {
  const existing = elementChains.get(audioElement);
  if (existing) {
    chain = existing;
    return existing.ready && existing.ctx.state !== "closed";
  }
  let ctx: AudioContext | null = null;
  let source: MediaElementAudioSourceNode | null = null;
  const filters: BiquadFilterNode[] = [];
  try {
    const context = new AudioContext();
    ctx = context;
    EFFECT_FREQUENCIES_HZ.forEach((freq, index) => {
      const filter = context.createBiquadFilter();
      filters.push(filter);
      // 低 2 段（31/62 Hz）用 lowshelf，最高段（16 kHz）用 highshelf，
      // 中间用 peaking（Q=1.1 接近倍频程带宽），保证曲线平滑。
      if (index < 2) {
        filter.type = "lowshelf";
        filter.frequency.value = freq;
      } else if (index === EFFECT_FREQUENCIES_HZ.length - 1) {
        filter.type = "highshelf";
        filter.frequency.value = freq;
      } else {
        filter.type = "peaking";
        filter.frequency.value = freq;
        filter.Q.value = 1.1;
      }
    });
    // 先完成滤波器连接，最后才创建不可撤销的媒体 source，缩小失败影响范围。
    for (let i = 0; i < filters.length; i++) {
      filters[i].connect(filters[i + 1] ?? context.destination);
    }
    source = context.createMediaElementSource(audioElement);
    source.connect(filters[0]);
    chain = { ctx: context, source, filters, ready: true };
    elementChains.set(audioElement, chain);
    applyToChain(currentSettings);
    return true;
  } catch (err) {
    // source 已接管输出时不能直接丢弃上下文，尽量保留 destination 直通连接。
    for (const filter of filters) {
      try {
        filter.disconnect();
      } catch {
        // 继续清理其他节点。
      }
    }
    chain = null;
    if (ctx && source) {
      try {
        source.disconnect();
      } catch {
        // 即便旧连接清理失败，仍尝试保留输出通路。
      }
      try {
        source.connect(ctx.destination);
      } catch {
        // 调用方会根据 false 切回独立的原生直放元素。
      }
      chain = { ctx, source, filters: [], ready: false };
      elementChains.set(audioElement, chain);
    } else if (ctx) {
      // 尚未接管媒体元素，可以关闭未使用的上下文；关闭失败也不能遗留拒绝。
      try {
        void ctx.close().catch(() => {});
      } catch {
        // 部分实现可能同步抛错。
      }
    }
    console.warn("[effects] 音效链路建立失败，请切换原生直放", err);
    return false;
  }
}

/** 显式唤醒当前音效上下文；拒绝、关闭或一秒内未完成时返回 false。 */
export async function resumeEffects(): Promise<boolean> {
  const target = chain;
  if (!target?.ready || target.ctx.state === "closed") return false;
  if (target.ctx.state === "running") return true;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (running: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(running);
    };
    const timer = setTimeout(() => finish(false), 1000);
    try {
      void target.ctx.resume().then(
        () => finish(chain === target && target.ctx.state === "running"),
        () => finish(false),
      );
    } catch {
      finish(false);
    }
  });
}

/** 把当前设置写进滤波器节点：总开关关闭时所有增益归 0 dB（直通）。 */
function applyToChain(settings: SoundEffectsSettings): void {
  if (!chain || !chain.ready || chain.ctx.state === "closed") return;
  const gains = effectiveGains(settings);
  const applyGain = settings.enabled && settings.equalizerEnabled;
  chain.filters.forEach((filter, i) => {
    const db = applyGain ? gains[i] / 100 : 0;
    filter.gain.setTargetAtTime(db, chain!.ctx.currentTime, 0.02);
  });
}

/** 是否已有链路接管媒体元素；实际输出是否使用音效另见 isEffectsPlaybackActive。 */
export function isEngineAttached(): boolean {
  return chain !== null;
}

/** 由音频路由报告实际是否选择音效输出，不能仅凭设置开关推断。 */
export function setEffectsPlaybackActive(active: boolean): void {
  if (effectsPlaybackActive === active) return;
  effectsPlaybackActive = active;
  for (const listener of playbackListeners) listener();
}

/** 实际输出是否正在经过音效路由。 */
export function isEffectsPlaybackActive(): boolean {
  return effectsPlaybackActive;
}

/** 独立订阅实际路由变化，避免设置订阅者因状态通知再次切换路由。 */
export function subscribeEffectsPlayback(listener: () => void): () => void {
  playbackListeners.add(listener);
  return () => playbackListeners.delete(listener);
}

/** 取消订阅辅助：React 的 cleanup 里调用。 */
export function unsubscribeSettings(listener: () => void): void {
  listeners.delete(listener);
}
