package com.carlx.music

import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPInputStream

/**
 * 轻量 HTTP 客户端（HttpURLConnection，无第三方依赖）。
 * - 手动跟随重定向（≤6 跳）：保留 Range / 自定义头（GitHub Release 会跨域跳转）
 * - 自动解 gzip
 * - 同时返回文本与字节，音源脚本的 lx.request 与更新下载共用
 */
object Http {
    data class Resp(
        val ok: Boolean,
        val statusCode: Int,
        val statusMessage: String,
        val headers: Map<String, String>,
        val body: String,
        val bytes: ByteArray,
        val error: String,
    ) {
        val contentType: String get() = headers["content-type"] ?: ""
    }

    fun request(
        url: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
        timeoutMs: Int = 15000,
    ): Resp {
        var curUrl = url
        var curMethod = method.uppercase()
        var curBody = body
        val curHeaders = LinkedHashMap<String, String>().apply { putAll(headers) }
        var lastErr = ""

        for (hop in 0..6) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(curUrl).openConnection() as HttpURLConnection)
                conn.requestMethod = curMethod
                conn.connectTimeout = timeoutMs.coerceIn(2000, 30000)
                conn.readTimeout = timeoutMs.coerceIn(2000, 60000)
                conn.instanceFollowRedirects = false
                conn.useCaches = false
                if (curHeaders.keys.none { it.equals("User-Agent", true) }) {
                    conn.setRequestProperty("User-Agent", AppConfig.ua)
                }
                if (curHeaders.keys.none { it.equals("Accept-Encoding", true) }) {
                    conn.setRequestProperty("Accept-Encoding", "gzip")
                }
                curHeaders.forEach { (k, v) -> if (v.isNotEmpty()) conn.setRequestProperty(k, v) }
                if (curBody != null && curMethod != "GET" && curMethod != "HEAD") {
                    conn.doOutput = true
                    val payload = curBody.toByteArray(Charsets.UTF_8)
                    conn.setFixedLengthStreamingMode(payload.size)
                    conn.outputStream.use { it.write(payload) }
                }
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location")
                    if (!loc.isNullOrEmpty() && hop < 6) {
                        curUrl = URL(URL(curUrl), loc).toString()
                        if (code == 303) {
                            curMethod = "GET"
                            curBody = null
                        }
                        conn.disconnect()
                        continue
                    }
                }
                val respHeaders = LinkedHashMap<String, String>()
                conn.headerFields.forEach { (k, v) ->
                    if (k != null && v != null && v.isNotEmpty()) respHeaders[k.lowercase()] = v.joinToString(", ")
                }
                val stream = if (code in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
                val raw = try {
                    stream?.use { it.readBytes() } ?: ByteArray(0)
                } catch (e: Exception) {
                    ByteArray(0)
                }
                val gz = (respHeaders["content-encoding"] ?: "").contains("gzip", true)
                val bytes = if (gz && raw.isNotEmpty()) {
                    try {
                        GZIPInputStream(raw.inputStream()).use { it.readBytes() }
                    } catch (e: Exception) {
                        raw
                    }
                } else raw
                val text = String(bytes, Charsets.UTF_8)
                val ok = code in 200..299
                return Resp(ok, code, conn.responseMessage ?: "", respHeaders, text, bytes, if (ok) "" else "HTTP $code")
            } catch (e: Exception) {
                lastErr = (e.message ?: e.javaClass.simpleName)
            } finally {
                try {
                    conn?.disconnect()
                } catch (_: Exception) {
                }
            }
            break
        }
        return Resp(false, 0, "", emptyMap(), "", ByteArray(0), lastErr.ifEmpty { "request failed" })
    }

    fun get(url: String, timeoutMs: Int = 15000): Resp = request(url, "GET", emptyMap(), null, timeoutMs)
}
