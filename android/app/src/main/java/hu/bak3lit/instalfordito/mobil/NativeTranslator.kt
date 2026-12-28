package hu.bak3lit.instalfordito.mobil

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

data class TranslationResult(
    val speaker: String?,
    val gender: String,
    val sourceText: String,
    val huText: String,
    val engine: String,
    val ms: Long
)

/**
 * Fast native HTTP/2 Kotlin translator (replaces slow WebView fetch() calls!).
 * Pre-warmed persistent connection + 500-entry LRU cache + 0ms direct Hungarian + Hungarian speech cleanup.
 */
object NativeTranslator {

    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .build()

    private val cacheLock = Any()
    private val cache = object : LinkedHashMap<String, TranslationResult>(512, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, TranslationResult>?): Boolean {
            return size > 500
        }
    }

    private val FEMALE_NAMES = setOf(
        "lucia", "amanda", "tracey", "sadie", "abigail", "mary", "karen", "tilly",
        "molly", "susan", "judy", "panam", "evelyn", "alt", "ellie", "abby", "dina",
        "chloe", "lara", "aloy", "yennefer", "triss", "ciri", "jill", "claire", "ada",
        "freya", "mj", "maria", "sofia", "elena", "anna", "emma", "sarah", "kate", "lisa",
        "woman", "girl", "lady"
    )

    private val MALE_NAMES = setOf(
        "jason", "michael", "franklin", "trevor", "lamar", "lester", "arthur", "dutch",
        "john", "micah", "hosea", "javier", "bill", "charles", "lenny", "v", "johnny",
        "jackie", "takemura", "joel", "tommy", "geralt", "kratos", "atreus", "peter",
        "miles", "leon", "chris", "ethan", "raul", "brian", "cal", "boobie", "dre",
        "man", "guy", "cop", "officer", "guard", "boss"
    )

    private val COMMON_EN = setOf(
        "the", "you", "your", "that", "this", "with", "have", "from", "they", "what",
        "about", "would", "there", "their", "think", "going", "right", "here", "just",
        "come", "know", "want", "need", "dont", "cant", "wont", "aint", "fuck", "shit",
        "damn", "yeah", "okay", "wait", "stop", "look", "listen", "tell", "back", "down",
        "where", "when", "why", "how", "who", "all", "not", "but", "and", "for", "are", "was", "is", "it"
    )

    private val COMMON_HU = setOf(
        "hogy", "nem", "igen", "vagy", "volt", "lesz", "csak", "megy", "gyere", "várj",
        "nézd", "hallod", "tudom", "akarok", "kell", "miért", "mikor", "merre", "itt",
        "ott", "most", "azt", "ezt", "egy", "már", "még", "köszi", "bocs", "szia", "hé", "vigyázz"
    )

    private val SPEAKER_REGEX = Regex("^([A-Za-zÀ-ÖØ-öø-ÿ0-9 _.'-]{2,22})\\s*:\\s*(.+)$")
    private val HU_ACCENT_REGEX = Regex("[áéíóöőúüűÁÉÍÓÖŐÚÜŰ]")
    private val NON_WORD_REGEX = Regex("[^a-zà-öø-ÿőű\\s']")
    private val BRACKET_REGEX = Regex("\\[[^\\]]*\\]")
    private val WHITESPACE_REGEX = Regex("\\s+")
    private val NON_LETTER_REGEX = Regex("[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű]")

    private val SPEECH_REPLACEMENTS = listOf(
        Regex("\\bGTA\\s*VI\\b", RegexOption.IGNORE_CASE) to "Gétéá hat",
        Regex("\\bGTA\\s*6\\b", RegexOption.IGNORE_CASE) to "Gétéá hat",
        Regex("\\bGTA\\b", RegexOption.IGNORE_CASE) to "Gétéá",
        Regex("\\bVice City\\b", RegexOption.IGNORE_CASE) to "Vájsz Sziti",
        Regex("\\bJason\\b", RegexOption.IGNORE_CASE) to "Dzséjszon",
        Regex("\\bLeonida\\b", RegexOption.IGNORE_CASE) to "Leonída",
        Regex("\\bRockstar\\b", RegexOption.IGNORE_CASE) to "Roksztár",
        Regex("\\bPS5\\b", RegexOption.IGNORE_CASE) to "Pé-es öt",
        Regex("\\bXbox\\b", RegexOption.IGNORE_CASE) to "Ikszbox",
        Regex("\\bOK\\b") to "oké",
        Regex("\\bOkay\\b", RegexOption.IGNORE_CASE) to "oké",
        Regex("\\bOMG\\b", RegexOption.IGNORE_CASE) to "úristen",
        Regex("\\bWTF\\b", RegexOption.IGNORE_CASE) to "mi a fene"
    )

    fun preWarm() {
        Thread {
            try {
                val req = Request.Builder()
                    .url("https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=hu&q=ok")
                    .header("User-Agent", "Mozilla/5.0")
                    .build()
                httpClient.newCall(req).execute().use { /* warm TLS/HTTP2 socket */ }
            } catch (_: Throwable) {}
        }.start()
    }

    fun parseSpeaker(rawText: String): Pair<String?, String> {
        val t = rawText.trim()
        val m = SPEAKER_REGEX.find(t)
        if (m != null) {
            val cand = m.groupValues[1].trim()
            val body = m.groupValues[2].trim()
            if (body.length >= 2 && cand.split(WHITESPACE_REGEX).size <= 3) {
                return cand to body
            }
        }
        return null to t
    }

    fun guessGender(speaker: String?, rawText: String = ""): String {
        val s = (speaker ?: "").lowercase().trim()
        if (s.isNotEmpty()) {
            val first = s.split(WHITESPACE_REGEX).firstOrNull().orEmpty()
            if (first in FEMALE_NAMES) return "female"
            if (first in MALE_NAMES) return "male"
        }
        val low = rawText.lowercase()
        if (low.startsWith("lucia")) return "female"
        if (low.startsWith("jason")) return "male"
        return "unknown"
    }

    fun isAlreadyHungarian(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty()) return false
        val hasAccent = HU_ACCENT_REGEX.containsMatchIn(clean)
        val words = clean.lowercase().replace(NON_WORD_REGEX, " ").split(WHITESPACE_REGEX).filter { it.isNotEmpty() }
        var enHits = 0
        var huHits = 0
        for (w in words) {
            val bare = w.replace("'", "")
            if (bare in COMMON_EN) enHits++
            if (bare in COMMON_HU) huHits++
        }
        if (hasAccent && enHits == 0) return true
        if (huHits >= 2 && enHits == 0) return true
        return false
    }

    fun normalizeHungarianSpeech(text: String): String {
        var s = text.trim()
        if (s.isEmpty()) return ""
        s = s.replace(BRACKET_REGEX, " ").replace(WHITESPACE_REGEX, " ").trim()

        val letters = s.replace(NON_LETTER_REGEX, "")
        if (letters.length >= 4 && letters == letters.uppercase()) {
            s = s.lowercase().replaceFirstChar { it.uppercase() }
        }

        for ((re, rep) in SPEECH_REPLACEMENTS) {
            s = re.replace(s, rep)
        }
        return s.replace(WHITESPACE_REGEX, " ").trim()
    }

    fun translate(
        rawText: String,
        sourceLang: String = "en",
        geminiApiKey: String = "",
        allowGemini: Boolean = false
    ): TranslationResult {
        val (speaker, cleanSource) = parseSpeaker(rawText)
        if (cleanSource.length < 2) {
            return TranslationResult(speaker, "unknown", "", "", "skip", 0L)
        }

        val t0 = System.currentTimeMillis()
        if (sourceLang == "hu" || isAlreadyHungarian(cleanSource)) {
            return TranslationResult(
                speaker,
                guessGender(speaker, rawText),
                cleanSource,
                cleanSource,
                "direkt-hu",
                System.currentTimeMillis() - t0
            )
        }

        val useGemini = allowGemini && geminiApiKey.trim().startsWith("AIza")
        val cacheKey = "$sourceLang|${if (useGemini) "g" else "f"}|${cleanSource.lowercase()}"
        synchronized(cacheLock) {
            cache[cacheKey]?.let { hit ->
                return hit.copy(ms = 0L, engine = "${hit.engine} (cache)")
            }
        }

        var huText = ""
        var gender = guessGender(speaker, rawText)
        var engine = "free"

        if (useGemini) {
            try {
                val g = translateWithGemini(speaker, cleanSource, geminiApiKey.trim())
                if (g != null && g.first.isNotBlank()) {
                    huText = g.first
                    if (g.second.isNotBlank() && g.second != "unknown") gender = g.second
                    engine = "Gemini AI"
                }
            } catch (_: Throwable) {}
        }

        if (huText.isBlank()) {
            val (t, eng) = translateFreeCascade(cleanSource, sourceLang)
            huText = t
            engine = eng
        }

        val res = TranslationResult(
            speaker = speaker,
            gender = gender,
            sourceText = cleanSource,
            huText = huText.ifBlank { cleanSource },
            engine = engine,
            ms = System.currentTimeMillis() - t0
        )
        synchronized(cacheLock) { cache[cacheKey] = res }
        return res
    }

    private fun translateFreeCascade(text: String, sourceLang: String): Pair<String, String> {
        val sl = if (sourceLang.isBlank() || sourceLang == "auto") "en" else sourceLang
        val q = URLEncoder.encode(text, "UTF-8")

        // 1. Google dict-chrome-ex (HTTP/2 warm, ~120-250ms)
        try {
            val req = Request.Builder()
                .url("https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=$sl&tl=hu&q=$q")
                .header("User-Agent", "Mozilla/5.0")
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val body = resp.body?.string().orEmpty()
                    val arr = JSONArray(body)
                    if (arr.length() > 0) {
                        val first = arr.opt(0)
                        val joined = when (first) {
                            is String -> first
                            is JSONArray -> first.optString(0, "")
                            else -> ""
                        }.trim()
                        if (joined.isNotEmpty()) return joined to "Google Gyors"
                    }
                }
            }
        } catch (_: Throwable) {}

        // 2. Google GTX fallback
        try {
            val req = Request.Builder()
                .url("https://translate.googleapis.com/translate_a/single?client=gtx&sl=$sl&tl=hu&dt=t&q=$q")
                .header("User-Agent", "Mozilla/5.0")
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val body = resp.body?.string().orEmpty()
                    val arr = JSONArray(body)
                    val sents = arr.optJSONArray(0)
                    if (sents != null) {
                        val sb = StringBuilder()
                        for (i in 0 until sents.length()) {
                            val item = sents.optJSONArray(i)
                            if (item != null) sb.append(item.optString(0, ""))
                        }
                        val joined = sb.toString().trim()
                        if (joined.isNotEmpty()) return joined to "Google GTX"
                    }
                }
            }
        } catch (_: Throwable) {}

        // 3. MyMemory fallback
        try {
            val req = Request.Builder()
                .url("https://api.mymemory.translated.net/get?q=$q&langpair=$sl|hu")
                .header("User-Agent", "Mozilla/5.0")
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val obj = JSONObject(resp.body?.string().orEmpty())
                    val t = obj.optJSONObject("responseData")?.optString("translatedText", "").orEmpty().trim()
                    if (t.isNotEmpty() && !t.contains("MYMEMORY WARNING")) return t to "MyMemory"
                }
            }
        } catch (_: Throwable) {}

        return text to "offline"
    }

    private fun translateWithGemini(speaker: String?, cleanSource: String, apiKey: String): Pair<String, String>? {
        val prompt =
            "Te egy profi magyar játékszinkron-rendező vagy. Fordítsd le a következő játékbeli feliratot rendkívül természetes, élő, beszélt magyar nyelvre. " +
                "Válaszolj KIZÁRÓLAG érvényes JSON-nal: {\"hu\":\"magyar szöveg\",\"gender\":\"male|female|unknown\"}\n\n" +
                (if (!speaker.isNullOrBlank()) "Karakter: $speaker\nSzöveg: $cleanSource" else "Szöveg: $cleanSource")

        val jsonBody = JSONObject().apply {
            put("contents", JSONArray().put(JSONObject().apply {
                put("role", "user")
                put("parts", JSONArray().put(JSONObject().put("text", prompt)))
            }))
            put("generationConfig", JSONObject().apply {
                put("temperature", 0.25)
                put("responseMimeType", "application/json")
                put("thinkingConfig", JSONObject().put("thinkingBudget", 0))
            })
        }.toString()

        val mediaType = "application/json; charset=utf-8".toMediaType()
        for (model in listOf("gemini-2.5-flash", "gemini-2.0-flash")) {
            val url = "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent?key=${URLEncoder.encode(apiKey, "UTF-8")}"
            val req = Request.Builder().url(url).post(jsonBody.toRequestBody(mediaType)).build()
            var stopLoop = false
            httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val root = JSONObject(resp.body?.string().orEmpty())
                    val text = root.optJSONArray("candidates")
                        ?.optJSONObject(0)
                        ?.optJSONObject("content")
                        ?.optJSONArray("parts")
                        ?.optJSONObject(0)
                        ?.optString("text", "")
                        .orEmpty()
                    if (text.isNotBlank()) {
                        val parsed = JSONObject(text)
                        val hu = parsed.optString("hu", "").trim()
                        val g = parsed.optString("gender", "unknown").trim().lowercase()
                        if (hu.isNotEmpty()) return hu to g
                    }
                }
                if (resp.code != 429 && resp.code != 404 && resp.code != 503) stopLoop = true
            }
            if (stopLoop) break
        }
        return null
    }
}
