package com.carlx.music

import org.json.JSONArray
import org.json.JSONObject

/** 一个可用的音源（某脚本注册的某个平台） */
data class SourceRef(
    val key: String,
    val scriptId: Int,
    val platform: String,
    val name: String,
    val scriptName: String,
    val actions: List<String>,
    val qualitys: List<String>,
) {
    fun searchAction(): String? = when {
        actions.contains("search") -> "search"
        actions.contains("musicSearch") -> "musicSearch"
        else -> null
    }

    fun canSearch(): Boolean = searchAction() != null
    fun canFetchUrl(): Boolean = actions.contains("musicUrl")

    fun toJs(): JSONObject = JSONObject()
        .put("key", key)
        .put("scriptId", scriptId)
        .put("platform", platform)
        .put("name", name)
        .put("actions", JSONArray(actions))

    companion object {
        fun toJsArray(list: List<SourceRef>): JSONArray {
            val arr = JSONArray()
            list.forEach { arr.put(it.toJs()) }
            return arr
        }
    }
}

/** 搜索结果里的一首歌（raw 保留音源原始条目，点播时作为 musicInfo 回传） */
data class Song(
    val uid: String,
    val name: String,
    val singer: String,
    val album: String,
    val interval: String,
    val pic: String,
    val sourceKey: String,
    val scriptId: Int,
    val sourceName: String,
    val raw: JSONObject,
) {
    fun toMusicInfo(): JSONObject {
        val o = JSONObject()
        val it = raw.keys()
        while (it.hasNext()) {
            val k = it.next()
            if (k.startsWith("__") || k == "_uid") continue
            o.put(k, raw.opt(k))
        }
        o.put("__sourceKey", sourceKey)
        o.put("__scriptId", scriptId)
        o.put("__sourceName", sourceName)
        return o
    }

    fun platform(): String {
        val meta = raw.optJSONObject("meta")
        val p = (meta?.optString("platform") ?: raw.optString("platform")).lowercase()
        return when (p) {
            "netease", "neteasecloud", "wy" -> "netease"
            "kuwo", "kw" -> "kuwo"
            else -> p
        }
    }

    /** 取歌曲 id（各音源字段不一），用于自建中继 /api/lx/audio */
    fun songId(): String {
        val meta = raw.optJSONObject("meta") ?: JSONObject()
        val cands = listOf(
            meta.optString("songId"), meta.optString("id"), meta.optString("songmid"), meta.optString("copyrightId"),
            raw.optString("songmid"), raw.optString("id"), raw.optString("songId"),
        )
        for (v in cands) {
            val s = v.trim()
            if (s.isNotEmpty() && s != "0" && s != "undefined" && s != "null") return s
        }
        return ""
    }

    companion object {
        fun fromRaw(raw: JSONObject, src: SourceRef, uid: String): Song {
            val meta = raw.optJSONObject("meta") ?: JSONObject()
            val name = raw.optString("name").ifEmpty { raw.optString("title") }
            val singer = raw.optString("singer").ifEmpty { raw.optString("artist") }
            val album = raw.optString("albumName").ifEmpty { raw.optString("album") }
            // interval 可能是 "04:29"（字符串）也可能是秒数 269（数字），统一成 mm:ss
            val rawInterval = raw.optString("interval").trim()
            val sec = raw.optInt("duration", 0)
            val interval = when {
                rawInterval.isNotEmpty() && !rawInterval.all { it.isDigit() } -> rawInterval
                rawInterval.isNotEmpty() && rawInterval.all { it.isDigit() } ->
                    rawInterval.toInt().let { String.format(java.util.Locale.US, "%02d:%02d", it / 60, it % 60) }
                sec > 0 -> String.format(java.util.Locale.US, "%02d:%02d", sec / 60, sec % 60)
                else -> ""
            }
            val pic = listOf(
                meta.optString("pic"), meta.optString("picture"), meta.optString("cover"),
                raw.optString("pic"), raw.optString("cover"),
            ).firstOrNull { it.startsWith("http", true) } ?: ""
            return Song(
                uid = uid,
                name = name.ifEmpty { "未知歌曲" },
                singer = singer.ifEmpty { "未知歌手" },
                album = album,
                interval = interval,
                pic = pic,
                sourceKey = src.key,
                scriptId = src.scriptId,
                sourceName = src.name.ifEmpty { src.platform },
                raw = raw,
            )
        }
    }
}

/** 一次点播取链的结果（notes 是各阶段失败说明，最终拼进错误提示） */
data class PlayPlan(
    val candidates: List<PlayCandidate>,
    val notes: List<String>,
    val crossSongName: String = "",
)

data class PlayCandidate(val url: String, val label: String, val kind: String, val downgraded: Boolean = false)

