package hu.bak3lit.instalfordito.mobil

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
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

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var edgeTts: EdgeTtsPlayer
    private lateinit var nativeOcr: NativeOcrEngine
    private lateinit var nativeMic: NativeMicEngine

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingMicLang: String? = null

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        // Handle WebView camera/mic grant
        val req = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (req != null) {
            val allGranted = results.values.all { it }
            if (allGranted) {
                req.grant(req.resources)
            } else {
                req.deny()
            }
        }

        // Handle native mic pending start
        val lang = pendingMicLang
        pendingMicLang = null
        if (lang != null && results[Manifest.permission.RECORD_AUDIO] == true) {
            nativeMic.start(lang)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        edgeTts = EdgeTtsPlayer(this)
        edgeTts.preWarm()
        nativeOcr = NativeOcrEngine()
        nativeMic = NativeMicEngine(this) { type, text ->
            val escapedType = JSONObject.quote(type)
            val escapedText = JSONObject.quote(text)
            runJs("window.__onNativeMic && window.__onNativeMic($escapedType, $escapedText);")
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
            userAgentString = "$userAgentString InstalForditoMobilAPK/2.0.0"
        }

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (url.startsWith("https://appassets.androidplatform.net/")) {
                    return false
                }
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
                        ) {
                            needed.add(Manifest.permission.CAMERA)
                        }
                        if (res == PermissionRequest.RESOURCE_AUDIO_CAPTURE &&
                            ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                        ) {
                            needed.add(Manifest.permission.RECORD_AUDIO)
                        }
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
        val seed = if (!rawAndroidId.isNullOrBlank()) {
            "IFC_ANDROID|$rawAndroidId"
        } else {
            "IFC_FALLBACK|${UUID.randomUUID()}"
        }

        val digest = MessageDigest.getInstance("SHA-256").digest(seed.toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02X".format(it) }.take(12)
        val formatted = "${hex.substring(0, 4)}-${hex.substring(4, 8)}-${hex.substring(8, 12)}"
        prefs.edit().putString("device_id", formatted).apply()
        return formatted
    }

    inner class AndroidBridge {

        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getAppVersion(): String = "Android APK v2.0.0"

        @JavascriptInterface
        fun getDeviceId(): String = computeDeviceId()

        @JavascriptInterface
        fun speakEdge(text: String, voiceName: String, ratePercent: Int, pitchHz: Int, volume: Float) {
            edgeTts.speak(text, voiceName, ratePercent, pitchHz, volume) { speaking ->
                runJs("window.__onNativeSpeaking && window.__onNativeSpeaking($speaking);")
            }
        }

        @JavascriptInterface
        fun stopSpeech() {
            edgeTts.stop()
        }

        @JavascriptInterface
        fun ocrImage(b64Jpeg: String, reqId: Int) {
            nativeOcr.recognizeBase64(b64Jpeg) { text ->
                val quoted = JSONObject.quote(text)
                runJs("window.__onNativeOcr && window.__onNativeOcr($reqId, $quoted);")
            }
        }

        @JavascriptInterface
        fun startMic(langCode: String) {
            runOnUiThread {
                val hasPerm = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED
                if (hasPerm) {
                    nativeMic.start(langCode)
                } else {
                    pendingMicLang = langCode
                    permissionLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
                }
            }
        }

        @JavascriptInterface
        fun stopMic() {
            nativeMic.stop()
        }

        @JavascriptInterface
        fun setMicEchoPaused(paused: Boolean) {
            nativeMic.setEchoPaused(paused)
        }

        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) {
            runOnUiThread {
                if (on) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }

        @JavascriptInterface
        fun openExternalUrl(url: String) {
            runOnUiThread {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (_: Throwable) {}
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        edgeTts.release()
        nativeMic.release()
        nativeOcr.release()
        if (::webView.isInitialized) webView.destroy()
        super.onDestroy()
    }
}
