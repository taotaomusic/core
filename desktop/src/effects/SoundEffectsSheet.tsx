/**
 * 音效面板（桌面端）：总开关、听感预设、十段 EQ 滑条（自定义模式）与当前生效状态。
 *
 * 设置由音效引擎持久化；实际是否经过均衡器由音频路由报告，
 * CDN 不支持音效时保留设置并回退普通播放。
 */

import { useSyncExternalStore } from "react";
import {
  isEffectsPlaybackActive,
  subscribeEffectsPlayback,
  EFFECT_FREQUENCIES_HZ,
  GAIN_MAX_MB,
  GAIN_MIN_MB,
} from "./effectsEngine";
import { SOUND_EFFECT_PRESETS, type SoundEffectPresetId } from "./effectsEngine";
import { useSoundEffects } from "./effectsState";
import { IconClose } from "../main/icons";
import "./effects.css";

/** 音效面板 props：只带关闭回调，状态全部来自引擎订阅。 */
export function SoundEffectsSheet({ onClose }: { onClose: () => void }) {
  const { settings, gains, setEnabled, setEqualizerEnabled, selectPreset, setBandGain } = useSoundEffects();
  const active = useSyncExternalStore(subscribeEffectsPlayback, isEffectsPlaybackActive);

  const activeCount =
    settings.enabled && settings.equalizerEnabled && gains.some((g) => g !== 0) ? 1 : 0;

  return (
    <div className="fx-overlay" onClick={onClose}>
      <div className="fx-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="播放音效">
        <div className="fx-header">
          <span className="fx-title">播放音效</span>
          <button className="fx-close" title="关闭" onClick={onClose}>
            <IconClose size={18} />
          </button>
        </div>

        {/* 总开关 */}
        <div className="fx-row">
          <span className="fx-row-label">
            播放音效
            <span className="fx-row-sub">全部音效总开关</span>
          </span>
          <button
            className={`fx-switch${settings.enabled ? " on" : ""}`}
            role="switch"
            aria-checked={settings.enabled}
            aria-label="全部音效总开关"
            onClick={() => setEnabled(!settings.enabled)}
          />
        </div>

        {/* 听感预设 */}
        <div className="fx-section-title">听感预设</div>
        <div className="fx-hint">预设只改均衡曲线。总开关和均衡器开关分别控制实际播放效果。</div>
        <div className="fx-chips">
          {SOUND_EFFECT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              className={`fx-chip${settings.preset === preset.id ? " on" : ""}`}
              onClick={() => selectPreset(preset.id as SoundEffectPresetId)}
              title={preset.description}
            >
              {preset.label}
              <span className="fx-chip-desc">{preset.description}</span>
            </button>
          ))}
        </div>

        {/* EQ 子开关 */}
        <div className="fx-row" style={{ marginTop: 8 }}>
          <span className="fx-row-label">
            均衡器
            <span className="fx-row-sub">十段 EQ，总开关打开时生效</span>
          </span>
          <button
            className={`fx-switch${settings.equalizerEnabled ? " on" : ""}`}
            role="switch"
            aria-checked={settings.equalizerEnabled}
            aria-label="均衡器开关"
            onClick={() => setEqualizerEnabled(!settings.equalizerEnabled)}
          />
        </div>

        {/* 十段 EQ 滑条（自定义模式）：拖动任意一段即进入自定义 */}
        <div className="fx-section-title">均衡曲线（自定义）</div>
        <div className="fx-eq">
          {EFFECT_FREQUENCIES_HZ.map((hz, i) => (
            <div className="fx-eq-band" key={hz}>
              <span className="fx-eq-db">{(gains[i] / 100).toFixed(1)}</span>
              <div className="fx-eq-slider-wrap">
                <div className="fx-eq-slider" data-band={hz}>
                  <VerticalSlider
                    value={gains[i]}
                    min={GAIN_MIN_MB}
                    max={GAIN_MAX_MB}
                    onChange={(v) => setBandGain(i, v)}
                    ariaLabel={`${hz} Hz 增益`}
                  />
                </div>
              </div>
              <span className="fx-eq-hz">{hz >= 1000 ? `${hz / 1000}k` : hz}</span>
            </div>
          ))}
        </div>

        {/* 当前生效状态 */}
        <div className={`fx-status${!active ? " off" : ""}`}>
          {activeCount > 0 && active
            ? "音效已生效：均衡器处理中"
            : !settings.enabled
              ? "音效已关闭"
              : !settings.equalizerEnabled
                ? "均衡器已单独关闭"
                : activeCount === 0
                  ? "均衡曲线全为零，普通播放"
                  : "音效设置已保存；音源支持时自动启用，否则使用普通播放"}
        </div>
      </div>
    </div>
  );
}

/**
 * 竖向增益滑条：依赖清单不含 Radix slider 之外的东西，这里直接用原生 input
 * range 旋转成竖向，保证与安卓滑条手感一致且无需额外依赖。
 */
function VerticalSlider({
  value,
  min,
  max,
  onChange,
  ariaLabel,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  ariaLabel: string;
}) {
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={10}
      value={value}
      aria-label={ariaLabel}
      onChange={(e) => onChange(Number(e.currentTarget.value))}
      style={{
        writingMode: "vertical-lr",
        direction: "rtl",
        width: 20,
        height: 132,
        accentColor: "#e0685c",
        cursor: "pointer",
      }}
    />
  );
}
