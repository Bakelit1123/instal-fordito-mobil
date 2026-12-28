package hu.bak3lit.instalfordito.mobil

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Genuine Human Hungarian Edge AI Neural TTS (hu-HU-NoemiNeural & hu-HU-TamasNeural).
 * v2.1.0 upgrades:
 *  - Auto clock-skew recovery (fixes HTTP 403 on phones with drifted clocks)
 *  - Immediate turn preemption (new lines never queue behind stale audio)
 *  - Background MediaPlayer.prepare() (cuts ~150 ms)
 *  - Transparent engine/error reporting so fallback is never silent
 */
class EdgeTtsPlayer(private val context: Context) {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val worker = Executors.newCachedThreadPool()
    private val seq = AtomicInteger(0)
    private val playerLock = Any()

    private var mediaPlayer: MediaPlayer? = null
    private var lastTempFile: File? = null
    private var fallbackTts: TextToSpeech? = null
    @Volatile private var fallbackReady = false
    @Volatile private var currentCallback: ((Boolean) -> Unit)? = null
    @Volatile var onStatus: ((engine: String, detail: String) -> Unit)? = null

    init {
        try {
            fallbackTts = TextToSpeech(context.applicationContext) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    try {
                        fallbackTts?.language = Locale("hu", "HU")
                        fallbackReady = true
                    } catch (_: Throwable) {}
                }
            }
            fallbackTts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) { notifySpeaking(true) }
                override fun onDone(utteranceId: String?) { notifySpeaking(false) }
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) { notifySpeaking(false) }
            })
        } catch (_: Throwable) {}
    }

    fun preWarm() {
        worker.execute {
            try {
                warmSession.ensureConnected()
            } catch (_: Throwable) {}
        }
    }

    fun speak(
        text: String,
        voiceName: String,
        ratePercent: Int,
        pitchHz: Int,
        volume: Float,
        onSpeakingChanged: (Boolean) -> Unit
    ) {
        val clean = text.trim()
        if (clean.isEmpty()) return

        val mySeq = seq.incrementAndGet()
        currentCallback = onSpeakingChanged

        // Immediately preempt any stale synthesis turn AND stop old playback!
        warmSession.cancelCurrentTurn()
        stopPlaybackOnly()

        worker.execute {
            if (mySeq != seq.get()) return@execute
            val t0 = System.currentTimeMillis()
            val shortLabel = if (voiceName.contains("Noemi", ignoreCase = true)) "Noémi" else "Tamás"
            try {
                notifySpeaking(true)
                val mp3Bytes = warmSession.synthesize(clean, voiceName, ratePercent, pitchHz) { mySeq == seq.get() }
                if (mySeq != seq.get()) return@execute
                if (mp3Bytes.size < 200) throw IllegalStateException("Üres hangadat")

                val outFile = File(context.cacheDir, "edge_tts_$mySeq.mp3")
                outFile.writeBytes(mp3Bytes)
                val prev = lastTempFile
                lastTempFile = outFile
                if (prev != null && prev.absolutePath != outFile.absolutePath) {
                    try { prev.delete() } catch (_: Throwable) {}
                }

                val ttsMs = System.currentTimeMillis() - t0
                notifyStatus("🎙️ Edge AI ($shortLabel)", "${ttsMs} ms • ${mp3Bytes.size / 1024} KB")

                // Prepare MediaPlayer right here on background thread (cuts ~150ms latency!)
                prepareAndPlayOnBackground(outFile, volume.coerceIn(0.05f, 1.0f), mySeq)
            } catch (e: Throwable) {
                if (mySeq != seq.get()) return@execute
                val errMsg = (e.message ?: e.javaClass.simpleName).take(80)
                notifyStatus("⚠ Offline tartalék", "Edge AI hiba: $errMsg")
                mainHandler.post {
                    if (mySeq == seq.get()) {
                        speakOfflineFallback(clean, ratePercent, volume, mySeq)
                    }
                }
            }
        }
    }

    private fun prepareAndPlayOnBackground(file: File, volume: Float, mySeq: Int) {
        try {
            val mp = MediaPlayer()
            mp.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            mp.setDataSource(file.absolutePath)
            mp.setVolume(volume, volume)
            mp.setOnCompletionListener { player ->
                if (mySeq == seq.get()) notifySpeaking(false)
                releasePlayerIfMatches(player)
            }
            mp.setOnErrorListener { player, _, _ ->
                if (mySeq == seq.get()) notifySpeaking(false)
                releasePlayerIfMatches(player)
                true
            }
            mp.prepare()

            if (mySeq != seq.get()) {
                try { mp.release() } catch (_: Throwable) {}
                return
            }

            synchronized(playerLock) {
                val old = mediaPlayer
                mediaPlayer = mp
                if (old != null) {
                    try {
                        if (old.isPlaying) old.stop()
                        old.release()
                    } catch (_: Throwable) {}
                }
                mp.start()
            }
            notifySpeaking(true)
        } catch (_: Throwable) {
            if (mySeq == seq.get()) notifySpeaking(false)
        }
    }

    private fun releasePlayerIfMatches(player: MediaPlayer) {
        synchronized(playerLock) {
            if (mediaPlayer === player) mediaPlayer = null
        }
        try { player.release() } catch (_: Throwable) {}
    }

    private fun speakOfflineFallback(text: String, ratePercent: Int, volume: Float, mySeq: Int) {
        if (!fallbackReady || fallbackTts == null) {
            notifySpeaking(false)
            return
        }
        try {
            val speed = (1.0f + ratePercent / 100f).coerceIn(0.75f, 1.6f)
            fallbackTts?.setSpeechRate(speed)
            val params = android.os.Bundle()
            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volume.coerceIn(0.1f, 1.0f))
            fallbackTts?.speak(text, TextToSpeech.QUEUE_FLUSH, params, "fb_$mySeq")
        } catch (_: Throwable) {
            notifySpeaking(false)
        }
    }

    fun stop() {
        seq.incrementAndGet()
        warmSession.cancelCurrentTurn()
        stopPlaybackOnly()
        notifySpeaking(false)
    }

    private fun stopPlaybackOnly() {
        synchronized(playerLock) {
            try {
                mediaPlayer?.let {
                    if (it.isPlaying) it.stop()
                    it.release()
                }
            } catch (_: Throwable) {}
            mediaPlayer = null
        }
        try { fallbackTts?.stop() } catch (_: Throwable) {}
    }

    private fun notifySpeaking(speaking: Boolean) {
        val cb = currentCallback ?: return
        mainHandler.post { cb(speaking) }
    }

    private fun notifyStatus(engine: String, detail: String) {
        val cb = onStatus ?: return
        mainHandler.post { cb(engine, detail) }
    }

    fun release() {
        seq.incrementAndGet()
        warmSession.cancelCurrentTurn()
        stopPlaybackOnly()
        try { fallbackTts?.shutdown() } catch (_: Throwable) {}
        fallbackTts = null
        worker.shutdownNow()
    }

    companion object {
        private val warmSession = EdgeWebSocketSession()

        fun synthesizeToMp3Bytes(
            text: String,
            voiceName: String = "hu-HU-NoemiNeural",
            ratePercent: Int = 15,
            pitchHz: Int = 0
        ): ByteArray {
            return warmSession.synthesize(text, voiceName, ratePercent, pitchHz)
        }
    }
}

