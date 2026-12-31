package com.carlx.music

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 在线自动更新（V3.0.1）
 * 检查：并行拉多份 app-update.json，取 versionCode 最高的一份
 * 下载：应用内下载到 getExternalFilesDir("updates")，支持断点续传（Range）
 * 校验：SHA256 + 证书指纹必须与本机签名一致（防止装上来路不明的包/签名不一致导致无法覆盖安装）
 * 安装：FileProvider → 系统安装器（无权限时先跳「安装未知应用」授权页，返回后自动继续）
 */
object Updater {
    data class UpdateInfo(
        val version: String,
        val versionCode: Int,
        val apkUrl: String,
        val mirrors: List<String>,
        val size: Long,
        val sha256: String,
        val changelog: String,
    ) {
        val allUrls: List<String>
            get() = (listOf(apkUrl) + mirrors).filter { it.isNotEmpty() }.distinct()
    }

    data class CheckResult(val info: UpdateInfo?, val source: String, val errors: List<String>) {
        val hasUpdate: Boolean get() = info != null && info.versionCode > BuildConfig.VERSION_CODE
    }

    fun parseManifest(json: String): UpdateInfo? {
        return try {
            val o = JSONObject(json)
            val version = o.optString("version")
            val code = o.optInt("versionCode", 0)
            if (version.isEmpty() || code <= 0) return null
            val mirrors = ArrayList<String>()
            val arr = o.optJSONArray("mirrors")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val s = arr.optString(i)
                    if (s.isNotEmpty()) mirrors.add(s)
                }
            }
            // 兼容 apkUrls 字段
            val arr2 = o.optJSONArray("apkUrls")
            if (arr2 != null) {
                for (i in 0 until arr2.length()) {
                    val s = arr2.optString(i)
                    if (s.isNotEmpty()) mirrors.add(s)
                }
            }
            UpdateInfo(
                version = version,
                versionCode = code,
                apkUrl = o.optString("apkUrl"),
                mirrors = mirrors,
                size = o.optLong("size", 0L),
                sha256 = o.optString("sha256"),
                changelog = o.optString("changelog"),
            )
        } catch (e: Exception) {
            null
        }
    }

    /** 拉取所有候选清单，取版本最高的一份（镜像滞后也不挡更新） */
    fun check(): CheckResult {
        var best: UpdateInfo? = null
        var bestSource = ""
        val errors = ArrayList<String>()
        for (url in AppConfig.manifestUrls) {
            val short = AppConfig.shortName(url)
            val r = Http.request(url + "?t=" + System.currentTimeMillis(), timeoutMs = 6000)
            if (!r.ok) {
                errors.add("$short ${r.error}")
                continue
            }
            val info = parseManifest(r.body)
            if (info == null) {
                errors.add("$short 清单格式无效")
                continue
            }
            if (best == null || info.versionCode > best.versionCode) {
                best = info
                bestSource = short
            }
        }
        return CheckResult(best, bestSource, errors)
    }

    fun sha256Bytes(bytes: ByteArray): String {
        val d = MessageDigest.getInstance("SHA-256").digest(bytes)
        val sb = StringBuilder()
        for (b in d) sb.append(String.format("%02x", b))
        return sb.toString()
    }

    fun sha256File(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { ins ->
            val buf = ByteArray(128 * 1024)
            while (true) {
                val n = ins.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        val sb = StringBuilder()
        for (b in md.digest()) sb.append(String.format("%02x", b))
        return sb.toString()
    }

    private fun ownCertSha256(ctx: Context): String? {
        return try {
            @Suppress("DEPRECATION")
            val info = ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNATURES)
            @Suppress("DEPRECATION")
            val sig = info.signatures?.firstOrNull() ?: return null
            sha256Bytes(sig.toByteArray())
        } catch (e: Exception) {
            null
        }
    }

    /** 校验待安装 APK 的签名证书与本机一致（固定签名保证可覆盖安装、不被替换） */
    fun verifySameSignature(ctx: Context, apk: File): Boolean {
        val own = ownCertSha256(ctx) ?: return false
        return try {
            @Suppress("DEPRECATION")
            val arch = ctx.packageManager.getPackageArchiveInfo(apk.absolutePath, PackageManager.GET_SIGNATURES) ?: return false
            @Suppress("DEPRECATION")
            val sigs = arch.signatures ?: return false
            sigs.any { sha256Bytes(it.toByteArray()).equals(own, true) }
        } catch (e: Exception) {
            false
        }
    }

    data class DownloadOutcome(val file: File, val viaUrl: String, val resumed: Boolean)

    /**
     * 下载更新包：逐个候选地址尝试（主地址失败自动换镜像），
     * 每个地址内用 Range 断点续传；下载完做 SHA256 + 签名校验，不通过就丢掉重来。
     */
    fun downloadApk(
        ctx: Context,
        info: UpdateInfo,
        onProgress: (done: Long, total: Long) -> Unit,
        onStatus: (String) -> Unit,
    ): DownloadOutcome {
        val dir = (ctx.getExternalFilesDir("updates") ?: File(ctx.filesDir, "updates")).apply { mkdirs() }
        val dest = File(dir, "CarLXMusic-${info.version}.apk")
        val part = File(dir, "CarLXMusic-${info.version}.apk.part")
        val errors = ArrayList<String>()
        for (url in info.allUrls) {
            val short = AppConfig.shortName(url)
            try {
                onStatus("正在下载（$short）…")
                val resumed = part.exists() && part.length() > 0
                downloadOne(url, part, info.size, onProgress)
                val got = part.length()
                if (info.size > 0 && got != info.size) throw Exception("大小不符：得到 $got / 期望 ${info.size}")
                if (info.sha256.isNotEmpty()) {
                    val sha = sha256File(part)
                    if (!sha.equals(info.sha256, ignoreCase = true)) {
                        throw Exception("SHA256 不符（得到 ${sha.take(16)}…）")
                    }
                }
                if (!verifySameSignature(ctx, part)) {
                    part.delete()
                    throw Exception("签名证书与本机不一致，已拒绝安装")
                }
                if (dest.exists()) dest.delete()
                if (!part.renameTo(dest)) {
                    part.copyTo(dest, overwrite = true)
                    part.delete()
                }
                return DownloadOutcome(dest, short, resumed)
            } catch (e: Exception) {
                errors.add("$short ${e.message ?: e.javaClass.simpleName}")
                part.delete() // 内容不可信或地址异常：清掉分片，下一地址从头下
            }
        }
        throw Exception("下载失败：" + errors.joinToString("；"))
    }

    private fun downloadOne(url: String, part: File, expectedSize: Long, onProgress: (Long, Long) -> Unit) {
        var existing = if (part.exists()) part.length() else 0L
        if (expectedSize > 0 && existing >= expectedSize) existing = 0L

        var curUrl = url
        var conn: HttpURLConnection? = null
        var code = 0
        for (hop in 0..6) {
            val c = URL(curUrl).openConnection() as HttpURLConnection
            c.instanceFollowRedirects = false
            c.connectTimeout = 15000
            c.readTimeout = 30000
            c.useCaches = false
            c.setRequestProperty("User-Agent", AppConfig.ua)
            if (existing > 0) c.setRequestProperty("Range", "bytes=$existing-")
            code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location")
                c.disconnect()
                if (loc.isNullOrEmpty() || hop >= 6) throw Exception("重定向异常")
                curUrl = URL(URL(curUrl), loc).toString()
                continue
            }
            conn = c
            break
        }
        val c = conn ?: throw Exception("无法连接")
        try {
            if (code == 416 && existing > 0) {
                onProgress(existing, existing)
                return
            }
            if (code == 206) {
                // 续传
            } else if (code == 200) {
                existing = 0L
            } else {
                throw Exception("HTTP $code")
            }
            val headerLen = c.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
            val total = when {
                code == 206 && headerLen > 0 -> existing + headerLen
                expectedSize > 0 -> expectedSize
                headerLen > 0 -> headerLen
                else -> -1L
            }
            val out = FileOutputStream(part, existing > 0)
            try {
                c.inputStream.use { ins ->
                    val buf = ByteArray(64 * 1024)
                    var done = existing
                    var lastReport = 0L
                    onProgress(done, total)
                    while (true) {
                        val n = ins.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        done += n
                        if (done - lastReport >= 256 * 1024 || (total > 0 && done >= total)) {
                            lastReport = done
                            onProgress(done, total)
                        }
                    }
                    onProgress(done, total)
                }
            } finally {
                try {
                    out.close()
                } catch (_: Exception) {
                }
            }
        } finally {
            c.disconnect()
        }
    }

    // ---------- 安装 ----------

    fun canRequestInstall(ctx: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.packageManager.canRequestPackageInstalls() else true

    fun openInstallPermission(ctx: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val i = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.packageName))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(i)
            } catch (_: Exception) {
            }
        }
    }

    /** 拉起系统安装器；返回 null 表示已拉起，否则返回给用户看的提示 */
    fun install(ctx: Context, apk: File): String? {
        return try {
            if (!apk.exists()) return "安装包不存在，请重新下载"
            if (!canRequestInstall(ctx)) {
                openInstallPermission(ctx)
                return "请先允许「安装未知应用」，返回后自动继续安装"
            }
            val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".fileprovider", apk)
            val i = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
            null
        } catch (t: Throwable) {
            "拉起安装器失败：" + (t.message ?: t.javaClass.simpleName)
        }
    }
}
