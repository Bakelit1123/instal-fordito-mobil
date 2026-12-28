// =========================================================================
// Instal Fordito Comentáral – Mobil • Élő Online Követés & Árlista Szinkron
// Közvetlenül kapcsolódik Bak3lit meglévő Google Táblázat + GitHub rendszeréhez!
// =========================================================================

import { getDeviceId } from './license.js';

export const APP_VERSION = (typeof window !== 'undefined' && window.AndroidBridge?.getAppVersion)
  ? window.AndroidBridge.getAppVersion()
  : 'Mobil v2.3.0';
const CLIENT_TAG = 'IFC-LIVE-V1';

const TELEMETRY_CFG_URL =
  'https://raw.githubusercontent.com/Bakelit1123/instal-fordito-updates/main/telemetry_config.json';
const PRICING_CFG_URL =
  'https://raw.githubusercontent.com/Bakelit1123/instal-fordito-updates/main/pricing.json';

const LS_TELEM_CACHE = 'ifc_mob_telem_cfg_v1';
const LS_PRICE_CACHE = 'ifc_mob_price_cfg_v1';

let _endpointUrl = '';

function loadCachedEndpoint() {
  try {
    const raw = localStorage.getItem(LS_TELEM_CACHE);
    if (raw) {
      const cfg = JSON.parse(raw);
      if (cfg && cfg.Enabled && cfg.EndpointUrl) return String(cfg.EndpointUrl).trim();
    }
  } catch {}
  return '';
}

