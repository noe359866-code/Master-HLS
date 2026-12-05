import { TtlCache } from '../utils/cache.js';
import { buildBrowserHeaders, fetchJson, fetchWithTimeout } from '../utils/http.js';
import { classifyMediaUrl, detectQuality } from '../utils/stream.js';

// MovieBox (moviebox.ph / aoneroom) is a mobile-app streaming backend that exposes
// plain JSON APIs (no browser WAF). Unlike YouPlex — whose scraper backend 403s any
// datacenter client — MovieBox resolves from server hosts: the "MovieBox en vivo"
// GitHub Actions probe pulled 2160p (4K) MP4 streams for Dune Part Two from a runner.
// It delivers original-audio MP4 files per resolution plus multi-language subtitles,
// so it is surfaced as a 4K-capable / original-audio (SUB) source. It ALSO carries
// per-language audio dubs (detail.subject.dubs, type 0), each its own subject: the
// provider surfaces the Español Latino ("esla" -> LAT) and Castellano ("es" -> CAST)
// dubs alongside the original, so the addon's language priority ranks Spanish first.
// Spanish dubs top out around 720p; the 4K variants live on the original audio.
//
// Contract (mirrors CineStream invokeMoviebox / steveyout/MovieBox-API worker):
//   1. GET  app/get-latest-app-pkgs      -> `x-user` response header -> Bearer token
//   2. GET  media-player/get-domain      -> play/download host (e.g. https://mzfi.me)
//   3. POST subject/search               -> subjectId (needs subjectType + Authorization)
//   4. GET  web/post/list/subject?id=    -> detailPath
//   5. GET  {domain}/subject/download    -> downloads[] (original quality, up to 4K)
//      GET  {domain}/subject/play        -> streams[] (adaptive / lower resolutions)
//
// The play/download endpoints live on the discovered domain, NOT on h5-api (which
// returns 403 for them); Referer/Origin must match that domain.

const H5_API_URL = 'https://h5-api.aoneroom.com';
const DETAIL_API_URL = 'https://h5.aoneroom.com';
const FALLBACK_DOMAIN = 'https://netfilm.world';
const CLIENT_INFO = '{"timezone":"America/Managua"}';
const CLIENT_COOKIE = 'uuid=7f1c2a94-5b3e-4d6f-9a21-0c8e5f4b7d12';

// Token + play domain are stable for a while; cache them so a steady-state resolve
// is just search -> detail -> download/play (3 round-trips) instead of 5.
const tokenCache = new TtlCache({ maxEntries: 8, defaultTtlMs: 60 * 60 * 1000 });
const domainCache = new TtlCache({ maxEntries: 8, defaultTtlMs: 60 * 60 * 1000 });

export function clearMovieboxCache() {
  tokenCache.clear();
  domainCache.clear();
}

function normalizeBase(url, fallback) {
  const value = String(url || fallback || '').replace(/\/+$/, '');
  return value || fallback;
}

function unwrap(obj) {
  if (!obj || typeof obj !== 'object') return {};
  if (obj.data && obj.data.data) return obj.data.data;
  if (obj.data) return obj.data;
  return obj;
}

function baseHeaders(token) {
  return buildBrowserHeaders({
    Accept: 'application/json',
    'Accept-Language': 'en-US,en;q=0.5',
    'X-Client-Info': CLIENT_INFO,
    Referer: H5_API_URL,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  });
}

/* ------------------------------------------------------------------ *\
 * Token + play-domain discovery (cached)
 * ------------------------------------------------------------------ */

async function fetchToken(h5Api, timeoutMs) {
  const cached = tokenCache.get(h5Api);
  if (cached) return cached;
  let token = '';
  try {
    const res = await fetchWithTimeout(`${h5Api}/wefeed-h5api-bff/app/get-latest-app-pkgs?app_name=moviebox`, {
      headers: buildBrowserHeaders({ Accept: 'application/json' }),
      timeoutMs,
      retries: 0,
    });
    const xUser = res.headers.get('x-user') || res.headers.get('X-User') || '';
    await res.body?.cancel().catch(() => {});
    token = (JSON.parse(xUser) || {}).token || '';
  } catch {
    token = '';
  }
  if (token) tokenCache.set(h5Api, token);
  return token;
}

async function discoverDomain(h5Api, timeoutMs) {
  const cached = domainCache.get(h5Api);
  if (cached) return cached;
  const res = await fetchJson(`${h5Api}/wefeed-h5api-bff/media-player/get-domain`, {
    headers: buildBrowserHeaders({ Accept: 'application/json', 'X-Client-Type': 'h5' }),
    timeoutMs,
    retries: 0,
  });
  const okDomain = res.ok && typeof res.data?.data === 'string' && res.data.data.trim()
    ? normalizeBase(res.data.data, FALLBACK_DOMAIN)
    : '';
  if (okDomain) {
    domainCache.set(h5Api, okDomain);
    return okDomain;
  }
  return FALLBACK_DOMAIN;
}

/* ------------------------------------------------------------------ *\
 * Search matching (MovieBox is title-keyed, not TMDB-keyed)
 * ------------------------------------------------------------------ */

