// =========================================================================
// Instal Fordito Comentáral – Mobil • Licenc & ECDSA P-256 Ellenőrzés
// 100%-ban kompatibilis a PC-s Bak3lit Tulajdonosi Kulcsgenerátorral!
// CSAK a publikus kulcsot tartalmazza (kulcsot hamisítani lehetetlen).
// =========================================================================

const PUBLIC_KEY_SPKI_B64 =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAELA4i4rsrQEPinZdFhi7KjC7edIUbzvJ78c5jB/Z3wloltRWBdh73XBE32GuRgSEJ7otZpQuwXIElV9ZYkiW03A==';

const LS_DEVICE_ID = 'ifc_mob_device_id_v1';
const LS_LICENSE_KEY = 'ifc_mob_license_key_v1';
const LS_REM_PREFIX = 'ifc_mob_rem_';
const LS_OVR_PREFIX = 'ifc_mob_ovr_';
const LS_EULA_OK = 'ifc_mob_eula_ok_v1';

let _cachedPubKey = null;

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64UrlToBytes(input) {
  let s = input.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4 !== 0) s += '=';
  return b64ToBytes(s);
}

function bytesToHexUpper(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex.toUpperCase();
}

function readCookie(name) {
  try {
    const parts = (document.cookie || '').split(';');
    for (const p of parts) {
      const [k, ...rest] = p.trim().split('=');
      if (k === name) return decodeURIComponent(rest.join('='));
    }
  } catch {}
  return '';
}

function writeCookie(name, val) {
  try {
    document.cookie = `${name}=${encodeURIComponent(val)}; max-age=315360000; path=/; SameSite=Lax`;
  } catch {}
}

