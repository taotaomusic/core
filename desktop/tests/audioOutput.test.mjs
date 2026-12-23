import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// 直接在内存中执行路由源码，不生成构建文件，也不依赖浏览器或音频设备。
const engineUrl = `data:text/javascript,${encodeURIComponent(`
  export const attachEffects = (...args) => globalThis.audioOutputTestEngine.attachEffects(...args);
  export const getSettings = () => globalThis.audioOutputTestEngine.settings;
  export const hasActiveEffects = (settings) => settings.active;
  export const resumeEffects = () => globalThis.audioOutputTestEngine.resumeEffects();
  export const setEffectsPlaybackActive = (active) => { globalThis.audioOutputTestEngine.active = active; };
  export const subscribeSettings = (listener) => {
    const listeners = globalThis.audioOutputTestEngine.listeners;
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
`)}`;
const source = await readFile(new URL("../src/main/audioOutput.ts", import.meta.url), "utf8");
const executable = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
  .replace('"../effects/effectsEngine"', JSON.stringify(engineUrl));
const { AudioOutput } = await import(`data:text/javascript,${encodeURIComponent(executable)}`);
globalThis.window = { setTimeout, clearTimeout };

class FakeAudio extends EventTarget {
  src = "";
  crossOrigin = null;
  currentTime = 0;
  duration = 240;
  volume = 1;
  muted = false;
  playbackRate = 1;
  paused = true;
  loadMode = "success";
  playMode = "success";
  loadCalls = [];
  playCalls = 0;
  deferredLoads = [];
  listeners = new Map();
  loadGeneration = 0;

  addEventListener(type, listener, options) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
    super.addEventListener(type, listener, options);
  }

  removeEventListener(type, listener, options) {
    this.listeners.get(type)?.delete(listener);
    super.removeEventListener(type, listener, options);
  }

  load() {
    const generation = ++this.loadGeneration;
    this.currentTime = 0;
    this.paused = true;
    this.loadCalls.push({ src: this.src, crossOrigin: this.crossOrigin });
    if (!this.src) return;
    const mode = this.loadMode;
    const complete = () => {
      if (generation !== this.loadGeneration) return;
      this.dispatchEvent(new Event(mode === "error" ? "error" : "loadedmetadata"));
    };
    if (mode === "defer") this.deferredLoads.push(complete);
    else queueMicrotask(complete);
  }

  play() {
    this.playCalls += 1;
    if (this.playMode === "error") return Promise.reject(new Error("播放失败"));
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }

  removeAttribute(name) {
    if (name === "src") this.src = "";
  }

  listenerCount() {
    return [...this.listeners.values()].reduce((total, entries) => total + entries.size, 0);
  }
}

function fixture(t, active = false) {
  const engine = {
    settings: { active },
    active: false,
    attached: [],
    resumeCalls: 0,
    resumeResult: true,
    resumeQueue: [],
    attachResult: true,
    listeners: new Set(),
    attachEffects(element) {
      assert.equal(element.crossOrigin, "anonymous");
      this.attached.push(element);
      return this.attachResult;
    },
    async resumeEffects() {
      this.resumeCalls += 1;
      if (this.resumeQueue.length > 0) return await this.resumeQueue.shift();
      return this.resumeResult;
    },
    setActive(value) {
      this.settings = { active: value };
      for (const listener of this.listeners) listener();
    },
  };
  globalThis.audioOutputTestEngine = engine;
  const direct = new FakeAudio();
  const effects = new FakeAudio();
  const changes = [];
  let fallbacks = 0;
  const output = new AudioOutput(direct, effects, (element) => changes.push(element), () => fallbacks++);
  t.after(() => output.dispose());
  return { engine, direct, effects, output, changes, get fallbacks() { return fallbacks; } };
}

async function settled() {
  // 设置订阅会启动内部异步切换，等待同一轮事件队列与微任务完成。
  await new Promise((resolve) => setImmediate(resolve));
}

test("关闭音效时跨域 CDN 直接播放，绝不接管原生元素", async (t) => {
  const { output, direct, effects, engine } = fixture(t);
  assert.equal(await output.load("https://cdn.example/no-cors.mp3"), direct);
  assert.equal(direct.paused, false);
  assert.equal(direct.crossOrigin, null);
  assert.equal(effects.loadCalls.length, 0);
  assert.deepEqual(engine.attached, []);
  assert.equal(engine.resumeCalls, 0);
  assert.equal(engine.active, false);
});

test("有效 EQ 通过匿名 CORS 播放，并显式唤醒上下文", async (t) => {
  const { output, direct, effects, engine } = fixture(t, true);
  assert.equal(await output.load("https://cdn.example/cors.mp3", 18), effects);
  assert.equal(effects.loadCalls[0].crossOrigin, "anonymous");
  assert.equal(effects.currentTime, 18);
  assert.equal(direct.loadCalls.length, 0);
  assert.deepEqual(engine.attached, [effects]);
  assert.equal(engine.resumeCalls, 1);
  assert.equal(engine.active, true);
});

