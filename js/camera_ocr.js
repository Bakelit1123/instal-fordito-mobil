// =========================================================================
// Instal Fordito Comentáral – Mobil • TV Kamera + Zöld Zóna + Gyors OCR
// - Ujjal mozgatható és 4 sarkán átméretezhető neon zöld felirat-zóna
// - Pontos object-fit: cover vetítés álló és fekvő telefonon is
// - 0,3 ms fényerő-változás szűrő + TV fehér/sárga felirat kiemelés
// - Tesseract.js v5 offline OCR + opcionális 1-lépéses VIP Gemini Vision
// =========================================================================

import { readAndTranslateImageWithGemini } from './translator.js';

const LS_ROI_KEY = 'ifc_mob_roi_v1';

const _nativeOcrWaiters = new Map();
let _nativeOcrSeq = 1;
if (typeof window !== 'undefined') {
  window.__onNativeOcr = (reqId, text) => {
    const fn = _nativeOcrWaiters.get(reqId);
    if (fn) {
      _nativeOcrWaiters.delete(reqId);
      fn(String(text || ''));
    }
  };
}

function hasNativeMlKitOcr() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.AndroidBridge &&
    typeof window.AndroidBridge.ocrImage === 'function'
  );
}

function recognizeWithMlKit(base64Jpeg) {
  return new Promise((resolve) => {
    const reqId = _nativeOcrSeq++;
    const timeout = setTimeout(() => {
      if (_nativeOcrWaiters.has(reqId)) {
        _nativeOcrWaiters.delete(reqId);
        resolve('');
      }
    }, 3500);
    _nativeOcrWaiters.set(reqId, (txt) => {
      clearTimeout(timeout);
      resolve(txt);
    });
    try {
      window.AndroidBridge.ocrImage(base64Jpeg, reqId);
    } catch {
      clearTimeout(timeout);
      _nativeOcrWaiters.delete(reqId);
      resolve('');
    }
  });
}

export class CameraOcrController {
  constructor(els, callbacks) {
    this.video = els.video;
    this.stage = els.stage;
    this.placeholder = els.placeholder;
    this.roiBox = els.roiBox;
    this.debugCanvas = els.debugCanvas;
    this.debugWrap = els.debugWrap;
    this.zoomBar = els.zoomBar;
    this.zoomSlider = els.zoomSlider;
    this.zoomVal = els.zoomVal;

    this.onSubtitle = callbacks.onSubtitle;         // ({ text, preTranslated }) => void
    this.onStatus = callbacks.onStatus || (() => {});
    this.onRawOcr = callbacks.onRawOcr || (() => {});

    this.stream = null;
    this.videoTrack = null;
    this.facingMode = 'environment';
    this.isPreviewOn = false;
    this.isRunning = false;
    this.showDebug = false;

    this.threshold = 165;
    this.intervalMs = 350;
    this.sourceLang = 'en';
    this.useGeminiVision = false;
    this.geminiApiKey = '';

    // Normalized ROI inside stage (0..1) — default bottom-center TV subtitle strip
    this.roi = this._loadRoi();

    this._cropCanvas = document.createElement('canvas');
    this._cropCtx = this._cropCanvas.getContext('2d', { willReadFrequently: true });
    this._fpCanvas = document.createElement('canvas');
    this._fpCanvas.width = 32;
    this._fpCanvas.height = 8;
    this._fpCtx = this._fpCanvas.getContext('2d', { willReadFrequently: true });

    this._lastFp = null;
    this._recentLines = [];
    this._worker = null;
    this._workerLang = '';
    this._workerLoading = false;
    this._timer = null;
    this._busy = false;
    this._lastScanUtc = 0;

    this._bindRoiGestures();
    this._renderRoiBox();
  }

  _loadRoi() {
    try {
      const raw = localStorage.getItem(LS_ROI_KEY);
      if (raw) {
        const r = JSON.parse(raw);
        if (r && r.w >= 0.15 && r.h >= 0.08) return r;
      }
    } catch {}
    return { x: 0.08, y: 0.68, w: 0.84, h: 0.24 };
  }

