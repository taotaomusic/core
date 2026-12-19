package com.taotao.music.ui.player

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.PlaylistAdd
import androidx.compose.material.icons.automirrored.filled.QueueMusic
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Timer
import androidx.compose.material.icons.filled.VideoLibrary
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.taotao.music.data.PlaybackHistoryEntry
import com.taotao.music.data.TencentMusicApi
import com.taotao.music.model.LyricParser
import com.taotao.music.model.Song
import com.taotao.music.player.AudioPlayer
import com.taotao.music.playerui.PlayerActions
import com.taotao.music.playerui.PlayerCompactLayout
import com.taotao.music.playerui.PlayerRepeatMode
import com.taotao.music.playerui.PlayerUiState
import com.taotao.music.playerui.theme.TaotaoSizes
import com.taotao.music.playerui.theme.TaotaoSpacing
import com.taotao.music.ui.common.FavoriteButton
import com.taotao.music.ui.common.PagerDots
import com.taotao.music.ui.common.VipBadge
import com.taotao.music.ui.theme.TaotaoCoral
import com.taotao.music.playerui.skin.CoverSkin
import com.taotao.music.playerui.skin.CoverSkinId
import com.taotao.music.playerui.skin.CoverSkinSheet
import com.taotao.music.playerui.skin.rememberCoverRotationState
import com.taotao.music.ui.player.skin.CoilCoverImageLoader
import com.taotao.music.ui.player.skin.CoverSkinStore
import android.net.Uri
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun PlayerDetailPage(
    song: Song,
    audioPlayer: AudioPlayer,
    isPlaying: Boolean,
    onBack: () -> Unit,
    onDownload: () -> Unit,
    onShare: () -> Unit,
    onTogglePlaying: () -> Unit,
    musicApi: TencentMusicApi,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    repeatMode: Int,
    onToggleRepeat: () -> Unit,
    queue: List<Song>,
    queueIndex: Int,
    onQueueItemClick: (Int) -> Unit,
    onRemoveQueueItem: (Int) -> Unit,
    onMoveQueueItem: (Int, Int) -> Unit,
    onKeepOnlyCurrent: () -> Unit,
    history: List<PlaybackHistoryEntry>,
    localSongs: List<Song>,
    onPlayHistory: (Int) -> Unit,
    onPlayLocal: (Int) -> Unit,
    onPlayNext: (Song) -> Unit,
    onAddToPlaylist: ((Song) -> Unit)? = null,
    isFavorite: (Song) -> Boolean,
    onToggleSongFavorite: (Song) -> Unit,
    favorited: Boolean,
    onToggleFavorite: () -> Unit,
    playbackQuality: Int,
    onPickQuality: () -> Unit,
    sleepTimerRemainingMs: Long,
    sleepTimerWaitingSongEnd: Boolean,
    onOpenSleepTimer: () -> Unit,
    onOpenSoundEffects: () -> Unit,
    onRefrainResolved: (Song, Long?, Long?) -> Unit,
    onOpenMv: (Song) -> Unit,
    // 歌手 / 专辑名点击跳转的宿主回调（AppPageRouter 装配到 TaotaoAppState 的跳转方法上）。
    onOpenArtist: (Song) -> Unit,
    onOpenAlbum: (Song) -> Unit,
) {
    // 播放器维护唯一进度源；拖动期间才暂存本地位置，松手立即交回播放器同步。
    var draggedPositionMs by remember(song) { mutableIntStateOf(audioPlayer.positionMs) }
    var dragging by remember(song) { mutableStateOf(false) }
    val positionMs = if (dragging) draggedPositionMs else audioPlayer.positionMs
    // 这两组状态的 remember key 必须与下面对应 LaunchedEffect 的 key 一致：
    // 解析播放地址后队列里的 Song 会被换成新副本，song 变了但 remoteId / lyricUri 没变，
    // key 不一致就会出现「状态被清空、拉取逻辑却不重跑」的空白歌词和收藏状态丢失。
    var lyricText by remember(song.lyricUri, song.remoteId, song.mid) { mutableStateOf<String?>(null) }
    var lyricWords by remember(song.lyricWordsUri, song.remoteId, song.mid) { mutableStateOf<String?>(null) }
    var refrainStartMs by remember(song) { mutableStateOf(song.refrainStartMs) }
    var refrainEndMs by remember(song) { mutableStateOf(song.refrainEndMs) }
    // 解析结果按原文缓存，避免每帧进度变化都重新解析整段歌词。
    val lyric = remember(lyricText, lyricWords) { LyricParser.parse(lyricText, lyricWords) }
    var showQueue by remember { mutableStateOf(false) }
    var showComments by remember { mutableStateOf(false) }
    // 封面皮肤：进入页面读一次本地偏好；切换即时生效并异步写回 SharedPreferences。
    val context = LocalContext.current
    val skinStore = remember { CoverSkinStore(context) }
    val imageLoader = remember { CoilCoverImageLoader() }
    var coverSkin by remember { mutableStateOf(CoverSkinId.DEFAULT) }
    var showSkinSheet by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        coverSkin = withContext(Dispatchers.IO) { skinStore.skin() }
    }
    // 时长和播放态直接读播放器暴露的状态，不再各自轮询。
    val durationMs = audioPlayer.durationMs
    val actualPlaying = audioPlayer.isPlaying
    val detailScope = rememberCoroutineScope()
    val lifecycleOwner = LocalLifecycleOwner.current
    // 宿主前台判定：桥接生命周期给共享层的旋转驱动（RESUMED 才推进动画帧）。
    var pageResumed by remember { mutableStateOf(true) }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            pageResumed = event == Lifecycle.Event.ON_RESUME
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(song.lyricUri, song.remoteId, song.mid, song.source) {
        // 离线歌曲的行级与逐字时间轴分别存成两个文件，两个都要读 ——
        // 早先这里只读一个文本文件，离线播放于是永远没有逐字高亮。
        val loaded = runCatching {
            withContext(Dispatchers.IO) {
                val lyricUri = song.lyricUri
                if (lyricUri?.startsWith("file:") == true) {
                    val text = Uri.parse(lyricUri).path?.let(::File)?.takeIf(File::isFile)?.readText()
                    val words = song.lyricWordsUri
                        ?.let { Uri.parse(it).path }
                        ?.let(::File)?.takeIf(File::isFile)?.readText()
                    text to words
                } else if (song.remoteId?.let { it > 0L } == true || !song.mid.isNullOrBlank()) {
                    val rich = musicApi.requestRichLyric(song)
                    rich.lrc to rich.yrc
                } else {
                    null to null
                }
            }
        }.getOrElse { null to null }
        lyricText = loaded.first
        lyricWords = loaded.second
    }
    LaunchedEffect(song.remoteId, song.source, song.refrainStartMs, song.refrainEndMs) {
        if (refrainStartMs == null || refrainEndMs == null) {
            val refreshed = withContext(Dispatchers.IO) {
                runCatching { musicApi.requestSongInfoForPlayback(song) }.getOrNull()
            }
            // 只在真的拉到区间时才覆盖：上游没给的不能把本地已有的非空值写成 null。
            // 拉到后回写全局队列，迷你播放器与冷启动恢复才不会丢标记；
            // 父级换入带区间的新 song 实例后，上面的 remember(song) 会自动带上新值。
            if (refreshed != null && (refreshed.refrainStartMs != null || refreshed.refrainEndMs != null)) {
                refrainStartMs = refreshed.refrainStartMs
                refrainEndMs = refreshed.refrainEndMs
                onRefrainResolved(song, refreshed.refrainStartMs, refreshed.refrainEndMs)
            }
        }
    }
    // positionMs 是本次组合从播放器 State 读取出的普通值，不能再放进无 key 的
    // remember/derivedStateOf：那会把首次进入页面时的数值闭包起来，后续进度不再刷新。
    // 时间文字只按秒显示，直接计算即可；Compose 只会在播放器位置更新时重新组合。
    val positionSeconds = positionMs / 1000

    /** 本地文件与云端流的处理处处不同，取一次给下面复用。 */
    val isLocalFile = song.audioUri?.startsWith("file:") == true

    /**
     * 界面上显示的音质。
     *
     * 本地文件取下载时记下的实际档位；云端流从占位地址里解析出请求的档位。
     * 两者都拿不到时退回全局默认值 —— 只发生在旧版本下载的、没记音质的歌上。
     */
    val displayedQuality = when {
        isLocalFile -> song.localQuality ?: playbackQuality
        else -> song.audioUri?.let { TencentMusicApi.parsePlaceholder(it)?.second } ?: playbackQuality
    }
    // 歌手 / 专辑名点击跳转回调（外层门槛）：只有歌曲带音源内 ID（目前酷我搜索结果下发）
    // 才把回调交给头部组件；组件内还会复查一次 ID（双门槛的第二道），ID 缺失时保持纯文本。
    val onArtistClick: (() -> Unit)? = song.artistId?.let { { onOpenArtist(song) } }
    val onAlbumClick: (() -> Unit)? = song.albumId?.let { { onOpenAlbum(song) } }
    // 详情页与歌词页做成左右两页，但只有中间区域参与滑动：
    // 顶栏、歌名、进度条和播放控制留在外层，切到歌词页时仍然可见可操作。
    val pagerState = rememberPagerState(pageCount = { 2 })

    /**
     * 封面旋转。
     *
     * 三个停止条件都必须有：暂停时停、页面不在前台时停、**滑到歌词页时也要停**。
     * 少了最后一个，用户看歌词的整段时间里这个动画仍在每 16 毫秒请求一帧，
     * 而封面那一页已经被 pager 销毁 —— 驱动的是一个没人读的值，纯耗电。
     * 驱动逻辑已沉到共享层 [rememberCoverRotationState]，此处只接入。
     */
    val coverRotation = rememberCoverRotationState(
        isPlaying = isPlaying,
        active = pageResumed,
        onCoverPage = { pagerState.settledPage == 0 },
        restartKey = remember(song.remoteId, song.audioUri) { song.remoteId to song.audioUri },
    )
    // 在歌词页按返回先回到封面页，而不是直接关掉整个详情页。
    // 这个 BackHandler 比主页面里那个更深，启用时优先生效。
    BackHandler(enabled = pagerState.currentPage > 0) {
        detailScope.launch { pagerState.animateScrollToPage(0) }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = TaotaoSpacing.screenHorizontal)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = TaotaoSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) { Icon(Icons.Default.KeyboardArrowDown, "收起") }
            IconButton(onClick = { showSkinSheet = true }) {
                Icon(Icons.Default.Palette, "封面皮肤")
            }
            Text(
                if (pagerState.currentPage == 1) "歌词" else "正在播放",
                modifier = Modifier.weight(1f),
                fontWeight = FontWeight.Bold,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            )
            TextButton(
                onClick = onOpenSleepTimer,
                contentPadding = PaddingValues(horizontal = TaotaoSpacing.xxs),
            ) {
                Icon(Icons.Default.Timer, "定时关闭", modifier = Modifier.size(TaotaoSizes.iconSm))
                Spacer(Modifier.width(TaotaoSpacing.xxs))
                Text(
                    when {
                        // 到期后等当前歌播完的阶段：倒计时已归零，改说清楚还不会立刻停。
                        sleepTimerWaitingSongEnd -> "本首结束后停止"
                        sleepTimerRemainingMs > 0L -> "剩余 ${formatSleepTimerRemaining(sleepTimerRemainingMs)}"
                        else -> "定时关闭"
                    },
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        HorizontalPager(
            state = pagerState,
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) { page ->
            if (page == 1) {
                LyricPane(
                    lyric = lyric,
                    positionMs = positionMs,
                    onSeek = { target ->
                        draggedPositionMs = target
                        audioPlayer.seekTo(target)
                    },
                )
            } else {
                // 封面按可用空间取尺寸，固定 292dp 在小屏上会把下方控制区挤出屏幕。
                // 皮肤控件（默认黑胶唱片机）沿用原封面的尺寸预算；各皮肤的封面占比
                // 由各自实现决定（如黑胶缩为盘径的 0.68，空出的环带画声槽与高光）。
                BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    val coverSize = minOf(maxWidth, maxHeight) * 0.86f
                    CoverSkin(
                        skin = coverSkin,
                        coverUri = song.coverUri,
                        fallbackColor = Color(song.color),
                        isPlaying = isPlaying,
                        rotationDegrees = coverRotation.degrees,
                        discSize = coverSize,
                        imageLoader = imageLoader,
                    )
                }
            }
        }
        PagerDots(
            current = pagerState.currentPage,
            total = 2,
            modifier = Modifier.align(Alignment.CenterHorizontally).padding(vertical = TaotaoSpacing.sm),
        )
        PlayerCompactLayout(
            state = PlayerUiState(
                song = song,
                isPlaying = actualPlaying,
                positionMs = positionMs.toLong(),
                durationMs = durationMs.toLong(),
                refrainStartMs = refrainStartMs,
                refrainEndMs = refrainEndMs,
                repeatMode = when (repeatMode) {
                    androidx.media3.common.Player.REPEAT_MODE_ONE -> PlayerRepeatMode.ONE
                    androidx.media3.common.Player.REPEAT_MODE_ALL -> PlayerRepeatMode.ALL
                    else -> PlayerRepeatMode.OFF
                },
            ),
            actions = PlayerActions(
                onTogglePlaying = onTogglePlaying,
                onSeek = { target -> dragging = true; draggedPositionMs = target.toInt() },
                onSeekFinished = {
                    audioPlayer.seekTo(draggedPositionMs)
                    dragging = false
                },
                onToggleRepeat = onToggleRepeat,
                onPrevious = onPrevious,
                onNext = onNext,
            ),
            positionLabel = formatTime(positionSeconds * 1000),
            durationLabel = formatTime(durationMs).takeIf { durationMs > 0 } ?: "--:--",
            titleTrailingContent = {
                if (song.vip) VipBadge(Modifier.padding(start = TaotaoSpacing.xs))
            },
            metadataTrailingContent = {
                if (song.remoteId?.let { it > 0L } == true || !song.mid.isNullOrBlank()) {
                    // 本地文件也要显示音质；本地换档要重新下载，因此只让在线歌曲可点。
                    QualityChip(
                        quality = displayedQuality,
                        modifier = Modifier.padding(start = TaotaoSpacing.sm),
                        local = isLocalFile,
                        onClick = onPickQuality.takeIf { !isLocalFile },
                    )
                }
            },
            // 「歌手 · 专辑」信息行点击跳转：回调已按歌曲 ID 做过外层门槛（见上），
            // 组件内对回调与 ID 的双门槛兜底保证其他音源的外观与现状一致。
            onArtistClick = onArtistClick,
            onAlbumClick = onAlbumClick,
            // 顶栏只保留收藏：分享、加入歌单、下载都挪到进度条上方的快捷操作行，
            // 否则三个按钮加上 VIP 角标和音质标签，长歌名会被压到只显示一两个字。
            headerActions = {
                FavoriteButton(
                    favorited = favorited,
                    onClick = onToggleFavorite,
                    enabled = song.remoteId?.let { it > 0L } == true || !song.mid.isNullOrBlank(),
                )
            },
            quickActions = {
                // 按可用宽度均分，避免新增入口后固定间距把窄屏操作挤出边界。
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                    IconButton(onClick = onOpenSoundEffects) {
                        Icon(
                            Icons.Default.GraphicEq,
                            "播放音效",
                            tint = if (audioPlayer.soundEffectsSettings.hasActiveEffects) TaotaoCoral else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    // 已下载的歌不提供可点却无效果的下载入口，只留一个对勾说明在放本地文件。
                    IconButton(onClick = onDownload, enabled = !isLocalFile) {
                        Icon(
                            if (isLocalFile) Icons.Default.CheckCircle else Icons.Default.Download,
                            if (isLocalFile) "已下载" else "下载歌曲",
                            tint = if (isLocalFile) MaterialTheme.colorScheme.onSurfaceVariant else TaotaoCoral,
                        )
                    }
                    IconButton(onClick = onShare) {
                        Icon(Icons.Default.Share, "分享歌曲", tint = TaotaoCoral)
                    }
                    if (song.source == TencentMusicApi.SEARCH_SOURCE_KUWO && song.remoteId?.let { it > 0L } == true) {
                        IconButton(onClick = { showComments = true }) {
                            Icon(Icons.Default.ChatBubbleOutline, "查看评论", tint = TaotaoCoral)
                        }
                    }
                    if (song.source == TencentMusicApi.SEARCH_SOURCE_KUWO && song.remoteId?.let { it > 0L } == true) {
                        // MV 拉取与播放都交给独立的 MV 播放页，这里只负责跳转。
                        IconButton(onClick = { onOpenMv(song) }) {
                            Icon(Icons.Default.VideoLibrary, "播放 MV", tint = TaotaoCoral)
                        }
                    }
                    // 本地文件仍保留远端身份，可以和在线播放歌曲一样加入云端歌单。
                    if (
                        onAddToPlaylist != null &&
                        (song.remoteId?.let { it > 0L } == true || !song.mid.isNullOrBlank())
                    ) {
                        IconButton(onClick = { onAddToPlaylist(song) }) {
                            Icon(Icons.AutoMirrored.Filled.PlaylistAdd, "加入歌单", tint = TaotaoCoral)
                        }
                    }
                }
            },
            controlTrailingContent = {
                IconButton(onClick = { showQueue = true }) {
                    Icon(Icons.AutoMirrored.Filled.QueueMusic, "播放队列", tint = if (queue.isEmpty()) MaterialTheme.colorScheme.onSurfaceVariant else TaotaoCoral)
                }
            },
        )
        Spacer(Modifier.height(TaotaoSpacing.md))
    }
    if (showSkinSheet) {
        CoverSkinSheet(
            current = coverSkin,
            imageLoader = imageLoader,
            onDismiss = { showSkinSheet = false },
            onSelect = { picked ->
                showSkinSheet = false
                coverSkin = picked
                skinStore.setSkin(picked)
            },
        )
    }
    if (showQueue) {
        PlaybackQueueSheet(
            queue = queue,
            currentIndex = queueIndex,
            onDismiss = { showQueue = false },
            onItemClick = { index ->
                showQueue = false
                onQueueItemClick(index)
            },
            repeatMode = repeatMode,
            onCycleRepeat = onToggleRepeat,
            onRemoveItem = onRemoveQueueItem,
            onMoveItem = onMoveQueueItem,
            onKeepOnlyCurrent = onKeepOnlyCurrent,
            history = history,
            localSongs = localSongs,
            onPlayHistory = onPlayHistory,
            onPlayLocal = onPlayLocal,
            onPlayNext = onPlayNext,
            isFavorite = isFavorite,
            onToggleFavorite = onToggleSongFavorite,
            // 队列里的歌与头部一样可跳歌手 / 专辑主页（状态层会先收起详情页再开目标页）。
            onOpenArtistPage = onOpenArtist,
            onOpenAlbumPage = onOpenAlbum,
        )
    }
    if (showComments) {
        SongCommentsSheet(
            song = song,
            musicApi = musicApi,
            onDismiss = { showComments = false },
        )
    }
}
