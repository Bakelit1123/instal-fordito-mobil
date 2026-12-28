package hu.bak3lit.instalfordito.mobil

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var edgeTts: EdgeTtsPlayer
    private lateinit var nativeOcr: NativeOcrEngine
    private lateinit var nativeMic: NativeMicEngine
    private lateinit var apkUpdater: ApkUpdater
    private val dialogueExec = Executors.newCachedThreadPool()
    private val activeDialogueReq = AtomicInteger(0)

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingMicLang: String? = null
    private var pendingScreenExtras: Bundle? = null

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val extras = pendingScreenExtras
        pendingScreenExtras = null
        if (result.resultCode == Activity.RESULT_OK && result.data != null && extras != null) {
            val svcIntent = Intent(this, ScreenCaptureService::class.java).apply {
                action = ScreenCaptureService.ACTION_START
                putExtras(extras)
                putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, result.data)
            }
            ContextCompat.startForegroundService(this, svcIntent)
        } else {
            runJs("window.__onScreenCaptureState && window.__onScreenCaptureState(false, ${JSONObject.quote("Képernyő-megosztás megszakítva.")});")
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        val req = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (req != null) {
            if (results.values.all { it }) req.grant(req.resources) else req.deny()
        }

        val lang = pendingMicLang
        pendingMicLang = null
        if (lang != null && results[Manifest.permission.RECORD_AUDIO] == true) {
            nativeMic.start(lang)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        NativeTranslator.preWarm()
        edgeTts = EdgeTtsPlayer(this)
        edgeTts.onStatus = { engine, detail ->
            runJs("window.__onNativeTtsStatus && window.__onNativeTtsStatus(${JSONObject.quote(engine)}, ${JSONObject.quote(detail)});")
        }
        edgeTts.preWarm()

        nativeOcr = NativeOcrEngine()
        nativeMic = NativeMicEngine(this) { type, text ->
            runJs("window.__onNativeMic && window.__onNativeMic(${JSONObject.quote(type)}, ${JSONObject.quote(text)});")
        }
        apkUpdater = ApkUpdater(this)

        ScreenCaptureService.onStateCallback = { running, msg ->
            runJs("window.__onScreenCaptureState && window.__onScreenCaptureState($running, ${JSONObject.quote(msg)});")
        }
        ScreenCaptureService.onRawOcrCallback = { text ->
            runJs("window.__onScreenCaptureRawOcr && window.__onScreenCaptureRawOcr(${JSONObject.quote(text)});")
        }
        ScreenCaptureService.onDialogueCallback = { speaker, gender, src, hu, engine, ms, voice ->
            val obj = JSONObject().apply {
                put("speaker", speaker)
                put("gender", gender)
                put("sourceText", src)
                put("huText", hu)
                put("engine", engine)
                put("ms", ms)
                put("voice", voice)
            }.toString()
            runJs("window.__onScreenCaptureDialogue && window.__onScreenCaptureDialogue($obj);")
        }
        ScreenCaptureService.onTrialTickCallback = { rem ->
            runJs("window.__onScreenCaptureTrialTick && window.__onScreenCaptureTrialTick($rem);")
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this)
        setContentView(webView)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = true
            userAgentString = "$userAgentString InstalForditoMobilAPK/2.3.2"
        }

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (url.startsWith("https://appassets.androidplatform.net/")) return false
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                    true
                } catch (_: Throwable) {
                    false
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val needed = ArrayList<String>()
                    for (res in request.resources) {
                        if (res == PermissionRequest.RESOURCE_VIDEO_CAPTURE &&
                            ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                        ) needed.add(Manifest.permission.CAMERA)
                        if (res == PermissionRequest.RESOURCE_AUDIO_CAPTURE &&
                            ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                        ) needed.add(Manifest.permission.RECORD_AUDIO)
                    }
                    if (needed.isEmpty()) {
                        request.grant(request.resources)
                    } else {
                        pendingWebPermissionRequest = request
                        permissionLauncher.launch(needed.toTypedArray())
                    }
                }
            }
        }

        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    private fun runJs(script: String) {
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    @SuppressLint("HardwareIds")
    private fun computeDeviceId(): String {
        val prefs = getSharedPreferences("ifc_mobil_prefs", MODE_PRIVATE)
        val cached = prefs.getString("device_id", null)
        if (!cached.isNullOrBlank()) return cached

        val rawAndroidId = try {
            Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID)
        } catch (_: Throwable) {
            null
        }
        val seed = if (!rawAndroidId.isNullOrBlank()) "IFC_ANDROID|$rawAndroidId" else "IFC_FALLBACK|${UUID.randomUUID()}"
        val digest = MessageDigest.getInstance("SHA-256").digest(seed.toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02X".format(it) }.take(12)
        val formatted = "${hex.substring(0, 4)}-${hex.substring(4, 8)}-${hex.substring(8, 12)}"
        prefs.edit().putString("device_id", formatted).apply()
        return formatted
    }

    private fun resolveVoiceName(voiceSel: String, gender: String, genderShift: Boolean): String {
        if (voiceSel == "hu-HU-NoemiNeural" || voiceSel == "hu-HU-TamasNeural") return voiceSel
        if (genderShift) {
            if (gender == "female") return "hu-HU-NoemiNeural"
            if (gender == "male") return "hu-HU-TamasNeural"
        }
        return "hu-HU-TamasNeural"
    }

    inner class AndroidBridge {

        @JavascriptInterface fun isNativeApp(): Boolean = true
        @JavascriptInterface fun getAppVersion(): String = "Android APK v2.3.2"
        @JavascriptInterface fun getDeviceId(): String = computeDeviceId()

        @JavascriptInterface fun isScreenCaptureSupported(): Boolean = true
        @JavascriptInterface fun isScreenCaptureRunning(): Boolean = ScreenCaptureService.isRunning

        @JavascriptInterface
        fun startScreenCapture(
            sourceLang: String,
            voiceSel: String,
            ratePercent: Int,
            volume: Float,
            genderShift: Boolean,
            geminiKey: String,
            allowGemini: Boolean,
            zoneTopPct: Int,
            zoneBottomPct: Int,
            trialRemSecs: Int
        ) {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                ) {
                    permissionLauncher.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
                }
                pendingScreenExtras = Bundle().apply {
                    putString(ScreenCaptureService.EXTRA_SOURCE_LANG, sourceLang)
                    putString(ScreenCaptureService.EXTRA_VOICE_SEL, voiceSel)
                    putInt(ScreenCaptureService.EXTRA_RATE_PCT, ratePercent)
                    putFloat(ScreenCaptureService.EXTRA_VOLUME, volume)
                    putBoolean(ScreenCaptureService.EXTRA_GENDER_SHIFT, genderShift)
                    putString(ScreenCaptureService.EXTRA_GEMINI_KEY, geminiKey)
                    putBoolean(ScreenCaptureService.EXTRA_ALLOW_GEMINI, allowGemini)
                    putInt(ScreenCaptureService.EXTRA_ZONE_TOP_PCT, zoneTopPct)
                    putInt(ScreenCaptureService.EXTRA_ZONE_BOTTOM_PCT, zoneBottomPct)
                    putInt(ScreenCaptureService.EXTRA_TRIAL_REM_SECS, trialRemSecs)
                }
                val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                screenCaptureLauncher.launch(mpm.createScreenCaptureIntent())
            }
        }

        @JavascriptInterface
        fun stopScreenCapture() {
            val stopIntent = Intent(this@MainActivity, ScreenCaptureService::class.java).apply {
                action = ScreenCaptureService.ACTION_STOP
            }
            try { startService(stopIntent) } catch (_: Throwable) {}
        }

        @JavascriptInterface
        fun downloadAndInstallApk(apkUrl: String) {
            apkUpdater.downloadAndInstall(apkUrl) { pct, status, done, error ->
                runJs("window.__onApkUpdateProgress && window.__onApkUpdateProgress($pct, ${JSONObject.quote(status)}, $done, $error);")
            }
        }

        @JavascriptInterface
        fun speakEdge(text: String, voiceName: String, ratePercent: Int, pitchHz: Int, volume: Float) {
            val clean = NativeTranslator.normalizeHungarianSpeech(text)
            edgeTts.speak(clean, voiceName, ratePercent, pitchHz, volume) { speaking ->
                runJs("window.__onNativeSpeaking && window.__onNativeSpeaking($speaking);")
            }
        }

        @JavascriptInterface
        fun translateAndSpeak(
            rawText: String,
            sourceLang: String,
            voiceSel: String,
            ratePercent: Int,
            volume: Float,
            genderShift: Boolean,
            geminiKey: String,
            allowGemini: Boolean,
            reqId: Int
        ) {
            activeDialogueReq.set(reqId)
            dialogueExec.execute {
                val res = NativeTranslator.translate(rawText, sourceLang, geminiKey, allowGemini)
                if (activeDialogueReq.get() != reqId) return@execute
                if (res.huText.isBlank()) return@execute

                val voice = resolveVoiceName(voiceSel, res.gender, genderShift)
                val speechText = NativeTranslator.normalizeHungarianSpeech(res.huText)

                // Immediately trigger Edge Neural speech in parallel with UI update!
                if (voiceSel == "edge-auto" || voiceSel == "hu-HU-NoemiNeural" || voiceSel == "hu-HU-TamasNeural") {
                    edgeTts.speak(speechText, voice, ratePercent, 0, volume) { speaking ->
                        runJs("window.__onNativeSpeaking && window.__onNativeSpeaking($speaking);")
                    }
                }

                val payload = JSONObject().apply {
                    put("speaker", res.speaker ?: "")
                    put("gender", res.gender)
                    put("sourceText", res.sourceText)
                    put("huText", res.huText)
                    put("engine", res.engine)
                    put("ms", res.ms)
                    put("voice", if (voice.contains("Noemi")) "Noémi" else "Tamás")
                }.toString()
                runJs("window.__onNativeDialogue && window.__onNativeDialogue($reqId, $payload);")
            }
        }

        @JavascriptInterface
        fun stopSpeech() {
            activeDialogueReq.incrementAndGet()
            edgeTts.stop()
        }

        @JavascriptInterface
        fun ocrImage(b64Jpeg: String, reqId: Int) {
            nativeOcr.recognizeBase64(b64Jpeg) { text ->
                runJs("window.__onNativeOcr && window.__onNativeOcr($reqId, ${JSONObject.quote(text)});")
            }
        }

        @JavascriptInterface
        fun startMic(langCode: String) {
            runOnUiThread {
                val hasPerm = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED
                if (hasPerm) nativeMic.start(langCode)
                else {
                    pendingMicLang = langCode
                    permissionLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
                }
            }
        }

        @JavascriptInterface fun stopMic() = nativeMic.stop()
        @JavascriptInterface fun setMicEchoPaused(paused: Boolean) = nativeMic.setEchoPaused(paused)
        @JavascriptInterface fun setHeadphoneMode(enabled: Boolean) { nativeMic.forceHeadphoneMode = enabled }
        @JavascriptInterface fun isHeadphonesConnected(): Boolean = nativeMic.isHeadphonesConnected()

        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) {
            runOnUiThread {
                if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }

        @JavascriptInterface
        fun openExternalUrl(url: String) {
            runOnUiThread {
                try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Throwable) {}
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack()
        else super.onBackPressed()
    }

    override fun onResume() {
        super.onResume()
        if (::apkUpdater.isInitialized) {
            apkUpdater.resumePendingInstallIfAllowed()
        }
    }

    override fun onDestroy() {
        ScreenCaptureService.onStateCallback = null
        ScreenCaptureService.onRawOcrCallback = null
        ScreenCaptureService.onDialogueCallback = null
        ScreenCaptureService.onTrialTickCallback = null
        dialogueExec.shutdownNow()
        if (::apkUpdater.isInitialized) apkUpdater.release()
        edgeTts.release()
        nativeMic.release()
        nativeOcr.release()
        if (::webView.isInitialized) webView.destroy()
        super.onDestroy()
    }
}
