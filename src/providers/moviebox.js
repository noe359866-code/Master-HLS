import { TtlCache } from '../utils/cache.js';
import { buildBrowserHeaders, fetchJson, fetchWithTimeout } from '../utils/http.js';
import { classifyMediaUrl, detectQuality } from '../utils/stream.js';

// MovieBox (moviebox.ph / aoneroom) is a mobile-app streaming backend that exposes
// plain JSON APIs (no browser WAF). Unlike YouPlex — whose scraper backend 403s any
// datacenter client — MovieBox resolves from server hosts: the "MovieBox en vivo"
// GitHub Actions probe pulled 2160p (4K) MP4 streams for Dune Part Two from a runner.
// It delivers original-audio MP4 files per resolution plus multi-language subtitles,
// so it is surfaced as a 4K-capable / original-audio (SUB) source.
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
  if (cached !== undefined) return cached;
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
  tokenCache.set(h5Api, token);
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
  const domain = res.ok && typeof res.data?.data === 'string' ? normalizeBase(res.data.data, FALLBACK_DOMAIN) : FALLBACK_DOMAIN;
  domainCache.set(h5Api, domain);
  return domain;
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
 * Map MovieBox download/play data to stream candidates. Downloads (original quality,
 * up to 4K) take precedence over play streams at the same resolution. Everything is
 * tagged SUB (original audio + subtitles); the addon sorts 4K to the top.
 */
export function mapMovieboxStreams(data, { domain = FALLBACK_DOMAIN } = {}) {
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
      language: 'SUB',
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

export async function resolveMovieboxStreams(media, config = {}) {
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
    const searchRes = await fetchJson(`${h5Api}/wefeed-h5api-bff/subject/search`, {
      method: 'POST',
      body: JSON.stringify({ keyword, page: 1, perPage: 24, subjectType: isSeries ? 2 : 1 }),
      headers: { ...baseHeaders(token), 'Content-Type': 'application/json' },
      timeoutMs,
      retries: 0,
    });
    if (!searchRes.ok) continue;
    match = pickMovieboxSubject(unwrap(searchRes.data).items, media);
    if (match) break;
  }
  if (!match) return [];

  // 2. detailPath (required by the play/download endpoints).
  const detailRes = await fetchJson(`${detailApi}/wefeed-h5-bff/web/post/list/subject?id=${match.subjectId}`, {
    headers: baseHeaders(token),
    timeoutMs,
    retries: 0,
  });
  const detailPath = detailRes.ok ? unwrap(detailRes.data).items?.[0]?.subject?.detailPath || '' : '';

  // 3. download (original/4K) + play (adaptive) on the discovered domain.
  const params =
    `subjectId=${match.subjectId}` +
    (isSeries ? `&se=${media.season}&ep=${media.episode}` : '') +
    (detailPath ? `&detailPath=${encodeURIComponent(detailPath)}` : '');
  const playHeaders = {
    ...baseHeaders(token),
    Referer: `${domain}/spa/videoPlayPage/movies/${detailPath}?id=${match.subjectId}&type=/movie/detail`,
    Origin: domain,
    cookie: CLIENT_COOKIE,
  };
  const [downloadRes, playRes] = await Promise.all([
    fetchJson(`${domain}/wefeed-h5api-bff/subject/download?${params}`, { headers: playHeaders, timeoutMs, retries: 0 }),
    fetchJson(`${domain}/wefeed-h5api-bff/subject/play?${params}`, { headers: playHeaders, timeoutMs, retries: 0 }),
  ]);

  const downloadData = downloadRes.ok ? unwrap(downloadRes.data) : {};
  const playData = playRes.ok ? unwrap(playRes.data) : {};
  const combined = {
    downloads: downloadData.downloads || [],
    streams: playData.streams || [],
    captions: downloadData.captions || playData.captions || [],
  };
  return mapMovieboxStreams(combined, { domain });
}