export async function initTelemetryEndpoint() {
  _endpointUrl = loadCachedEndpoint();
  try {
    const resp = await fetch(`${TELEMETRY_CFG_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (resp.ok) {
      const cfg = await resp.json();
      try { localStorage.setItem(LS_TELEM_CACHE, JSON.stringify(cfg)); } catch {}
      if (cfg && cfg.Enabled && cfg.EndpointUrl) {
        _endpointUrl = String(cfg.EndpointUrl).trim();
      } else {
        _endpointUrl = '';
      }
    }
  } catch {}
  return _endpointUrl;
}

export function getTelemetryEndpoint() {
  return _endpointUrl || loadCachedEndpoint();
}

async function postAppsScript(payload) {
  let ep = getTelemetryEndpoint();
  if (!ep) ep = await initTelemetryEndpoint();
  if (!ep) return { ok: false, error: 'Nincs online szerver.' };

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 11000);
  try {
    // Content-Type: text/plain avoids CORS OPTIONS preflight on Google Apps Script!
    const resp = await fetch(ep, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    const data = await resp.json();
    return data || { ok: false, error: 'Üres válasz' };
  } catch (err) {
    return { ok: false, error: err?.message || 'Hálózati hiba' };
  } finally {
    clearTimeout(t);
  }
}

export async function sendClientPing(license, status, activeGame) {
  if (!license || !license.keyHash) return { ok: false };
  const payload = {
    action: 'ping',
    clientTag: CLIENT_TAG,
    keyHash: license.keyHash.toUpperCase(),
    ownerName: license.ownerName || '',
    tier: license.tier || '',
    hwid: getDeviceId(),
    status: status || 'IDLE',
    f8StartedUtc: '',
    expiresUtc: license.isActiveTimerMode ? '' : (license.expiresUtc || ''),
    isLifetime: Boolean(license.isLifetime),
    deferredSecs: license.deferredDurationSeconds || 0,
    overrideNonce: license.overrideNonce || '',
    remainingSecs: license.isActiveTimerMode ? Math.max(0, Math.floor(license.activeRemainingSeconds)) : -1,
    appVersion: APP_VERSION,
    activeGame: activeGame || 'PS5/Xbox • GTA 6'
  };
  return postAppsScript(payload);
}

export async function checkServerExtension(keyHash) {
  if (!keyHash) return { ok: false };
  return postAppsScript({
    action: 'check',
    clientTag: CLIENT_TAG,
    keyHash: keyHash.trim().toUpperCase()
  });
}

// ===== LIVE PRICING SYNC (SAME JSON AS PC APP!) =====

const FALLBACK_PRICING = {
  SchemaVersion: 2,
  PromoTitle: '🔥 Bevezető Beta Akció!',
  PromoEnabled: true,
  PromoEndsUtc: null,
  Tiers: [
    { Id: 'basic_1d', TierKey: 'BASIC', Name: '🥉 Alap', DurationLabel: '1 nap', DurationDays: 1, Subtitle: 'Élő kamera OCR fordítás + magyar hang', RegularPriceFt: 250, SalePriceFt: null, IsRecommended: false, Enabled: true },
    { Id: 'basic_7d', TierKey: 'BASIC', Name: '🥉 Alap', DurationLabel: '7 nap', DurationDays: 7, Subtitle: 'Élő kamera OCR fordítás + magyar hang', RegularPriceFt: 690, SalePriceFt: null, IsRecommended: false, Enabled: true },
    { Id: 'basic_30d', TierKey: 'BASIC', Name: '🥉 Alap', DurationLabel: '30 nap', DurationDays: 30, Subtitle: 'Élő kamera OCR fordítás + magyar hang', RegularPriceFt: 990, SalePriceFt: null, IsRecommended: false, Enabled: true },
    { Id: 'pro_1d', TierKey: 'PRO', Name: '💎 PRO', DurationLabel: '1 nap', DurationDays: 1, Subtitle: 'Kamera + Élő TV-hang (Mikrofon) + Karakter hangváltás', RegularPriceFt: 490, SalePriceFt: null, IsRecommended: false, Enabled: true },
    { Id: 'pro_7d', TierKey: 'PRO', Name: '💎 PRO', DurationLabel: '7 nap', DurationDays: 7, Subtitle: 'Kamera + Élő TV-hang (Mikrofon) + Karakter hangváltás', RegularPriceFt: 1490, SalePriceFt: 990, IsRecommended: false, Enabled: true },
    { Id: 'pro_30d', TierKey: 'PRO', Name: '💎 PRO', DurationLabel: '30 nap', DurationDays: 30, Subtitle: 'Kamera + Élő TV-hang (Mikrofon) + Karakter hangváltás', RegularPriceFt: 2990, SalePriceFt: 1990, IsRecommended: true, Enabled: true },
    { Id: 'vip_7d', TierKey: 'VIP', Name: '👑 VIP', DurationLabel: '7 nap', DurationDays: 7, Subtitle: 'Minden PRO funkció + Gemini AI Filmszinkron & Vision TV-olvasó', RegularPriceFt: 2490, SalePriceFt: 1790, IsRecommended: false, Enabled: true },
    { Id: 'vip_30d', TierKey: 'VIP', Name: '👑 VIP', DurationLabel: '30 nap', DurationDays: 30, Subtitle: 'Minden PRO funkció + Gemini AI Filmszinkron & Vision TV-olvasó', RegularPriceFt: 4990, SalePriceFt: 3490, IsRecommended: false, Enabled: true }
  ]
};

export async function fetchLivePricing() {
  try {
    const resp = await fetch(`${PRICING_CFG_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (resp.ok) {
      const cfg = await resp.json();
      if (cfg && Array.isArray(cfg.Tiers) && cfg.Tiers.length > 0) {
        try { localStorage.setItem(LS_PRICE_CACHE, JSON.stringify(cfg)); } catch {}
        return cfg;
      }
    }
  } catch {}

  try {
    const cached = localStorage.getItem(LS_PRICE_CACHE);
    if (cached) {
      const cfg = JSON.parse(cached);
      if (cfg && Array.isArray(cfg.Tiers) && cfg.Tiers.length > 0) return cfg;
    }
  } catch {}

  return FALLBACK_PRICING;
}

export function isPromoActive(cfg) {
  if (!cfg || !cfg.PromoEnabled) return false;
  if (cfg.PromoEndsUtc && Date.now() >= Date.parse(cfg.PromoEndsUtc)) return false;
  return (cfg.Tiers || []).some((t) => t.Enabled && t.SalePriceFt > 0 && t.SalePriceFt < t.RegularPriceFt);
}

export function formatFt(val) {
  return `${Number(val || 0).toLocaleString('hu-HU')} Ft`;
}

export function formatPromoCountdown(endsUtc) {
  if (!endsUtc) return 'Visszavonásig érvényes';
  const diff = Math.floor((Date.parse(endsUtc) - Date.now()) / 1000);
  if (!Number.isFinite(diff) || diff <= 0) return 'Lejárt';
  const d = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return d >= 1
    ? `${d} nap ${pad(h)}:${pad(m)}:${pad(s)}`
    : `${pad(h)}:${pad(m)}:${pad(s)}`;
}