// =====================================================================
// V3.0.4：诊断 / 黑名单 / 音源开关 用 UI 模型
// =====================================================================

/** 失效源条目（设置页「音源开关与失效源」列表，带「接口失效」徽标） */
data class BadSource(
    val key: String,
    val scriptName: String,
    val name: String,
    val platform: String,
    val reason: String,
)

/** 音源脚本开关行（按脚本聚合；一个脚本可注册多个平台来源） */
data class ScriptRow(
    val bare: String,
    val sources: Int,
    val platforms: String,
    val enabled: Boolean,
    val knownBad: Boolean,
)

/** 播放模式（V3.0.4 对齐 V3.0.0：列表循环 / 单曲循环 / 随机播放） */
enum class PlayMode(val label: String) {
    ORDER("列表循环"),
    SINGLE("单曲循环"),
    SHUFFLE("随机播放"),
}

// =====================================================================
// V3.0.3：多端同步用数据模型 + 歌曲归档（收藏 / 歌单 / 历史 落 SQLite 与推树莓派的统一结构）
// =====================================================================

/** 收藏条目（col=favorites，key=songKeyOf） */
data class FavoriteItem(val key: String, val song: Song, val updatedAt: Long)

/** 歌单（col=playlists，key=歌单 id，整单 LWW） */
data class PlaylistItem(val id: String, val name: String, val songs: List<Song>, val updatedAt: Long)

/** 播放历史条目（col=history，key=songKeyOf） */
data class HistoryItem(val key: String, val song: Song, val playedAt: Long, val playCount: Int)

private fun normPf(p: String): String {
    val v = p.trim().lowercase()
    return when (v) {
        "" -> "x"
        "kw" -> "kuwo"
        "wy", "neteasecloud" -> "netease"
        else -> v
    }
}

private fun normTxt(s: String): String =
    s.trim().lowercase().replace(Regex("\\s+"), " ")

/**
 * 歌曲稳定键：与树莓派 server.js songKeyOf() 完全一致（platform|id，缺 id 时 platform|fp:name|singer|album）
 * 收藏 / 历史 / 服务端 REST 都用它做跨端去重与 LWW 主键。
 */
fun songKeyOf(song: Song): String {
    val pf = normPf(song.platform())
    val id = song.songId().trim()
    if (id.isNotEmpty() && id != "0" && id != "undefined" && id != "null") return "$pf|$id"
    val fp = normTxt(song.name) + "|" + normTxt(song.singer) + "|" + normTxt(song.album)
    return if (fp == "||") "" else "$pf|fp:$fp"
}

fun archiveKey(o: JSONObject): String {
    val pf = normPf(o.optString("platform"))
    val meta = o.optJSONObject("meta")
    val cands = listOf(meta?.optString("songId") ?: "", o.optString("id"))
    val id = cands.map { it.trim() }.firstOrNull { it.isNotEmpty() && it != "0" && it != "undefined" && it != "null" } ?: ""
    if (id.isNotEmpty()) return "$pf|$id"
    val fp = normTxt(o.optString("name")) + "|" + normTxt(o.optString("singer")) + "|" + normTxt(o.optString("albumName"))
    return if (fp == "||") "" else "$pf|fp:$fp"
}

/** 歌曲 → 归档 JSON（落 SQLite / 推服务端 / 跨端显示与重播） */
fun Song.archive(): JSONObject = JSONObject()
    .put("name", name)
    .put("singer", singer)
    .put("albumName", album)
    .put("interval", interval)
    .put("platform", platform().ifEmpty { "x" })
    .put("id", songId())
    .put("pic", pic)
    .put("sourceKey", sourceKey)
    .put("sourceName", sourceName)
    .put("meta", JSONObject().put("songId", songId()).put("platform", platform()).put("pic", pic))

/** 归档 JSON → Song（原始点播信息缺失时，取链走中继 / 服务端 music-url / 跨源回退） */
fun archiveToSong(o: JSONObject, uid: String): Song {
    val platform = o.optString("platform").ifEmpty { "x" }
    val id = o.optString("id")
    val sourceName = o.optString("sourceName").ifEmpty { platform }
    val src = SourceRef(
        key = o.optString("sourceKey"),
        scriptId = -1,
        platform = platform,
        name = sourceName,
        scriptName = "",
        actions = listOf("musicUrl"),
        qualitys = emptyList(),
    )
    val raw = JSONObject()
        .put("name", o.optString("name"))
        .put("singer", o.optString("singer"))
        .put("albumName", o.optString("albumName"))
        .put("interval", o.optString("interval"))
        .put("platform", platform)
        .put("meta", JSONObject().put("songId", id).put("platform", platform))
    if (o.optString("pic").isNotEmpty()) raw.put("pic", o.optString("pic"))
    return Song.fromRaw(raw, src, uid)
}
