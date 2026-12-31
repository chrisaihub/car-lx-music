package com.carlx.music

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 音源清单 / 脚本拉取（V3.0.1）
 * - 索引：{base}/api/sources → { files: [ ... ] }（与网页版同一接口）
 * - 脚本：{base}/sources/{name}
 * - 本地缓存：filesDir/sources-cache（12 小时 TTL；网络失败时回落缓存）
 */
object SourceRepository {
    private const val CACHE_TTL_MS = 12 * 60 * 60 * 1000L

    data class IndexResult(val base: String, val files: List<String>, val errors: List<String>, val fromCache: Boolean)

    private fun cacheDir(ctx: Context): File = File(ctx.filesDir, "sources-cache").apply { mkdirs() }
    private fun indexCache(ctx: Context): File = File(ctx.filesDir, "sources-index.json")

    fun fetchIndex(ctx: Context, forceRefresh: Boolean = false): IndexResult {
        val errors = ArrayList<String>()
        val cache = indexCache(ctx)
        if (!forceRefresh && cache.exists() && System.currentTimeMillis() - cache.lastModified() < CACHE_TTL_MS) {
            readIndexCache(cache)?.let { return IndexResult(it.first, it.second, errors, true) }
        }
        for (base in AppConfig.sourceBases) {
            val r = Http.request("$base/api/sources", timeoutMs = 8000)
            if (!r.ok) {
                errors.add("$base/api/sources → ${r.error}")
                continue
            }
            try {
                val o = JSONObject(r.body)
                val arr = o.optJSONArray("files")
                if (arr == null || arr.length() == 0) {
                    errors.add("$base/api/sources 清单为空")
                    continue
                }
                val files = (0 until arr.length()).map { arr.getString(it) }.sorted()
                try {
                    cache.writeText(JSONObject().put("base", base).put("files", JSONArray(files)).toString())
                } catch (_: Exception) {
                }
                return IndexResult(base, files, errors, false)
            } catch (e: Exception) {
                errors.add("$base/api/sources 解析失败：${e.message}")
            }
        }
        // 网络全失败 → 回落旧缓存（离线可读清单）
        if (cache.exists()) {
            readIndexCache(cache)?.let {
                errors.add("网络不可用，已使用本地缓存清单")
                return IndexResult(it.first, it.second, errors, true)
            }
        }
        return IndexResult("", emptyList(), errors, false)
    }

    private fun readIndexCache(cache: File): Pair<String, List<String>>? {
        return try {
            val o = JSONObject(cache.readText())
            val base = o.optString("base")
            val arr = o.optJSONArray("files") ?: return null
            val files = (0 until arr.length()).map { arr.getString(it) }
            if (base.isEmpty() || files.isEmpty()) null else Pair(base, files)
        } catch (e: Exception) {
            null
        }
    }

    /** 拉取单个音源脚本；失败时回落本地缓存。返回 null 表示彻底拿不到 */
    fun fetchScript(ctx: Context, base: String, name: String, forceRefresh: Boolean = false): String? {
        val safe = name.replace('/', '_').replace('\\', '_')
        val f = File(cacheDir(ctx), safe)
        val fresh = f.exists() && f.length() > 0 && System.currentTimeMillis() - f.lastModified() < CACHE_TTL_MS
        if (!forceRefresh && fresh) {
            try {
                return f.readText()
            } catch (_: Exception) {
            }
        }
        val bases = LinkedHashSet<String>().apply {
            if (base.isNotEmpty()) add(base)
            addAll(AppConfig.sourceBases)
        }
        for (b in bases) {
            val url = "$b/sources/" + Uri.encode(name)
            val r = Http.request(url, timeoutMs = 20000)
            if (r.ok && r.body.isNotEmpty()) {
                try {
                    f.writeText(r.body)
                } catch (_: Exception) {
                }
                return r.body
            }
        }
        if (f.exists() && f.length() > 0) {
            try {
                return f.readText()
            } catch (_: Exception) {
            }
        }
        return null
    }
}
