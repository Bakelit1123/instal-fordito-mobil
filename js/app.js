// =========================================================================
// Instal Fordito Comentáral – Mobil (PS5 / Xbox / Konzol) • Fővezérlő
// Készítette: Bak3lit
// =========================================================================

import {
  getDeviceId,
  isEulaAccepted,
  setEulaAccepted,
  checkSavedLicense,
  activateAndSave,
  clearSavedLicense,
  saveActiveRemainingSeconds,
  saveServerOverride,
  syncActiveRemainingFromServer,
  formatRemainingSeconds,
  formatRemainingTime
} from './license.js';

import {
  initTelemetryEndpoint,
  sendClientPing,
  checkServerExtension,
  fetchLivePricing,
  isPromoActive,
  formatFt,
  formatPromoCountdown
} from './telemetry.js';

import { translateDialogue } from './translator.js';
import { MobileTtsEngine, hasNativeEdgeTts } from './tts.js';
import { CameraOcrController } from './camera_ocr.js';
import { MicSttController } from './mic_stt.js';

const LS_SETTINGS_KEY = 'ifc_mob_settings_v1';

const IS_NATIVE_APK = Boolean(
  typeof window !== 'undefined' &&
  window.AndroidBridge &&
  typeof window.AndroidBridge.isNativeApp === 'function' &&
  window.AndroidBridge.isNativeApp()
);

const IS_SCREEN_SUPPORTED = Boolean(
  IS_NATIVE_APK &&
  typeof window.AndroidBridge?.isScreenCaptureSupported === 'function' &&
  window.AndroidBridge.isScreenCaptureSupported()
);

const APK_RELEASE_API = 'https://api.github.com/repos/Bakelit1123/instal-fordito-mobil/releases/latest';
const APK_CURRENT_TAG = 'v2.3.2';

const DEFAULT_SETTINGS = {
  settingsRev: 3,
  mode: IS_SCREEN_SUPPORTED ? 'screen' : 'camera', // 'screen' | 'camera' | 'mic'
  screenZone: '12-96',
  voiceURI: hasNativeEdgeTts() ? 'edge-auto' : 'online-mp3',
  sourceLang: 'en',
  activeGame: 'PS5/Xbox • GTA 6',
  rate: 1.15,
  volume: 1.0,
  interruptOnNewLine: true,
  genderPitchShift: true,
  headphoneMode: false,
  threshold: 165,
  intervalMs: IS_NATIVE_APK ? 200 : 350,
  geminiApiKey: '',
  useGeminiVision: false
};

const state = {
  license: null,
  settings: loadSettings(),
  pricing: null,
  selectedDurationDays: 30,
  isRunning: false,
  isLockedOut: false,
  lineGen: 0,
  wakeLock: null,
  deferredInstallPrompt: null,
  trialTickInterval: null,
  heartbeatInterval: null,
  lockoutPollInterval: null,
  promoTickInterval: null,
  secondsSinceSave: 0,
  latestApkUrl: '',
  latestApkTag: '',
  isDownloadingUpdate: false
};

const $ = (id) => document.getElementById(id);

const tts = new MobileTtsEngine();
let camOcr = null;
let micStt = null;

function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_SETTINGS_KEY);
    if (raw) {
      const parsed = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      if (hasNativeEdgeTts()) {
        if (!parsed.voiceURI || parsed.voiceURI === 'auto' || parsed.voiceURI === 'online-mp3') {
          parsed.voiceURI = 'edge-auto';
        }
      } else if (!parsed.voiceURI || parsed.voiceURI === 'auto') {
        parsed.voiceURI = 'online-mp3';
      }
      if (!parsed.settingsRev || parsed.settingsRev < 3) {
        parsed.settingsRev = 3;
        parsed.screenZone = '12-96';
        if (IS_SCREEN_SUPPORTED) parsed.mode = 'screen';
      }
      if (!IS_SCREEN_SUPPORTED && parsed.mode === 'screen') {
        parsed.mode = 'camera';
      }
      return parsed;
    }
  } catch {}
  return { ...DEFAULT_SETTINGS };
}

function saveSettings() {
  try { localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(state.settings)); } catch {}
}

let _toastTimer = null;
function toast(msg, kind = '') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `show ${kind}`;
  if (_toastTimer) clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { el.className = ''; }, 2800);
}

async function copyText(txt, okMsg = '📋 Vágólapra másolva!') {
  try {
    await navigator.clipboard.writeText(txt);
    toast(okMsg, 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = txt;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast(okMsg, 'ok'); } catch { toast('Jelöld ki és másold ki a kódot!', 'err'); }
    ta.remove();
  }
}

// ===== PWA INSTALL PROMPT =====
function setupPwaInstall() {
  if (IS_NATIVE_APK) {
    // Already running inside the native Android APK!
    $('apk-download-act')?.classList.add('hidden');
    $('apk-download-lic')?.classList.add('hidden');
    $('pwa-install-card')?.classList.add('hidden');
    $('act-install-banner')?.classList.add('hidden');
    $('main-install-banner')?.classList.add('hidden');
    $('btn-hdr-install')?.classList.add('hidden');
    $('apk-updater-card')?.classList.remove('hidden');
    $('apk-cur-ver').textContent = APK_CURRENT_TAG;
    $('btn-check-apk-update').onclick = () => checkApkUpdate(true);
    $('btn-install-apk-now').onclick = () => startInAppApkUpdate();
    $('btn-apk-update').onclick = () => startInAppApkUpdate();
    checkApkUpdate(false);
    return;
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (!isStandalone) {
      $('act-install-banner').classList.remove('hidden');
      $('main-install-banner').classList.remove('hidden');
      $('btn-hdr-install').classList.remove('hidden');
    }
  });

  if (!isStandalone && isIOS) {
    $('act-install-banner').classList.remove('hidden');
    $('main-install-banner').classList.remove('hidden');
  }

  const triggerInstall = async () => {
    if (state.deferredInstallPrompt) {
      state.deferredInstallPrompt.prompt();
      const { outcome } = await state.deferredInstallPrompt.userChoice;
      if (outcome === 'accepted') {
        toast('✓ Alkalmazás telepítve a főképernyőre!', 'ok');
        $('act-install-banner').classList.add('hidden');
        $('main-install-banner').classList.add('hidden');
        $('btn-hdr-install').classList.add('hidden');
      }
      state.deferredInstallPrompt = null;
      return;
    }
    if (isIOS) {
      toast('iPhone-on: nyomj alul a Megosztás (⬆) gombra → „Főképernyőhöz adás”!', 'ok');
    } else if (isStandalone) {
      toast('✓ Már telepítve van a telefonodra!', 'ok');
    } else {
      toast('Chrome jobb felső ⋮ menü → „Alkalmazás telepítése”!', 'ok');
    }
  };

  $('btn-install-act').addEventListener('click', triggerInstall);
  $('btn-install-main').addEventListener('click', triggerInstall);
  $('btn-hdr-install').addEventListener('click', triggerInstall);
  $('btn-install-lic').addEventListener('click', triggerInstall);
}