export function getDeviceId() {
  // Inside native Android APK, use permanent hardware-derived ANDROID_ID hash
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.getDeviceId === 'function') {
      const nativeId = String(window.AndroidBridge.getDeviceId() || '').trim().toUpperCase();
      if (/^[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(nativeId)) {
        return nativeId;
      }
    }
  } catch {}

  let id = '';
  try { id = localStorage.getItem(LS_DEVICE_ID) || ''; } catch {}
  if (!/^[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(id)) {
    const ck = readCookie(LS_DEVICE_ID);
    if (/^[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(ck)) {
      id = ck;
    } else {
      const rnd = new Uint8Array(6);
      crypto.getRandomValues(rnd);
      const h = bytesToHexUpper(rnd);
      id = `${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
    }
    try { localStorage.setItem(LS_DEVICE_ID, id); } catch {}
    writeCookie(LS_DEVICE_ID, id);
  }
  return id;
}

export function isEulaAccepted() {
  try { return localStorage.getItem(LS_EULA_OK) === '1'; } catch { return false; }
}

export function setEulaAccepted() {
  try { localStorage.setItem(LS_EULA_OK, '1'); } catch {}
}

export function getSavedLicenseKey() {
  try { return (localStorage.getItem(LS_LICENSE_KEY) || '').trim(); } catch { return ''; }
}

export function saveLicenseKey(key) {
  try { localStorage.setItem(LS_LICENSE_KEY, String(key || '').trim()); } catch {}
}

export function clearSavedLicense() {
  try { localStorage.removeItem(LS_LICENSE_KEY); } catch {}
}

export async function computeKeyHash(rawKey) {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) return '';
  const data = new TextEncoder().encode(trimmed);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHexUpper(new Uint8Array(digest)).slice(0, 16);
}

export function formatRemainingSeconds(totalSeconds) {
  const s = Math.floor(Number(totalSeconds) || 0);
  if (s <= 0) return 'LEJÁRT';
  const days = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days >= 1) return `${days} nap ${hrs} óra ${mins} perc`;
  if (hrs >= 1) return `${hrs} óra ${mins} perc ${secs} mp`;
  return `${mins} perc ${secs} mp`;
}

export function formatRemainingTime(expiresUtcIso, isLifetime) {
  if (isLifetime || !expiresUtcIso) return 'Örök licenc (∞)';
  const diffMs = Date.parse(expiresUtcIso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'LEJÁRT';
  return formatRemainingSeconds(Math.floor(diffMs / 1000));
}

export function formatDeferredLabel(totalSeconds) {
  if (!totalSeconds || totalSeconds <= 0) return '15 perc';
  if (totalSeconds >= 86400) return `${Math.round(totalSeconds / 86400)} nap`;
  if (totalSeconds >= 3600) return `${Math.round(totalSeconds / 3600)} óra`;
  return `${Math.max(1, Math.round(totalSeconds / 60))} perc`;
}

export function formatLocalDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function getActiveRemainingSeconds(storageKey, defaultTotalSeconds) {
  if (!storageKey) return Math.max(60, defaultTotalSeconds || 900);
  let val = null;
  try {
    const raw = localStorage.getItem(LS_REM_PREFIX + storageKey);
    if (raw !== null && raw !== '') {
      const parsed = parseInt(raw, 10);
      if (Number.isFinite(parsed)) val = Math.max(0, parsed);
    }
  } catch {}

  const ckRaw = readCookie(LS_REM_PREFIX + storageKey);
  if (ckRaw !== '') {
    const parsedCk = parseInt(ckRaw, 10);
    if (Number.isFinite(parsedCk)) {
      val = val === null ? Math.max(0, parsedCk) : Math.min(val, Math.max(0, parsedCk));
    }
  }

  if (val === null) return Math.max(60, defaultTotalSeconds || 900);
  return val;
}

export function saveActiveRemainingSeconds(storageKey, remainingSeconds) {
  if (!storageKey) return;
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  try { localStorage.setItem(LS_REM_PREFIX + storageKey, String(clamped)); } catch {}
  writeCookie(LS_REM_PREFIX + storageKey, String(clamped));
}

export function saveServerOverride(keyHash, ov) {
  if (!keyHash || !ov) return;
  if (!ov.isLifetime && !ov.expiresUtc && !(ov.deferredSecs > 0)) return;
  const cleanHash = keyHash.trim().toUpperCase();
  const rec = {
    hwid: getDeviceId(),
    keyHash: cleanHash,
    tier: String(ov.tier || '').trim().toUpperCase(),
    expiresUtc: ov.expiresUtc || '',
    isLifetime: Boolean(ov.isLifetime),
    deferredSecs: Math.max(0, Number(ov.deferredSecs) || 0),
    overrideNonce: String(ov.overrideNonce || '').trim()
  };
  try { localStorage.setItem(LS_OVR_PREFIX + cleanHash, JSON.stringify(rec)); } catch {}
}

export function loadServerOverride(keyHash) {
  if (!keyHash) return null;
  const cleanHash = keyHash.trim().toUpperCase();
  try {
    const raw = localStorage.getItem(LS_OVR_PREFIX + cleanHash);
    if (!raw) return null;
    const rec = JSON.parse(raw);
    if (!rec || rec.keyHash !== cleanHash || rec.hwid !== getDeviceId()) return null;
    if (!rec.isLifetime && !rec.expiresUtc && !(rec.deferredSecs > 0)) return null;
    return rec;
  } catch {
    return null;
  }
}

export function syncActiveRemainingFromServer(license, serverRemainingSecs) {
  if (!license || !license.isActiveTimerMode || serverRemainingSecs < 0 || !license.deferredStorageKey) {
    return license;
  }
  const effective = Math.min(license.activeRemainingSeconds, serverRemainingSecs);
  if (effective < license.activeRemainingSeconds) {
    saveActiveRemainingSeconds(license.deferredStorageKey, effective);
  }
  return {
    ...license,
    activeRemainingSeconds: effective,
    expiryDisplay: effective > 0
      ? `⏸ ${formatRemainingSeconds(effective)} (csak futás közben fogy!)`
      : 'LEJÁRT'
  };
}

async function getPublicKey() {
  if (_cachedPubKey) return _cachedPubKey;
  const spki = b64ToBytes(PUBLIC_KEY_SPKI_B64);
  _cachedPubKey = await crypto.subtle.importKey(
    'spki',
    spki,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );
  return _cachedPubKey;
}

function makeLicenseResult(fields) {
  const tier = String(fields.tier || 'VIP').toUpperCase();
  const isTrial = tier === 'TRIAL';
  const isVip = isTrial || tier === 'VIP';
  const isPro = isVip || tier === 'PRO';
  const activeRemainingSeconds = fields.activeRemainingSeconds ?? -1;
  const isLifetime = Boolean(fields.isLifetime);
  const isActiveTimerMode = activeRemainingSeconds >= 0 && !isLifetime;
  const overrideNonce = fields.overrideNonce || '';
  const keyHash = fields.keyHash || '';
  const deferredStorageKey = overrideNonce ? `${keyHash}_${overrideNonce}` : keyHash;

  return {
    isValid: Boolean(fields.isValid),
    ownerName: fields.ownerName || '',
    expiryDisplay: fields.expiryDisplay || '',
    errorMessage: fields.errorMessage || '',
    expiresUtc: fields.expiresUtc || null,
    isLifetime,
    boundHwid: fields.boundHwid || 'ANY',
    tier,
    deferredDurationSeconds: fields.deferredDurationSeconds || 0,
    keyHash,
    isExpiredOnly: Boolean(fields.isExpiredOnly),
    overrideNonce,
    activeRemainingSeconds,
    isTrial,
    isVip,
    isPro,
    isActiveTimerMode,
    deferredStorageKey
  };
}

export async function verifyKey(rawKey) {
  if (!rawKey || !String(rawKey).trim()) {
    return makeLicenseResult({ isValid: false, errorMessage: 'Adj meg egy aktiváló kulcsot!' });
  }

  const trimmed = String(rawKey).trim();
  if (!trimmed.toUpperCase().startsWith('GTA6-')) {
    return makeLicenseResult({
      isValid: false,
      errorMessage: 'Érvénytelen kulcsformátum (GTA6-... kezdetű kulcs szükséges).'
    });
  }

  const parts = trimmed.slice(5).split('.');
  if (parts.length !== 2) {
    return makeLicenseResult({ isValid: false, errorMessage: 'Sérült vagy hiányos aktiváló kulcs.' });
  }

  try {
    const payloadBytes = b64UrlToBytes(parts[0]);
    const sigBytes = b64UrlToBytes(parts[1]);
    const pubKey = await getPublicKey();

    const sigOk = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pubKey,
      sigBytes,
      payloadBytes
    );
    if (!sigOk) {
      return makeLicenseResult({ isValid: false, errorMessage: 'Hibás vagy hamisított aktiváló kulcs!' });
    }

    const payload = JSON.parse(new TextDecoder().decode(payloadBytes));
    if (!payload) {
      return makeLicenseResult({ isValid: false, errorMessage: 'Érvénytelen licencadat.' });
    }

    const boundHwid = (payload.h || 'ANY').trim().toUpperCase();
    const myId = getDeviceId();
    if (boundHwid !== 'ANY' && boundHwid !== myId) {
      return makeLicenseResult({
        isValid: false,
        errorMessage: `Ez a kulcs másik eszközhöz van kötve! (A te Telefon-ID-d: ${myId})`
      });
    }

    const keyHash = await computeKeyHash(trimmed);
    const ownerName = (payload.u || 'Felhasználó').trim();
    let tier = (payload.t || 'VIP').trim().toUpperCase();

    // Check remote Owner extension/upgrade override first
    const srvOv = loadServerOverride(keyHash);
    if (srvOv) {
      if (srvOv.tier) tier = srvOv.tier;
      const ovNonce = srvOv.overrideNonce || '';
      if (srvOv.isLifetime) {
        return makeLicenseResult({
          isValid: true,
          ownerName,
          expiryDisplay: 'Örök licenc (∞)',
          isLifetime: true,
          boundHwid,
          tier,
          keyHash,
          overrideNonce: ovNonce
        });
      }
      if (srvOv.deferredSecs > 0 && !srvOv.expiresUtc) {
        const storageKey = ovNonce ? `${keyHash}_${ovNonce}` : keyHash;
        const activeRem = getActiveRemainingSeconds(storageKey, srvOv.deferredSecs);
        if (activeRem <= 0) {
          return makeLicenseResult({
            isValid: false,
            ownerName,
            errorMessage: `A meghosszabbított időd (${formatDeferredLabel(srvOv.deferredSecs)}) lejárt! Kérj új hosszabbítást vagy csomagot!`,
            isLifetime: false,
            boundHwid,
            tier,
            deferredDurationSeconds: srvOv.deferredSecs,
            keyHash,
            isExpiredOnly: true,
            overrideNonce: ovNonce,
            activeRemainingSeconds: 0
          });
        }
        return makeLicenseResult({
          isValid: true,
          ownerName,
          expiryDisplay: `⏸ ${formatRemainingSeconds(activeRem)} (csak futás közben fogy!)`,
          isLifetime: false,
          boundHwid,
          tier,
          deferredDurationSeconds: srvOv.deferredSecs,
          keyHash,
          overrideNonce: ovNonce,
          activeRemainingSeconds: activeRem
        });
      }
      if (srvOv.expiresUtc) {
        const expMs = Date.parse(srvOv.expiresUtc);
        if (Number.isFinite(expMs) && Date.now() > expMs) {
          return makeLicenseResult({
            isValid: false,
            ownerName,
            errorMessage: `A meghosszabbított licenced lejárt (${formatLocalDateTime(srvOv.expiresUtc)}). Kérj hosszabbítást vagy új kulcsot!`,
            expiresUtc: srvOv.expiresUtc,
            isLifetime: false,
            boundHwid,
            tier,
            keyHash,
            isExpiredOnly: true,
            overrideNonce: ovNonce
          });
        }
        return makeLicenseResult({
          isValid: true,
          ownerName,
          expiryDisplay: `Lejár: ${formatLocalDateTime(srvOv.expiresUtc)}`,
          expiresUtc: srvOv.expiresUtc,
          isLifetime: false,
          boundHwid,
          tier,
          keyHash,
          overrideNonce: ovNonce
        });
      }
    }

    const expRaw = String(payload.e || 'LIFETIME').trim();
    if (expRaw.toUpperCase().startsWith('TRIAL:')) {
      let deferredSecs = parseInt(expRaw.slice(6), 10);
      if (!Number.isFinite(deferredSecs) || deferredSecs <= 0) deferredSecs = 900;
      const activeRem = getActiveRemainingSeconds(keyHash, deferredSecs);
      if (activeRem <= 0) {
        return makeLicenseResult({
          isValid: false,
          ownerName,
          errorMessage: `A ${Math.max(1, Math.round(deferredSecs / 60))} perces próbaidőszakod lejárt! Aktiválj új licenckulcsot (Alap / PRO / VIP)!`,
          isLifetime: false,
          boundHwid,
          tier,
          deferredDurationSeconds: deferredSecs,
          keyHash,
          isExpiredOnly: true,
          activeRemainingSeconds: 0
        });
      }
      return makeLicenseResult({
        isValid: true,
        ownerName,
        expiryDisplay: `⏸ ${formatRemainingSeconds(activeRem)} (csak futás közben fogy!)`,
        isLifetime: false,
        boundHwid,
        tier,
        deferredDurationSeconds: deferredSecs,
        keyHash,
        activeRemainingSeconds: activeRem
      });
    }

    if (expRaw.toUpperCase() !== 'LIFETIME') {
      const iso = expRaw.includes('T') ? expRaw : `${expRaw}T23:59:59Z`;
      const expMs = Date.parse(iso);
      if (Number.isFinite(expMs)) {
        if (Date.now() > expMs) {
          return makeLicenseResult({
            isValid: false,
            ownerName,
            errorMessage: `Ez a licenckulcs lejárt (${formatLocalDateTime(iso)}). Kérj új kulcsot!`,
            expiresUtc: iso,
            isLifetime: false,
            boundHwid,
            tier,
            keyHash,
            isExpiredOnly: true
          });
        }
        return makeLicenseResult({
          isValid: true,
          ownerName,
          expiryDisplay: `Lejár: ${formatLocalDateTime(iso)}`,
          expiresUtc: iso,
          isLifetime: false,
          boundHwid,
          tier,
          keyHash
        });
      }
    }

    return makeLicenseResult({
      isValid: true,
      ownerName,
      expiryDisplay: 'Örök licenc (∞)',
      isLifetime: true,
      boundHwid,
      tier,
      keyHash
    });
  } catch (err) {
    console.error('License verify error:', err);
    return makeLicenseResult({ isValid: false, errorMessage: 'Érvénytelen aktiváló kulcs.' });
  }
}

export async function checkSavedLicense() {
  const key = getSavedLicenseKey();
  if (!key) {
    return makeLicenseResult({ isValid: false, errorMessage: 'Nincs aktiválva az alkalmazás.' });
  }
  return verifyKey(key);
}

export async function activateAndSave(rawKey) {
  const res = await verifyKey(rawKey);
  if (res.isValid) {
    saveLicenseKey(rawKey);
  }
  return res;
}
