/**
 * 桌面端下载管理器 —— 逻辑对齐安卓 OfflineDownloadManager：
 *
 * - 目录与命名：`<默认下载目录>/<remoteId>/audio.<ext>`（扩展名从直链推断，
 *   白名单 mp3/m4a/aac/flac/ogg/wav/nac，默认 mp3）；歌词 lyric.txt / lyric.yrc、
 *   song.properties、cover —— 音频失败视为整体失败，歌词/封面失败容忍。
 * - 音质：读 localStorage key 'taotao.settings.quality'（音质设置页约定，
 *   0-18 整数，与 AppState "taotao.quality" 同语义）；未设置时回退
 *   "taotao.quality"，再缺省 4。同一首歌总是先 resolveLink 拿直链再下载。
 * - 并发：最多同时 2 个下载任务；暂停 = 取消但保留 .part（Rust 侧断点续传），
 *   重试 = 重新入队，Rust 带 Range 接着下。
 * - 持久化：已完成列表写入 localStorage 'taotao.downloads.completed'（仅元信息，
 *   文件本体在磁盘）。
 *
 * ── 接线说明（入口由 lead 最后接线）──────────────────────────────
 * 1) 入口按钮：任意页面（如 MainScreen 歌曲行菜单）调用
 *      import { downloadManager } from "./download/downloadManager";
 *      downloadManager.enqueue(song);          // song: api.ts 的 Song
 *    或批量 enqueue(song[])。无需其它初始化。
 * 2) 下载页：在 MainScreen 的 Page 联合类型加 "downloads"，把
 *      <DownloadPage /> 挂进 AnimatedContent 分支即可（本模块不改动 MainScreen）。
 * 3) 服务初始化：模块级单例，首次 import 即就绪，无 init 调用。
 */
import { resolveLink, fetchLyrics, absoluteUrl, songIdStringOf, type Song } from "../api";
import {
  defaultDownloadDir,
  downloadFile,
  cancelDownload,
  writeTextFile,
  sessionToken,
  isOwnEndpoint,
  openInExplorer,
} from "./downloadApi";

/** 音质 localStorage 约定（0-18 整数，语义同 AppState 的 taotao.quality）。 */
export const QUALITY_SETTING_KEY = "taotao.settings.quality";
/** 已完成列表持久化 key（JSON 数组，元素见 CompletedItem）。 */
export const COMPLETED_LIST_KEY = "taotao.downloads.completed";

const MAX_CONCURRENT = 2;

export type DownloadStatus = "queued" | "downloading" | "paused" | "failed" | "completed";

/** 下载列表里的一条任务（UI 直接渲染它）。 */
export type DownloadItem = {
  remoteId: string;
  title: string;
  artist: string;
  quality: number;
  status: DownloadStatus;
  /** 0-100；total 未知时以 downloaded 字节为准仍给出相对刻度。 */
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  /** 失败原因（用户可读）。 */
  error?: string;
};

/** 已完成条目的持久化形态。 */
export type CompletedItem = {
  remoteId: string;
  dir: string;
  fileName: string;
  title: string;
  artist: string;
  quality: number;
  totalBytes: number;
  finishedAt: number;
};

type Task = {
  song: Song;
  quality: number;
  status: DownloadStatus;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
  /** 暂停/取消时置位：downloadFile 的 rejection 到达后按它分派 paused/removed。 */
  aborting?: boolean;
  cancelCompletely?: boolean;
  /** 本次下载实际使用的目录与文件名（取消登记的键必须与 Rust 侧一致）。 */
  activeDir?: string;
  activeFile?: string;
};

function readQualitySetting(): number {
  try {
    for (const key of [QUALITY_SETTING_KEY, "taotao.quality"]) {
      const raw = localStorage.getItem(key);
      if (raw != null) {
        const n = Number.parseInt(raw, 10);
        if (Number.isFinite(n) && n >= 0 && n <= 18) return n;
      }
    }
  } catch {
    // localStorage 不可用时不阻断下载
  }
  return 4;
}

