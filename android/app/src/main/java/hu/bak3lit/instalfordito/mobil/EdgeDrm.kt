@file:OptIn(ExperimentalUnsignedTypes::class)

package hu.bak3lit.instalfordito.mobil

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.security.SecureRandom

/**
 * Microsoft Edge Read Aloud v2 Sec-MS-GEC token generator (CS64 + modified SHA-256).
 * Includes automatic server clock-skew correction so drifted phone clocks never hit HTTP 403!
 */
object EdgeDrm {
    const val TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"
    const val SEC_MS_GEC_VERSION = "2-143.0.3650.75"
    private const val WIN_EPOCH = 11644473600L

    @Volatile
    var clockSkewSeconds: Long = 0L

    private val SHA256_INITIAL = uintArrayOf(
        0x6A09E667u, 0xBB67AE85u, 0x3C6EF372u, 0xA54FF53Au,
        0x510E527Fu, 0x9B05688Cu, 0x1F83D9ABu, 0x5BE0CD19u
    )

    private val SHA256_STATE = uintArrayOf(
        0xFD9FBEA2u, 0x91243CE7u, 0xBE499094u, 0xCD2E1E0Au,
        0x6C006F49u, 0x04BD35ABu, 0xFEB0A7E4u, 0x03EFFBD2u
    )

    private val SHA256_SCHEDULE = uintArrayOf(
        0xEB24BF9Eu, 0x1558691Fu, 0xA0C09EE2u, 0x0CFA32BAu,
        0xA622EE8Cu, 0xD1DD9491u, 0xC0DD25A0u, 0xF9E70AB6u,
        0xF0C31573u, 0x7058CE4Eu, 0x7188E606u, 0x00E5AB33u,
        0xD258B060u, 0x72766564u
    )

    private val SHA256_ROUND_CONSTANTS = uintArrayOf(
        0x428A2F98u, 0x71374491u, 0xB5C0FBCFu, 0xE9B5DBA5u, 0x3956C25Bu, 0x59F111F1u, 0x923F82A4u, 0xAB1C5ED5u,
        0xD807AA98u, 0x12835B01u, 0x243185BEu, 0x550C7DC3u, 0x72BE5D74u, 0x80DEB1FEu, 0x9BDC06A7u, 0xC19BF174u,
        0xE49B69C1u, 0xEFBE4786u, 0x0FC19DC6u, 0x240CA1CCu, 0x2DE92C6Fu, 0x4A7484AAu, 0x5CB0A9DCu, 0x76F988DAu,
        0x983E5152u, 0xA831C66Du, 0xB00327C8u, 0xBF597FC7u, 0xC6E00BF3u, 0xD5A79147u, 0x06CA6351u, 0x14292967u,
        0x27B70A85u, 0x2E1B2138u, 0x4D2C6DFCu, 0x53380D13u, 0x650A7354u, 0x766A0ABBu, 0x81C2C92Eu, 0x92722C85u,
        0xA2BFE8A1u, 0xA81A664Bu, 0xC24B8B70u, 0xC76C51A3u, 0xD192E819u, 0xD6990624u, 0xF40E3585u, 0x106AA070u,
        0x19A4C116u, 0x1E376C08u, 0x2748774Cu, 0x34B0BCB5u, 0x391C0CB3u, 0x4ED8AA4Au, 0x5B9CCA4Fu, 0x682E6FF3u,
        0x748F82EEu, 0x78A5636Fu, 0x84C87814u, 0x8CC70208u, 0x90BEFFFAu, 0xA4506CEBu, 0xBEF9A3F7u, 0xC67178F2u
    )

    private const val SHA256_ADJUSTMENT = 0xC9DC06A7u
    private const val SHA256_SIGMA0_ADJUSTMENT = 0x059C0B80u
    private const val SHA256_SIGMA1_ADJUSTMENT = 0x000B92C0u

    private val SHA256_BLOCK_CONSTANTS = SHA256_ROUND_CONSTANTS.copyOf().also {
        it[14] = SHA256_ADJUSTMENT
    }

    private val CS64_COEFFS = arrayOf(
        0xE82E91B1u to 0xB32700D0u,
        0x44DE24C6u to 0x88DFF51Du,
        0x3BEB65BCu to 0x29514038u,
        0xC89C5933u to 0xB328CBDFu,
        0x8D1EC211u to 0xD405B4D5u,
        0x314EF5D5u to 0x26E55F3Cu,
        0xE92491B1u to 0x607801C6u,
        0xF0A5B9D5u to 0x82B2C1FBu,
        0x06064CF3u to 0xFA51A3DAu,
        0xDA79FA60u to 0x207CC464u,
        0xBED20560u to 0x3C3C74F3u,
        0x89F9C9F8u to 0xD2D14B61u,
        0x35FA38C6u to 0xBB04A2C1u,
        0xCB49E3C6u to 0xC5626167u
    )

