package com.carlx.music

import android.content.Context
import com.quickjs.JSArray
import com.quickjs.JSContext
import com.quickjs.JSFunction
import com.quickjs.JSObject
import com.quickjs.JavaCallback
import com.quickjs.QuickJS
import org.json.JSONObject

/**
 * 原生音源引擎（技术路线 B）：QuickJS 沙箱执行洛雪音源脚本。
 *
 * 结构：
 *   本类(Kotlin) → 注册 carLxRequest / carLxLog 两个原生函数
 *   assets/js/lx-utils.js          —— 洛雪运行时工具（md5/aes/rsa/buffer，与网页版同一份）
 *   assets/js/native-lx-runtime.js —— lx API 协议 + 作用域隔离 + 死循环脚本识别
 *
 * 注意：QuickJS 当前 AAR 未暴露中断处理器，死循环防护沿用 3.0.0 的「名称黑名单 + 内容特征」，
 *       实际任务在后台线程执行，不影响界面。
 */
class SourceEngine(private val ctx: Context) {

    data class FailItem(val name: String, val error: String, val message: String)

    data class LoadStat(
        val total: Int,
        val loaded: Int,
        val registeredScripts: Int,
        val sources: Int,
        val failed: List<FailItem>,
        val empty: List<String>,
        val skipped: List<String>,
    )

    companion object {
        /** 已确认会在沙箱内死循环/自毁的脚本（与网页版 3.0.0 黑名单 + 3 个 jsjiami 混淆源一致） */
        val HANG_NAMES = listOf(
            "fish-music1.9.0.js",
            "lx-玉宁熙1.2.5.js",
            "xinghai-music-sourcev2.3.20.js",
            "星海音乐源 v3.2.22.js",
            "星海音乐源 v3.2.23.js",
            "lx-music-source V3.0.js",
            "公众号音源2.js",
            "aya音源v1.0.2（QQ无下载）.js",
            "aya音源v1.0.2（QQ无法下载）.js",
            "聚合API接口2.0.js",
        )

        fun isKnownHang(name: String): Boolean = HANG_NAMES.any { name.contains(it) }
    }

    private var quickJS: QuickJS? = null
    private var jsContext: JSContext? = null
    private val logs = ArrayList<String>()

    private fun asset(path: String): String =
        ctx.assets.open(path).bufferedReader(Charsets.UTF_8).use { it.readText() }

    private fun appendLog(line: String) {
        synchronized(logs) {
            if (logs.size >= 300) logs.removeAt(0)
            logs.add(line)
        }
    }

    fun drainLogs(): List<String> = synchronized(logs) { ArrayList(logs).also { logs.clear() } }

    fun close() {
        try {
            jsContext?.close()
        } catch (_: Throwable) {
        }
        try {
            quickJS?.close()
        } catch (_: Throwable) {
        }
        jsContext = null
        quickJS = null
    }

    data class Progress(val done: Int, val total: Int, val name: String)

