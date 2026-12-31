package com.carlx.music

import java.net.HttpURLConnection
import java.net.URL

/**
 * V3.0.4：诊断辅助（无 Android UI 依赖，后台协程调用）。
 *
 * [probeAudio] 用 Range bytes=0-2047 对音频地址做真实字节探测：
 *  - 只看状态码 + Content-Type + 首 2KB 字节，不下载整首歌；
 *  - 直连 CDN 与自有中继（/api/lx/audio）用同一把尺子对比，输出可直接复制/上报的播放诊断结论。
 */
object DiagSupport {
    data class AudioProbe(
        val ok: Boolean,
        val status: Int,
        val contentType: String,
        val bytes: Int,
        val ms: Long,
        val error: String,
    ) {
        fun line(): String = if (ok) {
            "✅ HTTP $status" + (if (contentType.isNotEmpty()) " $contentType" else "") + " 读到 ${bytes}B (${ms}ms)"
        } else {
            "❌ " + (if (status > 0) "HTTP $status " else "") + (error.ifEmpty { "无音频数据" }) + " (${ms}ms)"
        }
    }

    fun probeAudio(url: String, timeoutMs: Int = 12_000, ua: String = AppConfig.ua): AudioProbe {
        val t0 = System.currentTimeMillis()
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection)
            conn.requestMethod = "GET"
            conn.connectTimeout = timeoutMs
            conn.readTimeout = timeoutMs
            conn.instanceFollowRedirects = true
            conn.useCaches = false
            conn.setRequestProperty("User-Agent", ua)
            conn.setRequestProperty("Range", "bytes=0-2047")
            val code = conn.responseCode
            val ct = conn.contentType ?: ""
            val bytes = try {
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                stream?.use { ins ->
                    val buf = ByteArray(2048)
                    ins.read(buf).coerceAtLeast(0)
                } ?: 0
            } catch (_: Throwable) {
                0
            }
            val badType = ct.contains("json", true) || ct.contains("html", true) || ct.contains("text/plain", true)
            val ok = code in 200..299 && bytes > 0 && !badType
            val err = when {
                code !in 200..299 -> "服务器返回错误"
                badType -> "返回的不是音频（$ct）"
                bytes <= 0 -> "响应为空"
                else -> ""
            }
            AudioProbe(ok, code, ct, bytes, System.currentTimeMillis() - t0, err)
        } catch (t: Throwable) {
            val m = (t.message ?: t.javaClass.simpleName)
            AudioProbe(false, 0, "", 0, System.currentTimeMillis() - t0, m.take(80))
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Throwable) {
            }
        }
    }
}