function cleanTitle(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\sS\d+.*$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Pick the search item that best matches the requested title/year. Prefers an exact
 * (original, non-dubbed) title match; returns { subjectId, title, lang } or null.
 */
export function pickMovieboxSubject(items, media) {
  if (!Array.isArray(items) || items.length === 0) return null;
  // Match against BOTH the original (usually English) and localized titles: MovieBox
  // lists English titles, while the addon's media.title is localized (es-MX).
  const wants = [...new Set([cleanTitle(media?.originalTitle), cleanTitle(media?.title)].filter(Boolean))];
  if (wants.length === 0) return null;
  let best = null;
  let bestScore = -1;
  for (const item of items) {
    const subjectId = String(item?.subjectId || item?.id || '').trim();
    if (!subjectId) continue;
    const rawTitle = String(item?.title || item?.name || '');
    const t = cleanTitle(rawTitle);
    let titleScore = 0;
    for (const want of wants) {
      if (t === want) titleScore = Math.max(titleScore, 6);
      else if (t.includes(want) || want.includes(t)) titleScore = Math.max(titleScore, 3);
    }
    if (!titleScore) continue;
    let score = titleScore;
    // Prefer the original version (no "[Hindi]"-style dub suffix).
    if (!/\[[^\]]+\]/.test(rawTitle)) score += 2;
    if (media?.year && String(item?.releaseDate || '').startsWith(String(media.year))) score += 2;
    if (score > bestScore) {
      bestScore = score;
      best = { subjectId, title: rawTitle, lang: item?.lanName || item?.language || 'Original' };
    }
  }
  return best;
}

/* ------------------------------------------------------------------ *\
 * Stream mapping (downloads + play streams -> 4K-capable SUB candidates)
 * ------------------------------------------------------------------ */

