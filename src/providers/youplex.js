import { createHash, createHmac } from 'node:crypto';
import { buildBrowserHeaders, fetchText } from '../utils/http.js';
import { classifyMediaUrl, detectQuality, sanitizeSubtitle } from '../utils/stream.js';

const BASE_URL = 'https://www.youplex.site';
const API_URL = 'https://api.youplex.site';

// YouPlex (github.com/steveyout/youplex) is a Next.js catalog whose player resolves
// streams from the "movies-scrapper" backend at api.youplex.site. The browser calls
// that backend directly (client-side), signing the request with a shared secret that
// ships in the public client bundle (lib/scrapers/scraper-security.js) and decrypting
// the response with the same secret. We replicate that exact browser path here so the
// addon gets the same direct HLS/MP4/MKV sources the site plays.
//
// Per the provider's focus, YouPlex is integrated as a 4K / original-audio source:
// only 4K-labelled sources (and adaptive HLS masters that can carry a 2160p variant)
// are surfaced, tagged as SUB (original audio + subtitles).
const DEFAULT_SCRAPER_SECRET = 'yp_sw_v6_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c';

/* ------------------------------------------------------------------ *\
 * Request signing + response decryption (mirrors scraper-security.js)
 * ------------------------------------------------------------------ */

function hmacHex(secret, message) {
  return createHmac('sha256', secret).update(message).digest('hex');
}

/** HMAC query signature: sig = HMAC_SHA256(secret, `${type}:${id}:${ts}`)[:32]. */
export function signYouplexRequest(type, id, secret = DEFAULT_SCRAPER_SECRET, nowMs = Date.now()) {
  const ts = String(Math.floor(nowMs / 1000));
  const sig = hmacHex(secret, `${type}:${id}:${ts}`).slice(0, 32);
  return { ts, sig };
}

function deriveKeystream(secret, ivHex, length) {
  const out = Buffer.alloc(length);
  let offset = 0;
  let counter = 0;
  while (offset < length) {
    const block = createHash('sha256').update(`${secret}:${ivHex}:${counter}`).digest();
    const n = Math.min(block.length, length - offset);
    block.copy(out, offset, 0, n);
    offset += n;
    counter += 1;
  }
  return out;
}

/**
 * Decrypt an `{ encrypted, enc: { iv, data, tag } }` scrape payload. The cipher is a
 * SHA256-counter keystream XOR with an HMAC integrity tag, keyed by the shared secret.
 * Returns the merged plain payload, the input unchanged when not encrypted, or null
 * when the integrity check / JSON parse fails.
 */
export function decryptYouplexPayload(payload, secret = DEFAULT_SCRAPER_SECRET) {
  if (!payload || typeof payload !== 'object' || !payload.encrypted || !payload.enc) return payload;
  const { iv, data, tag } = payload.enc;
  if (!iv || !data || !tag) return null;
  if (hmacHex(secret, `${iv}.${data}`).slice(0, 32) !== tag) return null;

  let cipher;
  try {
    cipher = Buffer.from(data, 'base64');
  } catch {
    return null;
  }
  const keystream = deriveKeystream(secret, iv, cipher.length);
  const plain = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i += 1) plain[i] = cipher[i] ^ keystream[i];

  let sensitive;
  try {
    sensitive = JSON.parse(plain.toString('utf8'));
  } catch {
    return null;
  }
  const restored = { ...payload, ...sensitive };
  delete restored.encrypted;
  delete restored.enc;
  return restored;
}

/* ------------------------------------------------------------------ *\
 * Scrape URL (TMDB-keyed, like the site's /watch pages)
 * ------------------------------------------------------------------ */

