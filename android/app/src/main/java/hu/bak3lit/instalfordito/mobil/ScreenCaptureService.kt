package hu.bak3lit.instalfordito.mobil

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.view.Display
import android.view.WindowManager
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.ArrayDeque
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Zero-Camera Background Screen-Reading Service (v2.3.1).
 * Fixes Android 14/15 Single-App Screen Sharing (YouTube portrait/landscape, PS Remote Play, Chiaki, Xbox):
 *  - DisplayListener tracks real portrait <-> landscape rotations immediately
 *  - OnImageAvailableListener + safety poll never misses frames
 *  - Smart Auto Full-Screen mode finds subtitles anywhere (top video on portrait YT, middle letterbox, bottom PS5)
 *  - Live notification diagnostics show exact frame size & recognized Hungarian text
 */
class ScreenCaptureService : Service() {

    companion object {
        const val ACTION_START = "hu.bak3lit.instalfordito.ACTION_SCREEN_START"
        const val ACTION_STOP = "hu.bak3lit.instalfordito.ACTION_SCREEN_STOP"

        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        const val EXTRA_SOURCE_LANG = "source_lang"
        const val EXTRA_VOICE_SEL = "voice_sel"
        const val EXTRA_RATE_PCT = "rate_pct"
        const val EXTRA_VOLUME = "volume"
        const val EXTRA_GENDER_SHIFT = "gender_shift"
        const val EXTRA_GEMINI_KEY = "gemini_key"
        const val EXTRA_ALLOW_GEMINI = "allow_gemini"
        const val EXTRA_ZONE_TOP_PCT = "zone_top_pct"
        const val EXTRA_ZONE_BOTTOM_PCT = "zone_bottom_pct"
        const val EXTRA_TRIAL_REM_SECS = "trial_rem_secs"

        private const val CHANNEL_ID = "ifc_screen_dub"
        private const val NOTIF_ID = 2301

        private val UI_NOISE_REGEX = Regex(
            "^(subscribe|feliratkozás|megosztás|tetszik|share|like|dislike|comments?|hozzászólás|views?|megtekintés|remix|clip|download|letöltés|save|mentés|live|élő|auto|hq|hd|4k|cc|skip ads?|hirdetés kihagyása|up next|következő|\\d+:\\d+\\s*/\\s*\\d+:\\d+|\\d+:\\d+|\\d+[.,]?\\d*\\s*[kKmM]?\\s*(views|megtekintés|ezer|millió)?)$",
            RegexOption.IGNORE_CASE
        )

        @Volatile var isRunning: Boolean = false
        @Volatile var onStateCallback: ((running: Boolean, message: String) -> Unit)? = null
        @Volatile var onRawOcrCallback: ((text: String) -> Unit)? = null
        @Volatile var onDialogueCallback: ((speaker: String, gender: String, src: String, hu: String, engine: String, ms: Long, voice: String) -> Unit)? = null
        @Volatile var onTrialTickCallback: ((remainingSecs: Int) -> Unit)? = null
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var bgThread: HandlerThread? = null
    private var bgHandler: Handler? = null
    private val dialogueExec = Executors.newCachedThreadPool()

    private var displayManager: DisplayManager? = null
    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var edgeTts: EdgeTtsPlayer? = null
    private val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)

    private var sourceLang = "en"
    private var voiceSel = "edge-auto"
    private var ratePct = 15
    private var volume = 1.0f
    private var genderShift = true
    private var geminiKey = ""
    private var allowGemini = false
    private var zoneTopFrac = 0.12f
    private var zoneBottomFrac = 0.96f
    private var trialRemSecs = -1

    private var captureWidth = 720
    private var captureHeight = 1280
    private var captureDensity = 320
    private var frameCount = 0

