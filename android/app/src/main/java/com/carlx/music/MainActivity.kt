package com.carlx.music

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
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

private enum class Tab { SEARCH, SETTINGS }

@Composable
private fun AppScreen(state: AppState) {
    var tab by remember { mutableStateOf(Tab.SEARCH) }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(CarLxColors.bg),
    ) {
        TopBar(state, tab) { tab = it }
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 20.dp),
        ) {
            when (tab) {
                Tab.SEARCH -> SearchPane(state)
                Tab.SETTINGS -> SettingsPane(state)
            }
        }
        PlayerBar(state)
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
        TabButton("音源 · 更新", tab == Tab.SETTINGS) { onTab(Tab.SETTINGS) }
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
                    SongRow(
                        song = song,
                        playing = state.playingUid == song.uid,
                        isPlaying = state.isPlaying,
                        onClick = { state.playSong(song) },
                    )
                }
            }
        }
    }
}

@Composable
private fun SongRow(song: Song, playing: Boolean, isPlaying: Boolean, onClick: () -> Unit) {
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
                    if (state.playSourceLabel.isNotEmpty()) {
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
            modifier = Modifier.fillMaxWidth().height(330.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SourcesCard(state, Modifier.weight(1.1f).fillMaxHeight())
            UpdateCard(state, Modifier.weight(0.9f).fillMaxHeight())
        }
        LogCard(state, Modifier.fillMaxWidth().height(150.dp))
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
