import {
  attachEffects,
  getSettings,
  hasActiveEffects,
  resumeEffects,
  setEffectsPlaybackActive,
  subscribeSettings,
} from "../effects/effectsEngine";

const EFFECTS_LOAD_TIMEOUT_MS = 3000;
const DIRECT_LOAD_TIMEOUT_MS = 20000;

function aborted(): DOMException {
  return new DOMException("播放请求已被更新", "AbortError");
}

/**
 * 普通播放和音效播放使用不同元素。被 Web Audio 接管的元素无法再恢复原生输出，
 * 因此不能把未通过 CORS 的 CDN 直链交给同一个元素后再尝试 disconnect 补救。
 */
export class AudioOutput {
  private active: HTMLAudioElement;
  private url = "";
  private generation = 0;
  private disposed = false;
  private wantsEffects = hasActiveEffects(getSettings());
  private blockedEffectsUrl: string | null = null;
  private cancelWait: (() => void) | null = null;
  private pending: Promise<HTMLAudioElement> | null = null;
  private desiredPlaying = false;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly direct: HTMLAudioElement,
    private readonly effects: HTMLAudioElement,
    private readonly onActiveChange: (element: HTMLAudioElement) => void,
    private readonly onFallback: () => void,
  ) {
    // 必须在设置 src 之前声明匿名 CORS，禁止把 no-cors 媒体送入 Web Audio。
    effects.crossOrigin = "anonymous";
    this.active = direct;
    this.onActiveChange(direct);
    setEffectsPlaybackActive(false);
    this.unsubscribe = subscribeSettings(() => {
      const next = hasActiveEffects(getSettings());
      if (next === this.wantsEffects) return;
      this.wantsEffects = next;
      if (next) this.blockedEffectsUrl = null;
      // 加载中由 run() 在就绪后应用最新开关，避免取消调用方的点播会话。
      if (this.pending || !this.url || this.disposed) return;
      void this.switchForSettings().catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          console.warn("[audio] 切换音效播放失败", error);
        }
      });
    });
    effects.addEventListener("error", this.handleEffectsError);
  }

  get current(): HTMLAudioElement {
    return this.active;
  }

  /** 加载和路由切换时元素会暂时暂停，界面应据此读取用户的实际播放意图。 */
  get isPlayingRequested(): boolean {
    return this.desiredPlaying;
  }

  /** 点播或换音质；加载完成后按最新播放意图返回实际元素。 */
  load(url: string, position = 0, autoplay = true): Promise<HTMLAudioElement> {
    this.url = url;
    this.blockedEffectsUrl = null;
    this.desiredPlaying = autoplay;
    return this.start(position);
  }

  /** 暂停意图即时生效，加载仍可完成，但不能在就绪后擅自重新播放。 */
  pause(): void {
    this.desiredPlaying = false;
    this.direct.pause();
    this.effects.pause();
  }

  /** 暂停恢复和单曲循环共用；每次播放都检查音效上下文能否实际运行。 */
  async play(): Promise<void> {
    this.desiredPlaying = true;
    if (this.pending) {
      await this.pending;
      // 暂停状态下切换路由时可能尚未调用 play()；等待期间的显式播放不能丢失。
      if (this.desiredPlaying && this.active.paused) await this.play();
      return;
    }
    if (this.disposed || !this.url) return;
    const generation = this.begin();
    const element = this.active;
    try {
      if (element === this.effects && !(await resumeEffects())) {
        throw new Error("音效引擎未能启动");
      }
      this.check(generation);
      if (!this.desiredPlaying) return;
      await this.wait(element, generation, () => element.play(), element === this.effects);
      this.check(generation);
      if (!this.desiredPlaying) element.pause();
      setEffectsPlaybackActive(element === this.effects);
    } catch (error) {
      this.check(generation);
      // 用户在 play() 尚未完成时暂停，会中断浏览器的 play Promise，这不是音效故障。
      if (!this.desiredPlaying) return;
      if (element !== this.effects) throw error;
      this.blockedEffectsUrl = this.url;
      this.onFallback();
      await this.start(element.currentTime);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.desiredPlaying = false;
    this.begin();
    this.unsubscribe();
    this.effects.removeEventListener("error", this.handleEffectsError);
    setEffectsPlaybackActive(false);
    for (const element of [this.direct, this.effects]) {
      element.pause();
      element.removeAttribute("src");
      element.load();
    }
  }

  private shouldUseEffects(): boolean {
    return this.wantsEffects && this.blockedEffectsUrl !== this.url;
  }

  private begin(): number {
    this.generation += 1;
    this.cancelWait?.();
    this.cancelWait = null;
    return this.generation;
  }

  private check(generation: number): void {
    if (this.disposed || generation !== this.generation) throw aborted();
  }

  private start(position: number): Promise<HTMLAudioElement> {
    const generation = this.begin();
    const operation = this.run(generation, Number.isFinite(position) ? Math.max(0, position) : 0);
    this.pending = operation;
    // 两个分支都处理，避免 finally() 派生出一个没人消费的拒绝 Promise。
    const clearPending = () => {
      if (this.pending === operation) this.pending = null;
    };
    void operation.then(clearPending, clearPending);
    return operation;
  }

  private async run(generation: number, position: number): Promise<HTMLAudioElement> {
    for (;;) {
      this.check(generation);
      const useEffects = this.shouldUseEffects();
      const element = useEffects ? this.effects : this.direct;
      try {
        await this.prepare(element, generation, position);
      } catch (error) {
        this.check(generation);
        if (!useEffects) {
          this.desiredPlaying = false;
          throw error;
        }
        // 失败只禁用当前地址的音效，原生元素仍直接流式播放同一首歌。
        this.blockedEffectsUrl = this.url;
        setEffectsPlaybackActive(false);
        this.onFallback();
        continue;
      }
      this.check(generation);
      if (useEffects !== this.shouldUseEffects()) {
        position = element.currentTime;
        continue;
      }
      setEffectsPlaybackActive(useEffects);
      return element;
    }
  }

  private async prepare(
    element: HTMLAudioElement,
    generation: number,
    position: number,
  ): Promise<void> {
    const previous = this.active;
    element.volume = previous.volume;
    element.muted = previous.muted;
    element.playbackRate = previous.playbackRate;
    this.active = element;
    // 必须先更新活动元素，再暂停旧元素，避免旧 pause 事件污染新播放状态。
    this.onActiveChange(element);
    setEffectsPlaybackActive(false);
    previous.pause();
    const useEffects = element === this.effects;
    if (useEffects) {
      if (!attachEffects(element)) throw new Error("音效引擎不可用");
      // 加载前先唤醒，避免上下文一直 suspended 却显示播放成功。
      if (!(await resumeEffects())) throw new Error("音效引擎未能启动");
      this.check(generation);
    }
    await this.wait(element, generation, () => {
      element.src = this.url;
      element.load();
    }, useEffects, "loadedmetadata");
    this.check(generation);
    if (position > 0) {
      const end = Number.isFinite(element.duration) ? element.duration : position;
      element.currentTime = Math.min(position, end);
    }
    if (this.desiredPlaying) {
      try {
        await this.wait(element, generation, () => element.play(), useEffects);
      } catch (error) {
        this.check(generation);
        if (this.desiredPlaying) throw error;
      }
      this.check(generation);
      if (!this.desiredPlaying) element.pause();
    }
  }

  /** 等待就绪/播放带有超时、错误与取消；所有监听器在任意出口统一移除。 */
  private wait(
    element: HTMLAudioElement,
    generation: number,
    action: () => void | Promise<void>,
    useEffects: boolean,
    event?: "loadedmetadata",
  ): Promise<void> {
    this.check(generation);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        element.removeEventListener("error", failed);
        element.removeEventListener("loadedmetadata", ready);
        if (this.cancelWait === cancel) this.cancelWait = null;
        if (error) reject(error);
        else resolve();
      };
      const cancel = () => finish(aborted());
      const ready = () => finish();
      const failed = () => finish(new Error("音频加载失败，请尝试重新播放"));
      const timeout = window.setTimeout(
        () => finish(new Error(useEffects ? "音效音源加载超时" : "音频加载超时，请尝试重新播放")),
        useEffects ? EFFECTS_LOAD_TIMEOUT_MS : DIRECT_LOAD_TIMEOUT_MS,
      );
      this.cancelWait = cancel;
      element.addEventListener("error", failed);
      if (event) element.addEventListener(event, ready);
      try {
        const result = action();
        if (!event) void Promise.resolve(result).then(() => finish(), finish);
      } catch (error) {
        finish(error);
      }
    });
  }

  private async switchForSettings(): Promise<void> {
    if ((this.active === this.effects) === this.shouldUseEffects()) return;
    const element = this.active;
    await this.start(element.currentTime);
  }

  private readonly handleEffectsError = (): void => {
    // 加载阶段由 wait() 处理；播放开始后的资源错误也必须回到普通通道。
    if (this.pending || this.disposed || this.active !== this.effects) return;
    this.blockedEffectsUrl = this.url;
    this.onFallback();
    void this.switchForSettings().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        console.warn("[audio] 普通播放恢复失败", error);
      }
    });
  };
}