export function youplexScrapeUrl(media, { apiUrl = API_URL, secret = DEFAULT_SCRAPER_SECRET, nowMs = Date.now() } = {}) {
  const id = String(media?.tmdbId ?? '').trim();
  if (!/^[1-9]\d{0,9}$/.test(id) || !['movie', 'series'].includes(media?.type)) return null;
  const type = media.type === 'series' ? 'tv' : 'movie';
  if (type === 'tv' && (
    !Number.isSafeInteger(media.season) || media.season < 0 ||
    !Number.isSafeInteger(media.episode) || media.episode < 1
  )) return null;

  const base = String(apiUrl || API_URL).replace(/\/+$/, '');
  const { ts, sig } = signYouplexRequest(type, id, secret, nowMs);
  const params = new URLSearchParams({ type, id, _ts: ts, _sig: sig, _enc: '1' });
  if (type === 'tv') {
    const s = String(media.season);
    const e = String(media.episode);
    params.set('season', s);
    params.set('episode', e);
    params.set('s', s);
    params.set('e', e);
  }
  // Passing title/year/imdb_id lets the backend skip its own TMDB lookup.
  const title = media.title || media.originalTitle;
  if (title) params.set('title', String(title));
  if (media.year) params.set('year', String(media.year));
  if (media.imdbId) params.set('imdb_id', String(media.imdbId));
  return `${base}/scrape?${params.toString()}`;
}

/* ------------------------------------------------------------------ *\
 * 4K filtering + source mapping
 * ------------------------------------------------------------------ */

function isAutoQuality(source) {
  const q = `${source?.quality || ''} ${source?.qualityKey || ''}`.toLowerCase();
  return /auto|master|default/.test(q);
}

/**
 * YouPlex is surfaced as a 4K-only source: keep explicitly 4K-labelled sources, plus
 * adaptive HLS masters (quality "auto") that may carry a 2160p variant. Drop anything
 * explicitly below 4K so the provider never adds 1080p/720p clutter.
 */
export function is4KYouplexSource(source, format) {
  const label = `${source?.quality || ''} ${source?.name || ''} ${source?.url || ''}`.toLowerCase();
  if (/2160|4k|uhd/.test(label)) return true;
  return format === 'hls' && isAutoQuality(source);
}

function pickHeader(headers, ...names) {
  for (const name of names) {
    const value = headers?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** Map a (decrypted) scrape payload to 4K/SUB stream candidates. */
export function mapYouplexSources(payload) {
  const sources = Array.isArray(payload?.sources) ? payload.sources : [];
  const subtitles = (Array.isArray(payload?.subtitles) ? payload.subtitles : [])
    .map((c) => sanitizeSubtitle({ url: c?.url || c?.file, lang: c?.lang || c?.srclang || c?.language }, 'eng'))
    .filter(Boolean);

  const out = [];
  const seen = new Set();
  for (const source of sources) {
    const url = String(source?.url || source?.rawUrl || source?.proxyUrl || '').trim();
    if (!url || seen.has(url)) continue;
    const format = classifyMediaUrl(url, source?.type);
    if (!format || !is4KYouplexSource(source, format)) continue;
    seen.add(url);

    const rawHeaders = source?.headers || {};
    const headers = {};
    const referer = pickHeader(rawHeaders, 'Referer', 'referer');
    const origin = pickHeader(rawHeaders, 'Origin', 'origin');
    const userAgent = pickHeader(rawHeaders, 'User-Agent', 'user-agent');
    if (referer) headers.Referer = referer;
    if (origin) headers.Origin = origin;
    if (userAgent) headers['User-Agent'] = userAgent;

    out.push({
      url,
      format,
      host: 'Youplex',
      provider: 'Youplex',
      language: 'SUB',
      quality: detectQuality(url, source?.quality || ''),
      headers,
      subtitles,
    });
  }
  return out;
}

export async function resolveYouplexStreams(media, config = {}) {
  const baseUrl = String(config.youplexBaseUrl || BASE_URL).replace(/\/+$/, '');
  const apiUrl = String(config.youplexApiUrl || API_URL).replace(/\/+$/, '');
  const secret = String(config.youplexScraperSecret || DEFAULT_SCRAPER_SECRET);
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);

  const scrapeUrl = youplexScrapeUrl(media, { apiUrl, secret });
  if (!scrapeUrl) return [];

  const res = await fetchText(scrapeUrl, {
    headers: buildBrowserHeaders({ Accept: 'application/json', Referer: `${baseUrl}/`, Origin: baseUrl }),
    timeoutMs,
    retries: 0,
  });
  if (!res.ok || !res.text) return [];

  let payload;
  try {
    payload = JSON.parse(res.text);
  } catch {
    return [];
  }
  payload = decryptYouplexPayload(payload, secret);
  if (!payload || !Array.isArray(payload.sources) || payload.sources.length === 0) return [];

  return mapYouplexSources(payload);
}