  _saveRoi() {
    try { localStorage.setItem(LS_ROI_KEY, JSON.stringify(this.roi)); } catch {}
  }

  resetRoiBottom() {
    this.roi = { x: 0.08, y: 0.68, w: 0.84, h: 0.24 };
    this._saveRoi();
    this._renderRoiBox();
    this._lastFp = null;
  }

  setShowDebug(on) {
    this.showDebug = Boolean(on);
    this.debugWrap.classList.toggle('hidden', !this.showDebug);
  }

  _renderRoiBox() {
    this.roiBox.style.left = `${(this.roi.x * 100).toFixed(2)}%`;
    this.roiBox.style.top = `${(this.roi.y * 100).toFixed(2)}%`;
    this.roiBox.style.width = `${(this.roi.w * 100).toFixed(2)}%`;
    this.roiBox.style.height = `${(this.roi.h * 100).toFixed(2)}%`;
  }

  _bindRoiGestures() {
    let dragMode = null; // 'move' | 'nw' | 'ne' | 'sw' | 'se'
    let startX = 0;
    let startY = 0;
    let startRoi = null;
    let stageRect = null;

    const onDown = (e) => {
      const handle = e.target.closest('.roi-handle');
      if (handle) {
        dragMode = handle.dataset.handle;
      } else if (e.target.closest('#roi-box')) {
        dragMode = 'move';
      } else {
        return;
      }
      e.preventDefault();
      stageRect = this.stage.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      startRoi = { ...this.roi };
      try { e.target.setPointerCapture(e.pointerId); } catch {}
    };

    const onMove = (e) => {
      if (!dragMode || !stageRect || !startRoi) return;
      e.preventDefault();
      const dx = (e.clientX - startX) / stageRect.width;
      const dy = (e.clientY - startY) / stageRect.height;
      const minW = 0.20;
      const minH = 0.10;

      let { x, y, w, h } = startRoi;
      if (dragMode === 'move') {
        x = clamp(x + dx, 0, 1 - w);
        y = clamp(y + dy, 0, 1 - h);
      } else {
        let left = x;
        let top = y;
        let right = x + w;
        let bottom = y + h;
        if (dragMode.includes('w')) left = clamp(left + dx, 0, right - minW);
        if (dragMode.includes('e')) right = clamp(right + dx, left + minW, 1);
        if (dragMode.includes('n')) top = clamp(top + dy, 0, bottom - minH);
        if (dragMode.includes('s')) bottom = clamp(bottom + dy, top + minH, 1);
        x = left;
        y = top;
        w = right - left;
        h = bottom - top;
      }
      this.roi = { x, y, w, h };
      this._renderRoiBox();
      this._lastFp = null;
    };

    const onUp = () => {
      if (!dragMode) return;
      dragMode = null;
      this._saveRoi();
    };

    this.roiBox.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  async startCamera() {
    if (this.stream && this.isPreviewOn) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('A böngésző nem engedélyezi a kamerát (HTTPS szükséges).');
    }

    this.stopCamera();

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: this.facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        }
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: this.facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      });
    }
    this.stream = stream;
    this.videoTrack = stream.getVideoTracks()[0] || null;
    this.video.srcObject = stream;
    await this.video.play();

    this.isPreviewOn = true;
    this.placeholder.classList.add('hidden');
    this.roiBox.classList.remove('hidden');
    this._setupZoomControl();
    return true;
  }

  _setupZoomControl() {
    if (!this.videoTrack || typeof this.videoTrack.getCapabilities !== 'function') {
      this.zoomBar.classList.add('hidden');
      return;
    }
    try {
      const caps = this.videoTrack.getCapabilities();
      if (caps && caps.zoom && caps.zoom.max > caps.zoom.min) {
        this.zoomSlider.min = caps.zoom.min;
        this.zoomSlider.max = Math.min(caps.zoom.max, 5);
        this.zoomSlider.step = Math.max(0.1, caps.zoom.step || 0.1);
        const cur = this.videoTrack.getSettings?.().zoom || caps.zoom.min;
        this.zoomSlider.value = cur;
        this.zoomVal.textContent = `${Number(cur).toFixed(1)}×`;
        this.zoomBar.classList.remove('hidden');
        this.zoomSlider.oninput = () => {
          const val = parseFloat(this.zoomSlider.value);
          this.zoomVal.textContent = `${val.toFixed(1)}×`;
          this.videoTrack.applyConstraints({ advanced: [{ zoom: val }] }).catch(() => {});
        };
      } else {
        this.zoomBar.classList.add('hidden');
      }
    } catch {
      this.zoomBar.classList.add('hidden');
    }
  }

  async flipCamera() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    if (this.isPreviewOn) {
      this.stopCamera();
      await this.startCamera();
    }
  }

  stopCamera() {
    this.stopOcrLoop();
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.stream = null;
      this.videoTrack = null;
    }
    this.video.srcObject = null;
    this.isPreviewOn = false;
    this.placeholder.classList.remove('hidden');
    this.roiBox.classList.add('hidden');
    this.zoomBar.classList.add('hidden');
  }

  async startOcrLoop() {
    await this.startCamera();
    this.isRunning = true;
    this._lastFp = null;
    this._recentLines = [];

    if (!this.useGeminiVision && !hasNativeMlKitOcr()) {
      await this._ensureTesseractWorker();
    }

    this.onStatus(hasNativeMlKitOcr()
      ? '📷 Google ML Kit TV-olvasó aktív (~50 ms)...'
      : '📷 TV felirat figyelése aktív...');
    this._scheduleNext(100);
  }

  stopOcrLoop() {
    this.isRunning = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  _scheduleNext(delayMs) {
    if (!this.isRunning) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => this._tick(), delayMs);
  }

  async _ensureTesseractWorker() {
    const wantedLang = this.sourceLang === 'hu' ? 'hun' : 'eng';
    if (this._worker && this._workerLang === wantedLang) return this._worker;
    if (this._workerLoading) return null;

    if (typeof window.Tesseract === 'undefined') {
      throw new Error('Az OCR motor (Tesseract.js) még nem töltődött be. Ellenőrizd az internetkapcsolatot!');
    }

    this._workerLoading = true;
    try {
      if (this._worker) {
        try { await this._worker.terminate(); } catch {}
        this._worker = null;
      }
      this.onStatus('⏳ Felirat-olvasó motor betöltése (első alkalommal 3-5 mp)...');
      const worker = await window.Tesseract.createWorker(wantedLang, 1, {
        logger: (m) => {
          if (m.status === 'loading language traineddata' && m.progress > 0) {
            this.onStatus(`⏳ Nyelvi modell letöltése: ${Math.round(m.progress * 100)}%`);
          }
        }
      });
      await worker.setParameters({
        tessedit_pageseg_mode: '6' // Single uniform block of subtitle lines
      });
      this._worker = worker;
      this._workerLang = wantedLang;
      return worker;
    } finally {
      this._workerLoading = false;
    }
  }

  /**
   * Projects normalized green ROI box onto exact <video> pixel coordinates accounting for object-fit: cover.
   */
  _captureRoiCrop() {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return null;

    const sw = this.stage.clientWidth || 1;
    const sh = this.stage.clientHeight || 1;
    const scale = Math.max(sw / vw, sh / vh);
    const dispW = vw * scale;
    const dispH = vh * scale;
    const offsetX = (dispW - sw) / 2;
    const offsetY = (dispH - sh) / 2;

    const sx = clamp((this.roi.x * sw + offsetX) / scale, 0, vw - 10);
    const sy = clamp((this.roi.y * sh + offsetY) / scale, 0, vh - 10);
    const sWidth = clamp((this.roi.w * sw) / scale, 10, vw - sx);
    const sHeight = clamp((this.roi.h * sh) / scale, 10, vh - sy);

    const nativeMlKit = hasNativeMlKitOcr();
    const useColorDirect = (this.useGeminiVision && this.geminiApiKey) || nativeMlKit;

    // Optimal OCR dimensions: crisp 960px for native ML Kit TV reading, 680px for browser Tesseract
    const maxW = nativeMlKit ? 960 : 680;
    const maxH = nativeMlKit ? 320 : 240;
    const targetW = Math.min(maxW, Math.max(240, Math.round(sWidth)));
    const targetH = Math.min(maxH, Math.max(72, Math.round((sHeight / sWidth) * targetW)));

    this._cropCanvas.width = targetW;
    this._cropCanvas.height = targetH;
    this._cropCtx.drawImage(this.video, sx, sy, sWidth, sHeight, 0, 0, targetW, targetH);

    // Brightness-invariant 32x8 mean-centered grayscale fingerprint (~0.3ms)
    // NEVER skips bright or dim TV screens when native ML Kit / Gemini Vision is active!
    this._fpCtx.drawImage(this._cropCanvas, 0, 0, 32, 8);
    const fpData = this._fpCtx.getImageData(0, 0, 32, 8).data;
    const lumas = new Float32Array(256);
    let sumLuma = 0;
    for (let i = 0, p = 0; i < fpData.length; i += 4, p++) {
      const luma = 0.299 * fpData[i] + 0.587 * fpData[i + 1] + 0.114 * fpData[i + 2];
      lumas[p] = luma;
      sumLuma += luma;
    }
    const meanLuma = sumLuma / 256;

    const fp = new Uint8Array(256);
    let brightCount = 0;
    const thresh = this.threshold;
    for (let i = 0; i < 256; i++) {
      if (useColorDirect) {
        const diff = lumas[i] - meanLuma;
        fp[i] = diff < -22 ? 0 : (diff < 8 ? 1 : (diff < 32 ? 2 : 3));
      } else {
        const r = fpData[i * 4], g = fpData[i * 4 + 1], b = fpData[i * 4 + 2];
        const isWhite = lumas[i] >= thresh;
        const isYellow = r >= thresh && g >= thresh * 0.88 && b <= thresh * 0.72;
        if (isWhite || isYellow) {
          fp[i] = 1;
          brightCount++;
        }
      }
    }

    // Legacy bright-pixel empty skip ONLY for browser Tesseract.js
    if (!useColorDirect && (brightCount < 3 || brightCount > 215)) {
      this._lastFp = null;
      return { skip: true, reason: 'empty' };
    }

    if (this._lastFp) {
      let diff = 0;
      for (let i = 0; i < 256; i++) {
        if (fp[i] !== this._lastFp[i]) diff++;
      }
      const forceMs = useColorDirect ? 1200 : 3000;
      if (diff < (useColorDirect ? 5 : 6) && Date.now() - this._lastScanUtc < forceMs) {
        return { skip: true, reason: 'unchanged' };
      }
    }
    this._lastFp = fp;

    // For Gemini Vision OR Native Google ML Kit: send clean color crop JPEG directly (10x sharper on TVs!)
    if (useColorDirect) {
      if (this.showDebug) {
        this.debugCanvas.width = targetW;
        this.debugCanvas.height = targetH;
        this.debugCanvas.getContext('2d').drawImage(this._cropCanvas, 0, 0);
      }
      const dataUrl = this._cropCanvas.toDataURL('image/jpeg', nativeMlKit ? 0.88 : 0.80);
      return { skip: false, jpegB64: dataUrl.split(',')[1] };
    }

    // For Tesseract.js: convert bright white/yellow TV subtitles to crisp BLACK text on WHITE background!
    const img = this._cropCtx.getImageData(0, 0, targetW, targetH);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const isSub = luma >= thresh || (r >= thresh && g >= thresh * 0.88 && b <= thresh * 0.72);
      const v = isSub ? 0 : 255;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    this._cropCtx.putImageData(img, 0, 0);

    if (this.showDebug) {
      this.debugCanvas.width = targetW;
      this.debugCanvas.height = targetH;
      this.debugCanvas.getContext('2d').putImageData(img, 0, 0);
    }

    return { skip: false, canvas: this._cropCanvas };
  }

  async _tick() {
    if (!this.isRunning || this._busy) {
      this._scheduleNext(this.intervalMs);
      return;
    }

    this._busy = true;
    try {
      const frame = this._captureRoiCrop();
      if (!frame || frame.skip) {
        return;
      }

      this._lastScanUtc = Date.now();

      if (this.useGeminiVision && frame.jpegB64) {
        const gRes = await readAndTranslateImageWithGemini(frame.jpegB64, this.geminiApiKey);
        if (!this.isRunning) return;
        if (gRes && gRes.huText && !this._isDuplicate(gRes.sourceText || gRes.huText)) {
          this._rememberLine(gRes.sourceText || gRes.huText);
          this.onSubtitle({ text: gRes.sourceText, preTranslated: gRes });
        }
        return;
      }

      if (hasNativeMlKitOcr() && frame.jpegB64) {
        const rawText = await recognizeWithMlKit(frame.jpegB64);
        if (!this.isRunning) return;
        const cleaned = cleanOcrText(rawText, 90);
        this.onRawOcr(cleaned || (rawText ? rawText.trim().slice(0, 60) : ''));
        if (cleaned && !this._isDuplicate(cleaned)) {
          this._rememberLine(cleaned);
          this.onSubtitle({ text: cleaned, preTranslated: null });
        }
        return;
      }

      const worker = await this._ensureTesseractWorker();
      if (!worker || !this.isRunning) return;

      const { data } = await worker.recognize(frame.canvas);
      if (!this.isRunning) return;

      const cleaned = cleanOcrText(data?.text || '', data?.confidence || 0);
      this.onRawOcr(cleaned || '');
      if (cleaned && !this._isDuplicate(cleaned)) {
        this._rememberLine(cleaned);
        this.onSubtitle({ text: cleaned, preTranslated: null });
      }
    } catch (err) {
      console.warn('OCR tick error:', err);
    } finally {
      this._busy = false;
      this._scheduleNext(this.useGeminiVision ? Math.max(650, this.intervalMs) : this.intervalMs);
    }
  }

  _isDuplicate(text) {
    const norm = normalizeCompare(text);
    if (!norm || norm.length < 3) return true;
    for (const prev of this._recentLines) {
      if (prev === norm) return true;
      if (prev.includes(norm) || norm.includes(prev)) {
        const ratio = Math.min(prev.length, norm.length) / Math.max(prev.length, norm.length);
        if (ratio >= 0.62) return true;
      }
      if (wordOverlap(prev, norm) >= 0.72) return true;
    }
    return false;
  }

  _rememberLine(text) {
    const norm = normalizeCompare(text);
    if (!norm) return;
    this._recentLines.push(norm);
    if (this._recentLines.length > 5) this._recentLines.shift();
  }
}

