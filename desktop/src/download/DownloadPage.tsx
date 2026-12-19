/**
 * 下载列表页面：进行中任务（排队/下载中/暂停/失败）+ 已完成列表。
 *
 * ── 接线说明 ──
 * 在 MainScreen 新增 Page 值 "downloads"（或在任意页面挂一个入口按钮）后：
 *   import { DownloadPage } from "./download/DownloadPage";
 *   ...
 *   <DownloadPage />
 * 页面自订阅 downloadManager，不接收 props。入队入口见 downloadManager.ts
 * 文件头的接线说明（downloadManager.enqueue(song)）。
 */
import { useState, useSyncExternalStore } from "react";
import { downloadManager, type DownloadItem } from "./downloadManager";
import { deleteDownloadedFile } from "./downloadApi";
import "./download.css";

const STATUS_TEXT: Record<DownloadItem["status"], string> = {
  queued: "排队中",
  downloading: "下载中",
  paused: "已暂停",
  failed: "失败",
  completed: "已完成",
};

function formatBytes(n: number): string {
  if (n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 进行中/暂停/失败的单条任务。 */
function TaskRow({ item }: { item: DownloadItem }) {
  const m = downloadManager;
  return (
    <div className="dl-row" data-testid={`dl-task-${item.remoteId}`}>
      <div className="dl-row-main">
        <div className="dl-row-title">
          {item.title || `歌曲 ${item.remoteId}`}
          <span className="dl-quality">音质 {item.quality}</span>
        </div>
        <div className="dl-row-sub">
          {item.artist || "未知歌手"} · {formatBytes(item.downloadedBytes)}
          {item.totalBytes > 0 ? ` / ${formatBytes(item.totalBytes)}` : ""}
          {item.error ? ` · ${item.error}` : ""}
        </div>
        {item.status === "downloading" || item.status === "paused" ? (
          <div className="dl-progress">
            <div className="dl-progress-fill" style={{ width: `${Math.max(2, item.progress)}%` }} />
          </div>
        ) : null}
      </div>
      <div className="dl-row-side">
        <span className={`dl-status dl-status-${item.status}`}>{STATUS_TEXT[item.status]}</span>
        {item.status === "downloading" ? (
          <button className="dl-btn" onClick={() => m.pause(item.remoteId)}>暂停</button>
        ) : null}
        {item.status === "paused" || item.status === "queued" ? (
          <button className="dl-btn" onClick={() => m.resume(item.remoteId)}>继续</button>
        ) : null}
        {item.status === "failed" ? (
          <button className="dl-btn" onClick={() => m.retry(item.remoteId)}>重试</button>
        ) : null}
        <button className="dl-btn" onClick={() => m.cancel(item.remoteId)}>取消</button>
      </div>
    </div>
  );
}

/** 已完成条目：打开文件夹 / 从列表移除（可选删除磁盘文件）。 */
function CompletedRow({
  remoteId,
  dir,
  title,
  artist,
  quality,
  totalBytes,
  finishedAt,
}: {
  remoteId: string;
  dir: string;
  title: string;
  artist: string;
  quality: number;
  totalBytes: number;
  finishedAt: number;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="dl-row" data-testid={`dl-done-${remoteId}`}>
      <div className="dl-row-main">
        <div className="dl-row-title">
          {title || `歌曲 ${remoteId}`}
          <span className="dl-quality">音质 {quality}</span>
        </div>
        <div className="dl-row-sub">
          {artist || "未知歌手"} · {formatBytes(totalBytes)} · {formatTime(finishedAt)}
        </div>
        <div className="dl-row-sub dl-path" title={dir}>{dir}</div>
      </div>
      <div className="dl-row-side">
        <button className="dl-btn" onClick={() => downloadManager.openFolder(remoteId)}>打开文件夹</button>
        {confirming ? (
          <>
            <button
              className="dl-btn dl-btn-danger"
              onClick={() => {
                // 连文件一起删：目录下 audio.*、歌词与封面各删一次，空目录由 Rust 端清掉
                void Promise.all([
                  deleteDownloadedFile(dir, "audio.mp3"),
                  deleteDownloadedFile(dir, "audio.m4a"),
                  deleteDownloadedFile(dir, "audio.aac"),
                  deleteDownloadedFile(dir, "audio.flac"),
                  deleteDownloadedFile(dir, "audio.ogg"),
                  deleteDownloadedFile(dir, "audio.wav"),
                  deleteDownloadedFile(dir, "audio.nac"),
                  deleteDownloadedFile(dir, "cover"),
                  deleteDownloadedFile(dir, "lyric.txt"),
                  deleteDownloadedFile(dir, "lyric.yrc"),
                  deleteDownloadedFile(dir, "song.properties"),
                ]).catch(() => undefined);
                downloadManager.removeCompleted(remoteId);
              }}
            >
              确认删除
            </button>
            <button className="dl-btn" onClick={() => setConfirming(false)}>取消</button>
          </>
        ) : (
          <button className="dl-btn" onClick={() => setConfirming(true)}>删除</button>
        )}
      </div>
    </div>
  );
}

export function DownloadPage() {
  const tasks = useSyncExternalStore(
    (cb) => downloadManager.subscribe(cb),
    () => downloadManager.list(),
  );
  const completed = useSyncExternalStore(
    (cb) => downloadManager.subscribe(cb),
    () => downloadManager.completedList(),
  );

  return (
    <div className="dl-page">
      <h2 className="dl-heading">下载管理</h2>
      <section className="dl-section">
        <h3 className="dl-section-title">任务列表</h3>
        {tasks.length === 0 ? (
          <div className="dl-empty">暂无下载任务</div>
        ) : (
          tasks.map((t) => <TaskRow key={t.remoteId} item={t} />)
        )}
      </section>
      <section className="dl-section">
        <h3 className="dl-section-title">已完成（{completed.length}）</h3>
        {completed.length === 0 ? (
          <div className="dl-empty">还没有下载完成的歌曲</div>
        ) : (
          completed.map((c) => <CompletedRow key={c.remoteId} {...c} />)
        )}
      </section>
    </div>
  );
}
