package com.carlx.music

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

object CarLxColors {
    val bg = Color(0xFF0E1116)
    val card = Color(0xFF171C24)
    val track = Color(0xFF2A323E)
    val text = Color(0xFFE8EDF2)
    val sub = Color(0xFF8A94A3)
    val accent = Color(0xFF3DDC97)
    val warn = Color(0xFFFFB020)
    val danger = Color(0xFFFF5C5C)
}

class MainActivity : ComponentActivity() {
    private lateinit var state: AppState

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        state = AppState(applicationContext)
        setContent {
            CarLxTheme {
                HomeScreen(state)
            }
        }
        state.boot()
    }

    override fun onResume() {
        super.onResume()
        if (::state.isInitialized) state.onResume()
    }
}

private val CarLxColorScheme = darkColorScheme(
    primary = CarLxColors.accent,
    onPrimary = Color(0xFF06231A),
    background = CarLxColors.bg,
    surface = CarLxColors.card,
    onBackground = CarLxColors.text,
    onSurface = CarLxColors.text,
)

@Composable
fun CarLxTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = CarLxColorScheme, typography = Typography(), content = content)
}

@Composable
private fun HomeScreen(state: AppState) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(CarLxColors.bg)
            .padding(horizontal = 22.dp, vertical = 14.dp),
    ) {
        Header()
        Spacer(Modifier.height(12.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            SourcesCard(state, Modifier.weight(1.1f).fillMaxHeight())
            UpdateCard(state, Modifier.weight(0.9f).fillMaxHeight())
        }
        Spacer(Modifier.height(12.dp))
        LogCard(state, Modifier.fillMaxWidth().height(150.dp))
    }
}

@Composable
private fun Header() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("车载洛雪音乐", color = CarLxColors.text, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.width(12.dp))
        Pill("原生版 v${AppConfig.versionName}", CarLxColors.accent)
        Spacer(Modifier.width(8.dp))
        Pill("Kotlin + QuickJS", CarLxColors.sub)
        Spacer(Modifier.weight(1f))
        Text("技术路线 B · 车机横屏", color = CarLxColors.sub, fontSize = 12.sp)
    }
}

@Composable
private fun Pill(text: String, color: Color) {
    Box(
        modifier = Modifier
            .background(color.copy(alpha = 0.16f), RoundedCornerShape(999.dp))
            .padding(horizontal = 10.dp, vertical = 4.dp),
    ) {
        Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.Medium)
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
                StatRow(
                    "可用来源",
                    st.sources.toString(),
                    if (st.sources > 0) CarLxColors.accent else CarLxColors.danger,
                )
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
                    contentColor = Color(0xFF06231A),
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
                            contentColor = Color(0xFF06231A),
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
                            contentColor = Color(0xFF06231A),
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
                        checkedThumbColor = Color(0xFF06231A),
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
