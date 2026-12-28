// =========================================================================
// Instal Fordito Comentáral – Mobil • Villámgyors Fordító & Gemini AI Motor
// - 0 ms Direkt Magyar felismerés
// - Ingyenes korlátlan többmotoros fordítás (clients5 -> gtx -> MyMemory)
// - Opcionális Google Gemini AI Filmszinkron & Gemini Vision TV-olvasó
// - Magyaros kiejtésjavítás (Jason -> Dzséjszon, Vice City -> Vájsz Sziti)
// =========================================================================

const FEMALE_NAMES = new Set([
  'lucia', 'amanda', 'tracey', 'sadie', 'abigail', 'mary', 'karen', 'tilly',
  'molly', 'susan', 'judy', 'panam', 'evelyn', 'alt', 'ellie', 'abby', 'dina',
  'chloe', 'lara', 'aloy', 'yennefer', 'triss', 'ciri', 'jill', 'claire', 'ada',
  'freya', 'mj', 'maria', 'sofia', 'elena', 'anna', 'emma', 'sarah', 'kate', 'lisa', 'woman', 'girl', 'lady'
]);

const MALE_NAMES = new Set([
  'jason', 'michael', 'franklin', 'trevor', 'lamar', 'lester', 'arthur', 'dutch',
  'john', 'micah', 'hosea', 'javier', 'bill', 'charles', 'lenny', 'v', 'johnny',
  'jackie', 'takemura', 'joel', 'tommy', 'geralt', 'kratos', 'atreus', 'peter',
  'miles', 'leon', 'chris', 'ethan', 'raul', 'brian', 'cal', 'boobie', 'dre',
  'man', 'guy', 'cop', 'officer', 'guard', 'boss'
]);

const COMMON_ENGLISH = new Set([
  'the', 'you', 'your', 'that', 'this', 'with', 'have', 'from', 'they', 'what',
  'about', 'would', 'there', 'their', 'think', 'going', 'right', 'here', 'just',
  'come', 'know', 'want', 'need', 'dont', 'cant', 'wont', 'aint', 'fuck', 'shit',
  'damn', 'yeah', 'okay', 'wait', 'stop', 'look', 'listen', 'tell', 'back', 'down',
  'where', 'when', 'why', 'how', 'who', 'all', 'not', 'but', 'and', 'for', 'are', 'was'
]);

const COMMON_HUNGARIAN = new Set([
  'hogy', 'nem', 'igen', 'vagy', 'volt', 'lesz', 'csak', 'megy', 'gyere', 'várj',
  'nézd', 'hallod', 'tudom', 'akarok', 'kell', 'miért', 'mikor', 'merre', 'itt',
  'ott', 'most', 'azt', 'ezt', 'egy', 'már', 'még', 'köszi', 'bocs', 'szia', 'hé'
]);

const _cache = new Map();

