package com.carlx.music

import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.TimeUnit

/**
 * V3.0.2：播放控制（MediaController → PlaybackService 的 MediaSession → ExoPlayer）。
 *
 * - 所有 MediaController 调用都在主线程（Media3 要求）；
 * - [loadAndPlay]：「设源 → prepare → 等 STATE_READY / onPlayerError」两步式试播，
 *   与网页版 loadAudioUrl（等 loadedmetadata / error）同语义，失败即可换下一条候选地址。
 */
class PlaybackManager(private val app: Context, private val cb: Callback) {

    interface Callback {
        fun onState(state: Int, name: String)
        fun onPlayingChanged(playing: Boolean)
        fun onProgress(positionMs: Long, durationMs: Long)
        fun onConnected(ok: Boolean, detail: String)
    }

    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var controller: MediaController? = null
    private var connecting = false
    private val controllerReady = CompletableDeferred<MediaController>()
    private var readyDeferred: CompletableDeferred<Long>? = null
    private var ticker: Job? = null

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
            val name = when (state) {
                Player.STATE_READY -> "READY"
                Player.STATE_BUFFERING -> "BUFFERING"
                Player.STATE_ENDED -> "ENDED"
                else -> "IDLE"
            }
            if (state == Player.STATE_READY) {
                val dur = durationOf()
                readyDeferred?.let { if (!it.isCompleted) it.complete(dur) }
            } else if (state == Player.STATE_ENDED) {
                readyDeferred?.let { if (!it.isCompleted) it.completeExceptionally(RuntimeException("播放结束")) }
            }
            cb.onState(state, name)
            controller?.let { cb.onProgress(it.currentPosition.coerceAtLeast(0), durationOf()) }
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            cb.onPlayingChanged(isPlaying)
        }

        override fun onPlayerError(error: PlaybackException) {
            val msg = describe(error)
            readyDeferred?.let { if (!it.isCompleted) it.completeExceptionally(RuntimeException(msg)) }
        }
    }

    private fun durationOf(): Long {
        val d = controller?.duration ?: 0L
        return if (d == C.TIME_UNSET || d < 0) 0L else d
    }

    private fun describe(e: PlaybackException): String {
        val host = e.message?.let { Regex("https?://([^/?#]+)").find(it)?.groupValues?.get(1) } ?: ""
        val suffix = if (host.isNotEmpty()) "（$host）" else ""
        return when (e.errorCode) {
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ->
                "音频网络错误：连不上音频服务器$suffix"
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
            PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE ->
                "音频源不可用：服务器返回错误$suffix"
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
            PlaybackException.ERROR_CODE_DECODING_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED ->
                "音频解码失败：返回的可能不是有效音频$suffix"
            else -> "音频加载失败（${e.errorCodeName}）$suffix"
        }
    }

    /** 主线程调用（或任意线程，内部 post 到主线程） */
    fun connect() {
        if (Looper.myLooper() == Looper.getMainLooper()) doConnect() else main.post { doConnect() }
    }

    private fun doConnect() {
        if (controller != null || connecting) return
        connecting = true
        try {
            val token = SessionToken(app, ComponentName(app, PlaybackService::class.java))
            val future = MediaController.Builder(app, token).buildAsync()
            future.addListener({
                try {
                    val c = future.get(3, TimeUnit.SECONDS)
                    controller = c
                    connecting = false
                    c.addListener(listener)
                    if (!controllerReady.isCompleted) controllerReady.complete(c)
                    cb.onConnected(true, "")
                    startTicker()
                } catch (t: Throwable) {
                    connecting = false
                    cb.onConnected(false, t.message ?: t.javaClass.simpleName)
                }
            }, ContextCompat.getMainExecutor(app))
        } catch (t: Throwable) {
            connecting = false
            cb.onConnected(false, t.message ?: t.javaClass.simpleName)
        }
    }

    private suspend fun ensureController(): MediaController {
        controller?.let { return it }
        withContext(Dispatchers.Main) {
            if (controller == null) doConnect()
        }
        return withTimeoutOrNull(5000) { controllerReady.await() }
            ?: throw RuntimeException("播放服务连接超时")
    }

    private fun startTicker() {
        if (ticker?.isActive == true) return
        ticker = scope.launch {
            while (isActive) {
                delay(500)
                val c = controller ?: continue
                cb.onProgress(c.currentPosition.coerceAtLeast(0), durationOf())
            }
        }
    }

    /**
     * 试播一条地址：prepare + play，等到 STATE_READY（返回时长 ms）或 onPlayerError（抛异常）。
     * 超时 / 出错时会 stop 当前播放，调用方可继续试下一条候选。
     */
    suspend fun loadAndPlay(url: String, timeoutMs: Long = 10000): Long {
        val c = ensureController()
        val d = CompletableDeferred<Long>()
        withContext(Dispatchers.Main) {
            readyDeferred = d
            try {
                c.stop()
                c.clearMediaItems()
                c.setMediaItem(MediaItem.fromUri(url))
                c.prepare()
                c.play()
            } catch (t: Throwable) {
                d.completeExceptionally(t)
            }
        }
        try {
            return withTimeout(timeoutMs) { d.await() }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            throw RuntimeException("音频加载超时（${timeoutMs / 1000}s 内没有开始播放）")
        } finally {
            withContext(NonCancellable + Dispatchers.Main) {
                if (readyDeferred === d) readyDeferred = null
            }
        }
    }

    fun togglePlayPause() {
        val c = controller ?: return
        if (c.isPlaying) c.pause() else {
            if (c.playbackState == Player.STATE_IDLE) c.prepare()
            c.play()
        }
    }

    fun stop() {
        val c = controller ?: return
        c.stop()
        c.clearMediaItems()
    }

    fun seekTo(ms: Long) {
        controller?.seekTo(ms.coerceAtLeast(0))
    }

    fun release() {
        ticker?.cancel()
        controller?.release()
        controller = null
    }
}