function cleanOcrText(raw, confidence) {
  if (!raw) return '';
  if (confidence > 0 && confidence < 38) return '';
  let s = raw
    .replace(/[|_=~^*`<>\\/{}[\]]+/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Filter out pure HUD numbers / timestamps / tiny noise (allow short replies like "No!", "Hey!", "Wait!")
  const letters = (s.match(/[A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű]/g) || []).length;
  if (letters < 3) return '';
  if (letters / Math.max(1, s.length) < 0.48) return '';

  // Reject single-letter garbage spam like "I a l t e"
  const words = s.split(/\s+/).filter(Boolean);
  const realWords = words.filter((w) => w.replace(/[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű]/g, '').length >= 2);
  if (realWords.length === 0) return '';
  if (words.length >= 4 && realWords.length / words.length < 0.45) return '';

  // Ignore common Windows watermark
  if (/aktiválja a windowst|activate windows/i.test(s)) return '';

  return s;
}

function normalizeCompare(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9áéíóöőúüű\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordOverlap(a, b) {
  const wa = new Set(a.split(' ').filter((w) => w.length >= 2));
  const wb = new Set(b.split(' ').filter((w) => w.length >= 2));
  if (wa.size === 0 || wb.size === 0) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common / Math.min(wa.size, wb.size);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}