export function parseSpeaker(rawText) {
  const text = String(rawText || '').trim();
  const m = text.match(/^([A-Za-zÀ-ÖØ-öø-ÿ0-9 _.'-]{2,22})\s*:\s*(.+)$/);
  if (m) {
    const candidate = m[1].trim();
    const body = m[2].trim();
    if (body.length >= 2 && candidate.split(/\s+/).length <= 3) {
      return { speaker: candidate, cleanText: body };
    }
  }
  return { speaker: null, cleanText: text };
}

export function guessGender(speaker, rawText = '') {
  const s = String(speaker || '').toLowerCase().trim();
  if (s) {
    const first = s.split(/\s+/)[0];
    if (FEMALE_NAMES.has(first)) return 'female';
    if (MALE_NAMES.has(first)) return 'male';
  }
  // Subtle cue if Lucia/Jason addressed or mentioned in subtitle prefix
  const low = String(rawText || '').toLowerCase();
  if (low.startsWith('lucia')) return 'female';
  if (low.startsWith('jason')) return 'male';
  return 'unknown';
}

export function isAlreadyHungarian(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  const hasHuAccent = /[áéíóöőúüűÁÉÍÓÖŐÚÜŰ]/.test(clean);
  const words = clean.toLowerCase().replace(/[^a-zà-öø-ÿőű\s']/g, ' ').split(/\s+/).filter(Boolean);
  let enHits = 0;
  let huHits = 0;
  for (const w of words) {
    const bare = w.replace(/'/g, '');
    if (COMMON_ENGLISH.has(bare)) enHits++;
    if (COMMON_HUNGARIAN.has(bare)) huHits++;
  }
  if (hasHuAccent && enHits === 0) return true;
  if (huHits >= 2 && enHits === 0) return true;
  return false;
}

export function normalizeHungarianSpeech(text) {
  let s = String(text || '').trim();
  if (!s) return '';

  // Remove brackets / stage tags / stray symbols
  s = s.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();

  // Fix ALL CAPS subtitles so TTS doesn't spell out letters
  const letters = s.replace(/[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű]/g, '');
  if (letters.length >= 4 && letters === letters.toUpperCase()) {
    s = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  }

  // Phonetic Hungarian pronunciation fixes for GTA 6 / English game names
  const replacements = [
    [/\bGTA\s*VI\b/gi, 'Gétéá hat'],
    [/\bGTA\s*6\b/gi, 'Gétéá hat'],
    [/\bGTA\b/gi, 'Gétéá'],
    [/\bVice City\b/gi, 'Vájsz Sziti'],
    [/\bJason\b/gi, 'Dzséjszon'],
    [/\bLeonida\b/gi, 'Leonída'],
    [/\bRockstar\b/gi, 'Roksztár'],
    [/\bPS5\b/gi, 'Pé-es öt'],
    [/\bXbox\b/gi, 'Ikszbox'],
    [/\bOK\b/g, 'oké'],
    [/\bOkay\b/gi, 'oké'],
    [/\bOMG\b/gi, 'úristen'],
    [/\bWTF\b/gi, 'mi a fene']
  ];
  for (const [re, rep] of replacements) {
    s = s.replace(re, rep);
  }

  return s.replace(/\s+/g, ' ').trim();
}

export async function translateDialogue(rawText, opts = {}) {
  const {
    sourceLang = 'en',
    geminiApiKey = '',
    allowGemini = false
  } = opts;

  const parsed = parseSpeaker(rawText);
  const cleanSource = parsed.cleanText;
  if (!cleanSource || cleanSource.length < 2) {
    return { speaker: parsed.speaker, gender: 'unknown', sourceText: '', huText: '', ms: 0, engine: 'skip' };
  }

  const t0 = performance.now();

  // 0 ms Direct Hungarian auto-detection
  if (sourceLang === 'hu' || isAlreadyHungarian(cleanSource)) {
    return {
      speaker: parsed.speaker,
      gender: guessGender(parsed.speaker, rawText),
      sourceText: cleanSource,
      huText: cleanSource,
      ms: Math.round(performance.now() - t0),
      engine: 'direkt-hu'
    };
  }

  const cacheKey = `${sourceLang}|${allowGemini && geminiApiKey ? 'g' : 'f'}|${cleanSource.toLowerCase()}`;
  if (_cache.has(cacheKey)) {
    const hit = _cache.get(cacheKey);
    return { ...hit, ms: 0, engine: hit.engine + ' (cache)' };
  }

  let huText = '';
  let gender = guessGender(parsed.speaker, rawText);
  let engine = 'free';

  // 1) Optional Gemini AI Film-Dubbing (VIP / Trial with user's free Gemini key)
  if (allowGemini && geminiApiKey && geminiApiKey.trim().startsWith('AIza')) {
    try {
      const gRes = await translateWithGemini(parsed.speaker, cleanSource, geminiApiKey.trim());
      if (gRes && gRes.hu) {
        huText = gRes.hu;
        if (gRes.gender && gRes.gender !== 'unknown') gender = gRes.gender;
        engine = 'Gemini AI';
      }
    } catch (e) {
      console.warn('Gemini fallback to free:', e);
    }
  }

  // 2) Free unlimited cascade (verified CORS *)
  if (!huText) {
    const freeRes = await translateFreeCascade(cleanSource, sourceLang);
    huText = freeRes.text || cleanSource;
    engine = freeRes.engine;
  }

  const out = {
    speaker: parsed.speaker,
    gender,
    sourceText: cleanSource,
    huText,
    ms: Math.round(performance.now() - t0),
    engine
  };

  if (_cache.size > 500) _cache.clear();
  _cache.set(cacheKey, out);
  return out;
}

async function translateFreeCascade(text, sourceLang) {
  const sl = sourceLang && sourceLang !== 'auto' ? sourceLang : 'en';
  const q = encodeURIComponent(text);

  // Provider A: Google Chrome-Ex endpoint (verified 200 OK + ACAO: *)
  try {
    const r = await fetchWithTimeout(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${sl}&tl=hu&q=${q}`,
      4500
    );
    if (r.ok) {
      const data = await r.json();
      let joined = '';
      if (Array.isArray(data)) {
        if (typeof data[0] === 'string') joined = data[0];
        else if (Array.isArray(data[0]) && typeof data[0][0] === 'string') joined = data[0][0];
      }
      if (joined && joined.trim()) return { text: joined.trim(), engine: 'Google Gyors' };
    }
  } catch {}

  // Provider B: Google GTX endpoint
  try {
    const r = await fetchWithTimeout(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=hu&dt=t&q=${q}`,
      4500
    );
    if (r.ok) {
      const data = await r.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const joined = data[0].map((p) => (Array.isArray(p) ? p[0] : '')).join('').trim();
        if (joined) return { text: joined, engine: 'Google GTX' };
      }
    }
  } catch {}

  // Provider C: MyMemory fallback (verified 200 OK + ACAO: *)
  try {
    const r = await fetchWithTimeout(
      `https://api.mymemory.translated.net/get?q=${q}&langpair=${sl}|hu`,
      5000
    );
    if (r.ok) {
      const data = await r.json();
      const t = data?.responseData?.translatedText;
      if (t && !t.includes('MYMEMORY WARNING')) {
        return { text: t.trim(), engine: 'MyMemory' };
      }
    }
  } catch {}

  return { text, engine: 'offline' };
}

async function translateWithGemini(speaker, cleanSource, apiKey) {
  const prompt =
    'Te egy profi magyar játékszinkron-rendező vagy. Fordítsd le a következő játékbeli feliratot rendkívül természetes, élő, beszélt magyar nyelvre. ' +
    'Ha OCR betűhiba van benne (pl. "tor"="for", "lite"="life"), javítsd gondolatban. ' +
    'Válaszolj KIZÁRÓLAG érvényes JSON-nal: {"hu":"magyar szöveg","gender":"male|female|unknown"}\n\n' +
    (speaker ? `Karakter: ${speaker}\nSzöveg: ${cleanSource}` : `Szöveg: ${cleanSource}`);

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  for (const model of models) {
    const resp = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      7000,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.25,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget: 0 }
          }
        })
      }
    );
    if (resp.ok) {
      const data = await resp.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) {
        const parsed = JSON.parse(txt);
        if (parsed && parsed.hu) return parsed;
      }
    }
    if (resp.status !== 429 && resp.status !== 404 && resp.status !== 503) break;
  }
  return null;
}

