package com.carlx.music

import android.content.Context
import android.net.Uri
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
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class PlayPhase { IDLE, RESOLVING, BUFFERING, PLAYING, PAUSED, ERROR }

/**
 * 界面状态与业务动作（V3.0.2：搜索 + 取链 + 原生播放）
 * - 音源：拉索引 → QuickJS(dokar) 沙箱加载 → 后台静默测速排序（smartRank：优选 3 源 → 0 结果扩全量）
 * - 搜索：多源并发（JS 侧 Promise.all + 协程异步桥），分批增量上屏，全局截止 20s
 * - 点播：直链取链带音质降级（选定 → 320k → 128k）→ 自建中继兜底 → 跨源回退；每条候选真实试播
 * - 更新：多源取最高版本 → 应用内下载（断点续传）→ SHA256 + 签名校验 → 拉起安装器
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
        log("启动 v${AppConfig.versionName}（versionCode ${AppConfig.versionCode}）· 原生版")
        playback.connect()
        reloadSources(forceIndex = false)
        checkUpdate(silent = true)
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
                    ui {
                        sourcePhase = "音源索引获取失败（网络不可用）"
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
                try {
                    old?.close()
                } catch (_: Throwable) {
                }
                eng.drainLogs().filter { it.startsWith("[E]") || it.startsWith("[W]") }.take(10).forEach { log(it) }
                ui {
                    loadStat = stat
                    searchableCount = srcList.count { it.canSearch() }
                    sourceProgress = 1f
                    sourceBusy = false
                    sourcePhase = if (stat.sources > 0) "就绪：${stat.sources} 个来源可用" else "加载完成，但无可用来源"
                }
                log("音源加载完成：脚本 ${stat.total} · 执行成功 ${stat.loaded} · 注册成功 ${stat.registeredScripts} · 可用来源 ${stat.sources} · 跳过危险脚本 ${stat.skipped.size} · 失败 ${stat.failed.size}")
                stat.failed.take(5).forEach { log("失败: ${it.name} [${it.error}] ${it.message.take(80)}") }
                if (stat.sources > 0) runSpeedTest()
            } catch (t: Throwable) {
                log("音源加载异常：${t.message ?: t.javaClass.simpleName}")
                ui {
                    sourcePhase = "加载异常：" + (t.message ?: t.javaClass.simpleName)
                    sourceBusy = false
                }
            }
        }
    }

    /** 后台静默测速：每源搜「晴天」limit=3，按耗时取最快 3 个源为优选源（smartRank） */
    private suspend fun runSpeedTest() {
        val eng = engine ?: return
        val pool = sources.filter { it.canSearch() }
        if (pool.isEmpty()) return
        val t0 = SystemClock.elapsedRealtime()
        val arr = try {
            eng.searchMany(SourceRef.toJsArray(pool), "晴天", 3)
        } catch (t: Throwable) {
            log("测速排序失败：${t.message ?: t.javaClass.simpleName}")
            return
        }
        val stats = rankStats.toMutableMap()
        val ok = ArrayList<Pair<String, Long>>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val key = o.optString("key")
            val list = o.optJSONArray("list")
            val okFlag = o.optBoolean("ok") && list != null && list.length() > 0
            val ms = o.optLong("ms", -1L)
            if (okFlag && ms >= 0) {
                stats[key] = ms
                ok.add(key to ms)
            } else {
                stats[key] = 9_999_999L
            }
        }
        if (ok.isEmpty()) {
            log("测速排序：全部音源无响应（保留原排序）")
            return
        }
        ok.sortBy { it.second }
        rankStats = stats
        rankActive = ok.take(3).map { it.first }
        saveRank()
        log("智能排序已更新：优选 ${rankActive.size} 个最快源（最快 ${ok[0].second}ms，测速总耗时 ${SystemClock.elapsedRealtime() - t0}ms）")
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
        val pool = sources.filter { it.canSearch() }
        if (pool.isEmpty()) {
            searchStatus = if (sourceBusy) "音源仍在加载中，请稍候再搜…" else "没有可用音源，请到「设置」重新加载音源"
            return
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
        if (queue.isNotEmpty() && playIndex >= 0 && playIndex + 1 < queue.size) {
            ui { playAt(playIndex + 1) }
        } else {
            ui {
                playPhase = PlayPhase.PAUSED
                isPlaying = false
                playStatus = "播放结束"
            }
        }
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
                return
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (t: Throwable) {
                val m = t.message ?: t.javaClass.simpleName
                tried.add("【${c.label}】$m")
                log("播放失败【${c.label}】$m")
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
        val src = sources.find { it.key == song.sourceKey }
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
        val pool = sources.filter { it.canSearch() && it.key != song.sourceKey }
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
        if (pendingInstall && downloadedApk != null && Updater.canRequestInstall(app)) {
            installNow()
            return
        }
        // 播放服务被系统回收后重连
        playback.connect()
    }

    fun shutdown() {
        playJob?.cancel()
        scope.cancel()
        playback.release()
        engine?.close()
        engine = null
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
