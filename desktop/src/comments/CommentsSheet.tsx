import { useCallback, useEffect, useState } from "react";
import { restoreToken, readableError, type Song } from "../api";
import { Dialog, DialogContent, DialogPortal, DialogTitle } from "../ui/radix";
import { COMMENTS_PAGE_SIZE, fetchSongComments, type SongComment } from "./commentsApi";
import "./comments.css";

/**
 * ============================== 接线说明 ==============================
 * 主 agent 接线步骤（本组件为自包含面板，不改任何现有共享文件）：
 *
 * 1. 当前歌曲 id 从哪里拿：MainScreen / PlayerDetail 里当前正在播放的 Song
 *    对象（AppState 的 currentSong）。取其远端身份：song.id > 0 时传 song.id，
 *    否则传 song.mid（酷我部分歌只有 mid）。字符串/数字都接受。
 *
 * 2. 挂在哪一层：建议挂在 PlayerDetail（全屏播放详情页）里，在标题行加一个
 *    「评论」入口按钮控制 open 状态；不挂 PlayerBar（避免被详情页覆盖）。
 *    渲染放在 PlayerDetail 的根节点末尾即可（Dialog 有 Portal，不依赖层级）：
 *
 *      const [showComments, setShowComments] = useState(false);
 *      ...
 *      <CommentsSheet
 *        songId={song.id > 0 ? song.id : (song.mid ?? "")}
 *        open={showComments}
 *        onClose={() => setShowComments(false)}
 *        songTitle={song.title}
 *        songArtist={song.artist}
 *      />
 *
 * 3. 组件内部自行判断登录态（restoreToken），未登录展示「去登录」提示，
 *    不需要上层注入鉴权信息。
 * =====================================================================
 */

/** 组件接受的 songId：正数远端 id 或 mid 字符串；空/非法值视为「无效歌曲」。 */
function normalizeSongId(songId: number | string): { id: number; mid?: string } {
  if (typeof songId === "number" && Number.isFinite(songId) && songId > 0) {
    return { id: songId };
  }
  const raw = String(songId ?? "").trim();
  if (/^\d+$/.test(raw) && Number(raw) > 0) {
    return { id: Number(raw) };
  }
  return raw ? { id: 0, mid: raw } : { id: 0 };
}

/** 列表滚动容器触底阈值（px），接近底部时提前拉下一页。 */
const LOAD_MORE_THRESHOLD = 120;

/**
 * 歌曲评论面板（对标安卓 SongCommentsSheet 的能力：分页列表 + 楼层/点赞数/
 * 时间展示）。后端评论接口为只读转发（无发表/点赞/排序接口），因此这里也
 * 是只读列表；open 为 false 时不渲染任何 DOM。
 */