    private const val CS64_FACTOR = 0x82893933u
    private const val CS64_ADJUSTMENT0 = 0xF2F90B1Au
    private const val CS64_ADJUSTMENT1 = 0x0B1A0000u

    private val secureRandom = SecureRandom()

    fun generateMuid(): String {
        val bytes = ByteArray(16)
        secureRandom.nextBytes(bytes)
        return bytesToHexUpper(bytes)
    }

    fun generateSecMsGecV2(unixSecondsOverride: Long? = null): String {
        val unixSeconds = unixSecondsOverride ?: ((System.currentTimeMillis() / 1000L) + clockSkewSeconds)
        var ticks = unixSeconds + WIN_EPOCH
        ticks -= ticks % 300L
        ticks *= 10_000_000L

        val data = "$ticks$TRUSTED_CLIENT_TOKEN".toByteArray(StandardCharsets.US_ASCII)
        val digest = computeSha256Digest(data)
        val (w0, w1) = computeCs64Digest(data, digest)

        val csBytes = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(w0.toInt())
            .putInt(w1.toInt())
            .array()

        return "${bytesToHexUpper(csBytes)}-${bytesToHexUpper(digest)}"
    }

    private fun rol16(v: UInt): UInt = (v shl 16) or (v shr 16)
    private fun rotR(v: UInt, n: Int): UInt = (v shr n) or (v shl (32 - n))
    private fun sigma0(v: UInt): UInt = rotR(v, 7) xor rotR(v, 18) xor (v shr 3)
    private fun sigma1(v: UInt): UInt = rotR(v, 17) xor rotR(v, 19) xor (v shr 10)

    private fun runSha256Rounds(state: UIntArray, words: UIntArray, firstRound: Int = 0): UIntArray {
        var a = state[0]
        var b = state[1]
        var c = state[2]
        var d = state[3]
        var e = state[4]
        var f = state[5]
        var g = state[6]
        var h = state[7]
        val constants = if (firstRound == 14) SHA256_BLOCK_CONSTANTS else SHA256_ROUND_CONSTANTS

        for (i in firstRound until 64) {
            val s1 = rotR(e, 6) xor rotR(e, 11) xor rotR(e, 25)
            val ch = g xor (e and (f xor g))
            val t1 = h + s1 + ch + constants[i] + words[i]
            val s0 = rotR(a, 2) xor rotR(a, 13) xor rotR(a, 22)
            val maj = (a and b) or (c and (a or b))
            val t2 = s0 + maj

            h = g
            g = f
            f = e
            e = d + t1
            d = c
            c = b
            b = a
            a = t1 + t2
        }

        return uintArrayOf(a, b, c, d, e, f, g, h)
    }

