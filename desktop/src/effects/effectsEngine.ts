/**
 * 音效引擎（桌面端）：Web Audio API 十段 EQ + 预设，预设名与增益值原样对齐安卓端
 * （core/shared/src/commonMain/kotlin/com/taotao/music/model/SoundEffects.kt）。
 *
 * ───────────────────────── 接线说明 ─────────────────────────
 * 【attach(audioElement)】音频元素在 core/desktop/src/state/AppState.tsx:1117（audioRef 绑定的
 * <audio>）。主 agent 在该 audio 元素首次可用后调用一次（例如在 PlayerBar/PlayerDetail 挂载后的
 * useEffect 里：`attachEffects(audioRef.current)`）。注意：MediaElementAudioSourceNode 创建后该
 * 元素的输出只能经引擎链路，attach 一次后不可重复（引擎内部已幂等）。
 * 【面板渲染】在需要入口的地方渲染 <SoundEffectsSheet>（core/desktop/src/effects/SoundEffectsSheet.tsx），
 * 引擎状态通过 subscribe() 驱动，无需额外 props。
 * ─────────────────────────────────────────────────────────────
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
}

/** 全局单例：多个面板共享同一条 EQ 链。 */
let chain: EffectChain | null = null;
let currentSettings: SoundEffectsSettings = loadSettings();
const listeners = new Set<() => void>();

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
 * 接线入口：把 <audio> 元素接进 EQ 链。主 agent 在 audio 元素创建后调用一次。
 * 幂等：同一元素重复调用不会重建链路；不同元素会先释放旧链。
 * AudioContext 创建即激活（Tauri webview 无自动播放策略限制；即便浏览器限制，
 * 也会在用户播放动作后自动 resume）。
 */
export function attachEffects(audioElement: HTMLAudioElement): void {
  if (chain && chain.source.mediaElement === audioElement) return;
  if (chain) {
    try {
      chain.source.disconnect();
      chain.filters.forEach((f) => f.disconnect());
      void chain.ctx.close();
    } catch {
      // 旧链路释放失败不影响新链路建立。
    }
    chain = null;
  }
  try {
    const ctx = new AudioContext();
    const source = ctx.createMediaElementSource(audioElement);
    const filters = EFFECT_FREQUENCIES_HZ.map((freq, index) => {
      const filter = ctx.createBiquadFilter();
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
      return filter;
    });
    // source → 10 个滤波器串联 → destination；0 dB 时等于直通。
    let node: AudioNode = source;
    for (const filter of filters) {
      node.connect(filter);
      node = filter;
    }
    node.connect(ctx.destination);
    chain = { ctx, source, filters };
    applyToChain(currentSettings);
  } catch (err) {
    // 个别环境不支持 MediaElementAudioSourceNode：音效不可用但播放不受影响。
    console.warn("[effects] 音效链路建立失败，播放继续但音效不生效", err);
    chain = null;
  }
}

/** 把当前设置写进滤波器节点：总开关关闭时所有增益归 0 dB（直通）。 */
function applyToChain(settings: SoundEffectsSettings): void {
  if (!chain) return;
  const gains = effectiveGains(settings);
  const applyGain = settings.enabled && settings.equalizerEnabled;
  chain.filters.forEach((filter, i) => {
    const db = applyGain ? gains[i] / 100 : 0;
    filter.gain.setTargetAtTime(db, chain!.ctx.currentTime, 0.02);
  });
  if (chain.ctx.state === "suspended") void chain.ctx.resume();
}

/** 引擎是否成功接入了音频元素（面板用来提示不可用状态）。 */
export function isEngineAttached(): boolean {
  return chain !== null;
}

/** 取消订阅辅助：React 的 cleanup 里调用。 */
export function unsubscribeSettings(listener: () => void): void {
  listeners.delete(listener);
}
