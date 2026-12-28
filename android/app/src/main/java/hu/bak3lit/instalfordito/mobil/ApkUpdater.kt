package hu.bak3lit.instalfordito.mobil

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 1-Tap Native In-App APK Auto-Updater (v2.2.0).
 * Downloads the latest signed APK straight inside the app with live % progress,
 * then launches Android's built-in Update screen automatically (preserves license & settings!).
 */
class ApkUpdater(private val context: Context) {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val exec = Executors.newSingleThreadExecutor()
    private val downloading = AtomicBoolean(false)

    private val httpClient = OkHttpClient.Builder()
        .followRedirects(true)
        .followSslRedirects(true)
        .connectTimeout(25, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    @Volatile private var pendingApkFile: File? = null
    @Volatile private var lastCallback: ((pct: Int, status: String, done: Boolean, error: Boolean) -> Unit)? = null

    fun downloadAndInstall(
        apkUrl: String,
        onProgress: (pct: Int, status: String, done: Boolean, error: Boolean) -> Unit
    ) {
        if (apkUrl.isBlank() || !apkUrl.startsWith("https://")) {
            onProgress(0, "Érvénytelen frissítési link.", true, true)
            return
        }
        if (!downloading.compareAndSet(false, true)) {
            onProgress(0, "Már folyamatban van a letöltés...", false, false)
            return
        }

        lastCallback = onProgress
        emit(0, "Kapcsolódás a frissítési szerverhez...", false, false)

        exec.execute {
            try {
                val updatesDir = File(context.cacheDir, "updates")
                if (!updatesDir.exists()) updatesDir.mkdirs()
                val outFile = File(updatesDir, "Instal-Fordito-Mobil.apk")
                if (outFile.exists()) {
                    try { outFile.delete() } catch (_: Throwable) {}
                }

                val req = Request.Builder()
                    .url(apkUrl)
                    .header("User-Agent", "InstalForditoMobilUpdater/2.2.0")
                    .build()

                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        throw IllegalStateException("Letöltési hiba (HTTP ${resp.code})")
                    }
                    val body = resp.body ?: throw IllegalStateException("Üres válasz a szervertől")
                    val totalBytes = body.contentLength()

                    var downloaded = 0L
                    var lastPct = -1
                    val buf = ByteArray(16 * 1024)

                    body.byteStream().use { input ->
                        FileOutputStream(outFile).use { output ->
                            while (true) {
                                val read = input.read(buf)
                                if (read == -1) break
                                output.write(buf, 0, read)
                                downloaded += read

                                if (totalBytes > 0) {
                                    val pct = ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 99)
                                    if (pct >= lastPct + 2 || pct == 99) {
                                        lastPct = pct
                                        val mbDone = "%.1f".format(downloaded / (1024.0 * 1024.0))
                                        val mbTotal = "%.1f".format(totalBytes / (1024.0 * 1024.0))
                                        emit(pct, "Letöltés: $pct% ($mbDone / $mbTotal MB)", false, false)
                                    }
                                } else if (downloaded % (512 * 1024) < 16 * 1024) {
                                    val mbDone = "%.1f".format(downloaded / (1024.0 * 1024.0))
                                    emit(50, "Letöltés: $mbDone MB...", false, false)
                                }
                            }
                            output.flush()
                        }
                    }
                }

                if (!outFile.exists() || outFile.length() < 5_000_000L) {
                    throw IllegalStateException("A letöltött APK fájl sérült vagy hiányos (${outFile.length()} bájt).")
                }

                emit(100, "Letöltés kész! Telepítő indítása...", true, false)
                mainHandler.post { launchInstaller(outFile) }
            } catch (e: Throwable) {
                emit(0, "Frissítési hiba: ${e.message ?: e.javaClass.simpleName}", true, true)
            } finally {
                downloading.set(false)
            }
        }
    }

    private fun launchInstaller(apkFile: File) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
                pendingApkFile = apkFile
                emit(
                    100,
                    "Engedélyezd az 'Alkalmazások telepítése' kapcsolót, majd lépj vissza!",
                    true,
                    false
                )
                val settingsIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(settingsIntent)
                return
            }

            pendingApkFile = null
            val apkUri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                apkFile
            )
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(installIntent)
            emit(100, "Nyomj a 'Frissítés / Telepítés' gombra a megnyílt ablakban!", true, false)
        } catch (e: Throwable) {
            emit(0, "Nem sikerült elindítani a telepítőt: ${e.message}", true, true)
        }
    }

    fun resumePendingInstallIfAllowed() {
        val pending = pendingApkFile ?: return
        if (!pending.exists()) {
            pendingApkFile = null
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()) {
            launchInstaller(pending)
        }
    }

    private fun emit(pct: Int, status: String, done: Boolean, error: Boolean) {
        val cb = lastCallback ?: return
        mainHandler.post { cb(pct, status, done, error) }
    }

    fun release() {
        exec.shutdownNow()
    }
}
