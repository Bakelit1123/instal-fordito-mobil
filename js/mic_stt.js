// =========================================================================
// Instal Fordito Comentáral – Mobil • Élő TV Hang Hallgató (Mikrofon mód)
// - Natív Android APK-ban: folyamatos Google SpeechRecognizer (Echo Guard!)
// - Böngészőben: Web Speech API + automatikus újraindulás
// =========================================================================

const LANG_MAP = {
  en: 'en-US',
  de: 'de-DE',
  es: 'es-ES',
  fr: 'fr-FR',
  hu: 'hu-HU'
};

function hasNativeMic() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.AndroidBridge &&
    typeof window.AndroidBridge.startMic === 'function'
  );
}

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

    if (typeof window !== 'undefined') {
      window.__onNativeMic = (type, text) => {
        if (!this.isRunning && type !== 'idle' && type !== 'error') return;
        if (type === 'listening') {
          this.onState('listening', text || '🎤 Hallgatja a TV hangját...');
        } else if (type === 'interim') {
          if (this._echoPaused || Date.now() < this._echoResumeAt) return;
          this.onInterim(`„${text}”`);
          this._scheduleFastCommit(text);
        } else if (type === 'final') {
          if (this._interimTimer) { clearTimeout(this._interimTimer); this._interimTimer = null; }
          this.onInterim('');
          if (!this._echoPaused && Date.now() >= this._echoResumeAt) {
            this._commitIfFresh(text);
          }
        } else if (type === 'error') {
          this.onState('error', text || 'Mikrofon hiba.');
        } else if (type === 'idle') {
          this.onInterim('');
          this.onState('idle', text || 'TV Hang Hallgató leállítva.');
        }
      };
    }
  }

  static isSupported() {
    return hasNativeMic() || Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  setEchoPaused(isSpeaking) {
    this._echoPaused = Boolean(isSpeaking);
    if (!isSpeaking) {
      this._echoResumeAt = Date.now() + 420;
    }
    if (hasNativeMic() && typeof window.AndroidBridge.setMicEchoPaused === 'function') {
      try { window.AndroidBridge.setMicEchoPaused(Boolean(isSpeaking)); } catch {}
    }
  }

  start(sourceLang = 'en') {
    this.sourceLang = sourceLang || 'en';
    this.isRunning = true;
    this._lastCommittedNorm = '';

    if (hasNativeMic()) {
      window.AndroidBridge.startMic(this.sourceLang);
      return;
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      throw new Error(
        'Ez a böngésző nem támogatja az élő mikrofonos beszédfelismerést! Töltsd le az Android .apk appot a legjobb élményért!'
      );
    }

    this._startSession();
  }

  stop() {
    this.isRunning = false;
    if (this._interimTimer) { clearTimeout(this._interimTimer); this._interimTimer = null; }
    if (this._restartTimer) { clearTimeout(this._restartTimer); this._restartTimer = null; }

    if (hasNativeMic()) {
      try { window.AndroidBridge.stopMic(); } catch {}
      this.onInterim('');
      this.onState('idle', 'TV Hang Hallgató leállítva.');
      return;
    }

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
    if (
      now - this._lastCommittedAt < 4500 &&
      (norm === this._lastCommittedNorm ||
        norm.startsWith(this._lastCommittedNorm) ||
        this._lastCommittedNorm.startsWith(norm))
    ) {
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
