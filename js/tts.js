// =========================================================================
// Instal Fordito Comentáral – Mobil • Háromszoros Magyar Hangmotor (v2.0.0)
// 1. Natív Android APK-ban: Edge AI Neural (Noémi & Tamás – VALÓDI EMBERI HANG, 0% robot!)
// 2. Böngészős tartalék: Online MP3 magyar hang
// 3. Offline tartalék: Telefon beépített magyar hangja
// =========================================================================

import { normalizeHungarianSpeech } from './translator.js';

const SILENT_WAV_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

export function hasNativeEdgeTts() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.AndroidBridge &&
    typeof window.AndroidBridge.speakEdge === 'function'
  );
}

export class MobileTtsEngine {
  constructor() {
    this.voices = [];
    this.huVoices = [];
    this.selectedVoiceURI = hasNativeEdgeTts() ? 'edge-auto' : 'online-mp3';
    this.rate = 1.10;
    this.volume = 1.0;
    this.interruptOnNewLine = true;
    this.genderPitchShift = true;
    this.isSpeaking = false;

    this._audio = new Audio();
    this._audio.preload = 'auto';
    this._audioUnlocked = false;
    this._audioCtx = null;

    this._watchdog = null;
    this._cancelDelayTimer = null;
    this._onSpeakingChange = null;
    this._onVoicesReady = null;
    this._onError = null;
    this._seq = 0;

    if (typeof window !== 'undefined') {
      window.__onNativeSpeaking = (speaking) => {
        this._setSpeaking(Boolean(speaking));
      };
    }

    if ('speechSynthesis' in window) {
      this.refreshVoices();
      window.speechSynthesis.onvoiceschanged = () => this.refreshVoices();
    }
  }

  setOnSpeakingChange(cb) {
    this._onSpeakingChange = cb;
  }

  setOnVoicesReady(cb) {
    this._onVoicesReady = cb;
    if (cb) cb(this.huVoices);
  }

  setOnError(cb) {
    this._onError = cb;
  }

  refreshVoices() {
    if (!('speechSynthesis' in window)) return [];
    const all = window.speechSynthesis.getVoices() || [];
    this.voices = all;

    const hu = all.filter((v) =>
      /^hu\b/i.test(v.lang || '') ||
      /hungar|magyar|noemi|tamas|tünde|szabolcs/i.test(v.name || '')
    );
    hu.sort((a, b) => this._scoreVoice(b) - this._scoreVoice(a));
    this.huVoices = hu;

    if (this._onVoicesReady) this._onVoicesReady(this.huVoices);
    return this.huVoices;
  }

  _scoreVoice(v) {
    const n = `${v.name} ${v.voiceURI}`.toLowerCase();
    let score = 0;
    if (/natural|neural|online|network/.test(n)) score += 60;
    if (/noemi|tamas|google|tünde|tunde/.test(n)) score += 45;
    if (/hu[-_]hu/i.test(v.lang || '')) score += 20;
    if (!v.localService) score += 10;
    return score;
  }

  unlockAudio(skipSilentPlay = false) {
    if (hasNativeEdgeTts()) return;

    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && !this._audioCtx) this._audioCtx = new AC();
      if (this._audioCtx && this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
    } catch {}

