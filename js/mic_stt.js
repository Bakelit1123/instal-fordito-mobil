// =========================================================================
// Instal Fordito Comentáral – Mobil • Élő TV Hang Hallgató (Mikrofon mód)
// - Folyamatos angol / idegen nyelvű beszédfelismerés konzol/TV mellől
// - Beépített Visszhang-védelem (amíg magyarul beszél a telefon, nem hallja magát!)
// - Gyors mondatlezárás (550 ms csend után azonnal fordít) + automata újraindulás
// =========================================================================

const LANG_MAP = {
  en: 'en-US',
  de: 'de-DE',
  es: 'es-ES',
  fr: 'fr-FR',
  hu: 'hu-HU'
};

export class MicSttController {
  constructor(callbacks) {
    this.onFinalText = callbacks.onFinalText;
    this.onInterim = callbacks.onInterim || (() => {});
    this.onState = callbacks.onState || (() => {});

    this.isRunning = false;
    this.sourceLang = 'en';
    this._rec = null;
    this._echoPaused = false;
    this._echoResumeAt = 0;
    this._interimTimer = null;
    this._lastCommittedNorm = '';
    this._lastCommittedAt = 0;
    this._restartTimer = null;
  }

  static isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  setEchoPaused(isSpeaking) {
    this._echoPaused = Boolean(isSpeaking);
    if (!isSpeaking) {
      // 420 ms room-echo cooldown after Hungarian TTS finishes
      this._echoResumeAt = Date.now() + 420;
    }
  }

  start(sourceLang = 'en') {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      throw new Error(
        'Ez a böngésző nem támogatja az élő mikrofonos beszédfelismerést! Használd Androidon a Chrome böngészőt, vagy válts a 📷 TV Felirat (Kamera) módra!'
      );
    }

    this.sourceLang = sourceLang || 'en';
    this.isRunning = true;
    this._lastCommittedNorm = '';
    this._startSession();
  }

  stop() {
    this.isRunning = false;
    if (this._interimTimer) { clearTimeout(this._interimTimer); this._interimTimer = null; }
    if (this._restartTimer) { clearTimeout(this._restartTimer); this._restartTimer = null; }
    if (this._rec) {
      const r = this._rec;
      this._rec = null;
      try { r.onend = null; r.onerror = null; r.onresult = null; r.stop(); } catch {}
    }
    this.onInterim('');
    this.onState('idle', 'TV Hang Hallgató leállítva.');
  }

  _startSession() {
    if (!this.isRunning) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;

    if (this._rec) {
      try { this._rec.onend = null; this._rec.stop(); } catch {}
    }

    const rec = new SR();
    rec.lang = LANG_MAP[this.sourceLang] || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      this.onState('listening', '🎤 Hallgatja a TV hangját...');
    };

    rec.onresult = (event) => {
      if (!this.isRunning) return;
      if (this._echoPaused || Date.now() < this._echoResumeAt) return;

      let latestFinal = '';
      let latestInterim = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = (res[0]?.transcript || '').trim();
        if (!transcript) continue;
        if (res.isFinal) {
          latestFinal = (latestFinal ? `${latestFinal} ` : '') + transcript;
        } else {
          latestInterim = (latestInterim ? `${latestInterim} ` : '') + transcript;
        }
      }

      if (latestInterim) {
        this.onInterim(`„${latestInterim}”`);
        this._scheduleFastCommit(latestInterim);
      }

      if (latestFinal) {
        if (this._interimTimer) { clearTimeout(this._interimTimer); this._interimTimer = null; }
        this.onInterim('');
        this._commitIfFresh(latestFinal);
      }
    };

    rec.onerror = (e) => {
      if (!this.isRunning) return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.stop();
        this.onState('error', '❌ Mikrofon engedély megtagadva! Engedélyezd a böngészőben.');
        return;
      }
      // no-speech / network / aborted -> auto-restart smoothly in onend
    };

    rec.onend = () => {
      if (!this.isRunning) return;
      if (this._restartTimer) clearTimeout(this._restartTimer);
      this._restartTimer = setTimeout(() => this._startSession(), 220);
    };

    this._rec = rec;
    try {
      rec.start();
    } catch {
      this._restartTimer = setTimeout(() => this._startSession(), 500);
    }
  }

  _scheduleFastCommit(interimText) {
    if (this._interimTimer) clearTimeout(this._interimTimer);
    const words = interimText.trim().split(/\s+/).filter(Boolean);
    const endsPunct = /[.?!]$/.test(interimText.trim());
    if (words.length < 3 && !endsPunct) return;

    this._interimTimer = setTimeout(() => {
      if (!this.isRunning) return;
      if (this._echoPaused || Date.now() < this._echoResumeAt) return;
      this._commitIfFresh(interimText);
    }, endsPunct ? 220 : 550);
  }

  _commitIfFresh(text) {
    const clean = String(text || '').trim();
    if (clean.length < 3) return;
    const norm = clean.toLowerCase().replace(/[^a-z0-9áéíóöőúüű\s]/g, '').replace(/\s+/g, ' ').trim();
    if (!norm) return;

    const now = Date.now();
    // Prevent speaking the same line twice when interim-commit is followed by isFinal
    if (
      now - this._lastCommittedAt < 4500 &&
      (norm === this._lastCommittedNorm ||
        norm.startsWith(this._lastCommittedNorm) ||
        this._lastCommittedNorm.startsWith(norm))
    ) {
      // If the final version added a significant new clause at the end, speak only the delta!
      if (norm.startsWith(this._lastCommittedNorm) && norm.length > this._lastCommittedNorm.length + 12) {
        const delta = clean.slice(this._lastCommittedNorm.length).trim();
        this._lastCommittedNorm = norm;
        this._lastCommittedAt = now;
        if (delta.length >= 4) this.onFinalText(delta);
      }
      return;
    }

    this._lastCommittedNorm = norm;
    this._lastCommittedAt = now;
    this.onFinalText(clean);
  }
}
