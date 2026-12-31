package com.carlx.music

import android.content.Context
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import com.dokar.quickjs.evaluate
import kotlinx.coroutines.Dispatchers
import org.json.JSONArray
import org.json.JSONObject

/**
 * 原生音源引擎（技术路线 B）：QuickJS 沙箱执行洛雪音源脚本。
 *
 * V3.0.2 更换引擎实现：taoweiji/quickjs-android（1.4.6，不驱动 JS Promise 微任务）→
 * dokar3/quickjs-kt（1.0.0-alpha13，evaluate 自动驱动 pending job + asyncFunction 协程桥）。
 * 旧引擎下音源脚本里的 `await lx.request(...)` / `.then(...)` 永远不会落地，搜索与取链无法工作。
 *
 * 结构：
 *   本类(Kotlin) → 注册 carLxRequest（asyncFunction，HTTP 走 IO 协程）/ carLxLog
 *   assets/js/lx-utils.js          —— 洛雪运行时工具（md5/aes/rsa/buffer）
 *   assets/js/native-lx-runtime.js —— lx API 协议 + 作用域隔离 + 搜索/取链调度
 *
 * 死循环防护：当前引擎版本未暴露中断处理器，沿用「名称黑名单 + 内容特征」预过滤，
 * 且全部执行都在后台协程，不阻塞界面。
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

    data class InvokeResult(val ok: Boolean, val data: Any?, val error: String)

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

        /** 生成 JS 字符串字面量（JSON 转义之外再处理 U+2028/U+2029，避免被当成换行） */
        private fun quote(s: String): String = JSONObject.quote(s)
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
    }

    private var qjs: QuickJs? = null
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

    fun isReady(): Boolean = qjs != null

    fun close() {
        try {
            qjs?.close()
        } catch (_: Throwable) {
        }
        qjs = null
    }

    data class Progress(val done: Int, val total: Int, val name: String)

    /**
     * 加载全部音源脚本（后台协程调用）。
     * @param files 索引返回的全部脚本名
     * @param fetch 按脚本名取源码（网络 + 缓存）
     */
    suspend fun loadAll(files: List<String>, fetch: (String) -> String?, onProgress: (Progress) -> Unit): LoadStat {
        close()
        synchronized(logs) { logs.clear() }

        val js = QuickJs.create(Dispatchers.IO)
        try {
            js.memoryLimit = 512L * 1024 * 1024
            js.maxStackSize = 2L * 1024 * 1024
        } catch (_: Throwable) {
        }
        js.function("carLxLog") { args ->
            val level = args.getOrNull(0)?.toString() ?: "I"
            val msg = args.getOrNull(1)?.toString() ?: ""
            appendLog("[$level] $msg")
            null
        }
        // 宿主异步桥：返回 Promise，block 作为协程跑在 Dispatchers.IO（多个音源可并发）
        js.asyncFunction("carLxRequest") { args ->
            val payload = args.getOrNull(0)?.toString() ?: ""
            bridgeRequest(payload)
        }
        qjs = js

        // 引导：window/self/global 别名 → lx-utils → 原生运行时
        js.evaluate<Any?>(
            "globalThis.window = globalThis; globalThis.self = globalThis; globalThis.global = globalThis;",
            "boot.js",
        )
        js.evaluate<Any?>(asset("js/lx-utils.js"), "lx-utils.js")
        js.evaluate<Any?>(asset("js/native-lx-runtime.js"), "native-lx-runtime.js")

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
                    js.evaluate<Any?>("__LX_API__.markFailed(${quote(name)}, 'FetchFailed', '源码下载失败');", "mark.js")
                } catch (_: Throwable) {
                }
            } else {
                try {
                    js.evaluate<Any?>("__LX_API__.loadScript(${quote(name)}, ${quote(code)});", "load")
                } catch (t: Throwable) {
                    appendLog("[E] 执行异常 $name: ${(t.message ?: t.javaClass.simpleName).take(160)}")
                }
            }
        }
        onProgress(Progress(total, total, "收尾（运行计时器）"))

        try {
            js.evaluate<Any?>("__LX_API__.runTimers(); __LX_API__.runTimers();", "timers.js")
        } catch (t: Throwable) {
            appendLog("[W] runTimers: ${t.message ?: t.javaClass.simpleName}")
        }
        val statJson = try {
            js.evaluate<String>("JSON.stringify(__LX_API__.getLoadStat())", "stat.js")
        } catch (t: Throwable) {
            appendLog("[E] getLoadStat: ${t.message ?: t.javaClass.simpleName}")
            null
        }
        return parseStat(statJson, skipped)
    }

    /** 读取已注册的音源列表（JSONArray：key/scriptId/scriptName/platform/name/actions/qualitys） */
    suspend fun listSources(): List<SourceRef> {
        val js = qjs ?: return emptyList()
        val raw = try {
            js.evaluate<String>("JSON.stringify(__LX_API__.getSourceList())", "sources.js")
        } catch (_: Throwable) {
            return emptyList()
        }
        return try {
            val arr = JSONArray(raw)
            val out = ArrayList<SourceRef>(arr.length())
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val actions = ArrayList<String>()
                o.optJSONArray("actions")?.let { a -> for (j in 0 until a.length()) actions.add(a.optString(j)) }
                val qualitys = ArrayList<String>()
                o.optJSONArray("qualitys")?.let { a -> for (j in 0 until a.length()) qualitys.add(a.optString(j)) }
                out.add(
                    SourceRef(
                        key = o.optString("key"),
                        scriptId = o.optInt("scriptId", -1),
                        platform = o.optString("platform"),
                        name = o.optString("name"),
                        scriptName = o.optString("scriptName"),
                        actions = actions,
                        qualitys = qualitys,
                    )
                )
            }
            out
        } catch (_: Throwable) {
            emptyList()
        }
    }

    /**
     * 并发搜索多个音源（每源一次 invokeRequest）。
     * @param sources JSONArray，元素 {key, scriptId, platform, actions:["search"], name}
     * @return JSONArray，元素 {key, ok, ms, list:[...] | error}
     */
    suspend fun searchMany(sources: JSONArray, keyword: String, limit: Int = 25): JSONArray {
        val js = qjs ?: return JSONArray()
        val code = "__LX_API__.beginSearch(${quote(sources.toString())}, ${quote(keyword)}, $limit);"
        js.evaluate<Any?>(code, "search.js")
        val res = js.evaluate<String>("__LX_API__.takeResult()", "take.js")
        return try {
            JSONArray(res)
        } catch (e: Exception) {
            val err = JSONObject().put("key", "").put("ok", false).put("ms", 0).put("error", "搜索结果解析失败：${e.message}")
            JSONArray().put(err)
        }
    }

    /**
     * 调用某音源的 request 处理器（search / musicUrl / lyric / pic 等），返回 {ok, data} 或 {ok:false, error}。
     */
    suspend fun invoke(scriptId: Int, source: String, action: String, info: JSONObject): InvokeResult {
        val js = qjs ?: return InvokeResult(false, null, "音源引擎未就绪")
        return try {
            val code = "__LX_API__.beginInvoke($scriptId, ${quote(source)}, ${quote(action)}, ${quote(info.toString())});"
            js.evaluate<Any?>(code, "invoke.js")
            val res = js.evaluate<String>("__LX_API__.takeResult()", "take.js")
            val o = JSONObject(res)
            if (o.optBoolean("ok")) {
                InvokeResult(true, if (o.isNull("data")) null else o.opt("data"), "")
            } else {
                InvokeResult(false, null, o.optString("error", "音源未返回结果"))
            }
        } catch (t: Throwable) {
            InvokeResult(false, null, t.message ?: t.javaClass.simpleName)
        }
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

    // ---------- 原生桥：lx.request（阻塞 HTTP，运行在 IO 协程里） ----------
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
            val timeout = p.optInt("timeout", 15000).coerceIn(3000, 20000)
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