test("CDN 拒绝 CORS 时回退原生，同一曲不循环重试音效", async (t) => {
  const f = fixture(t, true);
  f.effects.loadMode = "error";
  assert.equal(await f.output.load("https://cdn.example/no-cors.mp3", 43), f.direct);
  assert.equal(f.direct.currentTime, 43);
  assert.equal(f.direct.paused, false);
  assert.equal(f.fallbacks, 1);
  assert.equal(f.engine.active, false);
  f.engine.setActive(true);
  await settled();
  assert.equal(f.effects.loadCalls.length, 1);
  await f.output.load("https://cdn.example/next.mp3");
  assert.equal(f.effects.loadCalls.length, 2);
  assert.equal(f.output.current, f.direct);
});

test("音效上下文唤醒失败时保持进度并回到原生", async (t) => {
  const f = fixture(t, true);
  f.engine.resumeResult = false;
  assert.equal(await f.output.load("https://cdn.example/song.mp3", 23), f.direct);
  assert.equal(f.direct.currentTime, 23);
  assert.equal(f.effects.loadCalls.length, 0);
  assert.equal(f.fallbacks, 1);
  assert.equal(f.engine.active, false);
});

test("音效初始化失败时仍能原生播放", async (t) => {
  const f = fixture(t, true);
  f.engine.attachResult = false;
  assert.equal(await f.output.load("https://cdn.example/song.mp3"), f.direct);
  assert.equal(f.engine.resumeCalls, 0);
  assert.equal(f.fallbacks, 1);
});

test("音效媒体无响应时有界等待，然后回退原生", async (t) => {
  const f = fixture(t, true);
  const originalTimer = window.setTimeout;
  window.setTimeout = (handler, delay) => originalTimer(handler, delay === 3000 ? 1 : delay);
  t.after(() => { window.setTimeout = originalTimer; });
  f.effects.loadMode = "defer";
  assert.equal(await f.output.load("https://cdn.example/slow-cors.mp3"), f.direct);
  assert.equal(f.direct.paused, false);
  assert.equal(f.fallbacks, 1);
});

test("音效媒体可以加载但播放失败时也回退原生", async (t) => {
  const f = fixture(t, true);
  f.effects.playMode = "error";
  assert.equal(await f.output.load("https://cdn.example/song.mp3"), f.direct);
  assert.equal(f.direct.paused, false);
  assert.equal(f.fallbacks, 1);
});

test("开关音效保留进度、音量、速率，并先切换活动元素再暂停旧元素", async (t) => {
  const { output, direct, effects, engine, changes } = fixture(t);
  await output.load("https://cdn.example/song.mp3");
  direct.currentTime = 72;
  direct.volume = 0.34;
  direct.playbackRate = 1.25;
  const pausedOldElement = () => assert.equal(changes.at(-1), effects);
  direct.addEventListener("pause", pausedOldElement);
  engine.setActive(true);
  await settled();
  assert.equal(output.current, effects);
  assert.equal(effects.currentTime, 72);
  assert.equal(effects.volume, 0.34);
  assert.equal(effects.playbackRate, 1.25);
  assert.equal(effects.paused, false);
  direct.removeEventListener("pause", pausedOldElement);
  effects.currentTime = 81;
  engine.setActive(false);
  await settled();
  assert.equal(output.current, direct);
  assert.equal(direct.currentTime, 81);
  assert.equal(direct.volume, 0.34);
  assert.equal(direct.paused, false);
});

test("暂停时切换音效保持暂停，不自动开播", async (t) => {
  const { output, direct, effects, engine } = fixture(t);
  await output.load("https://cdn.example/song.mp3");
  output.pause();
  direct.currentTime = 29;
  direct.volume = 0.6;
  engine.setActive(true);
  await settled();
  assert.equal(output.current, effects);
  assert.equal(effects.currentTime, 29);
  assert.equal(effects.volume, 0.6);
  assert.equal(effects.paused, true);
  assert.equal(effects.playCalls, 0);
  await output.play();
  assert.equal(effects.paused, false);
});

test("调节已启用的 EQ 不重载正在播放的音源", async (t) => {
  const { output, effects, engine } = fixture(t, true);
  await output.load("https://cdn.example/song.mp3");
  effects.currentTime = 50;
  engine.setActive(true);
  await settled();
  assert.equal(effects.loadCalls.length, 1);
  assert.equal(effects.currentTime, 50);
});

test("快速切歌取消旧加载，旧请求以 AbortError 结束且不会串回", async (t) => {
  const { output, direct } = fixture(t);
  direct.loadMode = "defer";
  const first = output.load("https://cdn.example/first.mp3");
  const rejected = assert.rejects(first, { name: "AbortError" });
  direct.loadMode = "success";
  assert.equal(await output.load("https://cdn.example/second.mp3", 5), direct);
  await rejected;
  direct.deferredLoads[0]();
  await settled();
  assert.equal(direct.src, "https://cdn.example/second.mp3");
  assert.equal(direct.currentTime, 5);
  assert.equal(direct.playCalls, 1);
});

