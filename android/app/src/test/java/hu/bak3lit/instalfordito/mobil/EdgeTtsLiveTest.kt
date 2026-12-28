package hu.bak3lit.instalfordito.mobil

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
    fun edgeNeuralNoemiAndTamasReturnRealMp3() {
        val noemi = EdgeTtsPlayer.synthesizeToMp3Bytes(
            text = "Szia Dzséjszon! Üdv Vájsz Szitiben, ez már valódi emberi hang!",
            voiceName = "hu-HU-NoemiNeural",
            ratePercent = 10,
            pitchHz = 0
        )
        println("NOEMI_MP3_BYTES=${noemi.size}")
        assertTrue("Noémi MP3 must be > 15000 bytes, got ${noemi.size}", noemi.size > 15000)

        val tamas = EdgeTtsPlayer.synthesizeToMp3Bytes(
            text = "Megyünk, csak vigyázz magad mögé!",
            voiceName = "hu-HU-TamasNeural",
            ratePercent = 10,
            pitchHz = 0
        )
        println("TAMAS_MP3_BYTES=${tamas.size}")
        assertTrue("Tamás MP3 must be > 10000 bytes, got ${tamas.size}", tamas.size > 10000)
    }
}
