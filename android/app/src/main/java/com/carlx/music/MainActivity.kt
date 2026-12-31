package com.carlx.music

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import java.util.Locale

object CarLxColors {
    val bg = Color(0xFF0E1116)
    val card = Color(0xFF171C24)
    val track = Color(0xFF2A323E)
    val text = Color(0xFFE8EDF2)
    val sub = Color(0xFF8A94A3)
    val accent = Color(0xFF3DDC97)
    val warn = Color(0xFFFFB020)
    val danger = Color(0xFFFF5C5C)
    val onAccent = Color(0xFF06231A)
}

class MainActivity : ComponentActivity() {
    private lateinit var state: AppState

    private val notifPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        state = AppState(applicationContext)
        setContent {
            CarLxTheme {
                AppScreen(state)
            }
        }
        state.boot()
        // Android 13+ 媒体通知需要 POST_NOTIFICATIONS 运行时授权
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            try {
                notifPerm.launch(Manifest.permission.POST_NOTIFICATIONS)
            } catch (_: Throwable) {
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (::state.isInitialized) state.onResume()
    }

    override fun onDestroy() {
        if (::state.isInitialized && isFinishing) state.shutdown()
        super.onDestroy()
    }
}

private val CarLxColorScheme = darkColorScheme(
    primary = CarLxColors.accent,
    onPrimary = CarLxColors.onAccent,
    background = CarLxColors.bg,
    surface = CarLxColors.card,
    onBackground = CarLxColors.text,
    onSurface = CarLxColors.text,
)

@Composable
fun CarLxTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = CarLxColorScheme, typography = Typography(), content = content)
}

private enum class Tab { SEARCH, MINE, SETTINGS }

@Composable
private fun AppScreen(state: AppState) {
    var tab by remember { mutableStateOf(Tab.SEARCH) }
    // 冷启动首帧计时（V3.0.4：目标 ≤3s）
    LaunchedEffect(Unit) { state.markFirstFrame() }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(CarLxColors.bg),
    ) {
        TopBar(state, tab) { tab = it }
        if (state.offline) OfflineBanner()
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 20.dp),
        ) {
            when (tab) {
                Tab.SEARCH -> SearchPane(state)
                Tab.MINE -> MinePane(state)
                Tab.SETTINGS -> SettingsPane(state)
            }
        }
        PlayerBar(state)
    }
    val target = state.addTarget
    if (target != null) AddToPlaylistDialog(state, target)
}

