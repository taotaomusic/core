import { authedRequest, type Song } from "../api";

/**
 * 波点歌曲评论 API（对齐安卓端 TencentMusicApi.requestSongComments 的调用方式）。
 *
 * 后端契约（server/src/music/music.controller.ts `GET songs/:id/comments`）：
 * - 路径：`/api/v1/songs/:id/comments?source=kuwo&page=N&num=20`
 * - 鉴权：受全局访问令牌守卫保护，必须带 Authorization Bearer（走 api.ts 的
 *   authedRequest，401 自动刷新重放；桌面端该路径还走传输加密通道，与安卓一致）。
 * - 仅波点（kuwo）源支持，其他源后端返回 400/4007「暂不支持歌曲评论」。
 * - 响应信封：`{ code: 0, data: { comments: [...], meta: { page, num, total, hasMore } } }`。
 * - **只读**：后端不提供发表评论、点赞或回复接口（安卓端同样只读），故本文件
 *   没有发评论/点赞函数；后端未来若补充，再在此扩展。
 */

/** 单条评论（字段与安卓 TencentMusicApi.SongComment 一一对应）。 */
export type SongComment = {
  id: string;
  content: string;
  userName: string;
  avatarUrl: string;
  createdAt: string;
  likeCount: number;
  replyCount: number;
};

/** 评论分页结果（对应安卓 SongCommentsPage）。 */
export type SongCommentsPage = {
  comments: SongComment[];
  page: number;
  num: number;
  total: number;
  hasMore: boolean;
};

/** 每页条数：与安卓端默认一致，服务端上限 MAX_PAGE_SIZE。 */
export const COMMENTS_PAGE_SIZE = 20;

/** 信封响应取 data；非 0 码或 HTTP 失败抛错（与 api.ts 私有 unwrap 同语义）。 */
async function unwrap(resp: Response): Promise<any> {
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || (json && json.code !== undefined && json.code !== 0)) {
    throw new Error(json?.message || `HTTP ${resp.status}`);
  }
  return json?.data ?? json;
}

/** 单行评论归一：内容为空的脏行丢弃（与安卓解析一致），字段缺省给兜底值。 */
function commentOf(row: any, songId: string, index: number): SongComment | null {
  const content = String(row?.content ?? "").trim();
  if (!content) return null;
  return {
    id: String(row?.id ?? "") || `${songId}-${index}`,
    content,
    userName: String(row?.userName ?? "") || "波点用户",
    avatarUrl: String(row?.avatarUrl ?? ""),
    createdAt: String(row?.createdAt ?? ""),
    likeCount: Number(row?.likeCount) || 0,
    replyCount: Number(row?.replyCount) || 0,
  };
}

/**
 * 拉取波点歌曲评论的一页。song 取 api.ts 的 Song；仅支持 source === "kuwo"，
 * 其余源直接抛错（与安卓端 require(source == SEARCH_SOURCE_KUWO) 一致）。
 * 歌曲身份口径与安卓一致：remoteId（正数 id）优先，缺失回退 mid。
 */
export async function fetchSongComments(song: Song, page = 1, num = COMMENTS_PAGE_SIZE): Promise<SongCommentsPage> {
  if ((song.source || "kuwo") !== "kuwo") {
    throw new Error("仅波点（酷我）源歌曲支持查看评论");
  }
  const songId = song.id > 0 ? String(song.id) : (song.mid ?? "");
  if (!songId) throw new Error("歌曲缺少有效 ID");
  const q = new URLSearchParams({
    source: "kuwo",
    page: String(page),
    num: String(num),
  });
  const resp = await authedRequest(`/api/v1/songs/${encodeURIComponent(songId)}/comments?${q}`, {
    headers: { Accept: "application/json" },
  });
  const data = await unwrap(resp);
  const list: any[] = Array.isArray(data?.comments) ? data.comments : [];
  const comments = list
    .map((row, index) => commentOf(row, songId, index))
    .filter((c): c is SongComment => c !== null);
  const meta = data?.meta ?? {};
  const metaPage = Number(meta.page);
  const metaTotal = Number(meta.total);
  return {
    comments,
    page: Number.isFinite(metaPage) && metaPage > 0 ? metaPage : page,
    num: Number(meta.num) || num,
    total: Number.isFinite(metaTotal) && metaTotal > 0 ? metaTotal : comments.length,
    hasMore: meta.hasMore === true,
  };
}
