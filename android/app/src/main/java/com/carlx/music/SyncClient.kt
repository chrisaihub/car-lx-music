package com.carlx.music

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/**
 * V3.0.3 树莓派统一后台客户端：
 * - POST /api/sync/v2：一次提交「本地待推条目 + since 游标」，服务端条目级 LWW 合并后返回增量变更
 * - POST /api/music-url：服务端统一取链兜底（按歌名+歌手 / id，返回中继地址或直链）
 * 鉴权：X-Carlx-Token（树莓派 carlx-api 的 CARLX_TOKEN）；服务端未设令牌时可不填。
 */
object SyncClient {
    data class RemoteItem(
        val col: String,
        val key: String,
        val valueJson: String?,
        val updatedAt: Long,
        val deleted: Boolean,
        val device: String,
        val rev: Long,
    )

    data class SyncResult(
        val ok: Boolean,
        val status: Int,
        val rev: Long,
        val applied: Int,
        val changes: List<RemoteItem>,
        val error: String,
    )

    /** 本地条目 → 推送项（value 以原始 JSON 值放入，避免被二次转义） */
    fun itemToJson(it: SyncItem): JSONObject {
        val o = JSONObject()
            .put("col", it.col)
            .put("key", it.key)
            .put("updatedAt", it.updatedAt)
            .put("deleted", it.deleted)
        if (!it.deleted && it.valueJson != null) {
            val v: Any? = try {
                JSONTokener(it.valueJson).nextValue()
            } catch (_: Throwable) {
                it.valueJson
            }
            o.put("value", v ?: JSONObject.NULL)
        } else {
            o.put("value", JSONObject.NULL)
        }
        return o
    }

    fun sync(base: String, token: String, device: String, since: Long, items: JSONArray): SyncResult {
        val body = JSONObject().put("device", device).put("since", since).put("items", items).toString()
        val headers = LinkedHashMap<String, String>()
        headers["Content-Type"] = "application/json"
        if (token.isNotEmpty()) headers["X-Carlx-Token"] = token
        val r = Http.request("$base/api/sync/v2", "POST", headers, body, 12000)
        if (!r.ok) {
            val msg = try {
                JSONObject(r.body).optString("error")
            } catch (_: Throwable) {
                ""
            }
            return SyncResult(false, r.statusCode, 0, 0, emptyList(), msg.ifEmpty { r.error })
        }
        return try {
            val o = JSONObject(r.body)
            if (!o.optBoolean("ok")) return SyncResult(false, r.statusCode, 0, 0, emptyList(), o.optString("error").ifEmpty { "服务端返回失败" })
            val arr = o.optJSONArray("changes")
            val changes = ArrayList<RemoteItem>()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val c = arr.optJSONObject(i) ?: continue
                    val v = c.opt("value")
                    // 注意：org.json 的 opt 返回 String 时 toString() 不含引号，需重新 JSON 转义（如 settings 的 "320k"）
                    val valueJson: String? = when (v) {
                        null, JSONObject.NULL -> null
                        is String -> JSONObject.quote(v)
                        else -> v.toString()
                    }
                    changes.add(
                        RemoteItem(
                            col = c.optString("col"),
                            key = c.optString("key"),
                            valueJson = valueJson,
                            updatedAt = c.optLong("updatedAt", 0L),
                            deleted = c.optBoolean("deleted"),
                            device = c.optString("device"),
                            rev = c.optLong("rev", 0L),
                        )
                    )
                }
            }
            SyncResult(true, r.statusCode, o.optLong("rev", 0L), o.optInt("applied", 0), changes, "")
        } catch (t: Throwable) {
            SyncResult(false, r.statusCode, 0, 0, emptyList(), "响应解析失败：${t.message ?: t.javaClass.simpleName}")
        }
    }

    /**
     * 服务端统一取链：返回可播放的绝对 URL（优先 /api/lx/audio 中继地址，车机只连自有域名），失败返回 null。
     * 阻塞 HTTP，调用方在 IO 协程执行。
     */
    fun musicUrl(base: String, name: String, singer: String, id: String, platform: String): String? {
        val body = JSONObject().put("name", name).put("singer", singer).put("id", id).put("platform", platform).toString()
        val r = Http.request("$base/api/music-url", "POST", mapOf("Content-Type" to "application/json"), body, 14000)
        if (!r.ok) return null
        return try {
            val o = JSONObject(r.body)
            if (!o.optBoolean("ok")) return null
            val relay = o.optString("relay")
            if (relay.startsWith("/")) return base + relay
            val direct = o.optString("direct")
            if (direct.startsWith("http://", true) || direct.startsWith("https://", true)) direct else null
        } catch (_: Throwable) {
            null
        }
    }
}
