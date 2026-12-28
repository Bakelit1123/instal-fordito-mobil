package hu.bak3lit.instalfordito.mobil

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EdgeTtsLiveTest {

    @Test
    fun edgeDrmTokenHasValidFormat() {
        val token = EdgeDrm.generateSecMsGecV2(1735390000L)
        println("EDGE_DRM_TOKEN=$token")
        assertTrue("Token format must be 16HEX-64HEX", Regex("^[A-F0-9]{16}-[A-F0-9]{64}$").matches(token))
    }

    @Test
    fun nativeTranslatorWarmAndDirectHu() {
        val direct = NativeTranslator.translate("Lucia: Szia, merre mész most?", "en")
        assertEquals("direkt-hu", direct.engine)
        assertEquals("female", direct.gender)
        assertTrue("Direct HU should be < 20ms", direct.ms < 20L)

        // Warm call
        val first = NativeTranslator.translate("Lucia: Watch out behind you, Jason!", "en")
        println("TRANSLATE_FIRST=${first.engine} ${first.ms}ms -> ${first.huText}")
        assertTrue("Translation must be non-empty Hungarian", first.huText.isNotBlank() && first.huText != first.sourceText)
        assertEquals("female", first.gender)

        // Fresh uncached second call (socket already warm!)
        val second = NativeTranslator.translate("Jason: Get in the car, we need to move!", "en")
        println("TRANSLATE_WARM=${second.engine} ${second.ms}ms -> ${second.huText}")
        assertTrue("Warm translation must be non-empty", second.huText.isNotBlank() && second.huText != second.sourceText)
        assertEquals("male", second.gender)
    }

    @Test
    fun edgeNeuralNoemiAndTamasReturnRealMp3() {
        val t0 = System.currentTimeMillis()
        val noemi = EdgeTtsPlayer.synthesizeToMp3Bytes(
            text = "Szia Dzséjszon! Üdv Vájsz Szitiben, ez már valódi emberi hang!",
            voiceName = "hu-HU-NoemiNeural",
            ratePercent = 15,
            pitchHz = 0
        )
        val noemiMs = System.currentTimeMillis() - t0
        println("NOEMI_MP3_BYTES=${noemi.size} NOEMI_MS=$noemiMs")
        assertTrue("Noémi MP3 must be > 15000 bytes, got ${noemi.size}", noemi.size > 15000)

        val t1 = System.currentTimeMillis()
        val tamas = EdgeTtsPlayer.synthesizeToMp3Bytes(
            text = "Megyünk, csak vigyázz magad mögé!",
            voiceName = "hu-HU-TamasNeural",
            ratePercent = 15,
            pitchHz = 0
        )
        val tamasMs = System.currentTimeMillis() - t1
        println("TAMAS_MP3_BYTES=${tamas.size} TAMAS_MS=$tamasMs")
        assertTrue("Tamás MP3 must be > 10000 bytes, got ${tamas.size}", tamas.size > 10000)
    }
}
