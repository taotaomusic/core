import { useMemo, useSyncExternalStore } from "react";

/**
 * =====================================================================
 * 桌面端设置中心 —— 状态存储与主题应用（desktop/src/settings/settingsStore.ts）
 * =====================================================================
 *
 * 【接线说明 —— 给主 agent】
 *
 * 1. 主题应用（必须在 App 首屏渲染前调用，避免浅色闪一下再变暗）：
 *
 *      import { initSettingsTheme } from "./settings/settingsStore";
 *      // App.tsx 的 App() 顶部（或 main.tsx 渲染前）：
 *      initSettingsTheme();   // 读 localStorage 并把 data-theme 写到 document.documentElement
 *
 *    主题机制：在 <html> 根上写 `data-theme="light" | "dark"`，dark 变量集
 *    定义在本目录 settings.css 的 `:root[data-theme="dark"]` 里（覆盖 App.css
 *    的 :root 浅色变量）。桌面端现有样式体系只有 :root 浅色一套变量
 *    （App.css 第 2–16 行：--coral/--bg/--surface/--text/--muted/--border 等），
 *    本模块不动 App.css，用根属性选择器实现 light/dark 切换。
 *
 * 2. MainScreen 加设置入口（示例，由主 agent 接线）：
 *
 *      import { SettingsPage } from "../settings/SettingsPage";
 *      // Page 类型加 "settings"；侧边栏 NavIcon 加一个齿轮（stroke: currentColor，
 *      // 与现有 16px 线性图标风格一致）；switchPage("settings")；内容区渲染：
 *      {page === "settings" && <SettingsPage />}
 *
 *    注意 MainScreen 页面是常驻挂载 + CSS 隐藏切换，设置页按同样模式加即可；
 *    若想轻量接入，也可以做成 <SettingsPage /> 直接整页替换内容区的条件渲染。
 *
 * 3. 本模块只新建文件，不改动任何共享文件；不新增 npm 依赖。
 *
 * ---------------------------------------------------------------------
 * 【与安卓端的对照结论（2026-12 调研）】
 *
 * - 安卓端音质偏好：androidApp/.../data/QualityStore.kt（playback/download 两档，
 *   值即后端 quality 参数：4 标准 / 8 HQ / 10 SQ / 11 Hi-Res / 14 臻品母带，
 *   与 shared/.../model/AudioQuality.kt 的枚举 value 一一对应）。
 * - 安卓端外观偏好：androidApp/.../data/AppearanceStore.kt（FOLLOW_SYSTEM/LIGHT/DARK）。
 * - **安卓端这两项偏好都是纯本地存储（Room preferenceDao / 旧 SharedPreferences），
 *   后端（server/src 全量 grep preference/pref/sync）没有任何偏好同步接口**。
 *   因此桌面端设置目前只做 localStorage 持久化；后端将来若提供偏好接口，
 *   在本文件的 syncToRemote 占位处接入即可（走 api.ts 的 authedRequest）。
 * - 「播放时移动网络提醒」：安卓端没有对应设置，此项为桌面端自有设置，同样本地存储。
 * ---------------------------------------------------------------------
 */

/** 当前应用版本号。与 tauri.conf.json / package.json 的 version 保持一致，发版时三处同步改。 */
export const APP_VERSION = "0.1.0";

/** 外观模式：跟随系统 / 浅色 / 深色（语义与安卓 AppearanceMode 对齐）。 */
export type AppearanceMode = "follow" | "light" | "dark";

/** 全部设置项。 */
export interface SettingsState {
  /** 默认播放音质：后端 quality 参数取值（4/8/10/11/14）。 */
  playbackQuality: number;
  /** 播放时移动网络提醒（桌面端自有设置；实际拦截点由播放模块接线，这里只存偏好）。 */
  meteredWarn: boolean;
  /** 外观模式。 */
  appearance: AppearanceMode;
  /** 下载目录占位设置项：只做存取，实际目录选择由下载模块负责。 */
  downloadDir: string;
}

/** 默认值：音质 HQ（与安卓 AudioQuality.Default 对齐），外观跟随系统。 */
export const DEFAULT_SETTINGS: SettingsState = {
  playbackQuality: 8,
  meteredWarn: false,
  appearance: "follow",
  downloadDir: "",
};

