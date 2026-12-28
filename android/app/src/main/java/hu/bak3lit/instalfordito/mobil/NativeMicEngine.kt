package hu.bak3lit.instalfordito.mobil

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Continuous native Android SpeechRecognizer with automatic Echo Guard and seamless restarts.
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
    private var langTag = "en-US"

    private val restartRunnable = Runnable {
        if (isRunning) startListeningInternal()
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
            echoResumeAtMs = System.currentTimeMillis() + 420L
        }
    }

    private fun startListeningInternal() {
        if (!isRunning) return
        destroyRecognizer()

        try {
            val sr = SpeechRecognizer.createSpeechRecognizer(context)
            sr.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    if (isRunning) onEvent("listening", "🎤 Hallgatja a TV hangját...")
                }

                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}

                override fun onPartialResults(partialResults: Bundle?) {
                    if (!isRunning || echoPaused || System.currentTimeMillis() < echoResumeAtMs) return
                    val list = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val txt = list?.firstOrNull()?.trim().orEmpty()
                    if (txt.isNotEmpty()) onEvent("interim", txt)
                }

                override fun onResults(results: Bundle?) {
                    if (!isRunning) return
                    if (!echoPaused && System.currentTimeMillis() >= echoResumeAtMs) {
                        val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val txt = list?.firstOrNull()?.trim().orEmpty()
                        if (txt.length >= 2) onEvent("final", txt)
                    }
                    scheduleRestart(220L)
                }

                override fun onError(error: Int) {
                    if (!isRunning) return
                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        isRunning = false
                        onEvent("error", "❌ Mikrofon engedély szükséges a beállításokban!")
                        return
                    }
                    val delay = if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) 550L else 280L
                    scheduleRestart(delay)
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, langTag)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 550L)
            }

            recognizer = sr
            sr.startListening(intent)
        } catch (_: Throwable) {
            scheduleRestart(500L)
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
