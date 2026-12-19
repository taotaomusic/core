package com.taotao.music.ui.player

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.taotao.music.data.TencentMusicApi
import com.taotao.music.model.Song
import com.taotao.music.playerui.theme.TaotaoMiuixTheme
import com.taotao.music.playerui.theme.TaotaoSpacing
import com.taotao.music.ui.theme.TaotaoCoral
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import top.yukonga.miuix.kmp.window.WindowBottomSheet

/** 波点单曲评论只读预览，不提供发布、点赞或回复交互。 */
@Composable
internal fun SongCommentsSheet(
    song: Song,
    musicApi: TencentMusicApi,
    onDismiss: () -> Unit,
) {
    var comments by remember(song.source, song.remoteId) { mutableStateOf(emptyList<TencentMusicApi.SongComment>()) }
    var total by remember(song.source, song.remoteId) { mutableStateOf(0) }
    var page by remember(song.source, song.remoteId) { mutableStateOf(1) }
    var hasMore by remember(song.source, song.remoteId) { mutableStateOf(false) }
    var loading by remember(song.source, song.remoteId) { mutableStateOf(true) }
    var loadingMore by remember(song.source, song.remoteId) { mutableStateOf(false) }
    var error by remember(song.source, song.remoteId) { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(song.source, song.remoteId) {
        loading = true
        error = null
        val result = withContext(Dispatchers.IO) {
            runCatching { musicApi.requestSongComments(song, page = 1) }
        }
        result.onSuccess { response ->
            comments = response.comments
            total = response.total
            page = response.page
            hasMore = response.hasMore
        }.onFailure { failure ->
            error = failure.message?.takeIf(String::isNotBlank) ?: "评论暂时无法加载"
        }
        loading = false
    }

    TaotaoMiuixTheme {
        WindowBottomSheet(show = true, title = "歌曲评论", onDismissRequest = onDismiss) {
            Column(Modifier.fillMaxWidth()) {
                Text(
                    text = "${song.title} · ${if (total > 0) "$total 条评论" else "评论预览"}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    modifier = Modifier.padding(bottom = TaotaoSpacing.sm),
                )
                when {
                    loading -> Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp),
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(24.dp), color = TaotaoCoral, strokeWidth = 2.dp)
                    }
                    comments.isEmpty() && error != null -> Text(
                        text = error.orEmpty(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp),
                    )
                    comments.isEmpty() -> Text(
                        text = "暂时没有评论",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp),
                    )
                    else -> LazyColumn(
                        modifier = Modifier.fillMaxWidth().heightIn(min = 160.dp, max = 440.dp),
                        verticalArrangement = Arrangement.spacedBy(TaotaoSpacing.md),
                    ) {
                        if (error != null) {
                            item(key = "load-error") {
                                Text(error.orEmpty(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        itemsIndexed(comments, key = { index, comment -> "${comment.id}-$index" }) { _, comment ->
                            Column(Modifier.fillMaxWidth()) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (comment.avatarUrl.isBlank()) {
                                        Icon(
                                            Icons.Default.AccountCircle,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.size(32.dp),
                                        )
                                    } else {
                                        AsyncImage(
                                            model = comment.avatarUrl,
                                            contentDescription = "${comment.userName}的头像",
                                            modifier = Modifier.size(32.dp).clip(CircleShape),
                                        )
                                    }
                                    Spacer(Modifier.width(TaotaoSpacing.xs))
                                    Column(Modifier.weight(1f)) {
                                        Text(comment.userName, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                        if (comment.createdAt.isNotBlank()) {
                                            Text(comment.createdAt, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                    }
                                    if (comment.likeCount > 0) {
                                        Text("♡ ${comment.likeCount}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                                Text(
                                    comment.content,
                                    style = MaterialTheme.typography.bodyMedium,
                                    modifier = Modifier.padding(start = 40.dp, top = TaotaoSpacing.xs),
                                )
                                if (comment.replyCount > 0) {
                                    Text(
                                        "${comment.replyCount} 条回复",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(start = 40.dp, top = TaotaoSpacing.xxs),
                                    )
                                }
                            }
                        }
                        if (hasMore) {
                            item(key = "load-more") {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                                    TextButton(
                                        enabled = !loadingMore,
                                        onClick = {
                                            scope.launch {
                                                loadingMore = true
                                                error = null
                                                val result = withContext(Dispatchers.IO) {
                                                    runCatching { musicApi.requestSongComments(song, page = page + 1) }
                                                }
                                                result.onSuccess { response ->
                                                    comments = comments + response.comments
                                                    total = response.total
                                                    page = response.page
                                                    hasMore = response.hasMore
                                                }.onFailure { failure ->
                                                    error = failure.message?.takeIf(String::isNotBlank) ?: "加载更多评论失败"
                                                }
                                                loadingMore = false
                                            }
                                        },
                                    ) {
                                        if (loadingMore) CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                                        else Text("查看更多评论")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