    /**
     * 同步加载全部音源脚本（必须在后台线程调用）。
     * @param files 索引返回的全部脚本名
     * @param fetch 按脚本名取源码（网络 + 缓存）
     */
    fun loadAll(files: List<String>, fetch: (String) -> String?, onProgress: (Progress) -> Unit): LoadStat {
        close()
        synchronized(logs) { logs.clear() }

        val js = QuickJS.createRuntime()
        val c = js.createContext()
        quickJS = js
        jsContext = c

        val requestFn = JSFunction(c, JavaCallback { _: JSObject?, args: JSArray? ->
            bridgeRequest(args?.getString(0) ?: "")
        })
        val logFn = JSFunction(c, JavaCallback { _: JSObject?, args: JSArray? ->
            val level = args?.getString(0) ?: "I"
            val msg = args?.getString(1) ?: ""
            appendLog("[$level] $msg")
            null
        })
        c.set("carLxRequest", requestFn)
        c.set("carLxLog", logFn)

        // 引导：提供 window/self/global 别名 → 加载 lx-utils（工具库）→ 加载原生运行时
        c.executeVoidScript(
            "globalThis.window = globalThis; globalThis.self = globalThis; globalThis.global = globalThis;",
            "boot.js",
        )
        c.executeVoidScript(asset("js/lx-utils.js"), "lx-utils.js")
        c.executeVoidScript(asset("js/native-lx-runtime.js"), "native-lx-runtime.js")

        val skipped = ArrayList<String>()
        val total = files.size
        var done = 0
        for (name in files) {
            done++
            if (isKnownHang(name)) {
                skipped.add(name)
                onProgress(Progress(done, total, name + "（危险脚本·跳过）"))
                continue
            }
            onProgress(Progress(done - 1, total, name))
            val code = try {
                fetch(name)
            } catch (t: Throwable) {
                appendLog("[E] 下载失败 $name: ${t.message ?: t.javaClass.simpleName}")
                null
            }
            if (code.isNullOrEmpty()) {
                appendLog("[E] 脚本为空 $name")
                try {
                    c.set("__carLxName", name)
                    c.set("__carLxFail__", "源码下载失败")
                    c.executeVoidScript("__LX_API__.markFailed(__carLxName, 'FetchFailed', __carLxFail__);", "mark.js")
                } catch (_: Throwable) {
                }
            } else {
                try {
                    c.set("__carLxName", name)
                    c.set("__carLxCode", code)
                    c.executeVoidScript("__LX_API__.loadScript(__carLxName, __carLxCode);", "load")
                } catch (t: Throwable) {
                    appendLog("[E] 执行异常 $name: ${(t.message ?: t.javaClass.simpleName).take(160)}")
                }
                try {
                    c.set("__carLxCode", "")
                } catch (_: Throwable) {
                }
            }
        }
        onProgress(Progress(total, total, "收尾（运行计时器）"))

        try {
            c.executeVoidScript("__LX_API__.runTimers(); __LX_API__.runTimers();", "timers.js")
        } catch (t: Throwable) {
            appendLog("[W] runTimers: ${t.message ?: t.javaClass.simpleName}")
        }
        val statJson = try {
            c.executeStringScript("JSON.stringify(__LX_API__.getLoadStat())", "stat.js")
        } catch (t: Throwable) {
            appendLog("[E] getLoadStat: ${t.message ?: t.javaClass.simpleName}")
            null
        }
        return parseStat(statJson, skipped)
    }

    private fun parseStat(json: String?, skipped: List<String>): LoadStat {
        if (json.isNullOrEmpty()) return LoadStat(0, 0, 0, 0, emptyList(), emptyList(), skipped)
        return try {
            val o = JSONObject(json)
            val failed = ArrayList<FailItem>()
            val fa = o.optJSONArray("failed")
            if (fa != null) {
                for (i in 0 until fa.length()) {
                    val f = fa.optJSONObject(i) ?: continue
                    failed.add(FailItem(f.optString("name"), f.optString("error"), f.optString("message")))
                }
            }
            val empty = ArrayList<String>()
            val ea = o.optJSONArray("empty")
            if (ea != null) {
                for (i in 0 until ea.length()) empty.add(ea.optString(i))
            }
            LoadStat(
                total = o.optInt("total", 0),
                loaded = o.optInt("loaded", 0),
                registeredScripts = o.optInt("registeredScripts", 0),
                sources = o.optInt("sources", 0),
                failed = failed,
                empty = empty,
                skipped = skipped,
            )
        } catch (e: Exception) {
            LoadStat(0, 0, 0, 0, emptyList(), emptyList(), skipped)
        }
    }

    // ---------- 原生桥：lx.request ----------
    private fun bridgeRequest(payloadJson: String): String {
        return try {
            val p = JSONObject(payloadJson)
            val url = p.optString("url")
            if (url.isEmpty()) return errorJson("missing url")
            val method = p.optString("method", "GET").uppercase()
            val headers = LinkedHashMap<String, String>()
            p.optJSONObject("headers")?.let { h ->
                val keys = h.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    headers[k] = h.optString(k)
                }
            }
            val rawBody = p.optString("body", "")
            val body = if (method == "GET" || method == "HEAD" || rawBody.isEmpty()) null else rawBody
            val timeout = p.optInt("timeout", 15000).coerceIn(3000, 25000)
            val r = Http.request(url, method, headers, body, timeout)
            val o = JSONObject()
            o.put("ok", r.ok)
            o.put("statusCode", r.statusCode)
            o.put("statusMessage", r.statusMessage)
            o.put("contentType", r.contentType)
            o.put("body", r.body)
            val hs = JSONObject()
            r.headers.forEach { (k, v) -> hs.put(k, v) }
            o.put("headers", hs)
            if (!r.ok) o.put("error", r.error.ifEmpty { "HTTP ${r.statusCode}" })
            o.toString()
        } catch (t: Throwable) {
            errorJson(t.message ?: t.javaClass.simpleName)
        }
    }

    private fun errorJson(msg: String): String {
        return JSONObject().put("ok", false).put("statusCode", 0).put("error", msg).toString()
    }
}