/**
 * Single-step VIP Gemini Vision: reads TV subtitle crop image AND translates to natural Hungarian dubbing!
 */
export async function readAndTranslateImageWithGemini(base64Jpeg, apiKey) {
  if (!apiKey || !apiKey.trim().startsWith('AIza')) return null;
  const t0 = performance.now();
  const prompt =
    'Olvasd le a játékbeli feliratot erről a TV-képernyőről készült kivágásról, és fordítsd le természetes, élő magyar játékszinkronra. ' +
    'Ha nincs olvasható párbeszéd-felirat (csak háttér, HUD, gomb vagy zaj), adj vissza üres szöveget! ' +
    'Válaszolj KIZÁRÓLAG JSON-nal: {"src":"eredeti szöveg","hu":"magyar szinkron","gender":"male|female|unknown"}';

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  for (const model of models) {
    const resp = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey.trim())}`,
      8000,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: prompt },
              { inline_data: { mime_type: 'image/jpeg', data: base64Jpeg } }
            ]
          }],
          generationConfig: {
            temperature: 0.15,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget: 0 }
          }
        })
      }
    );
    if (resp.ok) {
      const data = await resp.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) {
        const parsed = JSON.parse(txt);
        const src = String(parsed?.src || '').trim();
        const hu = String(parsed?.hu || '').trim();
        if (hu.length >= 2) {
          return {
            speaker: null,
            gender: parsed?.gender || guessGender(null, src),
            sourceText: src || hu,
            huText: hu,
            ms: Math.round(performance.now() - t0),
            engine: 'Gemini Vision'
          };
        }
        return { sourceText: '', huText: '', ms: Math.round(performance.now() - t0), engine: 'Gemini Vision' };
      }
    }
    if (resp.status !== 429 && resp.status !== 404 && resp.status !== 503) break;
  }
  return null;
}

async function fetchWithTimeout(url, timeoutMs, init = {}) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}