    if (!this._audioUnlocked && !skipSilentPlay) {
      try {
        this._audio.src = SILENT_WAV_URI;
        this._audio.volume = 0.01;
        const p = this._audio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            this._audio.pause();
            this._audioUnlocked = true;
          }).catch(() => {});
        }
      } catch {}
    }

    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.resume(); } catch {}
    }
  }

  _resolveEdgeVoice(gender) {
    const sel = this.selectedVoiceURI;
    if (sel === 'hu-HU-NoemiNeural' || sel === 'hu-HU-TamasNeural') {
      return sel;
    }
    if (this.genderPitchShift) {
      if (gender === 'female') return 'hu-HU-NoemiNeural';
      if (gender === 'male') return 'hu-HU-TamasNeural';
    }
    return 'hu-HU-TamasNeural';
  }

  _pickDeviceVoice(gender) {
    if (this.huVoices.length === 0) this.refreshVoices();
    if (this.huVoices.length === 0) return null;

    if (
      this.selectedVoiceURI &&
      this.selectedVoiceURI !== 'edge-auto' &&
      this.selectedVoiceURI !== 'hu-HU-NoemiNeural' &&
      this.selectedVoiceURI !== 'hu-HU-TamasNeural' &&
      this.selectedVoiceURI !== 'online-mp3' &&
      this.selectedVoiceURI !== 'device-auto'
    ) {
      const exact = this.huVoices.find((v) => v.voiceURI === this.selectedVoiceURI);
      if (exact) return exact;
    }

    if (this.genderPitchShift && this.huVoices.length >= 2) {
      if (gender === 'male') {
        const male = this.huVoices.find((v) => /tamas|tamás|szabolcs|male|férfi/i.test(v.name));
        if (male) return male;
      } else if (gender === 'female') {
        const female = this.huVoices.find((v) => /noemi|noémi|tünde|tunde|female|női/i.test(v.name));
        if (female) return female;
      }
    }

    return this.huVoices[0];
  }

  speak(rawText, gender = 'unknown') {
    const text = normalizeHungarianSpeech(rawText);
    if (!text) return;

    const mySeq = ++this._seq;
    this._clearTimers();

    const sel = this.selectedVoiceURI || (hasNativeEdgeTts() ? 'edge-auto' : 'online-mp3');

    // 1) Genuine Human Edge AI Neural Voices inside Android APK!
    if (hasNativeEdgeTts() && (sel === 'edge-auto' || sel === 'hu-HU-NoemiNeural' || sel === 'hu-HU-TamasNeural')) {
      const voiceName = this._resolveEdgeVoice(gender);
      const ratePct = Math.max(-20, Math.min(55, Math.round(((Number(this.rate) || 1.1) - 1.0) * 100)));
      const vol = Math.max(0.1, Math.min(1.0, Number(this.volume) || 1.0));
      this._setSpeaking(true);
      try {
        window.AndroidBridge.speakEdge(text, voiceName, ratePct, 0, vol);
      } catch {
        this._setSpeaking(false);
      }
      return;
    }

    if (this.interruptOnNewLine) {
      this._stopCurrentPlaybackOnly();
    }

    if (sel === 'online-mp3' || sel === 'edge-auto') {
      this._speakOnlineMp3(text, gender, mySeq).then((ok) => {
        if (!ok && mySeq === this._seq) {
          this._speakDeviceSynthesis(text, gender, mySeq, false);
        }
      });
    } else {
      const hasDeviceVoice = this._pickDeviceVoice(gender) !== null;
      if (hasDeviceVoice) {
        this._speakDeviceSynthesis(text, gender, mySeq, true);
      } else {
        this._speakOnlineMp3(text, gender, mySeq);
      }
    }
  }

  async _speakOnlineMp3(text, gender, mySeq) {
    const chunks = splitTtsChunks(text, 175);
    if (chunks.length === 0) return false;

    this._setSpeaking(true);
    let anyPlayed = false;

    for (const chunk of chunks) {
      if (mySeq !== this._seq) return true;
      const played = await this._playMp3Chunk(chunk, gender, mySeq);
      if (mySeq !== this._seq) return true;
      if (played) {
        anyPlayed = true;
      } else if (!anyPlayed) {
        this._setSpeaking(false);
        return false;
      }
    }

    if (mySeq === this._seq) {
      this._setSpeaking(false);
    }
    return anyPlayed;
  }

  _playMp3Chunk(chunk, gender, mySeq) {
    const q = encodeURIComponent(chunk);
    const urls = [
      `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=hu&q=${q}`,
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=hu&q=${q}`
    ];

    const tryIndex = (idx) => new Promise((resolve) => {
      if (mySeq !== this._seq || idx >= urls.length) {
        resolve(false);
        return;
      }

      const audio = this._audio;
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        if (this._watchdog) {
          clearTimeout(this._watchdog);
          this._watchdog = null;
        }
        resolve(ok);
      };

      audio.onended = () => done(true);
      audio.onerror = () => {
        if (idx + 1 < urls.length && mySeq === this._seq) {
          tryIndex(idx + 1).then(done);
        } else {
          done(false);
        }
      };

      try {
        audio.pause();
        audio.src = urls[idx];
        audio.volume = Math.min(1.0, Math.max(0.1, Number(this.volume) || 1.0));
        let rate = Math.min(1.6, Math.max(0.75, Number(this.rate) || 1.1));
        if (this.genderPitchShift) {
          if (gender === 'male') rate = Math.max(0.82, rate - 0.06);
          else if (gender === 'female') rate = Math.min(1.55, rate + 0.03);
        }
        audio.playbackRate = rate;
        const maxMs = Math.max(4000, Math.min(18000, chunk.length * 140));
        this._watchdog = setTimeout(() => done(true), maxMs);

        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise
            .then(() => { this._audioUnlocked = true; })
            .catch(() => {
              if (idx + 1 < urls.length && mySeq === this._seq) {
                tryIndex(idx + 1).then(done);
              } else {
                done(false);
              }
            });
        }
      } catch {
        done(false);
      }
    });

    return tryIndex(0);
  }

  _speakDeviceSynthesis(text, gender, mySeq, fallbackToOnlineOnFail = false) {
    if (!('speechSynthesis' in window)) {
      if (fallbackToOnlineOnFail) this._speakOnlineMp3(text, gender, mySeq);
      return;
    }

    const needsCancel = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    if (needsCancel) {
      try { window.speechSynthesis.cancel(); } catch {}
    }

    const doSpeak = () => {
      if (mySeq !== this._seq) return;
      const utt = new SpeechSynthesisUtterance(text);
      utt.lang = 'hu-HU';
      utt.rate = Math.min(1.6, Math.max(0.75, Number(this.rate) || 1.1));
      utt.volume = Math.min(1.0, Math.max(0.1, Number(this.volume) || 1.0));

      const chosen = this._pickDeviceVoice(gender);
      if (chosen) utt.voice = chosen;

      if (this.genderPitchShift) {
        if (gender === 'female') utt.pitch = 1.10;
        else if (gender === 'male') utt.pitch = 0.88;
        else utt.pitch = 1.0;
      } else {
        utt.pitch = 1.0;
      }

      let started = false;
      const markDone = () => {
        if (mySeq !== this._seq) return;
        this._clearTimers();
        this._setSpeaking(false);
      };

      utt.onstart = () => {
        if (mySeq !== this._seq) return;
        started = true;
        this._setSpeaking(true);
      };
      utt.onend = markDone;
      utt.onerror = () => {
        markDone();
        if (fallbackToOnlineOnFail && !started && mySeq === this._seq) {
          this._speakOnlineMp3(text, gender, mySeq);
        }
      };

      this._setSpeaking(true);
      const maxMs = Math.max(3500, Math.min(16000, text.length * 130));
      this._watchdog = setTimeout(markDone, maxMs);

      if (fallbackToOnlineOnFail) {
        setTimeout(() => {
          if (mySeq === this._seq && !started && !window.speechSynthesis.speaking) {
            this._speakOnlineMp3(text, gender, mySeq);
          }
        }, 550);
      }

      try {
        window.speechSynthesis.resume();
        window.speechSynthesis.speak(utt);
      } catch {
        markDone();
        if (fallbackToOnlineOnFail && mySeq === this._seq) {
          this._speakOnlineMp3(text, gender, mySeq);
        }
      }
    };

    if (needsCancel) {
      this._cancelDelayTimer = setTimeout(doSpeak, 60);
    } else {
      doSpeak();
    }
  }

  _stopCurrentPlaybackOnly() {
    if (hasNativeEdgeTts()) {
      try { window.AndroidBridge.stopSpeech(); } catch {}
    }
    try {
      this._audio.onended = null;
      this._audio.onerror = null;
      this._audio.pause();
    } catch {}
    if ('speechSynthesis' in window) {
      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
      } catch {}
    }
  }

  _clearTimers() {
    if (this._watchdog) {
      clearTimeout(this._watchdog);
      this._watchdog = null;
    }
    if (this._cancelDelayTimer) {
      clearTimeout(this._cancelDelayTimer);
      this._cancelDelayTimer = null;
    }
  }

  stop() {
    this._seq++;
    this._clearTimers();
    this._stopCurrentPlaybackOnly();
    this._setSpeaking(false);
  }

  _setSpeaking(val) {
    if (this.isSpeaking === val) return;
    this.isSpeaking = val;
    if (this._onSpeakingChange) this._onSpeakingChange(val);
  }
}

function splitTtsChunks(text, maxLen = 175) {
  const s = String(text || '').trim();
  if (!s) return [];
  if (s.length <= maxLen) return [s];

  const out = [];
  let rest = s;
  while (rest.length > maxLen) {
    let cut = -1;
    for (const sep of ['. ', '! ', '? ', '; ', ', ', ' ']) {
      const idx = rest.lastIndexOf(sep, maxLen);
      if (idx >= Math.floor(maxLen * 0.45)) {
        cut = idx + sep.length;
        break;
      }
    }
    if (cut <= 0) cut = maxLen;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}
