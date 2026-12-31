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
