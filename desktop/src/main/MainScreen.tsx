import { useEffect, useRef, useState } from "react";
import brandIcon from "../../src-tauri/icons/icon.png";
import { AlbumPage, type AlbumTarget } from "./AlbumPage";
import { ArtistPage, type ArtistTarget } from "./ArtistPage";
import { FavoritesPage } from "./FavoritesPage";
import { PlayerBar } from "./PlayerBar";
import { PlayerDetail } from "./PlayerDetail";
import { PlaylistsPage } from "./PlaylistsPage";
import { RankingPage } from "./RankingPage";
import { RecentPage } from "./RecentPage";
import { SearchPage } from "./SearchPage";
import { SettingsPage } from "../settings/SettingsPage";
import { DownloadPage } from "../download/DownloadPage";

type Page = "search" | "ranking" | "playlists" | "recent" | "favorites" | "artist" | "album" | "downloads" | "settings";

/** 页面退场动画时长（毫秒），与 App.css 里 .page-exit 的 0.15s 对齐。 */
const PAGE_EXIT_MS = 150;

/** 导航小图标：16px 线性风格，随文字颜色走（currentColor）。 */
function NavIcon({ kind }: { kind: "search" | "ranking" | "playlists" | "recent" | "heart" | "logout" | "settings" | "downloads" }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (kind === "downloads") {
    // 向下箭头 + 底部托盘：下载语义
    return (
      <svg {...common}>
        <path d="M12 4v10" />
        <polyline points="7 10 12 15 17 10" />
        <path d="M4 19h16" />
      </svg>
    );
  }
  if (kind === "settings") {
    // 齿轮：外圈 + 中轴线的极简线性风格（与共享图标集同口径）
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
      </svg>
    );
  }
  if (kind === "search") {
    return (
      <svg {...common}>
        <circle cx="11" cy="11" r="7" />
        <line x1="16.5" y1="16.5" x2="21" y2="21" />
      </svg>
    );
  }
  if (kind === "ranking") {
    // 领奖台式三根柱：中高侧低 + 底线，对应「排行榜」的榜单语义
    return (
      <svg {...common}>
        <line x1="3" y1="20" x2="21" y2="20" />
        <line x1="6" y1="20" x2="6" y2="13" />
        <line x1="12" y1="20" x2="12" y2="5" />
        <line x1="18" y1="20" x2="18" y2="9" />
      </svg>
    );
  }
  if (kind === "playlists") {
    return (
      <svg {...common}>
        <line x1="9" y1="6" x2="21" y2="6" />
        <line x1="9" y1="12" x2="21" y2="12" />
        <line x1="9" y1="18" x2="21" y2="18" />
        <line x1="4" y1="6" x2="4.01" y2="6" />
        <line x1="4" y1="12" x2="4.01" y2="12" />
        <line x1="4" y1="18" x2="4.01" y2="18" />
      </svg>
    );
  }
  if (kind === "recent") {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="9" />
        <polyline points="12 7 12 12 15.5 14" />
      </svg>
    );
  }
  if (kind === "heart") {
    return (
      <svg {...common}>
        <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}

/**
 * 登录后的主界面：左侧导航（搜索 / 排行榜 / 歌单 / 最近播放 / 我的收藏）+ 内容区 + 底部播放条 + 全屏播放详情。
 * 各页面常驻挂载、用 CSS 隐藏切换，保留各自的搜索结果与滚动位置。
 * 歌手主页 / 专辑页是从搜索页进入的二级页面（同属「搜索」导航项）：不设侧边栏按钮，
 * 由搜索横排或播放详情页的可点歌手名打开并携带目标身份，页内「返回」键回到搜索页；歌手页 ↔ 专辑页可互相跳转。
 */
export function MainScreen({ onLogout }: { onLogout: () => void }) {
  const [page, setPage] = useState<Page>("search");
  // 歌手主页 / 专辑页当前展示的目标：null 表示尚未打开过（页面隐藏为空壳）
  const [artistTarget, setArtistTarget] = useState<ArtistTarget | null>(null);
  const [albumTarget, setAlbumTarget] = useState<AlbumTarget | null>(null);
  // 正在退场的页面：切换时旧页短暂保留播退场动画，到点后归位隐藏（页面始终常驻挂载）
  const [exiting, setExiting] = useState<Page | null>(null);
  // 退场计时器句柄：快速连点时先清旧的再设新的，exiting 直接被新值覆盖，不排队
  const exitTimerRef = useRef<number | null>(null);

  // 卸载时清掉退场计时器，避免定时器泄漏
  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    };
  }, []);

  /** 切换页面：旧页进入退场动画，新页播进场动画；连点时旧退场被截断、新退场接管。 */
  function switchPage(next: Page) {
    if (next === page) return;
    if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    setExiting(page);
    setPage(next);
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setExiting(null);
    }, PAGE_EXIT_MS);
  }

  /** 打开歌手主页：携带搜索横排/专辑页/播放详情页传入的目标身份；已在歌手页时仅换目标不重播动画。 */
  function openArtist(target: ArtistTarget) {
    setArtistTarget(target);
    switchPage("artist");
  }

  /** 打开专辑页：同上。 */
  function openAlbum(target: AlbumTarget) {
    setAlbumTarget(target);
    switchPage("album");
  }

  /** 打开排行榜页：顶层导航页，与搜索页平级（目录 / 榜单详情两个视图在页内自行切换）。 */
  function openRanking() {
    switchPage("ranking");
  }

  /** 从歌手/专辑页返回搜索页。 */
  function backToSearch() {
    switchPage("search");
  }

  // 侧边栏高亮：歌手/专辑页是搜索页的二级页面，归入「搜索」项
  const navActive: Page = page === "artist" || page === "album" ? "search" : page;

  return (
    <div className="app">
      <aside className="sidenav">
        <div className="sidenav-brand">
          <img src={brandIcon} alt="桃桃音乐" />
          <span className="word">桃桃音乐</span>
        </div>
        <button
          className={`nav-btn${navActive === "search" ? " on" : ""}`}
          onClick={() => switchPage("search")}
        >
          <NavIcon kind="search" />
          搜索
        </button>
        <button
          className={`nav-btn${navActive === "ranking" ? " on" : ""}`}
          onClick={openRanking}
        >
          <NavIcon kind="ranking" />
          排行榜
        </button>
        <button
          className={`nav-btn${navActive === "playlists" ? " on" : ""}`}
          onClick={() => switchPage("playlists")}
        >
          <NavIcon kind="playlists" />
          歌单
        </button>
        <button
          className={`nav-btn${navActive === "recent" ? " on" : ""}`}
          onClick={() => switchPage("recent")}
        >
          <NavIcon kind="recent" />
          最近播放
        </button>
        <button
          className={`nav-btn${navActive === "favorites" ? " on" : ""}`}
          onClick={() => switchPage("favorites")}
        >
          <NavIcon kind="heart" />
          我的收藏
        </button>
        <button
          className={`nav-btn${navActive === "downloads" ? " on" : ""}`}
          onClick={() => switchPage("downloads")}
        >
          <NavIcon kind="downloads" />
          下载
        </button>
        <div className="sidenav-spacer" />
        <button
          className={`nav-btn${navActive === "settings" ? " on" : ""}`}
          onClick={() => switchPage("settings")}
        >
          <NavIcon kind="settings" />
          设置
        </button>
        <button className="nav-btn exit" onClick={onLogout}>
          <NavIcon kind="logout" />
          退出登录
        </button>
      </aside>
      <main className="content">
        {/* 各页面常驻挂载：当前页加 page-enter 进场动画，退场页短暂保留加 page-exit，其余隐藏 */}
        <div
          className={`page${page === "search" ? " page-enter" : ""}${exiting === "search" ? " page-exit" : ""}`}
          style={{ display: page === "search" || exiting === "search" ? "flex" : "none" }}
        >
          <SearchPage onOpenArtist={openArtist} onOpenAlbum={openAlbum} />
        </div>
        <div
          className={`page${page === "ranking" ? " page-enter" : ""}${exiting === "ranking" ? " page-exit" : ""}`}
          style={{ display: page === "ranking" || exiting === "ranking" ? "flex" : "none" }}
        >
          <RankingPage />
        </div>
        <div
          className={`page${page === "playlists" ? " page-enter" : ""}${exiting === "playlists" ? " page-exit" : ""}`}
          style={{ display: page === "playlists" || exiting === "playlists" ? "flex" : "none" }}
        >
          <PlaylistsPage />
        </div>
        <div
          className={`page${page === "recent" ? " page-enter" : ""}${exiting === "recent" ? " page-exit" : ""}`}
          style={{ display: page === "recent" || exiting === "recent" ? "flex" : "none" }}
        >
          <RecentPage />
        </div>
        <div
          className={`page${page === "favorites" ? " page-enter" : ""}${exiting === "favorites" ? " page-exit" : ""}`}
          style={{ display: page === "favorites" || exiting === "favorites" ? "flex" : "none" }}
        >
          <FavoritesPage />
        </div>
        {/* 歌手主页 / 专辑页：从搜索页（或互相）进入的二级页面，同样常驻挂载保留状态 */}
        <div
          className={`page${page === "artist" ? " page-enter" : ""}${exiting === "artist" ? " page-exit" : ""}`}
          style={{ display: page === "artist" || exiting === "artist" ? "flex" : "none" }}
        >
          <ArtistPage
            target={artistTarget}
            onOpenArtist={openArtist}
            onOpenAlbum={openAlbum}
            onBack={backToSearch}
          />
        </div>
        <div
          className={`page${page === "album" ? " page-enter" : ""}${exiting === "album" ? " page-exit" : ""}`}
          style={{ display: page === "album" || exiting === "album" ? "flex" : "none" }}
        >
          <AlbumPage target={albumTarget} onOpenArtist={openArtist} onBack={backToSearch} />
        </div>
        <div
          className={`page${page === "downloads" ? " page-enter" : ""}${exiting === "downloads" ? " page-exit" : ""}`}
          style={{ display: page === "downloads" || exiting === "downloads" ? "flex" : "none" }}
        >
          <DownloadPage />
        </div>
        <div
          className={`page${page === "settings" ? " page-enter" : ""}${exiting === "settings" ? " page-exit" : ""}`}
          style={{ display: page === "settings" || exiting === "settings" ? "flex" : "none" }}
        >
          <SettingsPage />
        </div>
      </main>
      <PlayerBar />
      <PlayerDetail onOpenArtist={openArtist} />
    </div>
  );
}
