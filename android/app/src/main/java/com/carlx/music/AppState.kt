package com.carlx.music

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.Player
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

enum class PlayPhase { IDLE, RESOLVING, BUFFERING, PLAYING, PAUSED, ERROR }

/**
 * 界面状态与业务动作
 * - 音源：拉索引 → QuickJS(dokar) 沙箱加载 → 后台静默测速排序（smartRank：优选 3 源 → 0 结果扩全量）
 * - 搜索：多源并发（JS 侧 Promise.all + 协程异步桥），分批增量上屏，全局截止 20s
 * - 点播：直链取链带音质降级（选定 → 320k → 128k）→ 自建中继兜底 → 跨源回退；每条候选真实试播
 * - 更新：多源取最高版本 → 应用内下载（断点续传）→ SHA256 + 签名校验 → 拉起安装器
 * - V3.0.3：树莓派多端同步（SQLite 离线缓存 + /api/sync/v2 LWW + 收藏/歌单/历史）
 * - V3.0.4：五层网络自检 + 播放诊断 + 失效源黑名单/音源开关 + 离线态/冷启动计时
 */
class AppState(private val app: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val prefs = app.getSharedPreferences("carlx_native", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var engine: SourceEngine? = null
    private var sources: List<SourceRef> = emptyList()

    private var searchSeq = 0
    private var songSeq = 0
    private var playJob: Job? = null
    private var queue: List<Song> = emptyList()
    private var playIndex = -1

    // ---------------- 音源加载 ----------------
    var sourceBusy by mutableStateOf(false)
    var sourcePhase by mutableStateOf("等待开始")
    var sourceProgress by mutableStateOf(0f)
    var loadStat by mutableStateOf<SourceEngine.LoadStat?>(null)
    var searchableCount by mutableStateOf(0)

    val logs = mutableStateListOf<String>()

    // ---------------- 搜索 ----------------
    var query by mutableStateOf("")
    var searching by mutableStateOf(false)
    var searchStatus by mutableStateOf("输入歌名或歌手，点「搜索」")
    val results = mutableStateListOf<Song>()
    var playingUid by mutableStateOf("")

    // ---------------- 播放 ----------------
    var nowTitle by mutableStateOf("未在播放")
    var nowSinger by mutableStateOf("")
    var nowSource by mutableStateOf("")
    var playPhase by mutableStateOf(PlayPhase.IDLE)
    var playStatus by mutableStateOf("")
    var playSourceLabel by mutableStateOf("")
    var isPlaying by mutableStateOf(false)
    var posMs by mutableStateOf(0L)
    var durMs by mutableStateOf(0L)
    var quality by mutableStateOf(prefs.getString("quality", "320k") ?: "320k")

    // 智能测速排序（持久化）：active = 最快 3 个源 key，stats = key → 搜索耗时 ms
    private var rankActive: List<String> = emptyList()
    private var rankStats: MutableMap<String, Long> = mutableMapOf()

    // ---------------- 更新 ----------------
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

    // ---------------- 多端同步 / 收藏 / 歌单 / 历史（V3.0.3） ----------------
    private var store: SyncStore? = null
    private val deviceId: String = prefs.getString("device_id", "")?.takeIf { it.isNotEmpty() }
        ?: ("android-" + UUID.randomUUID().toString().take(8)).also { prefs.edit().putString("device_id", it).apply() }
    var syncBusy by mutableStateOf(false)
    var syncStatus by mutableStateOf("尚未同步")
    var syncDetail by mutableStateOf("")
    var syncToken by mutableStateOf(prefs.getString("sync_token", "")?.takeIf { it.isNotEmpty() } ?: BuildConfig.SYNC_TOKEN)
    var syncAuto by mutableStateOf(prefs.getBoolean("sync_auto", true))
    val favorites = mutableStateListOf<FavoriteItem>()
    val favoriteKeys = mutableStateListOf<String>()
    val playlists = mutableStateListOf<PlaylistItem>()
    val historyRows = mutableStateListOf<HistoryItem>()
    var openedPlaylistId by mutableStateOf<String?>(null)
    var addTarget by mutableStateOf<Song?>(null)
    private var syncJob: Job? = null

    // ---------------- V3.0.4：黑名单 / 音源开关 / 旧功能对齐 / 离线 / 诊断 ----------------
    /** 静态黑名单强制开启（手动覆盖）+ 普通脚本手动关闭（存脚本名 bare） */
    private val forceOn: MutableSet<String> = mutableSetOf()
    private val forceOff: MutableSet<String> = mutableSetOf()
    /** 动态失效：来源 key → 标记时间戳（测速失败/0 结果；TTL 6h 后自动复测） */
    private val autoBad: MutableMap<String, Long> = mutableMapOf()
    val badSources = mutableStateListOf<BadSource>()
    val scriptRows = mutableStateListOf<ScriptRow>()
    var scriptCount by mutableStateOf(0)
    var disabledScriptCount by mutableStateOf(0)

    // 搜索历史（最多 20 条，存 prefs）
    val searchHistory = mutableStateListOf<String>()
    // 播放模式
    var playMode by mutableStateOf(
        runCatching { PlayMode.valueOf(prefs.getString("play_mode", "ORDER") ?: "ORDER") }.getOrDefault(PlayMode.ORDER)
    )
    // 离线态 + 冷启动首帧计时
    var offline by mutableStateOf(false)
    var firstFrameMs by mutableStateOf(0L)
    private val bootAt = SystemClock.elapsedRealtime()

    // 诊断
    var diagBusy by mutableStateOf(false)
    var diagKind by mutableStateOf("")
    var diagText by mutableStateOf("")
    var diagUploadStatus by mutableStateOf("未上报")
    private var diagJob: Job? = null
    @Volatile
    private var diagUploadBusy = false

    private val playback: PlaybackManager = PlaybackManager(app, object : PlaybackManager.Callback {
        override fun onState(state: Int, name: String) {
            ui {
                when (state) {
                    Player.STATE_ENDED -> onTrackEnded()
                    else -> { /* 阶段由 resolveAndPlay / onPlayingChanged 推进 */ }
                }
            }
        }

        override fun onPlayingChanged(playing: Boolean) {
            ui {
                isPlaying = playing
                if (playing) {
                    if (playPhase == PlayPhase.BUFFERING || playPhase == PlayPhase.PAUSED || playPhase == PlayPhase.RESOLVING) {
                        playPhase = PlayPhase.PLAYING
                    }
                } else if (playPhase == PlayPhase.PLAYING) {
                    playPhase = PlayPhase.PAUSED
                }
            }
        }

        override fun onProgress(positionMs: Long, durationMs: Long) {
            ui {
                if (positionMs >= 0) posMs = positionMs
                if (durationMs > 0) durMs = durationMs
            }
        }

        override fun onConnected(ok: Boolean, detail: String) {
            log(if (ok) "播放服务已连接（Media3 / MediaSession）" else "播放服务连接失败：$detail")
        }
    })

    private fun ui(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
    }

    private fun log(msg: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        ui {
            if (logs.size >= 200) logs.removeAt(0)
            logs.add("$ts  $msg")
        }
    }

    fun boot() {
        loadRank()
        loadSearchHistory()
        loadPolicy()
        refreshOnline(quiet = true)
        log("启动 v${AppConfig.versionName}（versionCode ${AppConfig.versionCode}）· 原生版")
        store = SyncStore(app)
        // 本地库读取放后台协程，不阻塞首帧（冷启动 ≤3s）
        scope.launch { loadLocalData() }
        playback.connect()
        reloadSources(forceIndex = false)
        checkUpdate(silent = true)
        startSyncLoop()
        if (syncAuto) syncNow(manual = false)
    }

    /** 首帧渲染完成回调（AppScreen LaunchedEffect），记录冷启动耗时 */
    fun markFirstFrame() {
        if (firstFrameMs > 0) return
        firstFrameMs = (SystemClock.elapsedRealtime() - bootAt).coerceAtLeast(1)
        log("冷启动首帧 ${firstFrameMs}ms（目标 ≤3000ms）" + if (firstFrameMs > 3000) " · ⚠ 超过 3s，请检查启动任务" else "")
    }

    // ---------------- 离线态（V3.0.4） ----------------

    private fun isNetworkOnline(): Boolean {
        return try {
            val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val n = cm.activeNetwork ?: return false
                val caps = cm.getNetworkCapabilities(n) ?: return false
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            } else {
                @Suppress("DEPRECATION")
                val ni = cm.activeNetworkInfo
                ni != null && ni.isConnected
            }
        } catch (_: Throwable) {
            true
        }
    }

    /** 刷新在线状态；断网进入离线态（界面横幅提示，使用本地缓存，不白屏） */
    private fun refreshOnline(quiet: Boolean = false) {
        val off = !isNetworkOnline()
        if (off == offline) return
        ui { offline = off }
        if (!quiet) log(if (off) "网络断开：进入离线模式（本地缓存可读，联网后自动同步）" else "网络已恢复在线")
    }

    // =====================================================================
    // 音源加载 + 静默测速排序
    // =====================================================================

    fun reloadSources(forceIndex: Boolean = true) {
        if (sourceBusy) return
        sourceBusy = true
        sourceProgress = 0f
        loadStat = null
        sourcePhase = "拉取音源索引…"
        log(if (forceIndex) "重新加载音源（刷新索引）" else "开始加载音源")
        scope.launch {
            try {
                val idx = SourceRepository.fetchIndex(app, forceIndex)
                idx.errors.forEach { log("索引: $it") }
                if (idx.files.isEmpty()) {
                    refreshOnline()
                    ui {
                        sourcePhase = if (offline) "离线且无本地缓存：无法加载音源" else "音源索引获取失败（网络不可用）"
                        sourceBusy = false
                    }
                    return@launch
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
                val srcList = eng.listSources()
                val old = engine
                engine = eng
                sources = srcList
                recomputeSourcePolicy()
                try {
                    old?.close()
                } catch (_: Throwable) {
                }
                eng.drainLogs().filter { it.startsWith("[E]") || it.startsWith("[W]") }.take(10).forEach { log(it) }
                refreshOnline()
                ui {
                    loadStat = stat
                    sourceProgress = 1f
                    sourceBusy = false
                    sourcePhase = when {
                        stat.sources <= 0 -> "加载完成，但无可用来源"
                        offline -> "离线就绪：${stat.sources} 个来源（本地缓存）"
                        else -> "就绪：${stat.sources} 个来源可用"
                    }
                }
                log("音源加载完成：脚本 ${stat.total} · 执行成功 ${stat.loaded} · 注册成功 ${stat.registeredScripts} · 可用来源 ${stat.sources} · 跳过危险脚本 ${stat.skipped.size} · 失败 ${stat.failed.size}")
                if (badSources.isNotEmpty()) log("失效黑名单：${badSources.size} 个来源默认关闭（静态 ${SourcePolicy.KNOWN_BAD_SCRIPT_BARES.size} 个脚本 + 测速异常）")
                stat.failed.take(5).forEach { log("失败: ${it.name} [${it.error}] ${it.message.take(80)}") }
                if (stat.sources > 0) runSpeedTest()
            } catch (t: Throwable) {
                refreshOnline()
                log("音源加载异常：${t.message ?: t.javaClass.simpleName}")
                ui {
                    sourcePhase = "加载异常：" + (t.message ?: t.javaClass.simpleName)
                    sourceBusy = false
                }
            }
        }
    }

    /** 后台静默测速：每源搜「晴天」limit=3，按耗时取最快 3 个源为优选源（smartRank）；失败源记入动态失效黑名单 */
    private suspend fun runSpeedTest() {
        val eng = engine ?: return
        if (offline) {
            log("离线状态：跳过音源测速（沿用上次排序）")
            return
        }
        val pool = enabledSearchPool()
        if (pool.isEmpty()) {
            log("测速排序跳过：没有已启用的可搜索音源")
            return
        }
        val t0 = SystemClock.elapsedRealtime()
        val arr = try {
            eng.searchMany(SourceRef.toJsArray(pool), "晴天", 3)
        } catch (t: Throwable) {
            log("测速排序失败：${t.message ?: t.javaClass.simpleName}")
            return
        }
        val stats = rankStats.toMutableMap()
        val ok = ArrayList<Pair<String, Long>>()
        val failedKeys = ArrayList<String>()
        val now = System.currentTimeMillis()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val key = o.optString("key")
            val list = o.optJSONArray("list")
            val okFlag = o.optBoolean("ok") && list != null && list.length() > 0
            val ms = o.optLong("ms", -1L)
            if (okFlag && ms >= 0) {
                stats[key] = ms
                ok.add(key to ms)
                autoBad.remove(key)
            } else {
                stats[key] = 9_999_999L
                failedKeys.add(key)
            }
        }
        if (ok.isEmpty()) {
            // 全部无响应 → 多为断网/网络抖动，不批量拉黑
            log("测速排序：全部音源无响应（保留原排序，不标记失效）")
            return
        }
        for (k in failedKeys) autoBad[k] = now
        ok.sortBy { it.second }
        rankStats = stats
        rankActive = ok.take(3).map { it.first }
        saveRank()
        savePolicy()
        if (failedKeys.isNotEmpty()) log("测速标记接口失效 ${failedKeys.size} 个来源（6 小时后自动复测）")
        recomputeSourcePolicy()
        log("智能排序已更新：优选 ${rankActive.size} 个最快源（最快 ${ok[0].second}ms，测速总耗时 ${SystemClock.elapsedRealtime() - t0}ms）")
    }

    // ---------------- 失效黑名单 / 脚本开关（V3.0.4） ----------------

    private fun isScriptEnabledName(bare: String): Boolean = SourcePolicy.isScriptEnabled(bare, forceOn, forceOff)

    private fun isAutoBadKey(key: String): Boolean {
        val ts = autoBad[key] ?: return false
        return SourcePolicy.isAutoBadActive(ts)
    }

    /** 启用中的全部来源（脚本开关 + 动态失效过滤） */
    private fun enabledPool(): List<SourceRef> {
        return sources.filter {
            isScriptEnabledName(SourcePolicy.bareScript(it.scriptName)) && !isAutoBadKey(it.key)
        }
    }

    private fun enabledSearchPool(): List<SourceRef> = enabledPool().filter { it.canSearch() }

    /** 依据 sources + 开关/黑名单，重建 UI 状态：失效源列表、脚本开关行、可搜索计数 */
    private fun recomputeSourcePolicy() {
        val rowsByScript = LinkedHashMap<String, MutableList<SourceRef>>()
        for (s in sources) {
            val bare = SourcePolicy.bareScript(s.scriptName).ifEmpty { s.platform.ifEmpty { "未知脚本" } }
            rowsByScript.getOrPut(bare) { ArrayList() }.add(s)
        }
        val bad = ArrayList<BadSource>()
        for (s in sources) {
            val bare = SourcePolicy.bareScript(s.scriptName)
            val knownBad = SourcePolicy.KNOWN_BAD_SCRIPT_BARES.contains(bare)
            val auto = isAutoBadKey(s.key)
            if (auto) {
                bad.add(BadSource(s.key, bare, s.name.ifEmpty { s.platform }, s.platform, "接口失效"))
            } else if (knownBad && !forceOn.contains(bare)) {
                bad.add(BadSource(s.key, bare, s.name.ifEmpty { s.platform }, s.platform, "已确认失效"))
            }
        }
        val rows = rowsByScript.entries.map { (bare, list) ->
            val enabled = isScriptEnabledName(bare)
            val platforms = list.map { it.platform }.distinct().take(4).joinToString("/")
            ScriptRow(
                bare = bare,
                sources = list.size,
                platforms = platforms + (if (list.size > 4) "…" else ""),
                enabled = enabled,
                knownBad = SourcePolicy.KNOWN_BAD_SCRIPT_BARES.contains(bare),
            )
        }.sortedWith(compareBy<ScriptRow> { !it.enabled }.thenBy { it.bare })
        val enabledSearchable = enabledSearchPool().count { it.canSearch() }
        ui {
            badSources.clear()
            badSources.addAll(bad)
            scriptRows.clear()
            scriptRows.addAll(rows)
            scriptCount = rows.size
            disabledScriptCount = rows.count { !isScriptEnabledName(it.bare) }
            searchableCount = enabledSearchable
        }
    }

    private fun loadPolicy() {
        try {
            val o = JSONObject(prefs.getString("src_auto_bad", "{}") ?: "{}")
            val keys = o.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val ts = o.optLong(k, 0L)
                if (ts > 0L) autoBad[k] = ts
            }
        } catch (_: Throwable) {
        }
        try {
            prefs.getString("src_force_on", "[]")?.let { raw ->
                val a = JSONArray(raw)
                for (i in 0 until a.length()) a.optString(i).takeIf { it.isNotEmpty() }?.let { forceOn.add(it) }
            }
            prefs.getString("src_force_off", "[]")?.let { raw ->
                val a = JSONArray(raw)
                for (i in 0 until a.length()) a.optString(i).takeIf { it.isNotEmpty() }?.let { forceOff.add(it) }
            }
        } catch (_: Throwable) {
        }
    }

    private fun savePolicy() {
        try {
            val now = System.currentTimeMillis()
            val bad = JSONObject()
            for ((k, ts) in autoBad) if (SourcePolicy.isAutoBadActive(ts, now)) bad.put(k, ts)
            prefs.edit()
                .putString("src_auto_bad", bad.toString())
                .putString("src_force_on", JSONArray(forceOn.toList()).toString())
                .putString("src_force_off", JSONArray(forceOff.toList()).toString())
                .apply()
        } catch (_: Throwable) {
        }
    }

    /** 设置页「音源开关」：切换某脚本启用/关闭（静态黑名单脚本走强制开启集合） */
    fun toggleScriptEnabled(bare: String) {
        if (SourcePolicy.KNOWN_BAD_SCRIPT_BARES.contains(bare)) {
            if (!forceOn.remove(bare)) forceOn.add(bare)
        } else {
            if (!forceOff.remove(bare)) forceOff.add(bare)
        }
        savePolicy()
        recomputeSourcePolicy()
        log("音源脚本「$bare」已${if (isScriptEnabledName(bare)) "启用" else "关闭"}")
    }

    /** 设置页失效源「重新启用」：清动态失效标记（或静态黑名单强制开启） */
    fun enableBadSource(key: String) {
        val s = sources.find { it.key == key } ?: return
        val bare = SourcePolicy.bareScript(s.scriptName)
        autoBad.remove(key)
        if (SourcePolicy.KNOWN_BAD_SCRIPT_BARES.contains(bare)) forceOn.add(bare)
        savePolicy()
        recomputeSourcePolicy()
        log("已重新启用失效音源：${s.name}（$bare）")
    }

    private fun loadRank() {
        try {
            val o = JSONObject(prefs.getString("src_rank", "{}") ?: "{}")
            val act = ArrayList<String>()
            o.optJSONArray("active")?.let { a -> for (i in 0 until a.length()) act.add(a.optString(i)) }
            val stats = HashMap<String, Long>()
            o.optJSONObject("stats")?.let { s ->
                val keys = s.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    stats[k] = s.optLong(k, 9_999_999L)
                }
            }
            rankActive = act
            rankStats = stats
        } catch (_: Throwable) {
        }
    }

    private fun saveRank() {
        try {
            val stats = JSONObject()
            rankStats.forEach { (k, v) -> stats.put(k, v) }
            val o = JSONObject()
                .put("ts", System.currentTimeMillis())
                .put("active", JSONArray(rankActive))
                .put("stats", stats)
            prefs.edit().putString("src_rank", o.toString()).apply()
        } catch (_: Throwable) {
        }
    }

    private fun isSelfSource(s: SourceRef): Boolean {
        val t = (s.scriptName + "|" + s.name).lowercase()
        return t.contains("chrishub") || t.contains("自建源")
    }

    /** 第一波：自建源 + 测速最快的前 N 个；无测速数据时 = 全部 */
    private fun smartActive(pool: List<SourceRef>): List<SourceRef> {
        if (rankActive.isEmpty()) return pool
        val self = pool.filter { isSelfSource(it) }
        val act = pool.filter { rankActive.contains(it.key) }
        val merged = LinkedHashSet<SourceRef>()
        merged.addAll(self)
        merged.addAll(act)
        return if (merged.isEmpty()) pool else merged.toList()
    }

    // =====================================================================
    // 搜索（多源并发 + 两波 + 增量上屏）
    // =====================================================================

    fun search(rawKeyword: String = query) {
        val kw = rawKeyword.trim()
        if (kw.isEmpty()) {
            searchStatus = "请输入关键词"
            return
        }
        query = kw
        addSearchHistory(kw)
        val allPool = sources.filter { it.canSearch() }
        val enabled = enabledSearchPool()
        val pool = if (enabled.isNotEmpty()) enabled else allPool
        if (pool.isEmpty()) {
            searchStatus = if (sourceBusy) "音源仍在加载中，请稍候再搜…" else "没有可用音源，请到「设置」重新加载音源"
            return
        }
        if (enabled.isEmpty() && allPool.isNotEmpty()) {
            log("已启用音源为 0（全部关闭或失效），本次回退使用全部 ${allPool.size} 个来源")
        }
        val seq = ++searchSeq
        searching = true
        results.clear()
        playingUid = ""
        searchStatus = "正在搜索「$kw」…"
        scope.launch {
            val active = smartActive(pool)
            val rest = if (rankActive.isEmpty()) emptyList() else pool.filter { it !in active }
            val found = LinkedHashMap<String, Song>()
            val errs = ArrayList<String>()
            var hitSources = 0
            val deadline = System.currentTimeMillis() + SEARCH_TOTAL_TIMEOUT_MS

            suspend fun runWave(wave: List<SourceRef>, stopAt: Int) {
                var i = 0
                while (i < wave.size && seq == searchSeq && System.currentTimeMillis() < deadline) {
                    if (found.size >= stopAt) break
                    val chunk = wave.subList(i, minOf(i + SEARCH_BATCH, wave.size))
                    i += SEARCH_BATCH
                    val arr = try {
                        engine?.searchMany(SourceRef.toJsArray(chunk), kw, 25) ?: JSONArray()
                    } catch (t: Throwable) {
                        errs.add("搜索异常：" + (t.message ?: t.javaClass.simpleName))
                        JSONArray()
                    }
                    for (j in 0 until arr.length()) {
                        val o = arr.optJSONObject(j) ?: continue
                        val key = o.optString("key")
                        val src = pool.find { it.key == key }
                        val ms = o.optLong("ms", -1L)
                        if (o.optBoolean("ok")) {
                            if (ms > 0) rankStats[key] = ms
                            var added = 0
                            val list = o.optJSONArray("list")
                            if (list != null) {
                                for (k in 0 until list.length()) {
                                    val item = list.optJSONObject(k) ?: continue
                                    if (src == null) continue
                                    val song = Song.fromRaw(item, src, "s${++songSeq}")
                                    val dk = song.name + "|" + song.singer
                                    if (found.containsKey(dk)) continue
                                    found[dk] = song
                                    added++
                                }
                            }
                            if (added > 0) hitSources++
                        } else {
                            if (errs.size < 8) {
                                errs.add((src?.name ?: key) + "：" + o.optString("error").take(40))
                            }
                        }
                    }
                    if (seq != searchSeq) return
                    val snap = found.values.toList()
                    ui {
                        if (seq == searchSeq) {
                            results.clear()
                            results.addAll(snap)
                            searchStatus = "正在搜索「$kw」… 已有 ${snap.size} 条（$hitSources 个源命中）"
                        }
                    }
                }
            }

            // 第一波：优选源（已测速：自建源 + 最快 3 源）；尚无测速数据时全部源按批跑，满 12 条即止
            runWave(active, if (rankActive.isEmpty()) STOP_AT else Int.MAX_VALUE)
            // 第二波：第一波 0 结果 → 自动扩展其余全部音源（静默）
            if (found.isEmpty() && rest.isNotEmpty() && seq == searchSeq) {
                ui { if (seq == searchSeq) searchStatus = "优选音源无结果，正在扩展搜索全部音源…" }
                runWave(rest, STOP_AT)
            }
            if (seq != searchSeq) return@launch
            saveRank()
            val total = found.size
            val timeout = System.currentTimeMillis() >= deadline && total == 0
            ui {
                if (seq == searchSeq) {
                    searching = false
                    searchStatus = when {
                        total > 0 -> "找到 $total 条 · $hitSources 个源命中"
                        timeout -> "搜索超时（${SEARCH_TOTAL_TIMEOUT_MS / 1000}s 内音源无响应），请检查网络后重试"
                        else -> "未找到相关歌曲" +
                            (if (errs.isNotEmpty()) "（${errs.take(2).joinToString("；")}）" else "") +
                            "，可换个关键词或点「重新加载音源」"
                    }
                }
            }
            if (total > 0) log("搜索完成：$kw 共 $total 条 · $hitSources 个源命中")
            else log("搜索无结果：$kw" + (if (errs.isNotEmpty()) " · " + errs.take(2).joinToString("；") else ""))
        }
    }

    // =====================================================================
    // 点播：取链（音质降级 / 中继兜底 / 跨源回退）+ 逐条试播
    // =====================================================================

    fun playSong(song: Song) {
        queue = results.toList().ifEmpty { listOf(song) }
        val idx = queue.indexOfFirst { it.uid == song.uid }
        playAt(if (idx >= 0) idx else 0, queue)
    }

    fun playAt(index: Int, q: List<Song> = queue) {
        val song = q.getOrNull(index) ?: return
        queue = q
        playIndex = index
        playJob?.cancel()
        playJob = scope.launch { resolveAndPlay(song) }
    }

    fun playNext() {
        if (queue.isEmpty()) return
        playAt((playIndex + 1) % queue.size)
    }

    fun playPrev() {
        if (queue.isEmpty()) return
        playAt((playIndex - 1 + queue.size) % queue.size)
    }

    private fun onTrackEnded() {
        if (queue.isEmpty()) return
        when (playMode) {
            PlayMode.SINGLE -> ui { playAt(playIndex.coerceAtLeast(0)) }
            PlayMode.SHUFFLE -> {
                if (queue.size <= 1) {
                    ui { playAt(0) }
                } else {
                    val next = queue.indices.filter { it != playIndex }.random()
                    ui { playAt(next) }
                }
            }
            PlayMode.ORDER -> {
                if (playIndex >= 0 && playIndex + 1 < queue.size) {
                    ui { playAt(playIndex + 1) }
                } else if (queue.size > 1) {
                    ui { playAt(0) }
                } else {
                    ui {
                        playPhase = PlayPhase.PAUSED
                        isPlaying = false
                        playStatus = "播放结束"
                    }
                }
            }
        }
    }

    /** 播放模式切换：列表循环 → 单曲循环 → 随机播放（V3.0.4 对齐 V3.0.0） */
    fun cyclePlayMode() {
        playMode = when (playMode) {
            PlayMode.ORDER -> PlayMode.SINGLE
            PlayMode.SINGLE -> PlayMode.SHUFFLE
            PlayMode.SHUFFLE -> PlayMode.ORDER
        }
        prefs.edit().putString("play_mode", playMode.name).apply()
        log("播放模式：${playMode.label}")
    }

    // ---------------- 搜索历史（V3.0.4 对齐 V3.0.0：最多 20 条） ----------------

    private fun loadSearchHistory() {
        val list = ArrayList<String>()
        try {
            val arr = JSONArray(prefs.getString("search_history", "[]") ?: "[]")
            for (i in 0 until arr.length()) {
                val s = arr.optString(i).trim()
                if (s.isNotEmpty() && !list.contains(s)) list.add(s)
            }
        } catch (_: Throwable) {
        }
        searchHistory.clear()
        searchHistory.addAll(list.take(20))
    }

    private fun saveSearchHistory() {
        try {
            prefs.edit().putString("search_history", JSONArray(searchHistory.toList()).toString()).apply()
        } catch (_: Throwable) {
        }
    }

    private fun addSearchHistory(kw: String) {
        val k = kw.trim()
        if (k.isEmpty()) return
        val next = ArrayList(searchHistory)
        next.remove(k)
        next.add(0, k)
        searchHistory.clear()
        searchHistory.addAll(next.take(20))
        saveSearchHistory()
    }

    fun removeSearchHistory(kw: String) {
        if (searchHistory.remove(kw)) saveSearchHistory()
    }

    fun clearSearchHistory() {
        if (searchHistory.isEmpty()) return
        searchHistory.clear()
        saveSearchHistory()
        log("已清空搜索历史")
    }

    fun togglePlay() {
        if (playPhase == PlayPhase.IDLE || playPhase == PlayPhase.ERROR) {
            results.firstOrNull()?.let { playSong(it) }
            return
        }
        playback.togglePlayPause()
    }

    fun seekTo(ms: Long) {
        playback.seekTo(ms)
    }

    private suspend fun resolveAndPlay(song: Song) {
        ui {
            playingUid = song.uid
            nowTitle = song.name
            nowSinger = song.singer
            nowSource = song.sourceName
            playPhase = PlayPhase.RESOLVING
            playStatus = "正在解析播放地址…"
            playSourceLabel = ""
            posMs = 0L
            durMs = 0L
        }
        log("点播：${song.name} - ${song.singer}（${song.sourceName}）")
        val plan = buildPlan(song)
        val tried = ArrayList<String>(plan.notes)
        if (plan.candidates.isEmpty()) {
            failPlayback(song, tried.ifEmpty { listOf("【无可用播放地址】没有可用的取链或中继途径") })
            return
        }
        for (c in plan.candidates) {
            if (!isActiveJob()) return
            ui {
                playPhase = PlayPhase.BUFFERING
                playStatus = "试听：${c.label}…"
            }
            try {
                val dur = playback.loadAndPlay(c.url, 10_000)
                ui {
                    playPhase = PlayPhase.PLAYING
                    playSourceLabel = c.label
                    durMs = dur
                    playStatus = when {
                        c.downgraded -> "已自动降级音质播放（${c.label}）"
                        c.kind == "relay" -> "正在播放 · 中继兜底（${c.label}）"
                        else -> "正在播放 · ${c.label}"
                    }
                }
                log("播放成功【${c.label}】${song.name} · 时长 ${dur / 1000}s")
                recordHistory(song)
                return
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (t: Throwable) {
                val m = t.message ?: t.javaClass.simpleName
                tried.add("【${c.label}】$m")
                log("播放失败【${c.label}】$m")
            }
        }
        // 候选全部失败 → 服务端统一取链兜底（/api/music-url：按歌名+歌手严格匹配 + 多源容错）
        if (isActiveJob() && song.name.isNotEmpty() && song.name != "未知歌曲") {
            ui { playStatus = "本地音源失败，正在尝试服务端取链…" }
            val su = try {
                SyncClient.musicUrl(
                    AppConfig.relayBase, song.name,
                    song.singer.takeIf { it != "未知歌手" } ?: "", song.songId(), song.platform(),
                )
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (t: Throwable) {
                null
            }
            if (su != null && isActiveJob()) {
                ui { playStatus = "服务端取链试听…" }
                try {
                    val dur = playback.loadAndPlay(su, 10_000)
                    ui {
                        playPhase = PlayPhase.PLAYING
                        playSourceLabel = "服务端·${song.platform().ifEmpty { "auto" }}"
                        durMs = dur
                        playStatus = "原音源失败，已由服务端统一取链播放"
                    }
                    log("服务端取链播放成功：${song.name}")
                    recordHistory(song)
                    return
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (t: Throwable) {
                    val m = t.message ?: t.javaClass.simpleName
                    tried.add("【服务端取链】$m")
                    log("服务端取链试播失败：$m")
                }
            } else if (su == null) {
                log("服务端取链未命中：${song.name}")
            }
        }
        // 候选全部失败 → 跨源回退：换其他音源搜同名歌，再取链试播一次
        if (plan.crossSongName.isEmpty() && isActiveJob()) {
            ui { playStatus = "本音源失败，正在尝试跨源回退…" }
            val fb = crossSource(song)
            if (fb != null) {
                ui { playStatus = "跨源回退试听：${fb.candidate.label}…" }
                try {
                    val dur = playback.loadAndPlay(fb.candidate.url, 10_000)
                    ui {
                        playPhase = PlayPhase.PLAYING
                        playSourceLabel = fb.candidate.label
                        durMs = dur
                        playStatus = "原音源失败，已自动切换「${fb.sourceName}」播放"
                    }
                    log("跨源回退播放成功【${fb.candidate.label}】")
                    recordHistory(song)
                    return
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (t: Throwable) {
                    val m = t.message ?: t.javaClass.simpleName
                    tried.add("【跨源回退】$m")
                    log("跨源回退试播失败：$m")
                }
            }
        }
        failPlayback(song, tried)
    }

    private suspend fun failPlayback(song: Song, notes: List<String>) {
        val msg = notes.take(2).joinToString("；").ifEmpty { "未知原因" }
        ui {
            playPhase = PlayPhase.ERROR
            isPlaying = false
            playStatus = "播放失败：$msg"
            if (playingUid == song.uid) playingUid = ""
        }
        log("播放失败（${song.name}）：$msg")
    }

    private fun isActiveJob(): Boolean = playJob?.isActive == true

    /** 生成候选列表：直链（音质降级）→ 中继兜底 */
    private suspend fun buildPlan(song: Song): PlayPlan {
        // 收藏/历史里恢复的歌 sourceKey（scriptId:platform）可能已变：按平台兜底找一个有取链能力的源
        val src = sources.find { it.key == song.sourceKey }
            ?: sources.firstOrNull { it.platform.equals(song.platform(), true) && it.canFetchUrl() }
        val notes = ArrayList<String>()
        val cands = ArrayList<PlayCandidate>()

        if (src != null && src.canFetchUrl()) {
            val (cand, note) = fetchDirect(song, src)
            if (cand != null) cands.add(cand)
            if (note != null) notes.add(note)
        } else if (src == null) {
            notes.add("【音源未启用】找不到来源 ${song.sourceKey}，可重新搜索或重新加载音源")
        } else {
            notes.add("【音源无取链能力】${src.name} 没有 musicUrl 动作")
        }

        // 中继兜底：有平台 id 就生成自建音频反代地址（树莓派向 CDN 取流）
        val platform = song.platform()
        val id = song.songId()
        if (id.isNotEmpty() && (platform == "kuwo" || platform == "netease")) {
            cands.add(PlayCandidate(relayUrl(id, platform, song), "中继·$platform#$id", "relay"))
        }
        return PlayPlan(cands, notes)
    }

    private fun relayUrl(id: String, platform: String, song: Song): String {
        val sb = StringBuilder(AppConfig.relayBase)
            .append("/api/lx/audio?id=").append(Uri.encode(id))
            .append("&platform=").append(Uri.encode(platform))
        if (song.name.isNotEmpty()) sb.append("&name=").append(Uri.encode(song.name))
        val singer = song.singer.takeIf { it.isNotEmpty() && it != "未知歌手" }
        if (singer != null) sb.append("&singer=").append(Uri.encode(singer))
        return sb.toString()
    }

    /** 单源取链：选定音质 → 320k → 128k，拿到 http(s) 即返回；http 自动升级 https */
    private suspend fun fetchDirect(song: Song, src: SourceRef): Pair<PlayCandidate?, String?> {
        val order = LinkedHashSet<String>()
        order.add(quality)
        order.add("320k")
        order.add("128k")
        var lastNote: String? = null
        val eng = engine ?: return null to "【引擎未就绪】音源引擎尚未加载完成"
        for (q in order) {
            val info = JSONObject()
                .put("musicInfo", song.toMusicInfo())
                .put("type", q)
            val r = eng.invoke(src.scriptId, src.platform, "musicUrl", info)
            if (r.ok) {
                val url = (r.data as? String)?.trim().orEmpty()
                if (url.startsWith("http://", true) || url.startsWith("https://", true)) {
                    val fixed = url.replaceFirst(Regex("^http://", RegexOption.IGNORE_CASE), "https://")
                    val degraded = q != quality
                    return PlayCandidate(
                        url = fixed,
                        label = "直链·${src.name}${if (degraded) "·$q" else ""}",
                        kind = "direct",
                        downgraded = degraded,
                    ) to null
                }
                lastNote = "【链接无效】${src.name} 返回的不是 http(s) 地址"
            } else {
                val m = r.error
                lastNote = when {
                    m.contains("未注册") -> "【音源无取链能力】${src.name} 未注册 musicUrl"
                    m.contains("超时") || m.contains("timeout", true) -> "【取链超时】${src.name} 未响应"
                    else -> "【取链失败】${src.name}：${m.take(60)}"
                }
            }
        }
        return null to lastNote
    }

    private data class CrossResult(val candidate: PlayCandidate, val sourceName: String)

    /** 跨源回退：按测速排序取前 6 个其他源，搜同名同歌手，再按音质阶梯取链 */
    private suspend fun crossSource(song: Song): CrossResult? {
        val eng = engine ?: return null
        val singerFirst = song.singer.split('/', '、', '&', ',', '，').firstOrNull()?.trim().orEmpty()
        val kw = (song.name + " " + singerFirst).trim()
        val allPool = sources.filter { it.canSearch() && it.key != song.sourceKey }
        val enabled = allPool.filter { isScriptEnabledName(SourcePolicy.bareScript(it.scriptName)) && !isAutoBadKey(it.key) }
        val pool = if (enabled.isNotEmpty()) enabled else allPool
        if (pool.isEmpty()) return null
        val ranked = pool.sortedBy { rankStats[it.key] ?: 9_999_999L }
        for (s in ranked.take(6)) {
            if (!isActiveJob()) return null
            val action = s.searchAction() ?: continue
            val info = JSONObject()
                .put("keyword", kw).put("text", kw).put("key", kw).put("search", kw)
                .put("page", 1).put("limit", 5).put("type", "music")
            val r = eng.invoke(s.scriptId, s.platform, action, info)
            if (!r.ok) continue
            val list = extractList(r.data)
            if (list.isEmpty()) continue
            val item = list.firstOrNull { it.optString("name").contains(song.name) } ?: list.firstOrNull() ?: continue
            val probe = Song.fromRaw(item, s, "cross${++songSeq}")
            val (cand, _) = fetchDirect(probe, s)
            if (cand != null) {
                log("跨源回退命中：${s.name} → ${probe.name} - ${probe.singer}")
                return CrossResult(
                    PlayCandidate(cand.url, "跨源·${s.name}${if (cand.downgraded) "·降级" else ""}", "cross", cand.downgraded),
                    s.name,
                )
            }
        }
        return null
    }

    /** 归一化各音源搜索结果结构：数组 / {list} / {data:{list}} / {result} 等 */
    private fun extractList(data: Any?): List<JSONObject> {
        val out = ArrayList<JSONObject>()
        fun push(arr: JSONArray?) {
            if (arr == null) return
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { out.add(it) }
            }
        }
        when (data) {
            is JSONArray -> push(data)
            is JSONObject -> {
                for (k in listOf("list", "data", "result", "songs", "items")) {
                    val v = data.opt(k)
                    if (v is JSONArray) { push(v); break }
                    if (v is JSONObject) {
                        for (k2 in listOf("list", "songs", "items", "data")) {
                            val v2 = v.opt(k2)
                            if (v2 is JSONArray) { push(v2); break }
                        }
                        if (out.isNotEmpty()) break
                    }
                }
            }
        }
        return out
    }

    // =====================================================================
    // 多端同步 / 收藏 / 歌单 / 历史（V3.0.3）
    //   本地：SQLite（SyncStore）离线可读可写；变更置 dirty 后 1.2s 防抖推送
    //   远端：POST /api/sync/v2（items + since → 服务端 LWW 合并 → 增量 changes）
    //   时机：启动 / 本地变更防抖 / 回前台 / 每 20s 轮询 / 手动「立即同步」
    // =====================================================================

    private fun loadLocalData() {
        val s = store ?: return
        try {
            val fav = ArrayList<FavoriteItem>()
            val fk = ArrayList<String>()
            for (it in s.listLive("favorites")) {
                val o = it.valueJson?.let { j -> runCatching { JSONObject(j) }.getOrNull() } ?: continue
                fav.add(FavoriteItem(it.key, archiveToSong(o, "fav" + it.key.hashCode()), it.updatedAt))
                fk.add(it.key)
            }
            val pls = ArrayList<PlaylistItem>()
            for (it in s.listLive("playlists")) {
                val o = it.valueJson?.let { j -> runCatching { JSONObject(j) }.getOrNull() } ?: continue
                val arr = o.optJSONArray("songs") ?: JSONArray()
                val songs = ArrayList<Song>()
                for (i in 0 until arr.length()) {
                    arr.optJSONObject(i)?.let { so -> songs.add(archiveToSong(so, "pl" + it.key.hashCode() + "_" + i)) }
                }
                pls.add(PlaylistItem(it.key, o.optString("name").ifEmpty { "未命名歌单" }, songs, it.updatedAt))
            }
            pls.sortByDescending { it.updatedAt }
            val his = ArrayList<HistoryItem>()
            for (it in s.listLive("history")) {
                val o = it.valueJson?.let { j -> runCatching { JSONObject(j) }.getOrNull() } ?: continue
                val so = o.optJSONObject("song") ?: continue
                his.add(HistoryItem(it.key, archiveToSong(so, "his" + it.key.hashCode()), o.optLong("playedAt", it.updatedAt), o.optInt("playCount", 1)))
            }
            his.sortByDescending { it.playedAt }
            // 同步过来的设置项（仅当本地有该条目时生效）
            var q2: String? = null
            var ad2: Boolean? = null
            for (it in s.listLive("settings")) {
                val v = it.valueJson?.let { j -> runCatching { JSONTokener(j).nextValue() }.getOrNull() } ?: continue
                when (it.key) {
                    "quality" -> if (v is String && v.isNotEmpty()) q2 = v
                    "auto_download" -> if (v is Boolean) ad2 = v
                }
            }
            ui {
                favorites.clear(); favorites.addAll(fav)
                favoriteKeys.clear(); favoriteKeys.addAll(fk)
                playlists.clear(); playlists.addAll(pls)
                historyRows.clear(); historyRows.addAll(his)
                q2?.let { qv ->
                    if (qv != quality) {
                        quality = qv
                        prefs.edit().putString("quality", qv).apply()
                    }
                }
                ad2?.let { av ->
                    if (av != autoDownload) {
                        autoDownload = av
                        prefs.edit().putBoolean("auto_download", av).apply()
                    }
                }
            }
        } catch (t: Throwable) {
            log("读取本地数据失败：${t.message ?: t.javaClass.simpleName}")
        }
    }

    private fun nextTs(col: String, key: String): Long {
        val cur = store?.get(col, key)?.updatedAt ?: 0L
        return maxOf(System.currentTimeMillis(), cur + 1)
    }

    fun isFavorite(song: Song): Boolean = favoriteKeys.contains(songKeyOf(song))

    fun toggleFavorite(song: Song) {
        val s = store ?: return
        val key = songKeyOf(song)
        if (key.isEmpty()) return
        scope.launch {
            val cur = s.get("favorites", key)
            val wasFav = cur != null && !cur.deleted
            val now = nextTs("favorites", key)
            if (wasFav) s.putLocal("favorites", key, null, now, true)
            else s.putLocal("favorites", key, song.archive().toString(), now, false)
            loadLocalData()
            log(if (wasFav) "取消收藏：${song.name}" else "已收藏：${song.name}")
            scheduleSync()
        }
    }

    fun playFavorite(item: FavoriteItem) {
        val list = favorites.map { it.song }
        val idx = list.indexOfFirst { it.uid == item.song.uid }.coerceAtLeast(0)
        playAt(idx, list)
    }

    fun playHistoryItem(item: HistoryItem) {
        val list = historyRows.map { it.song }
        val idx = list.indexOfFirst { it.uid == item.song.uid }.coerceAtLeast(0)
        playAt(idx, list)
    }

    fun playPlaylist(pl: PlaylistItem, index: Int = 0) {
        if (pl.songs.isEmpty()) return
        playAt(index.coerceIn(0, pl.songs.size - 1), pl.songs)
    }

    fun createPlaylist(name: String, withSong: Song? = null) {
        val s = store ?: return
        val clean = name.trim().ifEmpty { "我的歌单" }.take(40)
        scope.launch {
            val now = System.currentTimeMillis()
            val id = "pl-" + java.lang.Long.toString(now, 36) + "-" + Integer.toHexString((Math.random() * 0xFFFF).toInt())
            val songs = JSONArray()
            if (withSong != null) songs.put(withSong.archive())
            val v = JSONObject().put("id", id).put("name", clean).put("songs", songs).put("createdAt", now).put("updatedAt", now)
            s.putLocal("playlists", id, v.toString(), now, false)
            loadLocalData()
            log("新建歌单：$clean" + (if (withSong != null) "（含 ${withSong.name}）" else ""))
            scheduleSync()
        }
    }

    fun addToPlaylist(playlistId: String, song: Song) {
        val s = store ?: return
        scope.launch {
            val cur = s.get("playlists", playlistId)?.takeIf { !it.deleted }?.valueJson
                ?.let { j -> runCatching { JSONObject(j) }.getOrNull() } ?: return@launch
            val arr = cur.optJSONArray("songs") ?: JSONArray()
            val key = songKeyOf(song)
            for (i in 0 until arr.length()) {
                if (archiveKey(arr.optJSONObject(i) ?: continue) == key) {
                    log("已在歌单「${cur.optString("name")}」中：${song.name}")
                    return@launch
                }
            }
            arr.put(song.archive())
            val now = nextTs("playlists", playlistId)
            cur.put("songs", arr).put("updatedAt", now)
            s.putLocal("playlists", playlistId, cur.toString(), now, false)
            loadLocalData()
            log("已加入歌单「${cur.optString("name")}」：${song.name}")
            scheduleSync()
        }
    }

    fun removeFromPlaylist(playlistId: String, song: Song) {
        val s = store ?: return
        scope.launch {
            val cur = s.get("playlists", playlistId)?.takeIf { !it.deleted }?.valueJson
                ?.let { j -> runCatching { JSONObject(j) }.getOrNull() } ?: return@launch
            val old = cur.optJSONArray("songs") ?: JSONArray()
            val key = songKeyOf(song)
            val arr = JSONArray()
            for (i in 0 until old.length()) {
                val o = old.optJSONObject(i) ?: continue
                if (archiveKey(o) != key) arr.put(o)
            }
            val now = nextTs("playlists", playlistId)
            cur.put("songs", arr).put("updatedAt", now)
            s.putLocal("playlists", playlistId, cur.toString(), now, false)
            loadLocalData()
            log("已从歌单移除：${song.name}")
            scheduleSync()
        }
    }

    fun deletePlaylist(playlistId: String) {
        val s = store ?: return
        scope.launch {
            val cur = s.get("playlists", playlistId)?.takeIf { !it.deleted }?.valueJson
                ?.let { j -> runCatching { JSONObject(j) }.getOrNull() }
            val now = nextTs("playlists", playlistId)
            s.putLocal("playlists", playlistId, null, now, true)
            if (openedPlaylistId == playlistId) openedPlaylistId = null
            loadLocalData()
            log("已删除歌单：${cur?.optString("name") ?: playlistId}")
            scheduleSync()
        }
    }

    fun clearHistory() {
        val s = store ?: return
        scope.launch {
            for (it in s.listLive("history")) {
                val now = nextTs("history", it.key)
                s.putLocal("history", it.key, null, now, true)
            }
            loadLocalData()
            log("已清空播放历史")
            scheduleSync()
        }
    }

    /** 播放成功后记一笔历史（col=history，LWW + playCount 累加） */
    private fun recordHistory(song: Song) {
        val s = store ?: return
        val key = songKeyOf(song)
        if (key.isEmpty()) return
        scope.launch {
            val cur = s.get("history", key)
            val prev = if (cur != null && !cur.deleted) cur.valueJson?.let { j -> runCatching { JSONObject(j) }.getOrNull() } else null
            val now = nextTs("history", key)
            val count = (prev?.optInt("playCount", 1) ?: 0) + 1
            val v = JSONObject().put("song", song.archive()).put("playedAt", now).put("playCount", count)
            s.putLocal("history", key, v.toString(), now, false)
            loadLocalData()
            scheduleSync()
        }
    }

    // ---------------- 设置同步（quality / auto_download） ----------------

    fun updateQuality(q: String) {
        if (q == quality) return
        quality = q
        prefs.edit().putString("quality", q).apply()
        log("音质切换为 $q")
        syncSetting("quality", q)
    }

    fun cycleQuality() {
        val list = listOf("320k", "128k", "flac")
        val next = list[(list.indexOf(quality).coerceAtLeast(0) + 1) % list.size]
        updateQuality(next)
    }

    private fun syncSetting(key: String, value: Any) {
        val s = store ?: return
        scope.launch {
            val now = nextTs("settings", key)
            val json = if (value is String) JSONObject.quote(value) else value.toString()
            s.putLocal("settings", key, json, now, false)
            scheduleSync()
        }
    }

    fun updateSyncToken(v: String) {
        syncToken = v
        prefs.edit().putString("sync_token", v).apply()
    }

    fun updateSyncAuto(v: Boolean) {
        syncAuto = v
        prefs.edit().putBoolean("sync_auto", v).apply()
        if (v) syncNow(manual = false)
    }

    // ---------------- 同步主流程 ----------------

    private fun scheduleSync() {
        if (!syncAuto) return
        syncJob?.cancel()
        syncJob = scope.launch {
            delay(1200)
            runSync(manual = false)
        }
    }

    fun syncNow(manual: Boolean = false) {
        if (syncBusy) return
        scope.launch { runSync(manual) }
    }

    private fun startSyncLoop() {
        scope.launch {
            while (isActive) {
                delay(20_000)
                refreshOnline()
                if (syncAuto && !syncBusy) {
                    try {
                        runSync(manual = false)
                    } catch (_: Throwable) {
                    }
                }
            }
        }
    }

    private suspend fun runSync(manual: Boolean) {
        val s = store ?: return
        if (syncBusy) return
        ui {
            syncBusy = true
            if (manual) syncStatus = "正在同步…"
        }
        var status = ""
        var detail = ""
        try {
            val since = s.getMeta("rev")?.toLongOrNull() ?: 0L
            val dirty = s.listDirty(500)
            val items = JSONArray()
            for (it in dirty) items.put(SyncClient.itemToJson(it))
            val res = SyncClient.sync(AppConfig.relayBase, syncToken, deviceId, since, items)
            if (!res.ok) {
                status = when (res.status) {
                    401 -> "同步令牌无效或未配置（HTTP 401）"
                    0 -> "网络不可用：已离线保存" + (if (dirty.isNotEmpty()) "（${dirty.size} 项待同步）" else "")
                    else -> "同步失败：HTTP ${res.status} ${res.error}".trim()
                }
                detail = if (res.status == 401) "在设置页填写树莓派后台令牌（CARLX_TOKEN）" else res.error
                if (manual) log("多端同步失败：$status")
            } else {
                for (it in dirty) s.clearDirty(it.col, it.key, it.updatedAt)
                var applied = 0
                for (c in res.changes) {
                    if (s.applyRemote(c.col, c.key, c.valueJson, c.updatedAt, c.deleted)) applied++
                }
                s.setMeta("rev", res.rev.toString())
                loadLocalData()
                val pending = s.dirtyCount()
                status = "已同步 · rev ${res.rev}" + (if (applied > 0) " · 拉取 $applied 项变更" else "") +
                    (if (pending > 0) " · 还有 $pending 项待推" else "")
                detail = "上次同步 " + SimpleDateFormat("HH:mm:ss", Locale.US).format(Date()) + " · 本机推送 ${dirty.size} 项"
                if (manual || applied > 0) log("多端同步：$status")
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (t: Throwable) {
            status = "同步异常：${t.message ?: t.javaClass.simpleName}"
        }
        ui {
            syncBusy = false
            syncStatus = status
            syncDetail = detail
        }
    }

    // =====================================================================
    // 诊断（V3.0.4）：五层网络自检（全源并行）+ 播放诊断 + 上报
    // =====================================================================

    fun runNetDiag() {
        if (diagBusy) return
        diagBusy = true
        diagKind = "网络诊断"
        diagText = ""
        diagUploadStatus = "未上报"
        diagJob?.cancel()
        diagJob = scope.launch { deepNetDiag() }
    }

    fun runPlayDiag() {
        if (diagBusy) return
        diagBusy = true
        diagKind = "播放诊断"
        diagText = ""
        diagUploadStatus = "未上报"
        diagJob?.cancel()
        diagJob = scope.launch { playDiag() }
    }

    private fun diagAppend(lines: MutableList<String>, line: String) {
        lines.add(line)
        val txt = lines.joinToString("\n")
        ui { diagText = txt }
    }

    private fun httpProbeText(url: String, timeoutMs: Int, headers: Map<String, String> = emptyMap()): Pair<Boolean, String> {
        val t0 = SystemClock.elapsedRealtime()
        val r = Http.request(url, "GET", headers, null, timeoutMs)
        val ms = SystemClock.elapsedRealtime() - t0
        val ok = r.statusCode > 0
        val text = if (ok) "HTTP ${r.statusCode} (${ms}ms)" else "❌ ${r.error.ifEmpty { "无响应" }} (${ms}ms)"
        return ok to text
    }

    private suspend fun deepNetDiag() {
        val lines = ArrayList<String>()
        val t0 = SystemClock.elapsedRealtime()
        try {
            diagAppend(lines, "== 深度网络诊断（五层）==")
            diagAppend(lines, SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date()))
            diagAppend(lines, "版本: v${AppConfig.versionName} (${AppConfig.versionCode}) · 原生版")
            diagAppend(lines, "设备: ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            diagAppend(lines, "冷启动首帧: ${if (firstFrameMs > 0) "${firstFrameMs}ms" else "未记录"} · 网络: ${if (offline) "离线" else "在线"}")
            diagAppend(lines, "")

            val failedLayers = ArrayList<String>()

            // ① 应用源站（音源清单）
            val (ok1, t1) = httpProbeText(AppConfig.sourceBases.first() + "/api/sources", 8000)
            if (!ok1) failedLayers.add("应用源站")
            diagAppend(lines, "① 应用源站（音源清单 /api/sources）: $t1")

            // ② 音源 API / 自建服务（音频中继 + 业务网关）
            val t2s = SystemClock.elapsedRealtime()
            val r2 = Http.request(AppConfig.relayBase + "/api/health", "GET", emptyMap(), null, 8000)
            val ms2 = SystemClock.elapsedRealtime() - t2s
            val ok2 = r2.statusCode in 200..299
            if (!ok2) failedLayers.add("自建服务")
            val svc = try {
                JSONObject(r2.body).optString("service")
            } catch (_: Throwable) {
                ""
            }
            val line2 = if (ok2) {
                "HTTP ${r2.statusCode}" + (if (svc.isNotEmpty()) " service=$svc" else "") + " (${ms2}ms)"
            } else {
                "❌ ${r2.error.ifEmpty { "HTTP ${r2.statusCode}" }} (${ms2}ms)"
            }
            diagAppend(lines, "② 音源 API / 自建服务（/api/health）: $line2")

            // ③ 国内通道
            val (ok3, t3) = httpProbeText("https://www.baidu.com", 10000, mapOf("User-Agent" to "Mozilla/5.0"))
            if (!ok3) failedLayers.add("国内通道")
            diagAppend(lines, "③ 国内通道（baidu.com）: $t3")

            // ④ 国外通道
            val (ok4, t4) = httpProbeText("https://api.github.com", 10000)
            if (!ok4) failedLayers.add("国外通道")
            diagAppend(lines, "④ 国外通道（api.github.com）: $t4")

            // ⑤ 全源搜索实测：全部已启用可搜索音源并行（不抽样），关键词「周杰伦」
            val allSearch = sources.filter { it.canSearch() }
            val enabledSearch = enabledSearchPool()
            val pool = if (enabledSearch.isNotEmpty()) enabledSearch else allSearch
            diagAppend(lines, "")
            diagAppend(lines, "⑤ 全源搜索实测（关键词「周杰伦」，${pool.size} 个音源并行）:")
            var ok5 = 0
            var zero5 = 0
            var fail5 = 0
            if (pool.isEmpty()) {
                diagAppend(lines, "   ⚠ 无已启用的可搜索音源（音源未加载完或全部关闭）")
            } else {
                val batchSize = 12
                val deadline = System.currentTimeMillis() + 30_000
                var i = 0
                while (i < pool.size && System.currentTimeMillis() < deadline) {
                    val chunk = pool.subList(i, minOf(i + batchSize, pool.size))
                    i += batchSize
                    val arr = try {
                        withTimeoutOrNull(25_000) { engine?.searchMany(SourceRef.toJsArray(chunk), "周杰伦", 10) } ?: JSONArray()
                    } catch (t: Throwable) {
                        JSONArray()
                    }
                    val byKey = HashMap<String, JSONObject>()
                    for (j in 0 until arr.length()) {
                        arr.optJSONObject(j)?.let { byKey[it.optString("key")] = it }
                    }
                    for (s in chunk) {
                        val o = byKey[s.key]
                        val list = o?.optJSONArray("list")
                        val ms = o?.optLong("ms", -1L) ?: -1L
                        when {
                            o == null -> {
                                fail5++
                                diagAppend(lines, "   · ${s.name}: ❌ 无响应/超时")
                            }
                            o.optBoolean("ok") && list != null && list.length() > 0 -> {
                                ok5++
                                diagAppend(lines, "   · ${s.name}: ✅ ${list.length()} 首 (${ms}ms)")
                            }
                            o.optBoolean("ok") -> {
                                zero5++
                                diagAppend(lines, "   · ${s.name}: ⚠ 0 首 (${ms}ms)")
                            }
                            else -> {
                                fail5++
                                diagAppend(lines, "   · ${s.name}: ❌ ${o.optString("error").take(60)} (${ms}ms)")
                            }
                        }
                    }
                }
                if (i < pool.size) diagAppend(lines, "   · …剩余 ${pool.size - i} 个源因总耗时 >30s 未实测")
                diagAppend(lines, "   汇总: $ok5 个可用 · $zero5 个无结果 · $fail5 个失败")
            }

            // ⑥ 音源加载统计
            diagAppend(lines, "")
            diagAppend(lines, "⑥ 音源加载:")
            val st = loadStat
            if (st == null) {
                diagAppend(lines, "   音源尚未加载完成")
            } else {
                diagAppend(lines, "   脚本 ${st.total} · 执行成功 ${st.loaded} · 注册成功 ${st.registeredScripts} · 可用来源 ${st.sources}")
                diagAppend(lines, "   跳过危险脚本 ${st.skipped.size} · 加载失败 ${st.failed.size} · 已启用可搜索 ${pool.size}/全部 ${allSearch.size} · 失效关闭 ${badSources.size} · 优选源 ${rankActive.size}")
                st.failed.take(5).forEach { diagAppend(lines, "   - 失败 ${it.name}: ${it.error} ${it.message.take(60)}") }
            }

            // 结论
            diagAppend(lines, "")
            diagAppend(lines, "== 结论 ==")
            diagAppend(lines, if (failedLayers.isEmpty()) "网络层：①-④ 全部连通，网络正常。" else "网络层：异常项 ${failedLayers.joinToString("、")}（先检查车机网络/热点/代理）")
            diagAppend(lines, when {
                pool.isEmpty() -> "搜索层：无启用可搜索音源，先重新加载音源。"
                ok5 > 0 -> "搜索层：实测 $ok5 个音源可返回结果，搜索链路正常。"
                else -> "搜索层：${pool.size} 个已启用音源全部无结果/失败，多为上游接口变动（非车机网络问题）。"
            })
            if (ok5 > 0 || zero5 > 0) {
                diagAppend(lines, "失效判定：失败或 0 结果的源会在后台测速后自动标记「接口失效」（6 小时后复测），设置页可手动重新启用。")
            }
            diagAppend(lines, "总耗时 ${String.format(Locale.US, "%.1f", (SystemClock.elapsedRealtime() - t0) / 1000.0)}s · 可点「复制报告」或「上报报告」")
        } catch (t: Throwable) {
            diagAppend(lines, "诊断异常：${t.message ?: t.javaClass.simpleName}")
        } finally {
            ui {
                diagBusy = false
                diagKind = ""
            }
        }
    }

    private suspend fun playDiag() {
        val lines = ArrayList<String>()
        val t0 = SystemClock.elapsedRealtime()
        try {
            diagAppend(lines, "== 播放诊断 ==")
            diagAppend(lines, SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date()))
            diagAppend(lines, "版本: v${AppConfig.versionName} (${AppConfig.versionCode}) · 网络: ${if (offline) "离线" else "在线"}")
            diagAppend(lines, "")

            // ① 真实样本歌：从优选音源并发搜索「周杰伦」，取第一首有结果的歌
            val pool = smartActive(enabledSearchPool().ifEmpty { sources.filter { it.canSearch() } }).take(6)
            var sample: Song? = null
            if (pool.isNotEmpty()) {
                val arr = try {
                    withTimeoutOrNull(20_000) { engine?.searchMany(SourceRef.toJsArray(pool), "周杰伦", 5) } ?: JSONArray()
                } catch (_: Throwable) {
                    JSONArray()
                }
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    if (!o.optBoolean("ok")) continue
                    val list = o.optJSONArray("list") ?: continue
                    val item = list.optJSONObject(0) ?: continue
                    val src = pool.find { it.key == o.optString("key") } ?: continue
                    sample = Song.fromRaw(item, src, "diag-sample")
                    break
                }
            }
            val song = sample
            if (song == null) {
                diagAppend(lines, "① 样本: ❌ 前 ${pool.size} 个优选音源均无搜索结果，无法生成测试样本（请先跑「网络诊断」）")
                diagAppend(lines, "== 播放诊断中止 ==")
                return
            }
            diagAppend(lines, "① 样本: 《${song.name}》${song.singer} · 音源: ${song.sourceName}（${song.platform().ifEmpty { "x" }}）")

            // ② 取链（音质阶梯降级 + 中继候选），与真实点播同一套 buildPlan
            val plan = buildPlan(song)
            val direct = plan.candidates.firstOrNull { it.kind == "direct" }
            val relay = plan.candidates.firstOrNull { it.kind == "relay" }
            if (plan.candidates.isEmpty()) {
                diagAppend(lines, "② 取链: ❌ ${plan.notes.firstOrNull() ?: "无可用播放地址"}")
            } else {
                diagAppend(lines, "② 取链: ✅ " + plan.candidates.joinToString(" → ") { it.label })
                plan.notes.forEach { diagAppend(lines, "   备注: $it") }
            }

            // ③ 直连实测
            var directOk: Boolean? = null
            if (direct != null) {
                val p = DiagSupport.probeAudio(direct.url)
                directOk = p.ok
                diagAppend(lines, "③ 直连音频实测（Range 0-2047）: ${p.line()}")
            } else {
                diagAppend(lines, "③ 直连音频实测: 跳过（无直连候选）")
            }

            // ④ 中继实测
            var relayOk: Boolean? = null
            if (relay != null) {
                val p = DiagSupport.probeAudio(relay.url)
                relayOk = p.ok
                diagAppend(lines, "④ 自有中继实测（/api/lx/audio，Range 0-2047）: ${p.line()}")
            } else {
                diagAppend(lines, "④ 自有中继实测: 跳过（该样本无中继候选：需 kuwo/netease 且有平台 id）")
            }

            // ⑤ 服务端统一取链兜底（/api/music-url）
            val su = try {
                SyncClient.musicUrl(
                    AppConfig.relayBase, song.name,
                    song.singer.takeIf { it != "未知歌手" } ?: "", song.songId(), song.platform(),
                )
            } catch (_: Throwable) {
                null
            }
            if (su != null) {
                val p = DiagSupport.probeAudio(su)
                diagAppend(lines, "⑤ 服务端统一取链（/api/music-url）: ✅ 已返回可播地址 · 字节实测 ${p.line()}")
            } else {
                diagAppend(lines, "⑤ 服务端统一取链（/api/music-url）: ❌ 未命中/超时")
            }

            // 结论
            diagAppend(lines, "")
            diagAppend(lines, "== 结论 ==")
            diagAppend(lines, when {
                directOk == true -> "直连可用：播放会优先走直连 CDN。"
                directOk == false && relayOk == true -> "直连不可达/被拦截，但自有中继可用：播放会自动走中继。"
                relayOk == true -> "本样本无直连候选，自有中继可用：播放可走中继。"
                directOk == false && relayOk == false -> "直连与中继均失败：多为上游无版权/无流，换一首再试；若全部失败先跑「网络诊断」。"
                directOk == true && relayOk == false -> "直连可用、中继失败：播放仍可正常直连。"
                else -> "无法判定：本样本既无直连候选也无中继候选（依赖「服务端统一取链」结果）。"
            })
            diagAppend(lines, "总耗时 ${String.format(Locale.US, "%.1f", (SystemClock.elapsedRealtime() - t0) / 1000.0)}s")
        } catch (t: Throwable) {
            diagAppend(lines, "诊断异常：${t.message ?: t.javaClass.simpleName}")
        } finally {
            ui {
                diagBusy = false
                diagKind = ""
            }
        }
    }

    /** 上报当前诊断报告到树莓派 carlx-api（POST /api/diag 公开接口，无需令牌） */
    fun uploadDiag() {
        val text = diagText
        if (text.isEmpty()) {
            diagUploadStatus = "请先运行一次诊断"
            return
        }
        if (diagUploadBusy) return
        diagUploadBusy = true
        diagUploadStatus = "正在上报…"
        scope.launch {
            try {
                val st = loadStat
                val ls = JSONObject()
                    .put("total", st?.total ?: 0)
                    .put("loaded", st?.loaded ?: 0)
                    .put("registeredScripts", st?.registeredScripts ?: 0)
                    .put("sources", st?.sources ?: 0)
                    .put("skipped", st?.skipped?.size ?: 0)
                    .put("failed", st?.failed?.size ?: 0)
                val body = JSONObject()
                    .put("version", AppConfig.versionName)
                    .put("ua", "${AppConfig.ua} ${Build.MANUFACTURER} ${Build.MODEL} Android ${Build.VERSION.RELEASE}")
                    .put("loadStat", ls)
                    .put("report", text)
                    .toString()
                val r = Http.request(
                    AppConfig.relayBase + "/api/diag", "POST",
                    mapOf("Content-Type" to "application/json"), body, 20_000,
                )
                val j = try {
                    JSONObject(r.body)
                } catch (_: Throwable) {
                    null
                }
                val id = j?.optString("id").orEmpty()
                if (r.ok && j?.optBoolean("ok") == true && id.isNotEmpty()) {
                    ui { diagUploadStatus = "已上报 #$id · " + SimpleDateFormat("HH:mm:ss", Locale.US).format(Date()) }
                    log("诊断报告已上报：$id")
                } else {
                    val err = j?.optString("error")?.takeIf { it.isNotEmpty() } ?: r.error.ifEmpty { "HTTP ${r.statusCode}" }
                    ui { diagUploadStatus = "上报失败：$err" }
                    log("诊断报告上报失败：$err")
                }
            } catch (t: Throwable) {
                val m = t.message ?: t.javaClass.simpleName
                ui { diagUploadStatus = "上报失败：$m" }
                log("诊断报告上报失败：$m")
            } finally {
                diagUploadBusy = false
            }
        }
    }

    // =====================================================================
    // 更新（同 V3.0.1）
    // =====================================================================

    fun checkUpdate(silent: Boolean = false) {
        if (updateChecking) return
        updateChecking = true
        if (!silent) {
            updateMessage = "正在检查更新…"
            updateErrors = ""
        }
        Thread {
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
        }.start()
    }

    fun updateAutoDownload(v: Boolean) {
        autoDownload = v
        prefs.edit().putBoolean("auto_download", v).apply()
        syncSetting("auto_download", v)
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
        Thread {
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
        }.start()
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
        refreshOnline()
        if (pendingInstall && downloadedApk != null && Updater.canRequestInstall(app)) {
            installNow()
            return
        }
        // 播放服务被系统回收后重连
        playback.connect()
        // 回到前台补一次同步（离线期间另一端可能改过收藏）
        if (syncAuto && !syncBusy) syncNow(manual = false)
    }

    fun shutdown() {
        playJob?.cancel()
        syncJob?.cancel()
        diagJob?.cancel()
        scope.cancel()
        playback.release()
        engine?.close()
        engine = null
        try {
            store?.close()
        } catch (_: Throwable) {
        }
        store = null
    }

    private fun fmtBytes(n: Long): String = when {
        n >= 1024 * 1024 -> String.format(Locale.US, "%.2f MB", n / 1024.0 / 1024.0)
        n >= 1024 -> String.format(Locale.US, "%.0f KB", n / 1024.0)
        else -> "$n B"
    }

    companion object {
        private const val SEARCH_BATCH = 12
        private const val STOP_AT = 12
        private const val SEARCH_TOTAL_TIMEOUT_MS = 20_000L
    }
}