    private fun expandSchedule(words: UIntArray, firstWord: Int = 16) {
        for (i in firstWord until 64) {
            words[i] = sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]
        }
    }

    private fun readUIntBE(bytes: ByteArray, offset: Int): UInt {
        return ((bytes[offset].toUInt() and 0xFFu) shl 24) or
            ((bytes[offset + 1].toUInt() and 0xFFu) shl 16) or
            ((bytes[offset + 2].toUInt() and 0xFFu) shl 8) or
            (bytes[offset + 3].toUInt() and 0xFFu)
    }

    private fun readUIntLE(bytes: ByteArray, offset: Int): UInt {
        return (bytes[offset].toUInt() and 0xFFu) or
            ((bytes[offset + 1].toUInt() and 0xFFu) shl 8) or
            ((bytes[offset + 2].toUInt() and 0xFFu) shl 16) or
            ((bytes[offset + 3].toUInt() and 0xFFu) shl 24)
    }

    private fun computeSha256Init(data: ByteArray): UIntArray {
        val words = UIntArray(64)
        words[14] = ((data[0].toUInt() and 0xFFu) shl 16) or
            ((data[1].toUInt() and 0xFFu) shl 8) or
            (data[2].toUInt() and 0xFFu)
        words[15] = readUIntBE(data, 3)

        for (i in 16 until 30) {
            var v = SHA256_SCHEDULE[i - 16]
            if (i - 2 >= 14) {
                val s1 = sigma1(words[i - 2])
                v += if (i == 16) (s1 xor SHA256_SIGMA1_ADJUSTMENT) else s1
            }
            if (i - 7 >= 14) {
                v += words[i - 7]
            }
            if (i - 15 >= 14) {
                val s0 = sigma0(words[i - 15])
                v += if (i == 29) (s0 xor SHA256_SIGMA0_ADJUSTMENT) else s0
            }
            words[i] = v
        }

        words[30] = sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] +
            SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14]

        expandSchedule(words, 31)
        val working = runSha256Rounds(SHA256_STATE, words, 14)
        val state = UIntArray(8)
        for (i in 0 until 8) state[i] = SHA256_INITIAL[i] + working[i]
        return state
    }

    private fun computeSha256Digest(data: ByteArray): ByteArray {
        val length = 57 + data.size
        val restLen = data.size - 7
        var zeroPad = (55 - length) % 64
        if (zeroPad < 0) zeroPad += 64

        val padded = ByteArray(restLen + 1 + zeroPad + 8)
        System.arraycopy(data, 7, padded, 0, restLen)
        padded[restLen] = 0x80.toByte()
        val bitLen = length.toLong() * 8L
        ByteBuffer.wrap(padded, padded.size - 8, 8).order(ByteOrder.BIG_ENDIAN).putLong(bitLen)

        val state = computeSha256Init(data)
        val words = UIntArray(64)

        var offset = 0
        while (offset < padded.size) {
            for (i in 0 until 16) {
                words[i] = readUIntBE(padded, offset + i * 4)
            }
            expandSchedule(words, 16)
            val working = runSha256Rounds(state, words, 0)
            for (i in 0 until 8) state[i] += working[i]
            offset += 64
        }

        val out = ByteBuffer.allocate(32).order(ByteOrder.BIG_ENDIAN)
        for (i in 0 until 8) out.putInt(state[i].toInt())
        return out.array()
    }

    private fun wordsLe4Even(data: ByteArray): List<UInt> {
        var pad = (-data.size) % 4
        if (pad < 0) pad += 4
        val padded = data.copyOf(data.size + pad)
        val words = ArrayList<UInt>(padded.size / 4 + 1)
        var i = 0
        while (i < padded.size) {
            words.add(readUIntLE(padded, i))
            i += 4
        }
        if (words.size % 2 != 0) words.add(0u)
        return words
    }

    private fun computeCs64Digest(data: ByteArray, digest: ByteArray): Pair<UInt, UInt> {
        val keyA = readUIntLE(digest, 0) or 1u
        val keyB = readUIntLE(digest, 4) or 1u

        val factorA = keyA * CS64_FACTOR
        val factorB = keyB * CS64_FACTOR

        val terms = ArrayList<UInt>(32)
        val offsets = ArrayList<UInt>(32)

        for (i in CS64_COEFFS.indices) {
            val (coeff, off) = CS64_COEFFS[i]
            terms.add(coeff * (if (i % 2 == 0) factorA else factorB))
            offsets.add(off)
        }

        val prefixed = ByteArray(data.size + 1)
        System.arraycopy(data, 0, prefixed, 1, data.size)
        val leWords = wordsLe4Even(prefixed)

        for (i in leWords.indices) {
            val word = leWords[i]
            var term = word * (if (i % 2 == 0) keyA else keyB)
            var off = rol16(word) * (if (i % 2 == 0) 0xEF0569FBu else 0xC31713DBu)
            if (i == 0) {
                term += CS64_ADJUSTMENT0 * factorA
                off += CS64_ADJUSTMENT1
            }
            terms.add(term)
            offsets.add(off)
        }

        var swapAcc = 0u
        var swapLast = 0u
        var state = 0u
        var acc = 0u

        var i = 0
        while (i < terms.size) {
            val x = terms[i]
            val y = terms[i + 1]

            var t = rol16(offsets[i] + x)
            var q = t * 0x76F50F34u
            swapAcc += rol16(q) * 0xC3EFEA97u + q

            t = rol16(offsets[i + 1] + y)
            q = t * 0x1881CE3Cu
            swapLast = rol16(q) * 0x35BD1EC9u + q
            swapAcc += swapLast

            state = state * keyA + x
            state = rol16(state) * 0xCF98B111u
            state = rol16(state) * 0x87085B9Fu
            state = rol16(state) * 0x12CEB96Du
            state = rol16(state) * 0x257E1D83u
            acc += state

            t = state * keyB + y
            t = rol16(t) * 0xA27416F5u
            t = rol16(t) * 0xD38396FFu
            state = rol16(rol16(t) * 0x7C932B89u) * 0xBFA49F69u
            acc += state

            i += 2
        }

        return (swapLast xor state) to (swapAcc xor acc)
    }

    private fun bytesToHexUpper(bytes: ByteArray): String {
        val hex = "0123456789ABCDEF"
        val chars = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            chars[i * 2] = hex[v ushr 4]
            chars[i * 2 + 1] = hex[v and 0x0F]
        }
        return String(chars)
    }
}
