package hu.bak3lit.instalfordito.mobil

import android.content.Context
import android.content.Intent
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Continuous native Android TV-Audio listener (v2.1.0):
 *  - Android 13+: Segmented session (ZERO restarts & ZERO beeps between sentences!)
 *  - Smart headphone auto-detection (never mutes mic while playing through headphones!)
 *  - On phone speaker: only ignores Hungarian echo while speaking — English TV lines pass right through!
 */
class NativeMicEngine(
    private val context: Context,
    private val onEvent: (type: String, text: String) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null

    @Volatile private var isRunning = false
    @Volatile private var echoPaused = false
    @Volatile private var echoResumeAtMs = 0L
    @Volatile var forceHeadphoneMode: Boolean = false
    private var langTag = "en-US"

    private val restartRunnable = Runnable {
        if (isRunning) startListeningInternal()
    }

    fun isHeadphonesConnected(): Boolean {
        return try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
            val devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            devices.any { d ->
                when (d.type) {
                    AudioDeviceInfo.TYPE_WIRED_HEADSET,
                    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                    AudioDeviceInfo.TYPE_USB_HEADSET,
                    AudioDeviceInfo.TYPE_BLE_HEADSET -> true
                    else -> false
                }
            }
        } catch (_: Throwable) {
            false
        }
    }

    private fun shouldFilterEcho(): Boolean {
        if (forceHeadphoneMode || isHeadphonesConnected()) return false
        return echoPaused || System.currentTimeMillis() < echoResumeAtMs
    }

    private fun isLikelyOwnEcho(txt: String): Boolean {
        if (!shouldFilterEcho()) return false
        // Only suppress Hungarian echo during speaker playback — English TV dialogue passes through!
        return NativeTranslator.isAlreadyHungarian(txt)
    }

    fun start(langCode: String) {
        langTag = when (langCode.lowercase()) {
            "de" -> "de-DE"
            "es" -> "es-ES"
            "fr" -> "fr-FR"
            "hu" -> "hu-HU"
            else -> "en-US"
        }
        mainHandler.post {
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                onEvent("error", "A telefonon nincs elérhető Google beszédfelismerő szolgáltatás!")
                return@post
            }
            isRunning = true
            mainHandler.removeCallbacks(restartRunnable)
            startListeningInternal()
        }
    }

    fun stop() {
        isRunning = false
        mainHandler.post {
            mainHandler.removeCallbacks(restartRunnable)
            destroyRecognizer()
            onEvent("idle", "TV Hang Hallgató leállítva.")
        }
    }

    fun setEchoPaused(speaking: Boolean) {
        echoPaused = speaking
        if (!speaking) {
            echoResumeAtMs = System.currentTimeMillis() + 300L
        }
    }

    private fun startListeningInternal() {
        if (!isRunning) return
        destroyRecognizer()

        try {
            val sr = SpeechRecognizer.createSpeechRecognizer(context)
            sr.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    if (isRunning) {
                        val hp = if (forceHeadphoneMode || isHeadphonesConnected()) " (🎧 Füles mód)" else ""
                        onEvent("listening", "🎤 Folyamatosan hallgatja a TV-t$hp...")
                    }
                }

                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}

                override fun onPartialResults(partialResults: Bundle?) {
                    if (!isRunning) return
                    val txt = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()?.trim().orEmpty()
                    if (txt.isEmpty() || isLikelyOwnEcho(txt)) return
                    onEvent("interim", txt)
                }

                override fun onSegmentResults(segmentResults: Bundle) {
                    if (!isRunning) return
                    val txt = segmentResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()?.trim().orEmpty()
                    if (txt.length >= 2 && !isLikelyOwnEcho(txt)) {
                        onEvent("final", txt)
                    }
                }

                override fun onEndOfSegmentedSession() {
                    if (isRunning) scheduleRestart(350L)
                }

                override fun onResults(results: Bundle?) {
                    if (!isRunning) return
                    val txt = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()?.trim().orEmpty()
                    if (txt.length >= 2 && !isLikelyOwnEcho(txt)) {
                        onEvent("final", txt)
                    }
                    scheduleRestart(if (Build.VERSION.SDK_INT >= 33) 350L else 600L)
                }

                override fun onError(error: Int) {
                    if (!isRunning) return
                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        isRunning = false
                        onEvent("error", "❌ Mikrofon engedély szükséges a beállításokban!")
                        return
                    }
                    val delay = when (error) {
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> 700L
                        SpeechRecognizer.ERROR_NO_MATCH,
                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> if (Build.VERSION.SDK_INT >= 33) 400L else 650L
                        else -> 550L
                    }
                    scheduleRestart(delay)
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, langTag)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 380L)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 700L)
                if (Build.VERSION.SDK_INT >= 33) {
                    putExtra(
                        RecognizerIntent.EXTRA_SEGMENTED_SESSION,
                        RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS
                    )
                }
            }

            recognizer = sr
            sr.startListening(intent)
        } catch (_: Throwable) {
            scheduleRestart(600L)
        }
    }

    private fun scheduleRestart(delayMs: Long) {
        if (!isRunning) return
        mainHandler.removeCallbacks(restartRunnable)
        mainHandler.postDelayed(restartRunnable, delayMs)
    }

    private fun destroyRecognizer() {
        try {
            recognizer?.cancel()
            recognizer?.destroy()
        } catch (_: Throwable) {}
        recognizer = null
    }

    fun release() {
        isRunning = false
        mainHandler.post {
            mainHandler.removeCallbacks(restartRunnable)
            destroyRecognizer()
        }
    }
}