function startInAppApkUpdate() {
  if (!state.latestApkUrl || state.isDownloadingUpdate) return;
  if (typeof window.AndroidBridge?.downloadAndInstallApk === 'function') {
    state.isDownloadingUpdate = true;
    $('btn-apk-update').disabled = true;
    $('btn-install-apk-now').disabled = true;
    $('btn-check-apk-update').disabled = true;
    $('apk-banner-progress-wrap')?.classList.remove('hidden');
    $('apk-dl-progress-wrap')?.classList.remove('hidden');
    $('apk-update-sub').textContent = 'Letöltés indítása...';
    $('apk-upd-status').textContent = 'Letöltés indítása...';
    try {
      window.AndroidBridge.downloadAndInstallApk(state.latestApkUrl);
    } catch (e) {
      state.isDownloadingUpdate = false;
      $('btn-apk-update').disabled = false;
      $('btn-install-apk-now').disabled = false;
      $('btn-check-apk-update').disabled = false;
      toast('Frissítési hiba: ' + (e?.message || ''), 'err');
    }
  } else if (window.AndroidBridge?.openExternalUrl) {
    window.AndroidBridge.openExternalUrl(state.latestApkUrl);
  } else {
    window.open(state.latestApkUrl, '_blank');
  }
}

async function checkApkUpdate(manual = false) {
  if (manual) {
    $('apk-upd-status').textContent = '🔍 Új verzió keresése...';
  }
  try {
    const r = await fetch(`${APK_RELEASE_API}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) {
      if (manual) {
        $('apk-upd-status').textContent = 'Nem sikerült elérni a frissítési szervert.';
        toast('Frissítés ellenőrzés sikertelen.', 'err');
      }
      return;
    }
    const rel = await r.json();
    const tag = String(rel?.tag_name || '').trim();
    const asset = (rel?.assets || []).find((a) => String(a.name || '').toLowerCase().endsWith('.apk'));
    if (tag && asset?.browser_download_url && compareSemver(tag, APK_CURRENT_TAG) > 0) {
      state.latestApkUrl = asset.browser_download_url;
      state.latestApkTag = tag;
      $('apk-update-title').textContent = `🆕 Új Android frissítés: ${tag}!`;
      $('apk-update-sub').textContent = '1 koppintással frissül — a licenced és beállításaid megmaradnak!';
      $('apk-update-banner').classList.remove('hidden');
      $('btn-install-apk-now').textContent = `⬇ Telepítés (${tag})`;
      $('btn-install-apk-now').classList.remove('hidden');
      $('apk-upd-status').textContent = `🎉 Elérhető új verzió: ${tag}! Koppints alul a telepítéshez.`;
      if (manual) toast(`🆕 Új verzió érhető el: ${tag}!`, 'ok');
    } else if (manual) {
      $('apk-upd-status').textContent = `✓ A legfrissebb verziót használod (${APK_CURRENT_TAG})!`;
      toast(`✓ Naprakész vagy (${APK_CURRENT_TAG})!`, 'ok');
    }
  } catch {
    if (manual) {
      $('apk-upd-status').textContent = 'Hálózati hiba frissítés keresése közben.';
      toast('Hálózati hiba.', 'err');
    }
  }
}

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

// ===== WAKE LOCK (KEEPS PHONE SCREEN ON DURING CONSOLE PLAY) =====
async function acquireWakeLock() {
  if (IS_NATIVE_APK && window.AndroidBridge?.setKeepScreenOn) {
    try { window.AndroidBridge.setKeepScreenOn(true); } catch {}
    return;
  }
  try {
    if ('wakeLock' in navigator && !state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
    }
  } catch {}
}

function releaseWakeLock() {
  if (IS_NATIVE_APK && window.AndroidBridge?.setKeepScreenOn) {
    try { window.AndroidBridge.setKeepScreenOn(false); } catch {}
  }
  try {
    if (state.wakeLock) {
      state.wakeLock.release();
      state.wakeLock = null;
    }
  } catch {}
}

// ===== TELEMETRY & REMOTE EXTENSION / REVOKE SYNC =====
async function handleServerReply(reply, allowAutoUnlock = false) {
  if (!reply || !reply.ok) return false;

  if (reply.revoked) {
    stopDubbing();
    showLockoutModal(
      '🚫 Licenc visszavonva!',
      'A tulajdonos (Bak3lit) felfüggesztette ezt a licenckulcsot. Vedd fel vele a kapcsolatot!'
    );
    return false;
  }

  let changed = false;
  const hasOverride = Boolean(
    reply.overrideLifetime ||
    (reply.overrideExpiresUtc && String(reply.overrideExpiresUtc).trim()) ||
    (Number(reply.overrideDeferredSecs) > 0)
  );

  if (hasOverride && state.license?.keyHash) {
    const prevNonce = state.license.overrideNonce || '';
    const newNonce = String(reply.overrideNonce || '').trim();
    if (newNonce !== prevNonce || state.isLockedOut) {
      saveServerOverride(state.license.keyHash, {
        tier: reply.overrideTier || '',
        expiresUtc: reply.overrideExpiresUtc || '',
        isLifetime: Boolean(reply.overrideLifetime),
        deferredSecs: Number(reply.overrideDeferredSecs) || 0,
        overrideNonce: newNonce
      });
      changed = true;
    }
  }

  if (changed) {
    const fresh = await checkSavedLicense();
    if (fresh.isValid) {
      state.license = fresh;
      updateLicenseUI();
      applyTierPermissions();
      if (allowAutoUnlock && state.isLockedOut) {
        hideLockoutModal();
        toast('🎉 Bak3lit meghosszabbította a licencedet! Folytathatod a játékot!', 'ok');
      }
      return true;
    }
  }

  if (state.license?.isActiveTimerMode && typeof reply.remainingSecs === 'number' && reply.remainingSecs >= 0) {
    state.license = syncActiveRemainingFromServer(state.license, reply.remainingSecs);
    updateLicenseUI();
    if (state.license.activeRemainingSeconds <= 0) {
      onLicenseExpiredNow();
    }
  }

  return false;
}

async function pingTelemetry(status) {
  if (!state.license?.keyHash) return;
  const reply = await sendClientPing(state.license, status, state.settings.activeGame);
  $('lic-telemetry').textContent = reply?.ok ? '✓ Aktív (Bak3lit élő szerver)' : 'Offline (helyi mód)';
  if (reply?.ok) {
    await handleServerReply(reply, true);
  }
}

function startHeartbeat() {
  if (state.heartbeatInterval) clearInterval(state.heartbeatInterval);
  state.heartbeatInterval = setInterval(() => {
    if (!state.license?.isValid || state.isLockedOut) return;
    const status = state.isRunning
      ? 'RUNNING'
      : (state.license.isActiveTimerMode && state.license.activeRemainingSeconds === state.license.deferredDurationSeconds
        ? 'PENDING_F8'
        : 'IDLE');
    pingTelemetry(status);
  }, 30000);
}

// ===== PAUSABLE ACTIVE PLAYTIME TIMER (ONLY TICKS WHILE RUNNING!) =====
function startLicenseTickTimer() {
  if (state.trialTickInterval) clearInterval(state.trialTickInterval);
  state.trialTickInterval = setInterval(() => {
    if (!state.license?.isValid || state.isLockedOut) return;

    if (state.license.isActiveTimerMode) {
      if (state.isRunning) {
        state.license.activeRemainingSeconds = Math.max(0, state.license.activeRemainingSeconds - 1);
        state.secondsSinceSave++;
        if (state.secondsSinceSave >= 5) {
          state.secondsSinceSave = 0;
          saveActiveRemainingSeconds(state.license.deferredStorageKey, state.license.activeRemainingSeconds);
        }
        if (state.license.activeRemainingSeconds <= 0) {
          saveActiveRemainingSeconds(state.license.deferredStorageKey, 0);
          onLicenseExpiredNow();
          return;
        }
      }
    } else if (!state.license.isLifetime && state.license.expiresUtc) {
      if (Date.now() >= Date.parse(state.license.expiresUtc)) {
        onLicenseExpiredNow();
        return;
      }
    }

    updateTimerTextOnly();
  }, 1000);
}

function onLicenseExpiredNow() {
  stopDubbing();
  pingTelemetry('EXPIRED');
  const msg = state.license?.isTrial
    ? 'A 15 perces ingyenes próbaidőszakod lejárt! Küldd el a Telefon-ID-det Bak3litnek a hosszabbításhoz vagy Alap / PRO / VIP csomaghoz!'
    : 'A licenced lejárt! Kérj hosszabbítást vagy új aktiváló kulcsot Bak3littől!';
  showLockoutModal('⏳ Lejárt a licenced!', msg);
}

function showLockoutModal(title, msg) {
  state.isLockedOut = true;
  $('lockout-title').textContent = title;
  $('lockout-msg').textContent = msg;
  $('lockout-hwid').textContent = getDeviceId();
  $('lockout-modal').classList.remove('hidden');

  if (state.lockoutPollInterval) clearInterval(state.lockoutPollInterval);
  state.lockoutPollInterval = setInterval(async () => {
    if (!state.isLockedOut || !state.license?.keyHash) return;
    const reply = await checkServerExtension(state.license.keyHash);
    if (reply?.ok) await handleServerReply(reply, true);
  }, 5000);
}

function hideLockoutModal() {
  state.isLockedOut = false;
  $('lockout-modal').classList.add('hidden');
  if (state.lockoutPollInterval) {
    clearInterval(state.lockoutPollInterval);
    state.lockoutPollInterval = null;
  }
}

// ===== LICENSE UI & TIER PERMISSIONS =====
function updateTimerTextOnly() {
  const lic = state.license;
  if (!lic) return;
  const hdrTimer = $('hdr-timer');
  const licExp = $('lic-expiry');

  let txt = '';
  let cls = 'timer-txt';

  if (lic.isLifetime) {
    txt = '∞ Örök licenc';
  } else if (lic.isActiveTimerMode) {
    const rem = lic.activeRemainingSeconds;
    txt = state.isRunning
      ? `🔴 Fut: ${formatRemainingSeconds(rem)}`
      : `⏸ Szünetel: ${formatRemainingSeconds(rem)}`;
    if (rem <= 120) cls += ' danger';
    else if (rem <= 300) cls += ' warn';
  } else {
    txt = `⏳ ${formatRemainingTime(lic.expiresUtc, false)}`;
  }

  hdrTimer.textContent = txt;
  hdrTimer.className = cls;
  licExp.textContent = txt;
}

function updateLicenseUI() {
  const lic = state.license;
  if (!lic) return;

  const tierMap = {
    TRIAL: { label: '🎁 15p Próba', cls: 'trial' },
    BASIC: { label: '🥉 Alap', cls: 'basic' },
    PRO: { label: '💎 PRO', cls: 'pro' },
    VIP: { label: '👑 VIP', cls: 'vip' }
  };
  const tm = tierMap[lic.tier] || tierMap.VIP;

  const pill = $('hdr-tier-pill');
  pill.textContent = tm.label;
  pill.className = `pill ${tm.cls}`;

  $('hdr-owner').textContent = `👤 ${lic.ownerName}`;
  $('lic-owner').textContent = lic.ownerName;
  $('lic-tier').textContent = tm.label;
  $('lic-hwid').textContent = getDeviceId();

  updateTimerTextOnly();
}

function applyTierPermissions() {
  const lic = state.license;
  if (!lic) return;

  // PRO+ unlocks Mic TV-Audio mode and character gender voice shifting
  const micLocked = !lic.isPro;
  $('mode-mic-btn').classList.toggle('locked', micLocked);
  $('mic-lock-badge').classList.toggle('hidden', !micLocked);

  if (micLocked && state.settings.mode === 'mic') {
    setMode('camera');
  }

  // VIP / Trial unlocks Gemini AI & Gemini Vision
  $('inp-gemini-key').disabled = !lic.isVip;
  $('chk-gemini-vision').disabled = !lic.isVip;
  if (!lic.isVip) {
    $('chk-gemini-vision').checked = false;
    state.settings.useGeminiVision = false;
  }
}

// ===== MODE SWITCHING =====
function setMode(mode) {
  if (mode === 'screen' && !IS_SCREEN_SUPPORTED) {
    mode = 'camera';
  }
  if (mode === 'mic' && state.license && !state.license.isPro) {
    toast('💎 A Mikrofon (TV hang) mód PRO / VIP / 15p Próba csomagban érhető el!', 'err');
    switchTab('tab-pricing');
    return;
  }

  if (state.isRunning) stopDubbing();

  state.settings.mode = mode;
  saveSettings();

  $('mode-screen-btn').classList.toggle('active', mode === 'screen');
  $('mode-camera-btn').classList.toggle('active', mode === 'camera');
  $('mode-mic-btn').classList.toggle('active', mode === 'mic');
  $('panel-screen').classList.toggle('hidden', mode !== 'screen');
  $('panel-camera').classList.toggle('hidden', mode !== 'camera');
  $('panel-mic').classList.toggle('hidden', mode !== 'mic');
}

// ===== CORE DUBBING PIPELINE =====
async function processIncomingDialogue(rawText, preTranslated = null) {
  if (!state.isRunning || state.isLockedOut) return;
  const myGen = ++state.lineGen;

  // Fast single-hop native Kotlin pipeline inside APK (HTTP/2 translate + immediate Edge Neural TTS!)
  if (
    !preTranslated &&
    IS_NATIVE_APK &&
    typeof window.AndroidBridge?.translateAndSpeak === 'function' &&
    (state.settings.voiceURI === 'edge-auto' ||
      state.settings.voiceURI === 'hu-HU-NoemiNeural' ||
      state.settings.voiceURI === 'hu-HU-TamasNeural')
  ) {
    $('live-status-label').textContent = '⚡ Fordítás + AI hang...';
    const ratePct = Math.max(-20, Math.min(55, Math.round(((Number(state.settings.rate) || 1.15) - 1.0) * 100)));
    const vol = Math.max(0.1, Math.min(1.0, Number(state.settings.volume) || 1.0));
    const genderShift = Boolean(state.license?.isPro && state.settings.genderPitchShift);
    const allowGem = Boolean(state.license?.isVip && state.settings.geminiApiKey);
    try {
      window.AndroidBridge.translateAndSpeak(
        rawText,
        state.settings.sourceLang,
        state.settings.voiceURI,
        ratePct,
        vol,
        genderShift,
        state.settings.geminiApiKey || '',
        allowGem,
        myGen
      );
      return;
    } catch {}
  }

  try {
    let result = preTranslated;
    if (!result) {
      $('live-status-label').textContent = '⚡ Fordítás...';
      result = await translateDialogue(rawText, {
        sourceLang: state.settings.sourceLang,
        geminiApiKey: state.settings.geminiApiKey,
        allowGemini: Boolean(state.license?.isVip && state.settings.geminiApiKey)
      });
    }

    // Latest-wins: if a newer TV subtitle already arrived while translating, discard stale one!
    if (!state.isRunning || myGen !== state.lineGen) return;
    if (!result || !result.huText) return;

    const genderTag = result.gender === 'female' ? '👩 Női' : (result.gender === 'male' ? '👨 Férfi' : '🎙️ Szinkron');
    $('live-status-label').textContent = `${genderTag} • ${result.engine}`;
    $('live-latency-label').textContent = `${result.ms} ms`;
    $('live-hu-text').textContent = result.huText;
    $('live-src-text').textContent = result.sourceText || rawText;

    appendLog(result);
    tts.speak(result.huText, result.gender);
  } catch (err) {
    console.error('Dialogue pipeline error:', err);
  }
}

function appendLog(res) {
  const list = $('log-list');
  if (list.children.length === 1 && list.children[0].tagName === 'DIV' && !list.children[0].classList.contains('log-item')) {
    list.innerHTML = '';
  }
  const now = new Date();
  const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
  const item = document.createElement('div');
  item.className = `log-item ${res.gender === 'female' ? 'female' : ''}`;
  item.innerHTML = `
    <div class="log-top">
      <span>${res.gender === 'female' ? '👩 Női' : (res.gender === 'male' ? '👨 Férfi' : '🎙️ Szinkron')} • ${escapeHtml(res.engine)}</span>
      <span>${ts} (${res.ms} ms)</span>
    </div>
    <div class="log-hu">${escapeHtml(res.huText)}</div>
    <div class="log-en">${escapeHtml(res.sourceText)}</div>
  `;
  list.prepend(item);
  while (list.children.length > 35) list.lastChild.remove();
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function startDubbing() {
  if (!state.license?.isValid || state.isLockedOut) return;

  // MUST unlock mobile browser speech synthesis synchronously inside click handler!
  tts.unlockAudio();
  syncEngineSettings();

  const btn = $('btn-start-stop');
  btn.disabled = true;

  try {
    if (state.settings.mode === 'screen' && IS_SCREEN_SUPPORTED) {
      const [topStr, botStr] = String(state.settings.screenZone || '12-96').split('-');
      const topPct = parseInt(topStr, 10) || 12;
      const botPct = parseInt(botStr, 10) || 96;
      const ratePct = Math.max(-20, Math.min(55, Math.round(((Number(state.settings.rate) || 1.15) - 1.0) * 100)));
      const vol = Math.max(0.1, Math.min(1.0, Number(state.settings.volume) || 1.0));
      const genderShift = Boolean(state.license?.isPro && state.settings.genderPitchShift);
      const allowGem = Boolean(state.license?.isVip && state.settings.geminiApiKey);
      const trialRem = state.license.isActiveTimerMode ? Math.max(1, state.license.activeRemainingSeconds) : -1;
      $('live-status-label').textContent = '⏳ Hagyd jóvá a képernyő-megosztást...';
      window.AndroidBridge.startScreenCapture(
        state.settings.sourceLang,
        state.settings.voiceURI || 'edge-auto',
        ratePct,
        vol,
        genderShift,
        state.settings.geminiApiKey || '',
        allowGem,
        topPct,
        botPct,
        trialRem
      );
      return;
    }

    if (state.settings.mode === 'camera') {
      await camOcr.startOcrLoop();
      $('btn-cam-preview').textContent = '📷 Kamera ki';
    } else {
      micStt.start(state.settings.sourceLang);
    }

    state.isRunning = true;
    await acquireWakeLock();

    btn.className = 'btn btn-stop btn-full';
    btn.textContent = '⏹ LEÁLLÍTÁS (SZÜNET)';
    $('live-status-label').textContent = state.settings.mode === 'camera'
      ? '🟢 Kamera figyel (zöld zóna)...'
      : '🟢 Mikrofon hallgat (TV hang)...';

    updateTimerTextOnly();
    pingTelemetry('RUNNING');
  } catch (err) {
    toast(err?.message || 'Nem sikerült elindítani!', 'err');
    stopDubbing();
  } finally {
    btn.disabled = false;
  }
}

function stopDubbing() {
  const wasRunning = state.isRunning;
  state.isRunning = false;
  state.lineGen++;

  if (camOcr) camOcr.stopOcrLoop();
  if (micStt) micStt.stop();
  if (IS_SCREEN_SUPPORTED && typeof window.AndroidBridge?.stopScreenCapture === 'function') {
    try { window.AndroidBridge.stopScreenCapture(); } catch {}
  }
  tts.stop();
  releaseWakeLock();

  if (state.license?.isActiveTimerMode && state.license.deferredStorageKey) {
    saveActiveRemainingSeconds(state.license.deferredStorageKey, state.license.activeRemainingSeconds);
  }

  const btn = $('btn-start-stop');
  if (btn) {
    btn.className = 'btn btn-start btn-full';
    btn.textContent = '▶ INDÍTÁS (ÉLŐ SZINKRON)';
  }
  if ($('live-status-label')) {
    $('live-status-label').textContent = '⏸ Leállítva (az óra szünetel)';
  }
  updateTimerTextOnly();

  if (wasRunning && state.license?.isValid && !state.isLockedOut) {
    pingTelemetry('IDLE');
  }
}

function syncEngineSettings() {
  tts.selectedVoiceURI = state.settings.voiceURI;
  tts.rate = state.settings.rate;
  tts.volume = state.settings.volume;
  tts.interruptOnNewLine = state.settings.interruptOnNewLine;
  tts.genderPitchShift = Boolean(state.license?.isPro && state.settings.genderPitchShift);

  if (camOcr) {
    camOcr.threshold = state.settings.threshold;
    camOcr.intervalMs = state.settings.intervalMs;
    camOcr.sourceLang = state.settings.sourceLang;
    camOcr.geminiApiKey = state.settings.geminiApiKey;
    camOcr.useGeminiVision = Boolean(state.license?.isVip && state.settings.useGeminiVision && state.settings.geminiApiKey);
  }
}

// ===== LIVE PRICING RENDERER =====
function renderPricing(targetCardsEl, targetChipsEl, promoBoxEl) {
  const cfg = state.pricing;
  if (!cfg) return;

  const visible = (cfg.Tiers || []).filter((t) => t.Enabled);
  const promo = isPromoActive(cfg);

  if (promoBoxEl) {
    if (promo) {
      const maxPct = Math.max(
        0,
        ...visible
          .filter((t) => t.SalePriceFt > 0 && t.SalePriceFt < t.RegularPriceFt)
          .map((t) => Math.round((1 - t.SalePriceFt / t.RegularPriceFt) * 100))
      );
      $('promo-title').textContent = `${cfg.PromoTitle || '🔥 Akció'} — akár -${maxPct}%!`;
      $('promo-countdown').textContent = `⏳ Hátralévő idő: ${formatPromoCountdown(cfg.PromoEndsUtc)}`;
      promoBoxEl.classList.remove('hidden');
    } else {
      promoBoxEl.classList.add('hidden');
    }
  }

  // Group unique durations
  const durMap = new Map();
  for (const t of visible) {
    if (!durMap.has(t.DurationDays)) durMap.set(t.DurationDays, t.DurationLabel);
  }
  const durations = [...durMap.entries()].sort((a, b) => (a[0] === 0 ? 99999 : a[0]) - (b[0] === 0 ? 99999 : b[0]));
  if (!durMap.has(state.selectedDurationDays) && durations.length > 0) {
    state.selectedDurationDays = durations[durations.length - 1][0];
  }

  if (targetChipsEl) {
    targetChipsEl.innerHTML = '';
    for (const [days, label] of durations) {
      const b = document.createElement('button');
      b.className = `dur-chip ${days === state.selectedDurationDays ? 'active' : ''}`;
      b.textContent = label;
      b.onclick = () => {
        state.selectedDurationDays = days;
        renderPricing(targetCardsEl, targetChipsEl, promoBoxEl);
      };
      targetChipsEl.appendChild(b);
    }
  }

  const order = { BASIC: 0, PRO: 1, VIP: 2 };
  const rows = visible
    .filter((t) => t.DurationDays === state.selectedDurationDays)
    .sort((a, b) => (order[a.TierKey] ?? 9) - (order[b.TierKey] ?? 9));

  targetCardsEl.innerHTML = rows.map((t) => {
    const hasSale = promo && t.SalePriceFt > 0 && t.SalePriceFt < t.RegularPriceFt;
    const pct = hasSale ? Math.round((1 - t.SalePriceFt / t.RegularPriceFt) * 100) : 0;
    const priceHtml = hasSale
      ? `<span class="price-old">${formatFt(t.RegularPriceFt)}</span><span class="price-now">${formatFt(t.SalePriceFt)}</span><span class="price-pct">-${pct}%</span>`
      : `<span class="price-now">${formatFt(t.RegularPriceFt)}</span>`;

    return `
      <div class="tier-card ${t.IsRecommended ? 'rec' : ''}">
        <div class="tier-head">
          <div>
            <div class="tier-name">${escapeHtml(t.Name)} • ${escapeHtml(t.DurationLabel)} ${t.IsRecommended ? '⭐' : ''}</div>
            <div class="tier-sub">${escapeHtml(t.Subtitle)}</div>
          </div>
          <div class="price-box">${priceHtml}</div>
        </div>
      </div>
    `;
  }).join('');
}

function renderActivationPricingPreview() {
  const cfg = state.pricing;
  const wrap = $('act-pricing-preview');
  if (!cfg || !wrap) return;
  const visible = (cfg.Tiers || []).filter((t) => t.Enabled && (t.DurationDays === 7 || t.DurationDays === 30));
  const promo = isPromoActive(cfg);
  wrap.innerHTML = (promo ? `<div style="color:var(--gold); font-weight:800; margin-bottom:8px;">🔥 ${escapeHtml(cfg.PromoTitle)}</div>` : '') +
    visible.map((t) => {
      const hasSale = promo && t.SalePriceFt > 0 && t.SalePriceFt < t.RegularPriceFt;
      const p = hasSale ? `<s>${formatFt(t.RegularPriceFt)}</s> <b style="color:var(--green)">${formatFt(t.SalePriceFt)}</b>` : `<b style="color:var(--green)">${formatFt(t.RegularPriceFt)}</b>`;
      return `<div style="display:flex; justify-content:space-between; padding:5px 0; border-bottom:1px solid rgba(255,255,255,0.06); font-size:13px;">
        <span>${escapeHtml(t.Name)} (${escapeHtml(t.DurationLabel)})</span><span>${p}</span>
      </div>`;
    }).join('') +
    `<div style="font-size:11.5px; color:var(--text-dim); margin-top:7px;">+ 1, 2, 3, 4 és 90 napos csomagok is elérhetők belépés után!</div>`;
}

// ===== NAVIGATION =====
function switchTab(tabId) {
  for (const id of ['tab-dub', 'tab-settings', 'tab-pricing', 'tab-license']) {
    $(id).classList.toggle('hidden', id !== tabId);
  }
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabId);
  });
}

// ===== BOOTSTRAP & EVENT BINDING =====
function populateVoiceSelect(voices) {
  const sel = $('sel-voice');
  const defaultVal = hasNativeEdgeTts() ? 'edge-auto' : 'online-mp3';
  const cur = state.settings.voiceURI || defaultVal;
  sel.innerHTML = '';

  if (hasNativeEdgeTts()) {
    const edgeAuto = document.createElement('option');
    edgeAuto.value = 'edge-auto';
    edgeAuto.textContent = '🎙️ Edge AI Neural – Auto (Lucia: Noémi / Jason: Tamás – 0% robot!)';
    sel.appendChild(edgeAuto);

    const noemi = document.createElement('option');
    noemi.value = 'hu-HU-NoemiNeural';
    noemi.textContent = '👩 Noémi – Valódi emberi női hang (Edge AI Neural)';
    sel.appendChild(noemi);

    const tamas = document.createElement('option');
    tamas.value = 'hu-HU-TamasNeural';
    tamas.textContent = '👨 Tamás – Valódi emberi férfi hang (Edge AI Neural)';
    sel.appendChild(tamas);
  }

  const onlineOpt = document.createElement('option');
  onlineOpt.value = 'online-mp3';
  onlineOpt.textContent = hasNativeEdgeTts()
    ? '🌐 Online MP3 tartalék hang'
    : '🌐 Online Magyar Hang (Böngészős)';
  sel.appendChild(onlineOpt);

  if (voices.length > 0) {
    const devAuto = document.createElement('option');
    devAuto.value = 'device-auto';
    devAuto.textContent = `📱 Telefon beépített magyar hangja (${voices[0].name})`;
    sel.appendChild(devAuto);

    for (const v of voices) {
      const o = document.createElement('option');
      o.value = v.voiceURI;
      o.textContent = `📱 ${v.name} (${v.lang})`;
      sel.appendChild(o);
    }
  }

  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : defaultVal;
}

function enterMainApp(license) {
  state.license = license;
  $('activation-screen').classList.add('hidden');
  $('main-app').classList.remove('hidden');

  updateLicenseUI();
  applyTierPermissions();
  syncEngineSettings();
  setMode(state.settings.mode);
  startLicenseTickTimer();
  startHeartbeat();

  // Initial online status ping
  const initStatus = license.isActiveTimerMode && license.activeRemainingSeconds === license.deferredDurationSeconds
    ? 'PENDING_F8'
    : 'IDLE';
  pingTelemetry(initStatus);
}

function showActivationScreen(errorText = '') {
  stopDubbing();
  hideLockoutModal();
  $('main-app').classList.add('hidden');
  $('activation-screen').classList.remove('hidden');
  $('act-hwid').textContent = getDeviceId();
  $('act-eula-check').checked = isEulaAccepted();
  const errEl = $('act-error');
  if (errorText) {
    errEl.textContent = errorText;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
}

async function initApp() {
  setupPwaInstall();

  const myId = getDeviceId();
  $('act-hwid').textContent = myId;
  $('lic-hwid').textContent = myId;
  $('lockout-hwid').textContent = myId;

  // Bind Camera OCR & Mic STT controllers
  camOcr = new CameraOcrController(
    {
      video: $('camera-video'),
      stage: $('camera-stage'),
      placeholder: $('camera-placeholder'),
      roiBox: $('roi-box'),
      debugCanvas: $('ocr-debug-canvas'),
      debugWrap: $('ocr-debug-wrap'),
      zoomBar: $('zoom-bar'),
      zoomSlider: $('zoom-slider'),
      zoomVal: $('zoom-val')
    },
    {
      onSubtitle: ({ text, preTranslated }) => processIncomingDialogue(text, preTranslated),
      onStatus: (msg) => { $('live-status-label').textContent = msg; },
      onRawOcr: (txt) => {
        const pill = $('ocr-raw-pill');
        if (pill) pill.textContent = txt ? `👁 Kamera látja: ${txt}` : '👁 Kamera látja: — (irányítsd a feliratra)';
      }
    }
  );

  // Wire native Kotlin dialogue + TTS diagnostics callbacks
  if (typeof window !== 'undefined') {
    window.__onNativeDialogue = (reqId, res) => {
      if (!state.isRunning || reqId !== state.lineGen || !res) return;
      const genderTag = res.gender === 'female' ? '👩 Noémi' : (res.gender === 'male' ? '👨 Tamás' : `🎙️ ${res.voice || 'Szinkron'}`);
      $('live-status-label').textContent = `${genderTag} • ${res.engine}`;
      $('live-latency-label').textContent = `${res.ms} ms`;
      $('live-hu-text').textContent = res.huText;
      $('live-src-text').textContent = res.sourceText;
      appendLog(res);
    };

    window.__onNativeTtsStatus = (engine, detail) => {
      const lbl = $('live-status-label');
      if (lbl && detail) {
        lbl.textContent = `${engine} • ${detail}`;
      }
      if (String(engine || '').includes('⚠')) {
        const list = $('log-list');
        if (list) {
          const warn = document.createElement('div');
          warn.className = 'log-item warn';
          warn.textContent = `${engine}: ${detail}`;
          list.prepend(warn);
          while (list.children.length > 35) list.lastChild.remove();
        }
      }
    };

    window.__onApkUpdateProgress = (pct, status, done, isErr) => {
      const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
      const bBar = $('apk-banner-progress');
      const lBar = $('apk-dl-progress-bar');
      if (bBar) bBar.style.width = `${clamped}%`;
      if (lBar) lBar.style.width = `${clamped}%`;
      if (status) {
        $('apk-update-sub').textContent = status;
        $('apk-upd-status').textContent = status;
      }
      if (done) {
        state.isDownloadingUpdate = false;
        $('btn-apk-update').disabled = false;
        $('btn-install-apk-now').disabled = false;
        $('btn-check-apk-update').disabled = false;
        if (isErr) toast(status || 'Frissítési hiba!', 'err');
        else if (clamped >= 100) toast('✓ Frissítés letöltve — koppints a Telepítés / Frissítés gombra!', 'ok');
      }
    };

    window.__onScreenCaptureState = (running, msg) => {
      const btn = $('btn-start-stop');
      state.isRunning = Boolean(running);
      if (running) {
        btn.className = 'btn btn-stop btn-full';
        btn.textContent = '⏹ LEÁLLÍTÁS (SZÜNET)';
        btn.disabled = false;
        $('screen-status-pill').innerHTML = `<b>${escapeHtml(msg || '🟢 Háttérben fut!')}</b>`;
        $('live-status-label').textContent = msg || '🟢 Képernyő-olvasó aktív...';
        updateTimerTextOnly();
        pingTelemetry('RUNNING');
      } else {
        btn.className = 'btn btn-start btn-full';
        btn.textContent = '▶ INDÍTÁS (ÉLŐ SZINKRON)';
        btn.disabled = false;
        if (msg) {
          $('screen-status-pill').textContent = msg;
          $('live-status-label').textContent = msg;
        }
        if (state.license?.isActiveTimerMode && state.license.deferredStorageKey) {
          saveActiveRemainingSeconds(state.license.deferredStorageKey, state.license.activeRemainingSeconds);
        }
        updateTimerTextOnly();
        if (state.license?.isValid && !state.isLockedOut) pingTelemetry('IDLE');
      }
    };

    window.__onScreenCaptureRawOcr = (txt) => {
      const pill = $('screen-raw-pill');
      if (pill) pill.textContent = txt ? `👁 Képernyőn látja: ${txt}` : '👁 Képernyőn látja: —';
    };

    window.__onScreenCaptureDialogue = (res) => {
      if (!res) return;
      const genderTag = res.gender === 'female' ? '👩 Noémi' : (res.gender === 'male' ? '👨 Tamás' : `🎙️ ${res.voice || 'Szinkron'}`);
      $('live-status-label').textContent = `${genderTag} • ${res.engine}`;
      $('live-latency-label').textContent = `${res.ms} ms`;
      $('live-hu-text').textContent = res.huText;
      $('live-src-text').textContent = res.sourceText;
      appendLog(res);
    };

    window.__onScreenCaptureTrialTick = (rem) => {
      if (!state.license?.isActiveTimerMode) return;
      state.license.activeRemainingSeconds = Math.max(0, Number(rem) || 0);
      if (state.license.activeRemainingSeconds % 5 === 0) {
        saveActiveRemainingSeconds(state.license.deferredStorageKey, state.license.activeRemainingSeconds);
      }
      updateTimerTextOnly();
      if (state.license.activeRemainingSeconds <= 0) {
        saveActiveRemainingSeconds(state.license.deferredStorageKey, 0);
        onLicenseExpiredNow();
      }
    };
  }

  micStt = new MicSttController({
    onFinalText: (txt) => processIncomingDialogue(txt, null),
    onInterim: (txt) => { $('mic-interim').textContent = txt; },
    onState: (st, msg) => {
      $('mic-status-title').textContent = msg;
      const orb = $('mic-orb');
      orb.classList.toggle('listening', st === 'listening');
    }
  });

  tts.setOnSpeakingChange((speaking) => {
    if (micStt) micStt.setEchoPaused(speaking);
    $('mic-orb').classList.toggle('speaking', speaking);
  });
  tts.setOnVoicesReady(populateVoiceSelect);

  // Restore Settings UI
  $('sel-source-lang').value = state.settings.sourceLang;
  $('sel-game').value = state.settings.activeGame;
  $('rng-rate').value = state.settings.rate;
  $('lbl-rate').textContent = `${Number(state.settings.rate).toFixed(2)}×`;
  $('rng-vol').value = state.settings.volume;
  $('lbl-vol').textContent = `${Math.round(state.settings.volume * 100)}%`;
  $('chk-interrupt').checked = state.settings.interruptOnNewLine;
  $('chk-gender-voice').checked = state.settings.genderPitchShift;
  $('chk-headphones').checked = Boolean(
    state.settings.headphoneMode ||
    (IS_NATIVE_APK && window.AndroidBridge?.isHeadphonesConnected?.())
  );
  if (IS_NATIVE_APK && window.AndroidBridge?.setHeadphoneMode) {
    try { window.AndroidBridge.setHeadphoneMode(Boolean(state.settings.headphoneMode)); } catch {}
  }
  $('rng-thresh').value = state.settings.threshold;
  $('lbl-thresh').textContent = String(state.settings.threshold);
  $('rng-interval').value = state.settings.intervalMs;
  $('lbl-interval').textContent = `${state.settings.intervalMs} ms`;
  $('inp-gemini-key').value = state.settings.geminiApiKey;
  $('chk-gemini-vision').checked = state.settings.useGeminiVision;

  // Bind Copy Device-ID & 1-tap Paste key buttons
  const copyHwid = () => copyText(getDeviceId(), `📋 Telefon-ID másolva: ${getDeviceId()}`);
  $('btn-copy-hwid-act').onclick = copyHwid;
  $('btn-copy-hwid-lic').onclick = copyHwid;
  $('btn-copy-hwid-price').onclick = copyHwid;
  $('btn-copy-hwid-lockout').onclick = copyHwid;

  $('btn-paste-key-act').onclick = async () => {
    try {
      const txt = (await navigator.clipboard.readText()).trim();
      if (txt) {
        $('act-key-input').value = txt;
        toast('✓ Kulcs beillesztve!', 'ok');
      } else {
        toast('A vágólap üres!', 'err');
      }
    } catch {
      toast('Nyomj hosszan a mezőbe és válaszd a Beillesztést!', 'err');
    }
  };

  // Activation button
  $('btn-activate').onclick = async () => {
    const errEl = $('act-error');
    errEl.classList.add('hidden');
    if (!$('act-eula-check').checked) {
      errEl.textContent = 'Az aktiváláshoz fogadd el a Beta licencszerződést!';
      errEl.classList.remove('hidden');
      return;
    }
    setEulaAccepted();
    const rawKey = $('act-key-input').value.trim();
    const res = await activateAndSave(rawKey);
    if (!res.isValid) {
      // Even if locally expired, check server once in case Owner already extended this key!
      if (res.isExpiredOnly && res.keyHash) {
        await initTelemetryEndpoint();
        const srv = await checkServerExtension(res.keyHash);
        if (srv?.ok && !srv.revoked && (srv.overrideLifetime || srv.overrideExpiresUtc || srv.overrideDeferredSecs > 0)) {
          saveServerOverride(res.keyHash, {
            tier: srv.overrideTier,
            expiresUtc: srv.overrideExpiresUtc,
            isLifetime: srv.overrideLifetime,
            deferredSecs: srv.overrideDeferredSecs,
            overrideNonce: srv.overrideNonce
          });
          const retry = await activateAndSave(rawKey);
          if (retry.isValid) {
            toast('✓ Aktiválva (meghosszabbított kulcs)!', 'ok');
            enterMainApp(retry);
            return;
          }
        }
      }
      errEl.textContent = res.errorMessage || 'Érvénytelen kulcs!';
      errEl.classList.remove('hidden');
      return;
    }
    toast(`✓ Sikeres aktiválás! Üdv, ${res.ownerName}!`, 'ok');
    enterMainApp(res);
  };

  $('btn-toggle-act-prices').onclick = () => {
    const p = $('act-pricing-preview');
    p.classList.toggle('hidden');
    $('btn-toggle-act-prices').textContent = p.classList.contains('hidden') ? 'Megnyitás' : 'Bezárás';
  };

  // Bottom Navigation
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  // Show Screen Capture mode tab only inside native Android APK
  if (IS_SCREEN_SUPPORTED) {
    $('mode-screen-btn').classList.remove('hidden');
    $('mode-tabs').classList.add('three-cols');
  }
  $('sel-screen-zone').value = state.settings.screenZone || '12-96';
  $('sel-screen-zone').onchange = (e) => {
    state.settings.screenZone = e.target.value;
    saveSettings();
    toast('✓ Képernyő felirat-zóna mentve!', 'ok');
  };

  // Mode buttons
  $('mode-screen-btn').onclick = () => setMode('screen');
  $('mode-camera-btn').onclick = () => setMode('camera');
  $('mode-mic-btn').onclick = () => setMode('mic');

  // Camera toolbar
  $('btn-cam-preview').onclick = async () => {
    try {
      if (camOcr.isPreviewOn) {
        camOcr.stopCamera();
        $('btn-cam-preview').textContent = '📷 Kamera be';
      } else {
        await camOcr.startCamera();
        $('btn-cam-preview').textContent = '📷 Kamera ki';
      }
    } catch (err) {
      toast(err?.message || 'Kamera hiba!', 'err');
    }
  };
  $('btn-roi-bottom').onclick = () => {
    camOcr.resetRoiBottom();
    toast('🎯 Zöld keret a TV aljára igazítva!', 'ok');
  };
  $('btn-roi-debug').onclick = () => {
    camOcr.setShowDebug(!camOcr.showDebug);
  };
  $('btn-cam-flip').onclick = () => camOcr.flipCamera().catch((e) => toast(e.message, 'err'));

  // Main Start/Stop
  $('btn-start-stop').onclick = () => {
    if (state.isRunning) stopDubbing();
    else startDubbing();
  };

  $('btn-clear-log').onclick = () => {
    $('log-list').innerHTML = '<div style="color:var(--text-dim); font-size:12.5px;">Napló törölve.</div>';
  };

  // Settings listeners
  $('sel-voice').onchange = (e) => { state.settings.voiceURI = e.target.value; saveSettings(); syncEngineSettings(); };
  $('sel-source-lang').onchange = (e) => { state.settings.sourceLang = e.target.value; saveSettings(); syncEngineSettings(); };
  $('sel-game').onchange = (e) => { state.settings.activeGame = e.target.value; saveSettings(); };
  $('rng-rate').oninput = (e) => {
    state.settings.rate = parseFloat(e.target.value);
    $('lbl-rate').textContent = `${state.settings.rate.toFixed(2)}×`;
    saveSettings(); syncEngineSettings();
  };
  $('rng-vol').oninput = (e) => {
    state.settings.volume = parseFloat(e.target.value);
    $('lbl-vol').textContent = `${Math.round(state.settings.volume * 100)}%`;
    saveSettings(); syncEngineSettings();
  };
  $('chk-interrupt').onchange = (e) => { state.settings.interruptOnNewLine = e.target.checked; saveSettings(); syncEngineSettings(); };
  $('chk-gender-voice').onchange = (e) => { state.settings.genderPitchShift = e.target.checked; saveSettings(); syncEngineSettings(); };
  $('chk-headphones').onchange = (e) => {
    state.settings.headphoneMode = e.target.checked;
    saveSettings();
    if (IS_NATIVE_APK && window.AndroidBridge?.setHeadphoneMode) {
      try { window.AndroidBridge.setHeadphoneMode(e.target.checked); } catch {}
    }
    toast(e.target.checked ? '🎧 Füles mód aktív (0 kihagyás)!' : '🔊 Hangszóró mód (visszhang-szűrő aktív)', 'ok');
  };
  $('rng-thresh').oninput = (e) => {
    state.settings.threshold = parseInt(e.target.value, 10);
    $('lbl-thresh').textContent = String(state.settings.threshold);
    saveSettings(); syncEngineSettings();
  };
  $('rng-interval').oninput = (e) => {
    state.settings.intervalMs = parseInt(e.target.value, 10);
    $('lbl-interval').textContent = `${state.settings.intervalMs} ms`;
    saveSettings(); syncEngineSettings();
  };
  $('inp-gemini-key').onchange = (e) => { state.settings.geminiApiKey = e.target.value.trim(); saveSettings(); syncEngineSettings(); };
  $('chk-gemini-vision').onchange = (e) => { state.settings.useGeminiVision = e.target.checked; saveSettings(); syncEngineSettings(); };

  $('btn-test-voice').onclick = () => {
    tts.unlockAudio(true);
    syncEngineSettings();
    tts.speak('Szia Jason! Üdv Vice Cityben, ez már valódi emberi magyar hang!', 'female');
    toast(hasNativeEdgeTts() ? '👩 Noémi (Edge AI Neural) teszt...' : '🔊 Női teszthang lejátszása...', 'ok');
  };
  $('btn-test-voice-male').onclick = () => {
    tts.unlockAudio(true);
    syncEngineSettings();
    tts.speak('Megyünk Lucia, csak vigyázz magad mögé!', 'male');
    toast(hasNativeEdgeTts() ? '👨 Tamás (Edge AI Neural) teszt...' : '🔊 Férfi teszthang lejátszása...', 'ok');
  };

  // License tab actions
  $('btn-sync-license').onclick = async () => {
    toast('🔄 Online ellenőrzés...');
    await initTelemetryEndpoint();
    if (state.license?.keyHash) {
      const r = await checkServerExtension(state.license.keyHash);
      if (r?.ok) {
        const unlocked = await handleServerReply(r, true);
        if (!unlocked) toast('✓ Licenc naprakész!', 'ok');
      } else {
        toast('Nem érhető el a szerver most.', 'err');
      }
    }
  };
  $('btn-change-key').onclick = () => {
    if (confirm('Biztosan új aktiváló kulcsot szeretnél megadni?')) {
      clearSavedLicense();
      showActivationScreen();
    }
  };

  // Lockout modal actions
  $('btn-lockout-activate').onclick = async () => {
    const rawKey = $('lockout-key-input').value.trim();
    const res = await activateAndSave(rawKey);
    if (!res.isValid) {
      toast(res.errorMessage || 'Érvénytelen kulcs!', 'err');
      return;
    }
    hideLockoutModal();
    toast(`✓ Új kulcs aktiválva! (${res.ownerName})`, 'ok');
    enterMainApp(res);
  };
  $('btn-lockout-check').onclick = async () => {
    if (!state.license?.keyHash) return;
    toast('🔄 Hosszabbítás ellenőrzése...');
    const r = await checkServerExtension(state.license.keyHash);
    if (r?.ok) {
      const ok = await handleServerReply(r, true);
      if (!ok) toast('Még nincs új hosszabbítás rögzítve.', 'err');
    } else {
      toast('Hálózati hiba.', 'err');
    }
  };

  // Save active playtime immediately if phone closes or switches apps!
  window.addEventListener('pagehide', () => {
    if (state.license?.isActiveTimerMode && state.license.deferredStorageKey) {
      saveActiveRemainingSeconds(state.license.deferredStorageKey, state.license.activeRemainingSeconds);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.isRunning) {
      // Save progress cleanly if user locks phone
      if (state.license?.isActiveTimerMode && state.license.deferredStorageKey) {
        saveActiveRemainingSeconds(state.license.deferredStorageKey, state.license.activeRemainingSeconds);
      }
    }
  });

  // Load Telemetry Config + Live Pricing in background
  initTelemetryEndpoint();
  fetchLivePricing().then((cfg) => {
    state.pricing = cfg;
    renderPricing($('pricing-cards'), $('dur-chips'), $('pricing-promo-box'));
    renderActivationPricingPreview();
    if (state.promoTickInterval) clearInterval(state.promoTickInterval);
    state.promoTickInterval = setInterval(() => {
      if (state.pricing && isPromoActive(state.pricing)) {
        $('promo-countdown').textContent = `⏳ Hátralévő idő: ${formatPromoCountdown(state.pricing.PromoEndsUtc)}`;
      }
    }, 1000);
  });

  // Check saved license on startup
  const saved = await checkSavedLicense();
  if (saved.isValid) {
    enterMainApp(saved);
  } else if (saved.isExpiredOnly && saved.keyHash) {
    state.license = saved;
    $('activation-screen').classList.add('hidden');
    $('main-app').classList.remove('hidden');
    updateLicenseUI();
    await initTelemetryEndpoint();
    const srv = await checkServerExtension(saved.keyHash);
    if (srv?.ok && (await handleServerReply(srv, true))) {
      enterMainApp(state.license);
    } else {
      showLockoutModal('⏳ Lejárt a licenced!', saved.errorMessage);
    }
  } else {
    showActivationScreen();
  }
}

initApp();