function resolutionOf(entry) {
  const raw = entry?.resolution ?? entry?.resolutions ?? '';
  const n = parseInt(String(raw).replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Classify a MovieBox audio dub (detail.subject.dubs, type 0) as Spanish:
 *   - "esla" (Español LatinoAmericano) / es-419 / es-MX -> LAT (Latino)
 *   - "es" / "Spanish" / Castellano                      -> CAST (Castellano)
 * Returns 'LAT', 'CAST', or null for non-Spanish dubs.
 */
export function spanishDubKind(dub) {
  const code = String(dub?.lanCode || '').toLowerCase();
  const name = String(dub?.lanName || '').toLowerCase();
  if (/latino|latam|esla|es-419|es-mx|hispanoam[eé]rica/.test(name) || /^es-419|^es-mx|^es-us|^esla/.test(code)) return 'LAT';
  if (/spanish|espa[ñn]ol|castellano|castilian/.test(name) || /^es($|-)/.test(code)) return 'CAST';
  return null;
}

/**
 * Map MovieBox download/play data to stream candidates. Downloads (original quality,
 * up to 4K) take precedence over play streams at the same resolution. The audio
 * language is tagged per variant: SUB for the original, LAT/CAST for Spanish dubs.
 */
export function mapMovieboxStreams(data, { domain = FALLBACK_DOMAIN, language = 'SUB' } = {}) {
  const downloads = Array.isArray(data?.downloads) ? data.downloads : [];
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const captions = (Array.isArray(data?.captions) ? data.captions : [])
    .filter((c) => c?.url)
    .map((c) => ({ url: c.url, lang: c.lan || c.lanName || 'eng' }));

  const referer = `${normalizeBase(domain, FALLBACK_DOMAIN)}/`;
  const out = [];
  const seenRes = new Set();
  const seenUrl = new Set();
  for (const entry of [...downloads, ...streams]) {
    const url = String(entry?.url || '').trim();
    if (!url || entry?.vipLocked || seenUrl.has(url)) continue;
    const res = resolutionOf(entry);
    if (res && seenRes.has(res)) continue;
    const format = classifyMediaUrl(url, entry?.format || 'mp4');
    if (!format) continue;
    seenUrl.add(url);
    if (res) seenRes.add(res);
    out.push({
      url,
      format,
      host: 'MovieBox',
      provider: 'MovieBox',
      language,
      quality: detectQuality(url, res ? `${res}p` : '', res),
      detectedHeight: res || undefined,
      videoSize: Number(entry?.size) > 0 ? Number(entry.size) : undefined,
      headers: { Referer: referer, Origin: normalizeBase(domain, FALLBACK_DOMAIN) },
      subtitles: captions,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *\
 * Resolver
 * ------------------------------------------------------------------ */

export async function resolveMovieboxStreams(media, config = {}, { observe } = {}) {
  const title = media?.title || media?.originalTitle;
  if (!title) return [];
  const isSeries = media.type === 'series';
  if (isSeries && (!Number.isInteger(media.season) || !Number.isInteger(media.episode))) return [];

  const h5Api = normalizeBase(config.movieboxH5ApiUrl, H5_API_URL);
  const detailApi = normalizeBase(config.movieboxDetailApiUrl, DETAIL_API_URL);
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);

  const token = await fetchToken(h5Api, timeoutMs);
  const domain = await discoverDomain(h5Api, timeoutMs);

  // 1. Search by title (MovieBox has no TMDB lookup). MovieBox lists English titles,
  // so try the original title first, then the localized one, until a match is found.
  const keywords = [...new Set([media.originalTitle, title].filter(Boolean))];
  let match = null;
  for (const keyword of keywords) {
    const searchUrl = `${h5Api}/wefeed-h5api-bff/subject/search`;
    const searchRes = await fetchJson(searchUrl, {
      method: 'POST',
      body: JSON.stringify({ keyword, page: 1, perPage: 24, subjectType: isSeries ? 2 : 1 }),
      headers: { ...baseHeaders(token), 'Content-Type': 'application/json' },
      timeoutMs,
      retries: 0,
    });
    const items = searchRes.ok ? unwrap(searchRes.data).items : null;
    match = items ? pickMovieboxSubject(items, media) : null;
    observe?.({
      stage: 'search',
      format: 'json',
      requestedUrl: searchUrl,
      response: searchRes,
      entries: Array.isArray(items) ? items.length : null,
      matched: Boolean(match),
    });
    if (match) break;
  }
  if (!match) return [];

  // 2. detailPath (required by the play/download endpoints).
  const listUrl = `${detailApi}/wefeed-h5-bff/web/post/list/subject?id=${match.subjectId}`;
  const listRes = await fetchJson(listUrl, {
    headers: baseHeaders(token),
    timeoutMs,
    retries: 0,
  });
  const detailPath = listRes.ok ? unwrap(listRes.data).items?.[0]?.subject?.detailPath || '' : '';
  observe?.({ stage: 'detail', format: 'json', requestedUrl: listUrl, response: listRes, matched: Boolean(detailPath) });
  if (!detailPath) return [];

  // 3. Read the dub matrix. MovieBox carries per-language audio dubs (type 0), each
  // its own subjectId/detailPath. Surface the original (SUB, up to 4K) plus any
  // Español Latino (esla -> LAT) / Castellano (es -> CAST) dubs.
  const variants = [{ subjectId: match.subjectId, detailPath, language: 'SUB' }];
  if (config.movieboxSpanish !== false) {
    const detailRes = await fetchJson(`${h5Api}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`, {
      headers: baseHeaders(token),
      timeoutMs,
      retries: 0,
    });
    const subject = detailRes.ok ? unwrap(detailRes.data).subject || {} : {};
    const seenLang = new Set();
    for (const dub of Array.isArray(subject.dubs) ? subject.dubs : []) {
      if (dub?.type !== 0 || !dub?.detailPath || dub?.original) continue;
      const kind = spanishDubKind(dub);
      if (!kind || seenLang.has(kind)) continue;
      seenLang.add(kind);
      variants.push({ subjectId: String(dub.subjectId || match.subjectId), detailPath: dub.detailPath, language: kind });
    }
  }

  // 4. Resolve every variant in parallel. The BFF validates the referer's detailPath
  // against the requested variant, so each dub MUST use its OWN detailPath referer.
  const resolved = await Promise.all(
    variants.map((v) => fetchVariantData(domain, v, media, token, timeoutMs)),
  );

  // Aggregate captions across variants (the original usually carries the richest set;
  // dub variants often carry none) and attach the union to every stream.
  const captions = [];
  const seenCaption = new Set();
  for (const data of resolved) {
    for (const c of Array.isArray(data.captions) ? data.captions : []) {
      if (!c?.url) continue;
      const key = String(c.lan || c.lanName || '').toLowerCase();
      if (key && seenCaption.has(key)) continue;
      if (key) seenCaption.add(key);
      captions.push(c);
    }
  }

  const out = [];
  resolved.forEach((data, idx) => {
    out.push(...mapMovieboxStreams({ ...data, captions }, { domain, language: variants[idx].language }));
  });
  return out;
}

/** Fetch download + play data for one variant (original or a Spanish dub). */
async function fetchVariantData(domain, variant, media, token, timeoutMs) {
  const params =
    `subjectId=${variant.subjectId}` +
    (media.type === 'series' ? `&se=${media.season}&ep=${media.episode}` : '') +
    `&detailPath=${encodeURIComponent(variant.detailPath)}`;
  const headers = {
    ...baseHeaders(token),
    Referer: `${domain}/spa/videoPlayPage/movies/${variant.detailPath}?id=${variant.subjectId}&type=/movie/detail`,
    Origin: domain,
    cookie: CLIENT_COOKIE,
  };
  const [downloadRes, playRes] = await Promise.all([
    fetchJson(`${domain}/wefeed-h5api-bff/subject/download?${params}`, { headers, timeoutMs, retries: 0 }),
    fetchJson(`${domain}/wefeed-h5api-bff/subject/play?${params}`, { headers, timeoutMs, retries: 0 }),
  ]);
  const downloadData = downloadRes.ok ? unwrap(downloadRes.data) : {};
  const playData = playRes.ok ? unwrap(playRes.data) : {};
  return {
    downloads: downloadData.downloads || [],
    streams: playData.streams || [],
    captions: downloadData.captions || playData.captions || [],
  };
}