function loadCompleted(): CompletedItem[] {
  try {
    const raw = localStorage.getItem(COMPLETED_LIST_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as CompletedItem[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveCompleted(list: CompletedItem[]): void {
  try {
    localStorage.setItem(COMPLETED_LIST_KEY, JSON.stringify(list));
  } catch {
    // 持久化失败不影响当次会话
  }
}

/** 从直链推断音频扩展名（与安卓同一白名单，默认 mp3）。 */
function extOf(url: string): string {
  try {
    const path = new URL(url).pathname;
    const m = /\.([A-Za-z0-9]{1,8})$/.exec(path);
    const ext = m ? m[1]!.toLowerCase() : "";
    return ["mp3", "m4a", "aac", "flac", "ogg", "wav", "nac"].includes(ext) ? ext : "mp3";
  } catch {
    return "mp3";
  }
}

/** song.properties 内容（key=value，字段对齐安卓 storeProperties；桌面端没有的字段留空）。 */
function songPropertiesText(song: Song, quality: number, remoteId: string): string {
  const lines = [
    `title=${song.title ?? ""}`,
    `artist=${song.artist ?? ""}`,
    `duration=${song.duration ?? ""}`,
    `color=`,
    `remoteId=${remoteId}`,
    `album=${song.album ?? ""}`,
    `subtitle=`,
    `releaseTime=`,
    `quality=${quality}`,
    `vip=${song.vip ? 1 : 0}`,
    `mid=${song.mid ?? ""}`,
    `type=${song.type ?? ""}`,
    `source=${song.source ?? ""}`,
    `onlineCover=${song.coverUrl ?? ""}`,
    `created=${Date.now()}`,
    `platform=desktop`,
  ];
  return lines.join("\n");
}

class DownloadManager {
  private tasks = new Map<string, Task>();
  private order: string[] = [];
  private active = 0;
  private listeners = new Set<() => void>();
  private completed: CompletedItem[] = loadCompleted();
  private defaultDir: string | null = null;

  /** 订阅变化（DownloadPage 里 useSyncExternalStore / useEffect 均可）。 */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    // 快照缓存：useSyncExternalStore 的 getSnapshot 要求引用稳定，否则 React 每次比对
    // 都拿到新数组判定「store 变了」→ 无限重渲染（启动白页根因）。重建后引用不再漂移。
    this.listSnapshot = this.buildList();
    this.completedSnapshot = [...this.completed].sort((a, b) => b.finishedAt - a.finishedAt);
    for (const l of this.listeners) l();
  }

  /** list/completedList 的缓存快照，仅在 emit() 时重建（引用稳定）。 */
  private listSnapshot: DownloadItem[] = [];
  private completedSnapshot: CompletedItem[] = [];

  /** 当前进行中 + 排队 + 暂停 + 失败的任务快照（完成列表单独取）。 */
  list(): DownloadItem[] {
    return this.listSnapshot;
  }

  completedList(): CompletedItem[] {
    return this.completedSnapshot;
  }

  /** 重建任务列表快照（仅 emit 时调用）。 */
  private buildList(): DownloadItem[] {
    return this.order
      .filter((id) => this.tasks.has(id))
      .map((id) => {
        const t = this.tasks.get(id)!;
        return {
          remoteId: id,
          title: t.song.title ?? "",
          artist: t.song.artist ?? "",
          quality: t.quality,
          status: t.status,
          progress: t.progress,
          downloadedBytes: t.downloadedBytes,
          totalBytes: t.totalBytes,
          error: t.error,
        };
      });
  }

  removeCompleted(remoteId: string): void {
    this.completed = this.completed.filter((c) => c.remoteId !== remoteId);
    saveCompleted(this.completed);
    this.emit();
  }

  /** 入队一首歌（已存在同名任务时忽略）。立即尝试调度。 */
  enqueue(song: Song, quality?: number): void {
    // 目录/元信息键与安卓一致：服务端原样 songId（缺省回退前端 id）
    const remoteId = songIdStringOf(song) || String(song.id);
    if (this.tasks.has(remoteId)) return;
    const q = quality ?? readQualitySetting();
    this.tasks.set(remoteId, {
      song,
      quality: q,
      status: "queued",
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
    });
    this.order.push(remoteId);
    this.emit();
    void this.pump();
  }

  enqueueAll(songs: Song[]): void {
    for (const s of songs) this.enqueue(s);
  }

  /** 暂停：保留 .part，重试时断点续传。 */
  pause(remoteId: string): void {
    const t = this.tasks.get(remoteId);
    if (!t || t.status !== "downloading") return;
    t.aborting = true;
    this.emit();
    if (t.activeDir && t.activeFile) {
      void cancelDownload(t.activeDir, t.activeFile, false);
      // downloadFile 的 DOWNLOAD_CANCELLED rejection 会把状态落成 paused
    }
  }

  /** 继续暂停中的任务（重新入队，Rust 端续传 .part）。 */
  resume(remoteId: string): void {
    const t = this.tasks.get(remoteId);
    if (!t || (t.status !== "paused" && t.status !== "queued")) return;
    t.status = "queued";
    t.error = undefined;
    this.emit();
    void this.pump();
  }

  /** 重试失败任务。 */
  retry(remoteId: string): void {
    const t = this.tasks.get(remoteId);
    if (!t || (t.status !== "failed" && t.status !== "paused")) return;
    t.status = "queued";
    t.error = undefined;
    t.progress = 0;
    this.emit();
    void this.pump();
  }

  /** 取消并移除任务（删除 .part）。 */
  cancel(remoteId: string): void {
    const t = this.tasks.get(remoteId);
    if (!t) return;
    if (t.status === "downloading") {
      t.aborting = true;
      t.cancelCompletely = true;
      if (t.activeDir && t.activeFile) {
        void cancelDownload(t.activeDir, t.activeFile, true);
      }
      // rejection 到达后 removeTask
    } else {
      this.removeTask(remoteId);
    }
    this.emit();
  }

  /** 打开已完成歌曲所在文件夹。 */
  openFolder(remoteId: string): void {
    const c = this.completed.find((x) => x.remoteId === remoteId);
    if (!c) return;
    openInExplorer(c.dir).catch(() => undefined);
  }

  private removeTask(remoteId: string): void {
    const t = this.tasks.get(remoteId);
    if (t?.status === "downloading") this.active -= 1;
    this.tasks.delete(remoteId);
    this.order = this.order.filter((id) => id !== remoteId);
    this.emit();
    void this.pump();
  }

  private async resolveDefaultDir(): Promise<string | null> {
    if (this.defaultDir) return this.defaultDir;
    try {
      const dir = await defaultDownloadDir();
      this.defaultDir = dir;
      return dir;
    } catch {
      return null;
    }
  }

  /** 并发调度：补满 2 个活跃槽位。 */
  private async pump(): Promise<void> {
    while (this.active < MAX_CONCURRENT) {
      const next = this.order.find((id) => this.tasks.get(id)?.status === "queued");
      if (!next) return;
      const t = this.tasks.get(next)!;
      t.status = "downloading";
      this.active += 1;
      this.emit();
      // 不 await 单个任务串行执行 —— 每个 run 独立跑，循环只负责填槽
      void this.run(next)
        .catch(() => undefined)
        .finally(() => {
          this.active -= 1;
          void this.pump();
        });
    }
  }

  private async run(remoteId: string): Promise<void> {
    const t = this.tasks.get(remoteId);
    if (!t) return;
    try {
      const dir = await this.resolveDefaultDir();
      if (!dir) throw new Error("无法定位下载目录");

      // 1) 拿直链（与播放同一 resolveLink，带当前音质）
      const link = await resolveLink(t.song, t.quality);
      const url = absoluteUrl(link.url);
      // 2) 下载音频（Rust 侧断点续传 + 进度 Channel），放 <dir>/<remoteId>/ 子目录
      const ext = extOf(url);
      const fileName = `audio.${ext}`;
      const songDir = `${dir}/${remoteId}`;
      t.activeDir = songDir;
      t.activeFile = fileName;

      // 自家后端才带会话令牌（与安卓口径一致）
      const token = isOwnEndpoint(url) ? sessionToken() : null;
      await downloadFile(songDir, fileName, url, token, (p) => {
        t.downloadedBytes = p.downloaded;
        t.totalBytes = p.total;
        if (p.total > 0) {
          t.progress = Math.min(99, Math.round((p.downloaded / p.total) * 100));
        } else {
          t.progress = Math.min(99, Math.floor(p.downloaded / (1024 * 1024)));
        }
        this.emit();
      });
      if (t.aborting) {
        t.status = "paused";
        this.emit();
        return;
      }

      // 3) 歌词 / 封面 / 元信息（失败容忍，与安卓口径一致）
      try {
        const lyrics = await fetchLyrics(t.song);
        if (lyrics.lrc) await writeTextFile(songDir, "lyric.txt", lyrics.lrc);
        if (lyrics.yrc) await writeTextFile(songDir, "lyric.yrc", lyrics.yrc);
      } catch {
        // 歌词失败不阻断
      }
      try {
        await writeTextFile(songDir, "song.properties", songPropertiesText(t.song, link.quality, remoteId));
      } catch {
        // 元信息失败不阻断
      }
      const coverUrl = t.song.coverUrl ? absoluteUrl(t.song.coverUrl) : "";
      if (coverUrl) {
        try {
          const tokenCover = isOwnEndpoint(coverUrl) ? sessionToken() : null;
          await downloadFile(songDir, "cover", coverUrl, tokenCover, () => undefined);
        } catch {
          // 封面失败不阻断
        }
      }

      // 4) 完成
      t.status = "completed";
      t.progress = 100;
      const record: CompletedItem = {
        remoteId,
        dir: `${dir}/${remoteId}`,
        fileName,
        title: t.song.title ?? "",
        artist: t.song.artist ?? "",
        quality: link.quality,
        totalBytes: t.downloadedBytes,
        finishedAt: Date.now(),
      };
      this.completed = [...this.completed.filter((c) => c.remoteId !== remoteId), record];
      saveCompleted(this.completed);
      // 任务从进行列表移除，转入已完成列表
      this.removeTaskSilently(remoteId);
      this.emit();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message === "DOWNLOAD_CANCELLED") {
        if (t.cancelCompletely) {
          this.removeTask(remoteId);
        } else {
          t.status = "paused";
          this.emit();
        }
        return;
      }
      t.status = "failed";
      t.error = message;
      t.progress = 0;
      this.emit();
    }
  }

  private removeTaskSilently(remoteId: string): void {
    this.tasks.delete(remoteId);
    this.order = this.order.filter((id) => id !== remoteId);
  }
}

/** 下载服务单例：import 即就绪，无需显式初始化。 */
export const downloadManager = new DownloadManager();
