/**
 * 播放队列面板 UI（对齐安卓端 PlaybackQueueSheet）：
 * 展示当前队列（歌名/歌手/当前播放高亮）、点击切歌、移除单曲、清空、
 * HTML5 原生拖拽重排。全部状态来自同目录 queueState.ts，不修改任何共享文件。
 *
 * 主 agent 接线：在 MainScreen 渲染 <QueuePanel open={...} onClose={...} />，
 * open/onClose 由调用方控制显隐；不传则由组件内部自管理（默认关闭，浮层展开）。
 */

import { useCallback, useRef, useState } from "react";
import { absoluteUrl, songKeyOf, type Song } from "../api";
import { IconClose, IconMusicNote, IconPrev, IconNext } from "../main/icons";
import { hideOnError } from "../main/img";
import {
  clear as clearQueue,
  move,
  next,
  playAt,
  prev,
  remove,
  setRepeat,
  useQueueStore,
  type QueueRepeatMode,
} from "./queueState";
import "./queue.css";

/** 循环模式按钮提示文案（与 PlayerBar 同口径）。 */
function repeatTitle(mode: QueueRepeatMode): string {
  if (mode === "one") return "循环：单曲循环";
  if (mode === "all") return "循环：列表循环";
  return "循环：关闭";
}

/**
 * 播放队列面板。open 未传时为自管理浮层模式（显示开关在组件内部）。
 */
export function QueuePanel(props: { open?: boolean; onClose?: () => void }) {
  const selfManaged = props.open === undefined;
  const [selfOpen, setSelfOpen] = useState(false);
  const open = selfManaged ? selfOpen : props.open;
  const close = () => (selfManaged ? setSelfOpen(false) : props.onClose?.());

  const store = useQueueStore();
  const { songs, currentIndex, repeat } = store;

  // 拖拽状态：正在拖动的行下标；悬停目标位置（插入指示）
  const dragIndexRef = useRef<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const onDragStart = useCallback((i: number) => {
    dragIndexRef.current = i;
    setDragging(true);
  }, []);

  const onDragEnterRow = useCallback((i: number) => {
    setHoverIndex(i);
  }, []);

  const onDrop = useCallback(
    (i: number) => {
      const from = dragIndexRef.current;
      dragIndexRef.current = null;
      setHoverIndex(null);
      setDragging(false);
      if (from !== null && from !== i) move(from, i);
    },
    [],
  );

  const onDragEnd = useCallback(() => {
    dragIndexRef.current = null;
    setHoverIndex(null);
    setDragging(false);
  }, []);

  if (!open) {
    if (!selfManaged) return null;
    return (
      <button className="queuepanel-fab" title="播放队列" onClick={() => setSelfOpen(true)}>
        <IconMusicNote size={18} />
      </button>
    );
  }

  return (
    <div className="queuepanel" role="dialog" aria-label="播放队列">
      <div className="queuepanel-head">
        <span className="queuepanel-title">播放队列（{songs.length}）</span>
        <div className="queuepanel-head-actions">
          <button
            className={`queuepanel-btn${repeat !== "off" ? " on" : ""}`}
            title={repeatTitle(repeat)}
            onClick={() => {
              const order: QueueRepeatMode[] = ["off", "all", "one"];
              setRepeat(order[(order.indexOf(repeat) + 1) % order.length]);
            }}
          >
            {repeat === "one" ? "单曲" : "循环"}
          </button>
          <button
            className="queuepanel-btn"
            title="上一首"
            disabled={currentIndex < 0}
            onClick={() => prev()}
          >
            <IconPrev size={14} />
          </button>
          <button
            className="queuepanel-btn"
            title="下一首"
            disabled={currentIndex < 0}
            onClick={() => next()}
          >
            <IconNext size={14} />
          </button>
          <button
            className="queuepanel-btn"
            title="清空队列"
            disabled={songs.length === 0}
            onClick={() => clearQueue()}
          >
            清空
          </button>
          <button className="queuepanel-btn" title="关闭" onClick={close}>
            <IconClose size={14} />
          </button>
        </div>
      </div>
      {songs.length === 0 ? (
        <div className="queuepanel-empty">队列为空，搜索页点「＋」即可加入</div>
      ) : (
        <ul className="queuepanel-list">
          {songs.map((song, i) => (
            <li
              key={songKeyOf(song)}
              className={[
                "queuepanel-row",
                i === currentIndex ? " current" : "",
                dragging && hoverIndex === i ? " drop-target" : "",
              ].join("")}
              draggable
              onDragStart={() => onDragStart(i)}
              onDragEnter={() => onDragEnterRow(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                onDrop(i);
              }}
              onDragEnd={onDragEnd}
            >
              <span className="queuepanel-row-index">{i === currentIndex ? "▶" : i + 1}</span>
              {song.coverUrl ? (
                <img className="queuepanel-row-cover" src={absoluteUrl(song.coverUrl)} alt="" onError={hideOnError} />
              ) : (
                <span className="queuepanel-row-cover queuepanel-row-cover-empty">
                  <IconMusicNote size={14} />
                </span>
              )}
              <span
                className="queuepanel-row-meta"
                title={`${song.title} - ${song.artist}`}
                onClick={() => playAt(i)}
              >
                <span className="queuepanel-row-name">
                  {song.title}
                  {song.vip && <em className="queuepanel-row-vip">VIP</em>}
                </span>
                <span className="queuepanel-row-artist">{song.artist}</span>
              </span>
              <button
                className="queuepanel-row-remove"
                title="从队列移除"
                onClick={(e) => {
                  e.stopPropagation();
                  remove(i);
                }}
              >
                <IconClose size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 类型兜底引用，避免 strict 模式下未用 import 报错（Song 用于注释类型说明）。 */
export type { Song };