export function CommentsSheet({
  songId,
  open,
  onClose,
  songTitle,
  songArtist,
}: {
  /** 当前歌曲的远端身份：song.id > 0 传 id，否则传 song.mid。 */
  songId: number | string;
  /** 是否打开面板；false 时不渲染。 */
  open: boolean;
  /** 关闭回调（点遮罩 / Esc / 右上角 × 都会触发）。 */
  onClose: () => void;
  /** 可选：歌曲名，用于面板副标题展示。 */
  songTitle?: string;
  /** 可选：歌手名，与 songTitle 拼接展示。 */
  songArtist?: string;
}) {
  const { id, mid } = normalizeSongId(songId);
  const validSong = id > 0 || !!mid;

  const [comments, setComments] = useState<SongComment[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);

  // songId 变化时复位状态并重新加载第一页（含登录态探测）。
  const songKey = `${id}:${mid ?? ""}`;
  useEffect(() => {
    if (!open || !validSong) return;
    let cancelled = false;
    setComments([]);
    setTotal(0);
    setPage(1);
    setHasMore(false);
    setError(null);
    setNeedsLogin(false);
    setLoading(true);
    (async () => {
      const token = await restoreToken();
      if (!token) {
        if (!cancelled) {
          setNeedsLogin(true);
          setLoading(false);
        }
        return;
      }
      const song: Song = { id, title: songTitle ?? "", artist: songArtist ?? "", source: "kuwo", mid };
      try {
        const first = await fetchSongComments(song, 1, COMMENTS_PAGE_SIZE);
        if (cancelled) return;
        setComments(first.comments);
        setTotal(first.total);
        setPage(first.page);
        setHasMore(first.hasMore);
      } catch (e) {
        if (cancelled) return;
        setError(readableError(e) || "评论暂时无法加载");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // songKey 概括了歌曲身份；songTitle/artist 只影响展示不触发重拉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, songKey]);

  /** 滚动触底加载下一页；hasMore 且不在加载中才发起。 */
  const loadMore = useCallback(async () => {
    if (!hasMore || loadingMore || loading || !validSong) return;
    setLoadingMore(true);
    setError(null);
    const song: Song = { id, title: songTitle ?? "", artist: songArtist ?? "", source: "kuwo", mid };
    try {
      const next = await fetchSongComments(song, page + 1, COMMENTS_PAGE_SIZE);
      setComments((prev) => [...prev, ...next.comments]);
      setTotal(next.total);
      setPage(next.page);
      setHasMore(next.hasMore);
    } catch (e) {
      setError(readableError(e) || "加载更多评论失败");
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loadingMore, loading, validSong, id, mid, songTitle, songArtist, page]);

  /** 列表滚动：接近底部提前拉页。 */
  const onScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= LOAD_MORE_THRESHOLD) {
        void loadMore();
      }
    },
    [loadMore],
  );

  if (!open) return null;

  const subtitleParts = [songTitle, songArtist].filter((s) => s && s.trim());
  const subtitle = subtitleParts.length > 0 ? subtitleParts.join(" · ") : "";

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogPortal>
        <DialogContent className="cs-dialog" aria-describedby={undefined}>
          <div className="cs-header">
            <DialogTitle className="cs-title">歌曲评论</DialogTitle>
            <button type="button" className="cs-close" onClick={onClose} aria-label="关闭评论">
              ×
            </button>
          </div>
          {subtitle ? <div className="cs-subtitle">{subtitle}{total > 0 ? ` · ${total} 条评论` : ""}</div> : null}

          {needsLogin ? (
            <div className="cs-empty">
              <p>查看评论需要先登录</p>
              <p className="cs-empty-hint">请从右上角登录后再试</p>
            </div>
          ) : !validSong ? (
            <div className="cs-empty">
              <p>当前歌曲缺少有效 ID，无法查看评论</p>
            </div>
          ) : loading ? (
            <div className="cs-empty">
              <p>正在加载评论…</p>
            </div>
          ) : comments.length === 0 ? (
            <div className="cs-empty">
              <p>{error ?? "暂时没有评论"}</p>
            </div>
          ) : (
            <div className="cs-list" onScroll={onScroll}>
              {comments.map((comment, index) => (
                <div className="cs-item" key={`${comment.id}-${index}`}>
                  <div className="cs-item-head">
                    {comment.avatarUrl ? (
                      <img className="cs-avatar" src={comment.avatarUrl} alt={`${comment.userName}的头像`} loading="lazy" />
                    ) : (
                      <div className="cs-avatar cs-avatar-fallback">{(comment.userName || "波")[0]}</div>
                    )}
                    <div className="cs-item-user">
                      <div className="cs-user-name">{comment.userName}</div>
                      {comment.createdAt ? <div className="cs-user-time">{comment.createdAt}</div> : null}
                    </div>
                    {comment.likeCount > 0 ? <div className="cs-likes">♡ {comment.likeCount}</div> : null}
                  </div>
                  <div className="cs-content">{comment.content}</div>
                  {comment.replyCount > 0 ? <div className="cs-replies">{comment.replyCount} 条回复</div> : null}
                </div>
              ))}
              {error ? <div className="cs-load-error">{error}</div> : null}
              {hasMore ? (
                <div className="cs-load-more">
                  {loadingMore ? (
                    <span>正在加载…</span>
                  ) : (
                    <button type="button" className="cs-load-more-btn" onClick={() => void loadMore()}>
                      查看更多评论
                    </button>
                  )}
                </div>
              ) : (
                <div className="cs-list-end">没有更多评论了</div>
              )}
            </div>
          )}
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