/** V3.0.4：离线态横幅（断网不白屏：本地缓存音源 + 本地收藏/歌单可读，联网自动同步） */
@Composable
private fun OfflineBanner() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(CarLxColors.warn.copy(alpha = 0.16f))
            .padding(horizontal = 14.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("⚠ 离线模式", color = CarLxColors.warn, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.width(10.dp))
        Text(
            "网络不可用：已使用本地缓存音源与收藏/歌单，联网后自动恢复同步",
            color = CarLxColors.warn.copy(alpha = 0.9f),
            fontSize = 12.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun TopBar(state: AppState, tab: Tab, onTab: (Tab) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("车载洛雪音乐", color = CarLxColors.text, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.width(10.dp))
        Pill("v${AppConfig.versionName}", CarLxColors.accent)
        Spacer(Modifier.width(8.dp))
        Text(
            if (state.sourceBusy) "音源加载中…" else "可用音源 ${state.searchableCount} 个",
            color = CarLxColors.sub,
            fontSize = 12.sp,
        )
        Spacer(Modifier.weight(1f))
        TabButton("搜索", tab == Tab.SEARCH) { onTab(Tab.SEARCH) }
        Spacer(Modifier.width(10.dp))
        TabButton("我的", tab == Tab.MINE) { onTab(Tab.MINE) }
        Spacer(Modifier.width(10.dp))
        TabButton("设置", tab == Tab.SETTINGS) { onTab(Tab.SETTINGS) }
    }
}

@Composable
private fun TabButton(text: String, active: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .background(if (active) CarLxColors.accent else CarLxColors.card)
            .clickable { onClick() }
            .padding(horizontal = 18.dp, vertical = 10.dp),
    ) {
        Text(
            text,
            color = if (active) CarLxColors.onAccent else CarLxColors.text,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun Pill(text: String, color: Color) {
    Box(
        modifier = Modifier
            .background(color.copy(alpha = 0.16f), RoundedCornerShape(999.dp))
            .padding(horizontal = 10.dp, vertical = 4.dp),
    ) {
        Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

// =====================================================================
// 搜索页
// =====================================================================

@Composable
private fun SearchPane(state: AppState) {
    Column(Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            OutlinedTextField(
                value = state.query,
                onValueChange = { state.query = it },
                modifier = Modifier.weight(1f),
                singleLine = true,
                textStyle = androidx.compose.ui.text.TextStyle(
                    color = CarLxColors.text,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Medium,
                ),
                placeholder = { Text("搜歌名 / 歌手，例如：晴天", color = CarLxColors.sub, fontSize = 16.sp) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { state.search() }),
                shape = RoundedCornerShape(14.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = CarLxColors.accent,
                    unfocusedBorderColor = CarLxColors.track,
                    cursorColor = CarLxColors.accent,
                    focusedContainerColor = CarLxColors.card,
                    unfocusedContainerColor = CarLxColors.card,
                ),
            )
            Button(
                onClick = { state.search() },
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = CarLxColors.accent,
                    contentColor = CarLxColors.onAccent,
                ),
                modifier = Modifier.height(56.dp).width(120.dp),
            ) {
                Text(if (state.searching) "搜索中…" else "搜索", fontSize = 17.sp, fontWeight = FontWeight.Bold)
            }
        }
        Spacer(Modifier.height(8.dp))
        Text(
            state.searchStatus,
            color = if (state.searching) CarLxColors.accent else CarLxColors.sub,
            fontSize = 13.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(6.dp))
        if (state.results.isEmpty() && !state.searching && state.searchHistory.isNotEmpty()) {
            SearchHistoryRow(state)
            Spacer(Modifier.height(6.dp))
        }
        if (state.results.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    if (state.sourceBusy) "正在加载音源，请稍候…" else "输入关键词开始搜索\n点结果即可播放",
                    color = CarLxColors.sub,
                    fontSize = 16.sp,
                    lineHeight = 26.sp,
                )
            }
        } else {
            LazyColumn(Modifier.fillMaxSize()) {
                items(state.results, key = { it.uid }) { song ->
                    val fav = state.isFavorite(song)
                    SongRow(
                        song = song,
                        playing = state.playingUid == song.uid,
                        isPlaying = state.isPlaying,
                        onClick = { state.playSong(song) },
                        trailing = {
                            GlyphBtn(if (fav) "♥" else "♡", if (fav) CarLxColors.danger else CarLxColors.sub) { state.toggleFavorite(song) }
                            Spacer(Modifier.width(6.dp))
                            GlyphBtn("＋", CarLxColors.accent) { state.addTarget = song }
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun SearchHistoryRow(state: AppState) {
    Column(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("搜索历史（${state.searchHistory.size}）", color = CarLxColors.sub, fontSize = 12.sp, modifier = Modifier.weight(1f))
            Text(
                "清空",
                color = CarLxColors.danger,
                fontSize = 12.sp,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { state.clearSearchHistory() }
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
        Spacer(Modifier.height(4.dp))
        Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            state.searchHistory.forEach { kw ->
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(CarLxColors.card)
                        .clickable { state.search(kw) }
                        .padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(kw, color = CarLxColors.text, fontSize = 13.sp, maxLines = 1)
                    Spacer(Modifier.width(4.dp))
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(CircleShape)
                            .clickable { state.removeSearchHistory(kw) },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("✕", color = CarLxColors.sub, fontSize = 11.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun GlyphBtn(glyph: String, color: Color, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(CarLxColors.track)
            .clickable { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Text(glyph, color = color, fontSize = 18.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun SongRow(
    song: Song,
    playing: Boolean,
    isPlaying: Boolean,
    onClick: () -> Unit,
    trailing: (@Composable () -> Unit)? = null,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(if (playing) CarLxColors.accent.copy(alpha = 0.14f) else CarLxColors.card)
            .clickable { onClick() }
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (playing) {
            Text(
                if (isPlaying) "♫" else "‖",
                color = CarLxColors.accent,
                fontSize = 18.sp,
                modifier = Modifier.width(26.dp),
            )
        } else {
            Spacer(Modifier.width(26.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(
                song.name,
                color = if (playing) CarLxColors.accent else CarLxColors.text,
                fontSize = 17.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                song.singer + (if (song.album.isNotEmpty()) " · ${song.album}" else ""),
                color = CarLxColors.sub,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (trailing != null) {
            Spacer(Modifier.width(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) { trailing() }
        }
        Spacer(Modifier.width(10.dp))
        Column(horizontalAlignment = Alignment.End) {
            Text(
                song.sourceName,
                color = CarLxColors.sub,
                fontSize = 11.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.width(110.dp),
            )
            if (song.interval.isNotEmpty()) {
                Text(song.interval, color = CarLxColors.sub, fontSize = 11.sp)
            }
        }
    }
}

// =====================================================================
// 我的（V3.0.3：收藏 / 歌单 / 播放历史，树莓派多端同步）
// =====================================================================

@Composable
private fun SubTab(text: String, active: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(if (active) CarLxColors.accent else CarLxColors.card)
            .clickable { onClick() }
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Text(text, color = if (active) CarLxColors.onAccent else CarLxColors.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun MinePane(state: AppState) {
    var sub by remember { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SubTab("收藏 ${state.favorites.size}", sub == 0) { sub = 0; state.openedPlaylistId = null }
            Spacer(Modifier.width(8.dp))
            SubTab("歌单 ${state.playlists.size}", sub == 1) { sub = 1 }
            Spacer(Modifier.width(8.dp))
            SubTab("历史 ${state.historyRows.size}", sub == 2) { sub = 2 }
            Spacer(Modifier.weight(1f))
            Text(
                state.syncStatus,
                color = if (state.syncBusy) CarLxColors.accent else CarLxColors.sub,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.height(8.dp))
        when (sub) {
            0 -> FavoritesList(state)
            1 -> PlaylistsPane(state)
            else -> HistoryList(state)
        }
    }
}

@Composable
private fun EmptyHint(text: String) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text(text, color = CarLxColors.sub, fontSize = 15.sp, lineHeight = 24.sp)
    }
}

@Composable
private fun FavoritesList(state: AppState) {
    if (state.favorites.isEmpty()) {
        EmptyHint("还没有收藏\n在搜索页点结果右侧的 ♡ 即可收藏，收藏会同步到树莓派")
        return
    }
    LazyColumn(Modifier.fillMaxSize()) {
        items(state.favorites, key = { it.key }) { item ->
            SongRow(
                song = item.song,
                playing = state.playingUid == item.song.uid,
                isPlaying = state.isPlaying,
                onClick = { state.playFavorite(item) },
                trailing = { GlyphBtn("✕", CarLxColors.sub) { state.toggleFavorite(item.song) } },
            )
        }
    }
}

@Composable
private fun PlaylistsPane(state: AppState) {
    val opened = state.openedPlaylistId?.let { id -> state.playlists.firstOrNull { it.id == id } }
    if (opened != null) {
        Column(Modifier.fillMaxSize()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SmallBtn("← 返回") { state.openedPlaylistId = null }
                Spacer(Modifier.width(10.dp))
                Text("${opened.name}（${opened.songs.size} 首）", color = CarLxColors.text, fontSize = 17.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (opened.songs.isNotEmpty()) {
                    SmallBtn("▶ 播放全部", accent = true) { state.playPlaylist(opened, 0) }
                    Spacer(Modifier.width(8.dp))
                }
                SmallBtn("删除歌单", danger = true) { state.deletePlaylist(opened.id) }
            }
            Spacer(Modifier.height(8.dp))
            if (opened.songs.isEmpty()) {
                EmptyHint("歌单还是空的\n在搜索页点结果右侧的 ＋ 把歌加进来")
            } else {
                LazyColumn(Modifier.fillMaxSize()) {
                    items(opened.songs, key = { it.uid }) { song ->
                        val idx = opened.songs.indexOfFirst { it.uid == song.uid }.coerceAtLeast(0)
                        SongRow(
                            song = song,
                            playing = state.playingUid == song.uid,
                            isPlaying = state.isPlaying,
                            onClick = { state.playPlaylist(opened, idx) },
                            trailing = { GlyphBtn("✕", CarLxColors.sub) { state.removeFromPlaylist(opened.id, song) } },
                        )
                    }
                }
            }
        }
        return
    }
    Column(Modifier.fillMaxSize()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SmallBtn("＋ 新建歌单", accent = true) { state.createPlaylist("歌单 ${state.playlists.size + 1}") }
            Spacer(Modifier.width(10.dp))
            Text("歌单歌曲只存索引，跨端可见", color = CarLxColors.sub, fontSize = 12.sp)
        }
        Spacer(Modifier.height(8.dp))
        if (state.playlists.isEmpty()) {
            EmptyHint("还没有歌单\n点上方「新建歌单」，或在搜索页点 ＋ 选「新建并加入」")
        } else {
            LazyColumn(Modifier.fillMaxSize()) {
                items(state.playlists, key = { it.id }) { pl ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 3.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(CarLxColors.card)
                            .clickable { state.openedPlaylistId = pl.id }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(pl.name, color = CarLxColors.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${pl.songs.size} 首 · 更新于 ${fmtDate(pl.updatedAt)}", color = CarLxColors.sub, fontSize = 12.sp)
                        }
                        if (pl.songs.isNotEmpty()) {
                            GlyphBtn("▶", CarLxColors.accent) { state.playPlaylist(pl, 0) }
                            Spacer(Modifier.width(6.dp))
                        }
                        GlyphBtn("🗑", CarLxColors.sub) { state.deletePlaylist(pl.id) }
                    }
                }
            }
        }
    }
}

@Composable
private fun HistoryList(state: AppState) {
    if (state.historyRows.isEmpty()) {
        EmptyHint("还没有播放历史\n成功播放一首歌后会记一笔，并同步到树莓派")
        return
    }
    Column(Modifier.fillMaxSize()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("最近播放 · 多端同步（同一首歌再次播放累加次数）", color = CarLxColors.sub, fontSize = 12.sp, modifier = Modifier.weight(1f))
            SmallBtn("清空历史", danger = true) { state.clearHistory() }
        }
        Spacer(Modifier.height(8.dp))
        LazyColumn(Modifier.fillMaxSize()) {
            items(state.historyRows, key = { it.key }) { item ->
                SongRow(
                    song = item.song,
                    playing = state.playingUid == item.song.uid,
                    isPlaying = state.isPlaying,
                    onClick = { state.playHistoryItem(item) },
                    trailing = {
                        Text("×${item.playCount} · ${fmtDate(item.playedAt)}", color = CarLxColors.sub, fontSize = 11.sp)
                    },
                )
            }
        }
    }
}

@Composable
private fun SmallBtn(text: String, accent: Boolean = false, danger: Boolean = false, onClick: () -> Unit) {
    val bg = when {
        accent -> CarLxColors.accent
        else -> CarLxColors.track
    }
    val fg = when {
        accent -> CarLxColors.onAccent
        danger -> CarLxColors.danger
        else -> CarLxColors.text
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(bg)
            .clickable { onClick() }
            .padding(horizontal = 14.dp, vertical = 9.dp),
    ) {
        Text(text, color = fg, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun AddToPlaylistDialog(state: AppState, song: Song) {
    var newName by remember(song.uid) { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = { state.addTarget = null },
        containerColor = CarLxColors.card,
        title = { Text("加入歌单：${song.name}", color = CarLxColors.text, fontSize = 17.sp, fontWeight = FontWeight.Bold) },
        text = {
            Column {
                if (state.playlists.isEmpty()) {
                    Text("还没有歌单，在下面新建一个", color = CarLxColors.sub, fontSize = 13.sp)
                } else {
                    state.playlists.forEach { pl ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    state.addToPlaylist(pl.id, song)
                                    state.addTarget = null
                                }
                                .padding(vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("♪ ${pl.name}", color = CarLxColors.text, fontSize = 16.sp, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${pl.songs.size} 首", color = CarLxColors.sub, fontSize = 12.sp)
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = newName,
                        onValueChange = { newName = it },
                        modifier = Modifier.weight(1f),
                        singleLine = true,
                        placeholder = { Text("新歌单名", color = CarLxColors.sub, fontSize = 13.sp) },
                        textStyle = androidx.compose.ui.text.TextStyle(color = CarLxColors.text, fontSize = 14.sp),
                        shape = RoundedCornerShape(10.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = CarLxColors.accent,
                            unfocusedBorderColor = CarLxColors.track,
                            cursorColor = CarLxColors.accent,
                        ),
                    )
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            state.createPlaylist(newName.ifBlank { "我的歌单" }, song)
                            state.addTarget = null
                        },
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = CarLxColors.accent, contentColor = CarLxColors.onAccent),
                    ) {
                        Text("新建并加入", fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { state.addTarget = null }) { Text("关闭", color = CarLxColors.sub) } },
    )
}

private fun fmtDate(ms: Long): String {
    if (ms <= 0) return "--"
    return java.text.SimpleDateFormat("MM-dd HH:mm", Locale.US).format(java.util.Date(ms))
}

// =====================================================================
// 底部播放栏
// =====================================================================

@Composable
private fun PlayerBar(state: AppState) {
    val active = state.playPhase != PlayPhase.IDLE
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 10.dp),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = CarLxColors.card),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    state.nowTitle,
                    color = CarLxColors.text,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    listOf(state.nowSinger, state.nowSource).filter { it.isNotEmpty() }.joinToString(" · "),
                    color = CarLxColors.sub,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (state.playStatus.isNotEmpty()) {
                    Text(
                        state.playStatus,
                        color = when (state.playPhase) {
                            PlayPhase.ERROR -> CarLxColors.danger
                            PlayPhase.PLAYING -> CarLxColors.accent
                            else -> CarLxColors.sub
                        },
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            PlayModeBtn(state)
            Spacer(Modifier.width(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                PlayerBtn("⏮", 46.dp, 18.sp) { state.playPrev() }
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier
                        .size(60.dp)
                        .clip(CircleShape)
                        .background(CarLxColors.accent)
                        .clickable { state.togglePlay() },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        if (state.isPlaying) "❚❚" else "▶",
                        color = CarLxColors.onAccent,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Spacer(Modifier.width(8.dp))
                PlayerBtn("⏭", 46.dp, 18.sp) { state.playNext() }
            }
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                LinearProgressIndicator(
                    progress = {
                        if (state.durMs > 0) (state.posMs.toFloat() / state.durMs).coerceIn(0f, 1f) else 0f
                    },
                    modifier = Modifier.fillMaxWidth().height(6.dp),
                    color = CarLxColors.accent,
                    trackColor = CarLxColors.track,
                )
                Spacer(Modifier.height(4.dp))
                Row(Modifier.fillMaxWidth()) {
                    Text(
                        if (active) "${fmtTime(state.posMs)} / ${fmtTime(state.durMs)}" else "--:-- / --:--",
                        color = CarLxColors.sub,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                    Spacer(Modifier.weight(1f))
                    Text(state.playMode.label, color = CarLxColors.accent.copy(alpha = 0.85f), fontSize = 11.sp)
                    if (state.playSourceLabel.isNotEmpty()) {
                        Spacer(Modifier.width(8.dp))
                        Text(
                            state.playSourceLabel,
                            color = CarLxColors.sub,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PlayModeBtn(state: AppState) {
    val glyph = when (state.playMode) {
        PlayMode.ORDER -> "循"
        PlayMode.SINGLE -> "单"
        PlayMode.SHUFFLE -> "随"
    }
    Box(
        modifier = Modifier
            .size(44.dp)
            .clip(CircleShape)
            .background(CarLxColors.track)
            .border(1.dp, CarLxColors.accent.copy(alpha = 0.55f), CircleShape)
            .clickable { state.cyclePlayMode() },
        contentAlignment = Alignment.Center,
    ) {
        Text(glyph, color = CarLxColors.accent, fontSize = 15.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun PlayerBtn(glyph: String, size: androidx.compose.ui.unit.Dp, fontSize: androidx.compose.ui.unit.TextUnit, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(CarLxColors.track)
            .clickable { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Text(glyph, color = CarLxColors.text, fontSize = fontSize)
    }
}

private fun fmtTime(ms: Long): String {
    val total = (ms / 1000).coerceAtLeast(0)
    return String.format(Locale.US, "%02d:%02d", total / 60, total % 60)
}

// =====================================================================
// 设置页（音源 / 更新 / 日志）
// =====================================================================

@Composable
private fun SettingsPane(state: AppState) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().height(300.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SourcesCard(state, Modifier.weight(1.1f).fillMaxHeight())
            UpdateCard(state, Modifier.weight(0.9f).fillMaxHeight())
        }
        SyncCard(state, Modifier.fillMaxWidth())
        DiagCard(state)
        SourceControlCard(state)
        NameplateCard()
        LogCard(state, Modifier.fillMaxWidth().height(140.dp))
    }
}

// =====================================================================
// V3.0.4：诊断卡片 / 音源开关与失效源 / 专属铭牌
// =====================================================================

@Composable
private fun DiagCard(state: AppState) {
    val ctx = LocalContext.current
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CarLxColors.card),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("网络与播放诊断", color = CarLxColors.text, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(10.dp))
                Text(
                    if (state.diagBusy) "正在运行${state.diagKind}…" else state.diagUploadStatus,
                    color = if (state.diagBusy) CarLxColors.accent else CarLxColors.sub,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DiagBtn("网络诊断", accent = true, enabled = !state.diagBusy) { state.runNetDiag() }
                DiagBtn("播放诊断", enabled = !state.diagBusy) { state.runPlayDiag() }
                DiagBtn("复制报告", enabled = state.diagText.isNotEmpty()) {
                    try {
                        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("carlx-diag", state.diagText))
                        Toast.makeText(ctx, "诊断报告已复制（${state.diagText.length} 字）", Toast.LENGTH_SHORT).show()
                    } catch (t: Throwable) {
                        Toast.makeText(ctx, "复制失败：${t.message ?: t.javaClass.simpleName}", Toast.LENGTH_SHORT).show()
                    }
                }
                DiagBtn("上报报告", enabled = state.diagText.isNotEmpty() && !state.diagBusy) { state.uploadDiag() }
                Text(
                    "五层：应用源站 / 自建服务 / 国内 / 国外 / 全源搜索",
                    color = CarLxColors.sub,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(8.dp))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(170.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(CarLxColors.bg)
                    .border(1.dp, CarLxColors.track, RoundedCornerShape(12.dp))
                    .padding(10.dp),
            ) {
                if (state.diagText.isEmpty()) {
                    Text(
                        "点「网络诊断」生成五层报告（应用源站 / 音源 API / 国内通道 / 国外通道 / 全源搜索实测）；\n点「播放诊断」：样本歌 → 取链 → 直连 vs 中继 实测对比。\n报告可一键复制，或上报到树莓派后台（POST /api/diag，无需令牌）。",
                        color = CarLxColors.sub,
                        fontSize = 12.sp,
                        lineHeight = 19.sp,
                    )
                } else {
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                        SelectionContainer {
                            Text(
                                state.diagText,
                                color = CarLxColors.text,
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                                lineHeight = 16.sp,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DiagBtn(text: String, accent: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    val bg = if (accent) (if (enabled) CarLxColors.accent else CarLxColors.track) else CarLxColors.track
    val fg = when {
        !enabled -> CarLxColors.sub
        accent -> CarLxColors.onAccent
        else -> CarLxColors.text
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(bg)
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 14.dp, vertical = 9.dp),
    ) {
        Text(text, color = fg, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun SourceControlCard(state: AppState) {
    var showSwitch by remember { mutableStateOf(false) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CarLxColors.card),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("音源开关与失效源", color = CarLxColors.text, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(10.dp))
                Text(
                    "脚本 ${state.scriptCount} 个 · 已关闭 ${state.disabledScriptCount} · 失效/关闭 ${state.badSources.size}",
                    color = CarLxColors.sub,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                DiagBtn("音源开关") { showSwitch = true }
            }
            Spacer(Modifier.height(6.dp))
            if (state.badSources.isEmpty()) {
                Text(
                    "暂无失效音源（黑名单 ${SourcePolicy.KNOWN_BAD_SCRIPT_BARES.size} 个脚本默认关闭；测速失败的来源自动标「接口失效」，6 小时后自动复测）",
                    color = CarLxColors.sub,
                    fontSize = 12.sp,
                    lineHeight = 18.sp,
                )
            } else {
                Column(Modifier.fillMaxWidth().heightIn(max = 150.dp).verticalScroll(rememberScrollState())) {
                    state.badSources.forEach { b ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                b.scriptName,
                                color = CarLxColors.text,
                                fontSize = 13.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.width(230.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            Pill("接口失效", CarLxColors.danger)
                            Spacer(Modifier.width(8.dp))
                            Text(
                                "${b.name}（${b.platform}）",
                                color = CarLxColors.sub,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(Modifier.width(8.dp))
                            SmallBtn("重新启用") { state.enableBadSource(b.key) }
                        }
                    }
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    "带「接口失效」徽标的来源默认不参与搜索；点「重新启用」可立即恢复（静态黑名单脚本会强制开启）。",
                    color = CarLxColors.sub,
                    fontSize = 11.sp,
                )
            }
        }
    }
    if (showSwitch) ScriptSwitchDialog(state) { showSwitch = false }
}

@Composable
private fun ScriptSwitchDialog(state: AppState, onClose: () -> Unit) {
    val enabledCount = state.scriptRows.count { it.enabled }
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = CarLxColors.card,
        title = {
            Text("音源脚本开关（$enabledCount/${state.scriptRows.size} 启用）", color = CarLxColors.text, fontSize = 17.sp, fontWeight = FontWeight.Bold)
        },
        text = {
            LazyColumn(Modifier.heightIn(max = 380.dp)) {
                items(state.scriptRows, key = { it.bare }) { row ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    row.bare,
                                    color = CarLxColors.text,
                                    fontSize = 14.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (row.knownBad) {
                                    Spacer(Modifier.width(6.dp))
                                    Pill("接口失效", CarLxColors.danger)
                                }
                            }
                            Text(
                                "${row.sources} 个来源 · ${row.platforms}",
                                color = CarLxColors.sub,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        Switch(
                            checked = row.enabled,
                            onCheckedChange = { state.toggleScriptEnabled(row.bare) },
                            colors = SwitchDefaults.colors(
                                checkedThumbColor = CarLxColors.onAccent,
                                checkedTrackColor = CarLxColors.accent,
                                uncheckedThumbColor = CarLxColors.sub,
                                uncheckedTrackColor = CarLxColors.track,
                            ),
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onClose) { Text("完成", color = CarLxColors.accent, fontWeight = FontWeight.Bold) }
        },
    )
}

/** 设置页「李杰秋专属」黄铜铭牌（F12，与 2.0.4/3.0.0 版本同一铭文） */
@Composable
private fun NameplateCard() {
    val brass = Brush.horizontalGradient(
        listOf(Color(0xFF8C6A2E), Color(0xFFE3C179), Color(0xFFB08A44), Color(0xFF7A5A24))
    )
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(brass)
            .border(2.dp, Color(0xFFF4E0A4), RoundedCornerShape(16.dp))
            .padding(horizontal = 20.dp, vertical = 14.dp),
    ) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Text("✦  ◆  ✦", color = Color(0xFF3A2A10), fontSize = 13.sp)
            Spacer(Modifier.height(2.dp))
            Text("李杰秋专属", color = Color(0xFF241907), fontSize = 26.sp, fontWeight = FontWeight.Black, letterSpacing = 4.sp)
            Spacer(Modifier.height(2.dp))
            Text("纯 DIY 定制 · 独一无二 · 仅此一台", color = Color(0xFF3A2A10), fontSize = 12.sp)
            Spacer(Modifier.height(6.dp))
            Box(Modifier.fillMaxWidth().height(1.dp).background(Color(0xFF5A4318).copy(alpha = 0.55f)))
            Spacer(Modifier.height(6.dp))
            Text(
                "NO. LSJQ-2026-1215 · HANDCRAFTED EDITION",
                color = Color(0xFF2E2109),
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
private fun SyncCard(state: AppState, modifier: Modifier = Modifier) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CarLxColors.card),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("多端同步（树莓派统一后台）", color = CarLxColors.text, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(10.dp))
                Text(
                    state.syncStatus + (if (state.syncDetail.isNotEmpty()) " · ${state.syncDetail}" else ""),
                    color = if (state.syncBusy) CarLxColors.accent else CarLxColors.sub,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = state.syncToken,
                    onValueChange = { state.updateSyncToken(it) },
                    modifier = Modifier.weight(1f),
                    singleLine = true,
                    placeholder = { Text("同步令牌 X-Carlx-Token（树莓派 CARLX_TOKEN，可留空）", color = CarLxColors.sub, fontSize = 12.sp) },
                    textStyle = androidx.compose.ui.text.TextStyle(color = CarLxColors.text, fontSize = 13.sp),
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = CarLxColors.accent,
                        unfocusedBorderColor = CarLxColors.track,
                        cursorColor = CarLxColors.accent,
                        focusedContainerColor = CarLxColors.bg,
                        unfocusedContainerColor = CarLxColors.bg,
                    ),
                )
                Button(
                    onClick = { state.syncNow(true) },
                    enabled = !state.syncBusy,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = CarLxColors.accent,
                        contentColor = CarLxColors.onAccent,
                        disabledContainerColor = CarLxColors.track,
                        disabledContentColor = CarLxColors.sub,
                    ),
                    modifier = Modifier.height(44.dp),
                ) {
                    Text(if (state.syncBusy) "同步中…" else "立即同步", fontSize = 14.sp, fontWeight = FontWeight.Bold)
                }
                SmallBtn("音质 ${state.quality}") { state.cycleQuality() }
                Text("自动同步", color = CarLxColors.sub, fontSize = 12.sp)
                Switch(
                    checked = state.syncAuto,
                    onCheckedChange = { state.updateSyncAuto(it) },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = CarLxColors.onAccent,
                        checkedTrackColor = CarLxColors.accent,
                        uncheckedThumbColor = CarLxColors.sub,
                        uncheckedTrackColor = CarLxColors.track,
                    ),
                )
            }
        }
    }
}

@Composable
private fun StatRow(label: String, value: String, valueColor: Color = CarLxColors.text) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = CarLxColors.sub, fontSize = 13.sp, modifier = Modifier.weight(1f))
        Text(value, color = valueColor, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun SourcesCard(state: AppState, modifier: Modifier = Modifier) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CarLxColors.card),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp)
                .verticalScroll(rememberScrollState()),
        ) {
            Text("音源引擎（QuickJS 沙箱）", color = CarLxColors.text, fontSize = 16.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            val ok = (state.loadStat?.sources ?: 0) > 0
            Text(
                state.sourcePhase,
                color = if (ok) CarLxColors.accent else CarLxColors.sub,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(6.dp))
            LinearProgressIndicator(
                progress = { if (state.sourceBusy) state.sourceProgress else 1f },
                modifier = Modifier.fillMaxWidth().height(6.dp),
                color = CarLxColors.accent,
                trackColor = CarLxColors.track,
            )
            Spacer(Modifier.height(8.dp))
            val st = state.loadStat
            if (st == null) {
                Text(if (state.sourceBusy) "正在加载，请稍候…" else "尚未加载", color = CarLxColors.sub, fontSize = 13.sp)
            } else {
                StatRow("脚本总数", st.total.toString())
                StatRow("执行成功", st.loaded.toString())
                StatRow("注册成功", st.registeredScripts.toString())
                StatRow("可用来源", st.sources.toString(), if (st.sources > 0) CarLxColors.accent else CarLxColors.danger)
                StatRow("可搜索来源", state.searchableCount.toString())
                StatRow("跳过危险脚本", st.skipped.size.toString(), if (st.skipped.isEmpty()) CarLxColors.text else CarLxColors.warn)
                StatRow("加载失败", st.failed.size.toString(), if (st.failed.isEmpty()) CarLxColors.text else CarLxColors.warn)
                st.failed.take(2).forEach { f ->
                    Text(
                        "· ${f.name.take(22)} — ${f.message.take(46)}",
                        color = CarLxColors.danger,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
            Button(
                onClick = { state.reloadSources(true) },
                enabled = !state.sourceBusy,
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = CarLxColors.accent,
                    contentColor = CarLxColors.onAccent,
                    disabledContainerColor = CarLxColors.track,
                    disabledContentColor = CarLxColors.sub,
                ),
                modifier = Modifier.fillMaxWidth().height(44.dp),
            ) {
                Text(if (state.sourceBusy) "正在加载音源…" else "重新加载音源", fontSize = 15.sp, fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun UpdateCard(state: AppState, modifier: Modifier = Modifier) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CarLxColors.card),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp)
                .verticalScroll(rememberScrollState()),
        ) {
            Text("在线自动更新", color = CarLxColors.text, fontSize = 16.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            Text("当前 v${AppConfig.versionName}（${AppConfig.versionCode}）", color = CarLxColors.sub, fontSize = 12.sp)
            Spacer(Modifier.height(2.dp))
            Text(
                state.updateMessage,
                color = when {
                    state.updateAvailable -> CarLxColors.warn
                    state.downloadedApk != null -> CarLxColors.accent
                    else -> CarLxColors.text
                },
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (state.updateSource.isNotEmpty() && state.updateAvailable) {
                Text("清单来源：${state.updateSource}", color = CarLxColors.sub, fontSize = 11.sp)
            }
            if (state.downloadBusy || state.downloadProgress >= 0f) {
                Spacer(Modifier.height(6.dp))
                LinearProgressIndicator(
                    progress = { state.downloadProgress.coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth().height(6.dp),
                    color = CarLxColors.accent,
                    trackColor = CarLxColors.track,
                )
                if (state.downloadText.isNotEmpty()) {
                    Spacer(Modifier.height(2.dp))
                    Text(state.downloadText, color = CarLxColors.sub, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { state.checkUpdate(false) },
                    enabled = !state.updateChecking && !state.downloadBusy,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = CarLxColors.track,
                        contentColor = CarLxColors.text,
                        disabledContainerColor = CarLxColors.track,
                        disabledContentColor = CarLxColors.sub,
                    ),
                    modifier = Modifier.height(42.dp),
                ) {
                    Text(if (state.updateChecking) "检查中…" else "检查更新", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
                if (state.updateAvailable && state.downloadedApk == null && !state.downloadBusy) {
                    Button(
                        onClick = { state.startDownload(true) },
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = CarLxColors.accent,
                            contentColor = CarLxColors.onAccent,
                        ),
                        modifier = Modifier.height(42.dp),
                    ) {
                        Text("下载并安装 v${state.updateInfo?.version ?: ""}", fontSize = 14.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                }
                if (state.downloadedApk != null && !state.downloadBusy) {
                    Button(
                        onClick = { state.installNow() },
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = CarLxColors.accent,
                            contentColor = CarLxColors.onAccent,
                        ),
                        modifier = Modifier.height(42.dp),
                    ) {
                        Text("立即安装 v${state.updateInfo?.version ?: ""}", fontSize = 14.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                }
            }
            Spacer(Modifier.height(4.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("发现新版本自动下载并校验", color = CarLxColors.sub, fontSize = 12.sp, modifier = Modifier.weight(1f))
                Switch(
                    checked = state.autoDownload,
                    onCheckedChange = { state.updateAutoDownload(it) },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = CarLxColors.onAccent,
                        checkedTrackColor = CarLxColors.accent,
                        uncheckedThumbColor = CarLxColors.sub,
                        uncheckedTrackColor = CarLxColors.track,
                    ),
                )
            }
            if (state.installMessage.isNotEmpty()) {
                Text(state.installMessage, color = CarLxColors.warn, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            if (state.updateErrors.isNotEmpty() && !state.updateAvailable) {
                Text(
                    "明细：${state.updateErrors}",
                    color = CarLxColors.sub,
                    fontSize = 10.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun LogCard(state: AppState, modifier: Modifier = Modifier) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = CarLxColors.card),
    ) {
        Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 10.dp)) {
            Text("运行日志", color = CarLxColors.text, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            val lines = state.logs.takeLast(7)
            if (lines.isEmpty()) {
                Text("暂无日志", color = CarLxColors.sub, fontSize = 12.sp)
            }
            lines.forEach { line ->
                Text(
                    line,
                    color = CarLxColors.sub,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
