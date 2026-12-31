package com.carlx.music

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 界面状态与业务动作（V3.0.1）
 * - 音源：拉索引 → QuickJS 沙箱加载 → 展示统计
 * - 更新：多源取最高版本 → 应用内下载（断点续传）→ SHA256 + 签名校验 → 拉起安装器
 */
class AppState(private val app: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val prefs = app.getSharedPreferences("carlx_native", Context.MODE_PRIVATE)
    private var engine: SourceEngine? = null

    var sourceBusy by mutableStateOf(false)
    var sourcePhase by mutableStateOf("等待开始")
    var sourceProgress by mutableStateOf(0f)
    var loadStat by mutableStateOf<SourceEngine.LoadStat?>(null)

    val logs = mutableStateListOf<String>()

    var updateChecking by mutableStateOf(false)
    var updateMessage by mutableStateOf("尚未检查")
    var updateSource by mutableStateOf("")
    var updateAvailable by mutableStateOf(false)
    var updateInfo by mutableStateOf<Updater.UpdateInfo?>(null)
    var updateErrors by mutableStateOf("")

    var downloadBusy by mutableStateOf(false)
    var downloadProgress by mutableStateOf(-1f)
    var downloadText by mutableStateOf("")
    var downloadedApk by mutableStateOf<File?>(null)
    var installMessage by mutableStateOf("")
    private var pendingInstall by mutableStateOf(false)
    var autoDownload by mutableStateOf(prefs.getBoolean("auto_download", true))

    private fun ui(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
    }

    private fun bg(block: () -> Unit) {
        Thread(block, "carlx-bg").start()
    }

    private fun log(msg: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        ui {
            if (logs.size >= 200) logs.removeAt(0)
            logs.add("$ts  $msg")
        }
    }

    fun boot() {
        log("启动 v${AppConfig.versionName}（versionCode ${AppConfig.versionCode}）· 原生版")
        reloadSources(forceIndex = false)
        checkUpdate(silent = true)
    }

    // ---------------- 音源 ----------------

    fun reloadSources(forceIndex: Boolean = true) {
        if (sourceBusy) return
        sourceBusy = true
        sourceProgress = 0f
        loadStat = null
        sourcePhase = "拉取音源索引…"
        log(if (forceIndex) "重新加载音源（刷新索引）" else "开始加载音源")
        bg {
            try {
                val idx = SourceRepository.fetchIndex(app, forceIndex)
                idx.errors.forEach { log("索引: $it") }
                if (idx.files.isEmpty()) {
                    ui {
                        sourcePhase = "音源索引获取失败（网络不可用）"
                        sourceBusy = false
                    }
                    return@bg
                }
                log("音源清单 ${idx.files.size} 个脚本 · 来源 ${AppConfig.shortName(idx.base)}${if (idx.fromCache) "（本地缓存）" else ""}")
                val eng = SourceEngine(app)
                val stat = eng.loadAll(
                    files = idx.files,
                    fetch = { name -> SourceRepository.fetchScript(app, idx.base, name, false) },
                    onProgress = { p ->
                        val ratio = if (p.total > 0) p.done.toFloat() / p.total else 0f
                        ui {
                            sourceProgress = ratio.coerceIn(0f, 1f)
                            sourcePhase = "加载音源 ${p.done}/${p.total} · ${p.name}"
                        }
                    },
                )
                val old = engine
                engine = eng
                try {
                    old?.close()
                } catch (_: Throwable) {
                }
                eng.drainLogs().filter { it.startsWith("[E]") || it.startsWith("[W]") }.take(10).forEach { log(it) }
                ui {
                    loadStat = stat
                    sourceProgress = 1f
                    sourceBusy = false
                    sourcePhase = if (stat.sources > 0) "就绪：${stat.sources} 个来源可用" else "加载完成，但无可用来源"
                }
                log("音源加载完成：脚本 ${stat.total} · 执行成功 ${stat.loaded} · 注册成功 ${stat.registeredScripts} · 可用来源 ${stat.sources} · 跳过危险脚本 ${stat.skipped.size} · 失败 ${stat.failed.size}")
                stat.failed.take(5).forEach { log("失败: ${it.name} [${it.error}] ${it.message.take(80)}") }
            } catch (t: Throwable) {
                log("音源加载异常：${t.message ?: t.javaClass.simpleName}")
                ui {
                    sourcePhase = "加载异常：" + (t.message ?: t.javaClass.simpleName)
                    sourceBusy = false
                }
            }
        }
    }

    // ---------------- 更新 ----------------

    fun checkUpdate(silent: Boolean = false) {
        if (updateChecking) return
        updateChecking = true
        if (!silent) {
            updateMessage = "正在检查更新…"
            updateErrors = ""
        }
        bg {
            val r = try {
                Updater.check()
            } catch (t: Throwable) {
                Updater.CheckResult(null, "", listOf(t.message ?: t.javaClass.simpleName))
            }
            ui {
                updateChecking = false
                updateErrors = r.errors.joinToString("；")
                val info = r.info
                if (info == null) {
                    updateMessage = "检查失败：网络不可用，可稍后重试"
                    updateAvailable = false
                    log("检查更新失败：${r.errors.joinToString("；").take(160)}")
                } else {
                    updateInfo = info
                    updateSource = r.source
                    updateAvailable = r.hasUpdate
                    updateMessage = if (r.hasUpdate) {
                        "发现新版本 v${info.version}（当前 v${AppConfig.versionName}）"
                    } else {
                        "已是最新版本（v${AppConfig.versionName}）"
                    }
                    log("检查更新：远端 v${info.version}(${info.versionCode}) 来自 ${r.source} → ${if (r.hasUpdate) "有更新" else "已最新"}")
                    if (r.hasUpdate && autoDownload && downloadedApk == null && !downloadBusy) {
                        startDownload(autoInstall = false)
                    }
                }
            }
        }
    }

    fun updateAutoDownload(v: Boolean) {
        autoDownload = v
        prefs.edit().putBoolean("auto_download", v).apply()
    }

    fun startDownload(autoInstall: Boolean) {
        if (downloadBusy) return
        val info = updateInfo ?: return
        downloadBusy = true
        downloadProgress = 0f
        downloadText = "准备下载 v${info.version}…"
        installMessage = ""
        pendingInstall = false
        log("开始下载更新包 v${info.version}")
        bg {
            try {
                val out = Updater.downloadApk(
                    ctx = app,
                    info = info,
                    onProgress = { done, total ->
                        ui {
                            downloadProgress = if (total > 0) (done.toFloat() / total).coerceIn(0f, 1f) else 0f
                            downloadText = "下载中 ${fmtBytes(done)}" + (if (total > 0) " / ${fmtBytes(total)}（${done * 100 / total}%）" else "")
                        }
                    },
                    onStatus = { s -> ui { downloadText = s } },
                )
                ui {
                    downloadBusy = false
                    downloadProgress = 1f
                    downloadedApk = out.file
                    downloadText = "已下载并通过 SHA256 + 签名校验"
                    log("更新包就绪：${out.file.name}（${out.file.length()} B，来源 ${out.viaUrl}${if (out.resumed) "，续传" else ""}）")
                }
                if (autoInstall) ui { installNow() }
            } catch (t: Throwable) {
                ui {
                    downloadBusy = false
                    downloadProgress = -1f
                    downloadText = ""
                    installMessage = "下载失败：" + (t.message ?: t.javaClass.simpleName)
                }
                log("下载失败：${t.message ?: t.javaClass.simpleName}")
            }
        }
    }

    fun installNow() {
        val f = downloadedApk ?: return
        val err = Updater.install(app, f)
        if (err != null) {
            installMessage = err
            pendingInstall = true
        } else {
            installMessage = "已拉起系统安装器，请点「安装」完成更新"
            pendingInstall = false
        }
    }

    /** Activity.onResume 回调：从「安装未知应用」授权页返回后自动继续安装 */
    fun onResume() {
        if (pendingInstall && downloadedApk != null && Updater.canRequestInstall(app)) {
            installNow()
        }
    }

    private fun fmtBytes(n: Long): String = when {
        n >= 1024 * 1024 -> String.format(Locale.US, "%.2f MB", n / 1024.0 / 1024.0)
        n >= 1024 -> String.format(Locale.US, "%.0f KB", n / 1024.0)
        else -> "$n B"
    }
}
