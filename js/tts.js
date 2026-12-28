// =========================================================================
// Instal Fordito Comentáral – Mobil • Magyar Beszédhang Motor (TTS)
// - Automatikusan a legjobb magyar neurális/emberi telefonhangot választja
// - iOS/Android érintéses hang-feloldás (AudioContext + speechSynthesis unlock)
// - Azonnali sor-megszakítás, nem marad le a párbeszédtől
// - Visszhang-védelem callback a Mikrofon módhoz
// =========================================================================

import { normalizeHungarianSpeech } from './translator.js';

export class MobileTtsEngine {
  constructor() {
    this.voices = [];
    this.huVoices = [];
    this.selectedVoiceURI = 'auto';
    this.rate = 1.10;
    this.volume = 1.0;
    this.interruptOnNewLine = true;
    this.genderPitchShift = true;
    this.isSpeaking = false;
    this._watchdog = null;
    this._audioCtx = null;
    this._onSpeakingChange = null;
    this._onVoicesReady = null;
    this._seq = 0;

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
    if (this.huVoices.length > 0 && cb) cb(this.huVoices);
  }

  refreshVoices() {
    if (!('speechSynthesis' in window)) return [];
    const all = window.speechSynthesis.getVoices() || [];
    this.voices = all;

    // Score Hungarian voices: prefer Natural / Neural / Google / Microsoft Noémi/Tamás / Apple Tünde
    const hu = all.filter((v) => /^hu\b/i.test(v.lang || '') || /hungar|magyar|noemi|tamas|tünde|szabolcs/i.test(v.name || ''));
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
    if (!v.localService) score += 10; // Network voices on Android Chrome are Google Neural!
    return score;
  }

  /**
   * MUST be called inside a user tap (click/touchend) so Android & iOS allow hands-free speech!
   */
  unlockAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && !this._audioCtx) {
        this._audioCtx = new AC();
      }
      if (this._audioCtx && this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
    } catch {}

    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.resume();
        const silent = new SpeechSynthesisUtterance(' ');
        silent.lang = 'hu-HU';
        silent.volume = 0;
        silent.rate = 2;
        window.speechSynthesis.speak(silent);
      } catch {}
    }
  }

  _pickVoice(gender) {
    if (this.huVoices.length === 0) this.refreshVoices();
    if (this.huVoices.length === 0) return null;

    if (this.selectedVoiceURI && this.selectedVoiceURI !== 'auto') {
      const exact = this.huVoices.find((v) => v.voiceURI === this.selectedVoiceURI);
      if (exact) return exact;
    }

    if (this.genderPitchShift && this.huVoices.length >= 2) {
      if (gender === 'male') {
        const male = this.huVoices.find((v) => /tamas|tamás|szabolcs|male|férfi|kfl|b\b/i.test(v.name));
        if (male) return male;
      } else if (gender === 'female') {
        const female = this.huVoices.find((v) => /noemi|noémi|tünde|tunde|female|női|a\b/i.test(v.name));
        if (female) return female;
      }
    }

    return this.huVoices[0];
  }

  speak(rawText, gender = 'unknown') {
    if (!('speechSynthesis' in window)) return;
    const text = normalizeHungarianSpeech(rawText);
    if (!text) return;

    const mySeq = ++this._seq;
    if (this.interruptOnNewLine) {
      try { window.speechSynthesis.cancel(); } catch {}
    }

    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = 'hu-HU';
    utt.rate = Math.min(1.6, Math.max(0.75, Number(this.rate) || 1.1));
    utt.volume = Math.min(1.0, Math.max(0.1, Number(this.volume) || 1.0));

    const chosen = this._pickVoice(gender);
    if (chosen) utt.voice = chosen;

    // Natural pitch differentiation when a single voice covers Lucia & Jason
    if (this.genderPitchShift) {
      if (gender === 'female') utt.pitch = 1.10;
      else if (gender === 'male') utt.pitch = 0.88;
      else utt.pitch = 1.0;
    } else {
      utt.pitch = 1.0;
    }

    const markDone = () => {
      if (mySeq !== this._seq) return;
      if (this._watchdog) {
        clearTimeout(this._watchdog);
        this._watchdog = null;
      }
      this._setSpeaking(false);
    };

    utt.onstart = () => {
      if (mySeq !== this._seq) return;
      this._setSpeaking(true);
    };
    utt.onend = markDone;
    utt.onerror = markDone;

    this._setSpeaking(true);
    if (this._watchdog) clearTimeout(this._watchdog);
    // Watchdog prevents Android Chrome from ever sticking isSpeaking=true
    const maxMs = Math.max(3200, Math.min(16000, text.length * 130));
    this._watchdog = setTimeout(markDone, maxMs);

    try {
      window.speechSynthesis.resume();
      window.speechSynthesis.speak(utt);
    } catch {
      markDone();
    }
  }

  stop() {
    this._seq++;
    if (this._watchdog) {
      clearTimeout(this._watchdog);
      this._watchdog = null;
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    this._setSpeaking(false);
  }

  _setSpeaking(val) {
    if (this.isSpeaking === val) return;
    this.isSpeaking = val;
    if (this._onSpeakingChange) this._onSpeakingChange(val);
  }
}