const STORAGE_KEY = "taotao.settings";

/** 设置项音质档位清单（与安卓 AudioQuality 枚举一致）。 */
export const QUALITY_CHOICES: { value: number; label: string }[] = [
  { value: 4, label: "标准" },
  { value: 8, label: "HQ 高音质" },
  { value: 10, label: "SQ 无损" },
  { value: 11, label: "Hi-Res" },
  { value: 14, label: "臻品母带" },
];

/** 解析 localStorage 里的历史数据：逐字段校验，缺/脏字段回退默认值。 */
function parseStored(raw: string | null): SettingsState {
  const merged: SettingsState = { ...DEFAULT_SETTINGS };
  if (!raw) return merged;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (QUALITY_CHOICES.some((q) => q.value === obj.playbackQuality)) {
      merged.playbackQuality = obj.playbackQuality as number;
    }
    if (typeof obj.meteredWarn === "boolean") merged.meteredWarn = obj.meteredWarn;
    if (obj.appearance === "follow" || obj.appearance === "light" || obj.appearance === "dark") {
      merged.appearance = obj.appearance;
    }
    if (typeof obj.downloadDir === "string") merged.downloadDir = obj.downloadDir;
  } catch {
    // 解析失败按全新默认值处理，不抛错（设置页必须始终可用）
  }
  return merged;
}

// ---- 模块级单一 store：所有 SettingsPage 实例共享同一份状态 ----

let state: SettingsState = parseStored(
  typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null,
);
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function persist(next: SettingsState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // localStorage 不可用（隐私模式等）时静默降级为会话内生效
  }
}

/**
 * 更新设置项：合并写入内存 + localStorage，并通知订阅者。
 * 外观变化会顺带应用主题（浅色/深色/跟随系统）。
 */
export function updateSettings(patch: Partial<SettingsState>): SettingsState {
  state = { ...state, ...patch };
  persist(state);
  if (patch.appearance !== undefined) applyAppearance(patch.appearance);
  emit();
  return state;
}

/** 非响应式读取当前设置（供非 React 代码使用）。 */
export function getSettings(): SettingsState {
  return state;
}

// ---- 主题应用 ----

const root = typeof document !== "undefined" ? document.documentElement : null;

/** 深色系统主题查询（跟随系统模式实时响应）。 */
function systemDarkQuery(): MediaQueryList | null {
  return typeof matchMedia !== "undefined" ? matchMedia("(prefers-color-scheme: dark)") : null;
}

/** 把外观模式解析成最终主题；follow 跟随系统 prefers-color-scheme。 */
function resolveTheme(mode: AppearanceMode): "light" | "dark" {
  if (mode === "follow") return systemDarkQuery()?.matches ? "dark" : "light";
  return mode;
}

/**
 * 把主题应用到 document root：写 `data-theme="light|dark"`。
 * settings.css 的 `:root[data-theme="dark"]` 变量集负责真正换色。
 */
export function applyAppearance(mode: AppearanceMode): void {
  if (!root) return;
  root.dataset.theme = resolveTheme(mode);
}

let systemThemeListener: (() => void) | null = null;

/**
 * 应用当前设置里的外观模式，并在跟随系统模式下挂好系统主题监听。
 * 应在 App 首屏渲染**之前**调用一次（防深色闪烁），此函数是幂等的。
 */
export function initSettingsTheme(): void {
  if (!root) return;
  applyAppearance(state.appearance);
  const mq = systemDarkQuery();
  if (!mq) return;
  if (!systemThemeListener) {
    systemThemeListener = () => {
      if (state.appearance === "follow") applyAppearance("follow");
    };
    mq.addEventListener("change", systemThemeListener);
  }
}

// ---- React hook ----

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function snapshot(): SettingsState {
  return state;
}

/**
 * 设置中心的状态 hook：返回 [当前设置, 更新函数]。
 * useSyncExternalStore 保证多个组件实例共享同一份模块级状态。
 */
export function useSettingsStore(): [SettingsState, (patch: Partial<SettingsState>) => void] {
  const settings = useSyncExternalStore(subscribe, snapshot, snapshot);
  return useMemo(() => [settings, updateSettings] as const, [settings]);
}