test("旧音效上下文延迟唤醒不能让上一首覆盖最新歌曲", async (t) => {
  const { output, effects, engine } = fixture(t, true);
  let finishOldResume;
  engine.resumeQueue.push(new Promise((resolve) => { finishOldResume = resolve; }));
  const oldLoad = output.load("https://cdn.example/old.mp3");
  const rejected = assert.rejects(oldLoad, { name: "AbortError" });
  assert.equal(await output.load("https://cdn.example/new.mp3", 7), effects);
  finishOldResume(true);
  await rejected;
  assert.equal(effects.src, "https://cdn.example/new.mp3");
  assert.equal(effects.currentTime, 7);
  assert.equal(effects.playCalls, 1);
});

test("加载中切换音效，点播 Promise 返回最终实际通道", async (t) => {
  const { output, direct, effects, engine } = fixture(t);
  direct.loadMode = "defer";
  const pending = output.load("https://cdn.example/song.mp3", 14);
  engine.setActive(true);
  direct.deferredLoads[0]();
  assert.equal(await pending, effects);
  assert.equal(output.current, effects);
  assert.equal(effects.currentTime, 14);
});

test("单曲循环从零恢复，并在每次恢复时检查音效上下文", async (t) => {
  const { output, effects, engine } = fixture(t, true);
  await output.load("https://cdn.example/song.mp3");
  effects.pause();
  effects.currentTime = 0;
  await output.play();
  assert.equal(effects.playCalls, 2);
  assert.equal(effects.currentTime, 0);
  assert.equal(engine.resumeCalls, 2);
});

test("恢复播放时上下文失效也自动回退，保留播放位置", async (t) => {
  const f = fixture(t, true);
  await f.output.load("https://cdn.example/song.mp3");
  f.effects.pause();
  f.effects.currentTime = 99;
  f.engine.resumeResult = false;
  await f.output.play();
  assert.equal(f.output.current, f.direct);
  assert.equal(f.direct.currentTime, 99);
  assert.equal(f.direct.paused, false);
  assert.equal(f.fallbacks, 1);
});

test("原生音源失败上抛，不伪装为播放成功", async (t) => {
  const { output, direct, engine } = fixture(t);
  direct.loadMode = "error";
  await assert.rejects(output.load("https://cdn.example/missing.mp3"), /音频加载失败/);
  assert.equal(direct.playCalls, 0);
  assert.equal(engine.active, false);
});

test("metadata 就绪前暂停，加载完成后仍保持用户暂停意图", async (t) => {
  const { output, direct } = fixture(t);
  direct.loadMode = "defer";
  const loading = output.load("https://cdn.example/slow.mp3");
  output.pause();
  direct.deferredLoads[0]();
  assert.equal(await loading, direct);
  assert.equal(direct.paused, true);
  assert.equal(direct.playCalls, 0);
  assert.equal(output.isPlayingRequested, false);
});

test("暂停状态切 EQ 加载中点击播放，加载后按最新意图开播", async (t) => {
  const { output, effects, engine } = fixture(t);
  await output.load("https://cdn.example/song.mp3");
  output.pause();
  effects.loadMode = "defer";
  engine.setActive(true);
  await settled();
  const playing = output.play();
  effects.deferredLoads[0]();
  await playing;
  assert.equal(output.current, effects);
  assert.equal(effects.paused, false);
  assert.equal(output.isPlayingRequested, true);
});

test("播放中资源 error 先让元素暂停，仍自动回退并续播", async (t) => {
  const f = fixture(t, true);
  await f.output.load("https://cdn.example/song.mp3");
  f.effects.currentTime = 65;
  f.effects.paused = true;
  f.effects.dispatchEvent(new Event("error"));
  await settled();
  assert.equal(f.output.current, f.direct);
  assert.equal(f.direct.currentTime, 65);
  assert.equal(f.direct.paused, false);
  assert.equal(f.fallbacks, 1);
});

test("换音源明确保留暂停时不自动播放", async (t) => {
  const { output, direct } = fixture(t);
  assert.equal(await output.load("https://cdn.example/song.mp3", 37, false), direct);
  assert.equal(direct.currentTime, 37);
  assert.equal(direct.paused, true);
  assert.equal(direct.playCalls, 0);
  assert.equal(output.isPlayingRequested, false);
});

test("dispose 取消加载并清除订阅、监听器和两个元素的资源", async (t) => {
  const { output, direct, effects, engine } = fixture(t);
  direct.loadMode = "defer";
  const pending = output.load("https://cdn.example/slow.mp3");
  const rejected = assert.rejects(pending, { name: "AbortError" });
  output.dispose();
  await rejected;
  assert.equal(direct.src, "");
  assert.equal(effects.src, "");
  assert.equal(direct.paused, true);
  assert.equal(effects.paused, true);
  assert.equal(engine.listeners.size, 0);
  assert.equal(direct.listenerCount(), 0);
  assert.equal(effects.listenerCount(), 0);
  engine.setActive(true);
  assert.equal(engine.active, false);
});