internal class EdgeWebSocketSession {
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(7, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    private val lock = Any()
    private var activeWs: WebSocket? = null
    private var connectedAtMs: Long = 0L

    private val activeAudioStream = AtomicReference<ByteArrayOutputStream?>(null)
    private val activeTurnLatch = AtomicReference<CountDownLatch?>(null)
    private val activeTurnError = AtomicReference<Throwable?>(null)

    fun cancelCurrentTurn() {
        activeAudioStream.set(null)
        activeTurnError.set(InterruptedException("Preempted"))
        activeTurnLatch.getAndSet(null)?.countDown()
    }

    fun ensureConnected() {
        synchronized(lock) {
            val ageMs = System.currentTimeMillis() - connectedAtMs
            if (activeWs != null && ageMs < 4 * 60 * 1000L) return
            resetLocked()
            connectLocked()
        }
    }

    fun synthesize(
        text: String,
        voiceName: String,
        ratePercent: Int,
        pitchHz: Int,
        isStillCurrent: () -> Boolean = { true }
    ): ByteArray {
        val safeVoice = voiceName.ifBlank { "hu-HU-NoemiNeural" }
        val clampedRate = ratePercent.coerceIn(-30, 60)
        val clampedPitch = pitchHz.coerceIn(-40, 40)
        val rateStr = if (clampedRate >= 0) "+$clampedRate%" else "$clampedRate%"
        val pitchStr = if (clampedPitch >= 0) "+${clampedPitch}Hz" else "${clampedPitch}Hz"
        val escaped = escapeXml(text)

        synchronized(lock) {
            var lastErr: Throwable? = null
            for (attempt in 0 until 2) {
                if (!isStillCurrent()) throw InterruptedException("Cancelled")
                try {
                    val ageMs = System.currentTimeMillis() - connectedAtMs
                    if (activeWs == null || ageMs >= 4 * 60 * 1000L) {
                        resetLocked()
                        connectLocked()
                    }
                    if (!isStillCurrent()) throw InterruptedException("Cancelled")
                    val ws = activeWs ?: throw IllegalStateException("WebSocket nincs csatlakozva")

                    val out = ByteArrayOutputStream()
                    val latch = CountDownLatch(1)
                    activeTurnError.set(null)
                    activeAudioStream.set(out)
                    activeTurnLatch.set(latch)

                    val reqId = UUID.randomUUID().toString().replace("-", "")
                    val ts = edgeTimestamp()
                    val ssml =
                        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='hu-HU'>" +
                            "<voice name='$safeVoice'>" +
                            "<prosody pitch='$pitchStr' rate='$rateStr' volume='+0%'>$escaped</prosody>" +
                            "</voice></speak>"
                    val msg =
                        "X-RequestId:$reqId\r\n" +
                            "Content-Type:application/ssml+xml\r\n" +
                            "X-Timestamp:${ts}Z\r\n" +
                            "Path:ssml\r\n\r\n" +
                            ssml

                    val sent = ws.send(msg)
                    if (!sent) throw IllegalStateException("Küldési hiba")

                    val finished = latch.await(10, TimeUnit.SECONDS)
                    activeAudioStream.set(null)
                    activeTurnLatch.set(null)

                    val err = activeTurnError.getAndSet(null)
                    if (err is InterruptedException) {
                        resetLocked()
                        throw err
                    }
                    if (err != null) throw err
                    if (!finished) {
                        resetLocked()
                        throw IllegalStateException("Időtúllépés (10s)")
                    }

                    val bytes = out.toByteArray()
                    if (bytes.size >= 150) return bytes
                    resetLocked()
                } catch (e: InterruptedException) {
                    throw e
                } catch (e: Throwable) {
                    lastErr = e
                    activeAudioStream.set(null)
                    activeTurnLatch.set(null)
                    resetLocked()
                }
            }
            throw (lastErr ?: IllegalStateException("Edge AI hang hiba"))
        }
    }

    private fun connectLocked(retriedSkew: Boolean = false) {
        val connId = UUID.randomUUID().toString().replace("-", "")
        val secMsGec = EdgeDrm.generateSecMsGecV2()
        val muid = EdgeDrm.generateMuid()

        val wsUrl =
            "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1" +
                "?TrustedClientToken=${EdgeDrm.TRUSTED_CLIENT_TOKEN}" +
                "&Sec-MS-GEC=$secMsGec" +
                "&Sec-MS-GEC-Version=${EdgeDrm.SEC_MS_GEC_VERSION}" +
                "&ConnectionId=$connId"

        val request = Request.Builder()
            .url(wsUrl)
            .header("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold")
            .header(
                "User-Agent",
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0"
            )
            .header("Cookie", "muid=$muid;")
            .header("Pragma", "no-cache")
            .header("Cache-Control", "no-cache")
            .build()

        val openLatch = CountDownLatch(1)
        val openError = AtomicReference<Throwable?>(null)
        val httpCode = AtomicInteger(0)
        val serverDateHeader = AtomicReference<String?>(null)

        val ws = httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val configMsg =
                    "X-Timestamp:${edgeTimestamp()}\r\n" +
                        "Content-Type:application/json; charset=utf-8\r\n" +
                        "Path:speech.config\r\n\r\n" +
                        "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}\r\n"
                webSocket.send(configMsg)
                openLatch.countDown()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text.contains("Path:turn.end", ignoreCase = true)) {
                    activeTurnLatch.get()?.countDown()
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                val data = bytes.toByteArray()
                if (data.size <= 2) return
                val headerLen = ((data[0].toInt() and 0xFF) shl 8) or (data[1].toInt() and 0xFF)
                val audioOffset = 2 + headerLen
                if (audioOffset < data.size) {
                    val headerText = String(data, 2, headerLen, StandardCharsets.UTF_8)
                    if (headerText.contains("Path:audio", ignoreCase = true)) {
                        activeAudioStream.get()?.write(data, audioOffset, data.size - audioOffset)
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                activeTurnLatch.get()?.countDown()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                activeTurnLatch.get()?.countDown()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (response != null) {
                    httpCode.set(response.code)
                    serverDateHeader.set(response.header("Date"))
                }
                openError.set(t)
                openLatch.countDown()
                activeTurnError.set(t)
                activeTurnLatch.get()?.countDown()
                if (activeWs === webSocket) {
                    activeWs = null
                    connectedAtMs = 0L
                }
            }
        })

        val opened = openLatch.await(7, TimeUnit.SECONDS)
        if (!opened || openError.get() != null) {
            try { ws.cancel() } catch (_: Throwable) {}

            // Auto-recover from drifted phone clock on HTTP 403!
            if (!retriedSkew && httpCode.get() == 403) {
                val dateStr = serverDateHeader.get()
                if (!dateStr.isNullOrBlank()) {
                    try {
                        val fmt = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US)
                        val serverDate = fmt.parse(dateStr)
                        if (serverDate != null) {
                            val skew = (serverDate.time / 1000L) - (System.currentTimeMillis() / 1000L)
                            EdgeDrm.clockSkewSeconds = skew
                            connectLocked(retriedSkew = true)
                            return
                        }
                    } catch (_: Throwable) {}
                }
            }

            val codeTxt = if (httpCode.get() > 0) "HTTP ${httpCode.get()}: " else ""
            throw IllegalStateException("$codeTxt${openError.get()?.message ?: "Kapcsolódási hiba"}")
        }

        activeWs = ws
        connectedAtMs = System.currentTimeMillis()
    }

    private fun resetLocked() {
        try { activeWs?.cancel() } catch (_: Throwable) {}
        activeWs = null
        connectedAtMs = 0L
    }

    private fun edgeTimestamp(): String {
        val sdf = SimpleDateFormat("EEE MMM dd yyyy HH:mm:ss 'GMT+0000 (Coordinated Universal Time)'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(Date(System.currentTimeMillis() + EdgeDrm.clockSkewSeconds * 1000L))
    }

    private fun escapeXml(input: String): String {
        return input
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("'", "&apos;")
    }
}