    private val ocrBusy = AtomicBoolean(false)
    private val activeReqSeq = AtomicInteger(0)
    private var lastFingerprint: IntArray? = null
    private var lastFrameProcessMs = 0L
    private var lastScanMs = 0L
    private val recentLines = ArrayDeque<String>()
    private var reusableRowBitmap: Bitmap? = null

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {}
        override fun onDisplayRemoved(displayId: Int) {}
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY && isRunning && mediaProjection != null) {
                bgHandler?.post {
                    if (!isRunning || mediaProjection == null) return@post
                    val (nw, nh) = computeTargetCaptureSize()
                    if (nw != captureWidth || nh != captureHeight) {
                        lastFingerprint = null
                        setupVirtualDisplay()
                    }
                }
            }
        }
    }

    private val captureRunnable = object : Runnable {
        override fun run() {
            if (!isRunning) return
            tryCaptureFrame()
            bgHandler?.postDelayed(this, 320L)
        }
    }

    private val trialTickRunnable = object : Runnable {
        override fun run() {
            if (!isRunning || trialRemSecs < 0) return
            trialRemSecs = (trialRemSecs - 1).coerceAtLeast(0)
            mainHandler.post { onTrialTickCallback?.invoke(trialRemSecs) }
            if (trialRemSecs <= 0) {
                stopSelfClean("⏳ A próbaidőszakod lejárt!")
                return
            }
            mainHandler.postDelayed(this, 1000L)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        val ht = HandlerThread("ifc_screen_capture")
        ht.start()
        bgThread = ht
        bgHandler = Handler(ht.looper)

        displayManager = getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
        displayManager?.registerDisplayListener(displayListener, mainHandler)

        NativeTranslator.preWarm()
        edgeTts = EdgeTtsPlayer(this).also { player ->
            player.onStatus = { engine, detail ->
                if (engine.contains("⚠")) {
                    updateNotification("$engine: $detail")
                }
            }
            player.preWarm()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null || intent.action == ACTION_STOP) {
            stopSelfClean("⏸ Képernyő-olvasó leállítva.")
            return START_NOT_STICKY
        }

        if (intent.action == ACTION_START) {
            sourceLang = intent.getStringExtra(EXTRA_SOURCE_LANG) ?: "en"
            voiceSel = intent.getStringExtra(EXTRA_VOICE_SEL) ?: "edge-auto"
            ratePct = intent.getIntExtra(EXTRA_RATE_PCT, 15)
            volume = intent.getFloatExtra(EXTRA_VOLUME, 1.0f)
            genderShift = intent.getBooleanExtra(EXTRA_GENDER_SHIFT, true)
            geminiKey = intent.getStringExtra(EXTRA_GEMINI_KEY) ?: ""
            allowGemini = intent.getBooleanExtra(EXTRA_ALLOW_GEMINI, false)
            zoneTopFrac = (intent.getIntExtra(EXTRA_ZONE_TOP_PCT, 12).coerceIn(5, 88)) / 100f
            zoneBottomFrac = (intent.getIntExtra(EXTRA_ZONE_BOTTOM_PCT, 96).coerceIn(25, 100)) / 100f
            if (zoneBottomFrac <= zoneTopFrac + 0.08f) zoneBottomFrac = (zoneTopFrac + 0.25f).coerceAtMost(1.0f)
            trialRemSecs = intent.getIntExtra(EXTRA_TRIAL_REM_SECS, -1)

            val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
            @Suppress("DEPRECATION")
            val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
            } else {
                intent.getParcelableExtra(EXTRA_RESULT_DATA)
            }

            if (resultData == null) {
                stopSelfClean("⚠ Nem sikerült megkapni a képernyő-megosztás engedélyt.")
                return START_NOT_STICKY
            }

            // Android 14+ STRICT ORDER 1: startForeground BEFORE getMediaProjection
            val notif = buildNotification("🟢 Képernyő-olvasó aktív — kapcsold be a feliratot (CC) a videón / játékon!")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
            } else {
                startForeground(NOTIF_ID, notif)
            }

            try {
                tearDownProjection()
                val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                val mp = mpm.getMediaProjection(resultCode, resultData)
                    ?: throw IllegalStateException("MediaProjection null")
                mediaProjection = mp

                // Android 14+ STRICT ORDER 2: registerCallback BEFORE createVirtualDisplay
                mp.registerCallback(object : MediaProjection.Callback() {
                    override fun onStop() {
                        mainHandler.post {
                            if (isRunning) stopSelfClean("⏸ Képernyő-megosztás leállt.")
                        }
                    }
                }, bgHandler)

                isRunning = true
                frameCount = 0
                lastFingerprint = null
                recentLines.clear()
                setupVirtualDisplay()

                bgHandler?.removeCallbacks(captureRunnable)
                bgHandler?.postDelayed(captureRunnable, 350L)

                mainHandler.removeCallbacks(trialTickRunnable)
                if (trialRemSecs > 0) {
                    mainHandler.postDelayed(trialTickRunnable, 1000L)
                }

                mainHandler.post {
                    onStateCallback?.invoke(true, "🟢 Háttérben fut! Kapcsold be a feliratot (CC) YouTube-on / PS5-ön!")
                }
            } catch (e: Throwable) {
                stopSelfClean("⚠ Képernyő-olvasó indítási hiba: ${e.message ?: e.javaClass.simpleName}")
            }
        }

        return START_NOT_STICKY
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (isRunning && mediaProjection != null) {
            bgHandler?.post {
                if (isRunning && mediaProjection != null) {
                    lastFingerprint = null
                    setupVirtualDisplay()
                }
            }
        }
    }

    private fun computeTargetCaptureSize(): Pair<Int, Int> {
        val rawW: Int
        val rawH: Int
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val bounds = wm.maximumWindowMetrics.bounds
            rawW = bounds.width().coerceAtLeast(320)
            rawH = bounds.height().coerceAtLeast(320)
        } else {
            val dm = resources.displayMetrics
            rawW = dm.widthPixels.coerceAtLeast(320)
            rawH = dm.heightPixels.coerceAtLeast(320)
        }
        captureDensity = resources.displayMetrics.densityDpi.coerceAtLeast(160)

        val longEdge = maxOf(rawW, rawH)
        val scale = if (longEdge > 1280) 1280f / longEdge else 1.0f
        val w = (((rawW * scale).toInt() / 2) * 2).coerceAtLeast(320)
        val h = (((rawH * scale).toInt() / 2) * 2).coerceAtLeast(320)
        return w to h
    }

    private fun setupVirtualDisplay() {
        val (w, h) = computeTargetCaptureSize()
        captureWidth = w
        captureHeight = h

        try { virtualDisplay?.release() } catch (_: Throwable) {}
        virtualDisplay = null
        try { imageReader?.close() } catch (_: Throwable) {}
        imageReader = null

        val ir = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2)
        ir.setOnImageAvailableListener({
            val now = System.currentTimeMillis()
            if (isRunning && !ocrBusy.get() && now - lastFrameProcessMs >= 260L) {
                tryCaptureFrame()
            }
        }, bgHandler)
        imageReader = ir

        virtualDisplay = mediaProjection?.createVirtualDisplay(
            "InstalForditoScreen",
            captureWidth,
            captureHeight,
            captureDensity,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            ir.surface,
            null,
            bgHandler
        )
    }

    private fun tryCaptureFrame() {
        if (!isRunning || ocrBusy.get()) return
        val ir = imageReader ?: return

        val image = try {
            ir.acquireLatestImage()
        } catch (_: Throwable) {
            null
        } ?: return

        lastFrameProcessMs = System.currentTimeMillis()
        frameCount++
        if (frameCount == 1) {
            updateNotification("📷 Képernyő OK (${captureWidth}×${captureHeight}) • Felirat figyelése...")
        }

        var cropBmp: Bitmap?
        try {
            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val imgW = image.width
            val imgH = image.height
            val rowPadPixels = (rowStride - pixelStride * imgW) / pixelStride
            val fullW = imgW + rowPadPixels

            val full = reusableRowBitmap?.takeIf { !it.isRecycled && it.width == fullW && it.height == imgH }
                ?: Bitmap.createBitmap(fullW, imgH, Bitmap.Config.ARGB_8888).also {
                    try { reusableRowBitmap?.recycle() } catch (_: Throwable) {}
                    reusableRowBitmap = it
                }

            buffer.rewind()
            full.copyPixelsFromBuffer(buffer)

            val cx = (imgW * 0.04f).toInt().coerceIn(0, imgW - 16)
            val cy = (imgH * zoneTopFrac).toInt().coerceIn(0, imgH - 16)
            val cw = (imgW * 0.92f).toInt().coerceIn(16, imgW - cx)
            val ch = (imgH * (zoneBottomFrac - zoneTopFrac)).toInt().coerceIn(16, imgH - cy)

            cropBmp = Bitmap.createBitmap(full, cx, cy, cw, ch)
        } catch (_: Throwable) {
            cropBmp = null
        } finally {
            try { image.close() } catch (_: Throwable) {}
        }

        val bmp = cropBmp ?: return
        if (!hasChangedEnough(bmp)) {
            try { bmp.recycle() } catch (_: Throwable) {}
            return
        }

        lastScanMs = System.currentTimeMillis()
        ocrBusy.set(true)

        val isAutoFull = (zoneBottomFrac - zoneTopFrac) >= 0.65f
        val bmpHeight = bmp.height
        val inputImage = InputImage.fromBitmap(bmp, 0)
        recognizer.process(inputImage)
            .addOnSuccessListener { visionText ->
                val picked = extractSubtitleText(visionText, bmpHeight, isAutoFull)
                val cleaned = cleanOcrLine(picked)
                mainHandler.post {
                    onRawOcrCallback?.invoke(cleaned.ifEmpty { picked.take(65) })
                }
                if (cleaned.isNotEmpty() && !isDuplicate(cleaned)) {
                    rememberLine(cleaned)
                    handleSubtitleLine(cleaned)
                }
            }
            .addOnCompleteListener {
                try { bmp.recycle() } catch (_: Throwable) {}
                ocrBusy.set(false)
            }
    }

    /**
     * In Auto Full-Screen mode, picks clean subtitle lines while ignoring YouTube UI buttons/timers.
     */
    private fun extractSubtitleText(visionText: Text, imgHeight: Int, isAutoFull: Boolean): String {
        val allLines = visionText.textBlocks.flatMap { it.lines }
            .mapNotNull { line ->
                val t = line.text.trim()
                if (t.isEmpty()) return@mapNotNull null
                val box = line.boundingBox
                val bottomY = box?.bottom ?: 0
                Triple(t, bottomY, box?.height() ?: 0)
            }

        if (allLines.isEmpty()) return ""
        if (!isAutoFull) {
            return allLines.joinToString(" ") { it.first }
        }

        // Filter out obvious UI buttons / timestamps / view counts
        val candidates = allLines.filter { (txt, _, _) ->
            val clean = txt.trim()
            if (clean.length < 3) return@filter false
            if (UI_NOISE_REGEX.matches(clean)) return@filter false
            val letters = clean.count { it.isLetter() }
            if (letters < 3) return@filter false
            if (letters.toFloat() / clean.length < 0.55f) return@filter false
            true
        }
        if (candidates.isEmpty()) return ""

        // Group closely positioned lines (within 9% of height) and prefer the bottom-most subtitle cluster
        // In portrait YouTube, video subtitles are usually in upper half (15%..45%), whereas comments are below
        val sorted = candidates.sortedBy { it.second }
        val clusters = ArrayList<MutableList<Triple<String, Int, Int>>>()
        val maxGap = (imgHeight * 0.085f).toInt().coerceAtLeast(24)

        for (item in sorted) {
            val last = clusters.lastOrNull()
            if (last != null && (item.second - last.last().second) <= maxGap && last.size < 3) {
                last.add(item)
            } else {
                clusters.add(mutableListOf(item))
            }
        }

        // Prefer clusters that look like dialogue sentences (2+ words, reasonable length 8..160 chars)
        val dialogueClusters = clusters.filter { c ->
            val joined = c.joinToString(" ") { it.first }
            val words = joined.split(Regex("\\s+")).filter { it.length >= 2 }
            joined.length in 5..180 && words.size >= 2
        }

        val chosen = (dialogueClusters.lastOrNull() ?: clusters.lastOrNull()) ?: return ""
        return chosen.joinToString(" ") { it.first }
    }

    private fun hasChangedEnough(bmp: Bitmap): Boolean {
        val small = Bitmap.createScaledBitmap(bmp, 32, 8, false)
        val pixels = IntArray(256)
        small.getPixels(pixels, 0, 32, 0, 0, 32, 8)
        if (small !== bmp) {
            try { small.recycle() } catch (_: Throwable) {}
        }

        val lumas = FloatArray(256)
        var sum = 0f
        for (i in 0 until 256) {
            val c = pixels[i]
            val r = (c shr 16) and 0xFF
            val g = (c shr 8) and 0xFF
            val b = c and 0xFF
            val l = 0.299f * r + 0.587f * g + 0.114f * b
            lumas[i] = l
            sum += l
        }
        val mean = sum / 256f
        val fp = IntArray(256)
        for (i in 0 until 256) {
            val d = lumas[i] - mean
            fp[i] = when {
                d < -20f -> 0
                d < 8f -> 1
                d < 30f -> 2
                else -> 3
            }
        }

        val prev = lastFingerprint
        lastFingerprint = fp
        if (prev == null) return true
        if (System.currentTimeMillis() - lastScanMs > 1100L) return true

        var diff = 0
        for (i in 0 until 256) {
            if (fp[i] != prev[i]) diff++
        }
        return diff >= 4
    }

    private fun handleSubtitleLine(line: String) {
        val mySeq = activeReqSeq.incrementAndGet()
        dialogueExec.execute {
            val res = NativeTranslator.translate(line, sourceLang, geminiKey, allowGemini)
            if (!isRunning || activeReqSeq.get() != mySeq || res.huText.isBlank()) return@execute

            val voiceName = when {
                voiceSel == "hu-HU-NoemiNeural" || voiceSel == "hu-HU-TamasNeural" -> voiceSel
                genderShift && res.gender == "female" -> "hu-HU-NoemiNeural"
                genderShift && res.gender == "male" -> "hu-HU-TamasNeural"
                else -> "hu-HU-TamasNeural"
            }
            val speechText = NativeTranslator.normalizeHungarianSpeech(res.huText)
            edgeTts?.speak(speechText, voiceName, ratePct, 0, volume) { }

            val shortVoice = if (voiceName.contains("Noemi")) "Noémi" else "Tamás"
            updateNotification("[$shortVoice] ${res.huText}")
            mainHandler.post {
                onDialogueCallback?.invoke(
                    res.speaker ?: "",
                    res.gender,
                    res.sourceText,
                    res.huText,
                    res.engine,
                    res.ms,
                    shortVoice
                )
            }
        }
    }

    private fun cleanOcrLine(raw: String): String {
        if (raw.isBlank()) return ""
        val s = raw
            .replace(Regex("[|_=~^*`<>\\\\/{}\\[\\]]+"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        val letters = s.count { it.isLetter() }
        if (letters < 3) return ""
        if (letters.toFloat() / s.length.coerceAtLeast(1) < 0.48f) return ""
        if (Regex("aktiválja a windowst|activate windows", RegexOption.IGNORE_CASE).containsMatchIn(s)) return ""
        return s
    }

    private fun normalizeCompare(s: String): String {
        return s.lowercase()
            .replace(Regex("[^a-z0-9áéíóöőúüű\\s]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    private fun isDuplicate(text: String): Boolean {
        val norm = normalizeCompare(text)
        if (norm.length < 3) return true
        val normWords = norm.split(' ').filter { it.length >= 2 }.toSet()

        for (prev in recentLines) {
            if (prev == norm) return true
            if (prev.contains(norm) || norm.contains(prev)) {
                val ratio = minOf(prev.length, norm.length).toFloat() / maxOf(prev.length, norm.length).toFloat()
                if (ratio >= 0.65f) return true
            }
            if (normWords.isNotEmpty()) {
                val prevWords = prev.split(' ').filter { it.length >= 2 }.toSet()
                if (prevWords.isNotEmpty()) {
                    val common = normWords.count { it in prevWords }
                    val overlap = common.toFloat() / minOf(normWords.size, prevWords.size).toFloat()
                    if (overlap >= 0.72f) return true
                }
            }
        }
        return false
    }

    private fun rememberLine(text: String) {
        val norm = normalizeCompare(text)
        if (norm.isEmpty()) return
        recentLines.addLast(norm)
        while (recentLines.size > 5) recentLines.removeFirst()
    }

    private fun stopSelfClean(message: String) {
        isRunning = false
        activeReqSeq.incrementAndGet()
        bgHandler?.removeCallbacks(captureRunnable)
        mainHandler.removeCallbacks(trialTickRunnable)
        edgeTts?.stop()
        tearDownProjection()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Throwable) {}
        mainHandler.post { onStateCallback?.invoke(false, message) }
        stopSelf()
    }

    private fun tearDownProjection() {
        try { virtualDisplay?.release() } catch (_: Throwable) {}
        virtualDisplay = null
        try { imageReader?.close() } catch (_: Throwable) {}
        imageReader = null
        try { mediaProjection?.stop() } catch (_: Throwable) {}
        mediaProjection = null
        try { reusableRowBitmap?.recycle() } catch (_: Throwable) {}
        reusableRowBitmap = null
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "Élő Képernyő-szinkron",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Kamera nélküli PS5/Xbox képernyő-olvasás állapota"
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(contentText: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, ScreenCaptureService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        @Suppress("DEPRECATION")
        return builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Instal Fordító • Képernyő-olvasó")
            .setContentText(contentText)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(0, "⏹ Leállítás", stopIntent)
            .build()
    }

    private fun updateNotification(text: String) {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID, buildNotification(text))
        } catch (_: Throwable) {}
    }

    override fun onDestroy() {
        isRunning = false
        activeReqSeq.incrementAndGet()
        try { displayManager?.unregisterDisplayListener(displayListener) } catch (_: Throwable) {}
        bgHandler?.removeCallbacksAndMessages(null)
        mainHandler.removeCallbacksAndMessages(null)
        tearDownProjection()
        edgeTts?.release()
        edgeTts = null
        try { recognizer.close() } catch (_: Throwable) {}
        dialogueExec.shutdownNow()
        try { bgThread?.quitSafely() } catch (_: Throwable) {}
        super.onDestroy()
    }
}
