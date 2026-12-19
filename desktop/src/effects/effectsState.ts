/**
 * 音效状态模型：类型与 React 订阅 hook，与引擎（effectsEngine.ts）配套。
 * 安卓端对应结构见 core/shared/.../model/SoundEffects.kt 的 SoundEffectsSettings
 * （桌面端只实现均衡器部分，低音/空间/混响子效果由平台能力差异暂不提供）。
 */

import { useSyncExternalStore } from "react";
import {
  EFFECT_FREQUENCIES_HZ,
  effectiveGains,
  getSettings,
  subscribeSettings,
  unsubscribeSettings,
  updateSettings,
} from "./effectsEngine";
import type { SoundEffectPresetId } from "./effectsEngine";

/** 桌面端音效设置：总开关、EQ 子开关、预设与自定义十段增益（毫贝）。 */
export interface SoundEffectsSettings {
  /** 总开关：关闭时整个链路直通（0 dB）。 */
  enabled: boolean;
  /** 均衡器子开关（总开关打开时才生效）。 */
  equalizerEnabled: boolean;
  /** 当前预设 id。 */
  preset: SoundEffectPresetId;
  /** 自定义模式下的十段增益（毫贝，±600）。 */
  customGains: number[];
}

/**
 * 面板用 hook：订阅引擎设置，返回设置与操作函数。
 * 设置变更会自动写 localStorage 并应用到 Web Audio 链路（见 effectsEngine.updateSettings）。
 */
export function useSoundEffects(): {
  settings: SoundEffectsSettings;
  gains: number[];
  setEnabled: (on: boolean) => void;
  setEqualizerEnabled: (on: boolean) => void;
  selectPreset: (id: SoundEffectPresetId) => void;
  setBandGain: (index: number, gainMb: number) => void;
} {
  const settings = useSyncExternalStore(subscribeSettings, getSettings);
  return {
    settings,
    gains: effectiveGains(settings),
    setEnabled: (on) => updateSettings({ enabled: on }),
    setEqualizerEnabled: (on) => updateSettings({ equalizerEnabled: on }),
    selectPreset: (id) => updateSettings({ preset: id }),
    setBandGain: (index, gainMb) => {
      if (index < 0 || index >= EFFECT_FREQUENCIES_HZ.length) return;
      // 第一次拖动滑条时以当前曲线为起点进入自定义（与安卓 withBandGain 行为一致）。
      const base = settings.preset === "CUSTOM" ? settings.customGains : effectiveGains(settings);
      const next = [...base];
      next[index] = gainMb;
      updateSettings({ preset: "CUSTOM", customGains: next });
    },
  };
}

/** 兼容再导出：只想要类型的调用方不必经过引擎模块。 */
export type { SoundEffectPresetId };

/** 引擎未导出的便捷函数保留在本模块的订阅清理（用于测试/SSR 场景）。 */
export { unsubscribeSettings };
