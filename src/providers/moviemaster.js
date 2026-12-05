import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { getRequestContext, remainingBudgetMs } from '../utils/context.js';
import { decodeBase64Payloads, unpackAllDeanEdwards, unescapeSource } from '../utils/crypto.js';
import {
  DEFAULT_USER_AGENT,
  buildApiHeaders,
  buildBrowserHeaders,
  fetchJson,
  fetchText,
  getOrigin,
  resolveUrl,
} from '../utils/http.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl, normalizeLanguage } from '../utils/stream.js';

const MOVIE_MASTER_BASE_URL = 'https://demo.moviemaster.lat';
const API_BASE_URL = 'https://api.moviemaster.lat';

const CTA_LABEL_RE =
  /^(?:reproducir|ver(?:\s+ahora|\s+online|\s+pel[ií]cula|\s+serie|\s+cap[ií]tulo)?|play(?:\s+now)?|watch(?:\s+now)?|tr[aá]iler|trailer|continuar|seguir\s+viendo|mi\s+lista)$/i;

const TITLE_PATH_RE = /\/(?:movie|movies|pelicula|peliculas|ver-pelicula|series|serie|ver-serie)\/[^/?#]+/i;
const SERIES_PATH_RE = /\/(?:series|serie|ver-serie)\//i;
const EPISODE_PATH_RE = /\/(?:season|temporada)\/\d+(?:-[a-z0-9-]*)?\/(?:episode|capitulo|episodio)\/\d+(?:-[a-z0-9-]*)?(?:[/?#]|$)/i;

function isBlockedHostUrl(url) {
  if (!url || isBlacklistedUrl(url)) return true;
  return /mega\.nz|1fichier|rapidgator|turbobit|nitroflare|upstore|mediafire|katfile/i.test(url);
}

function langString(raw) {
  if (!raw) return '';
  const code = normalizeLanguage(raw).code;
  return code === 'UNK' ? '' : code;
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(' ')
    .filter((w) => w.length >= 2);
}

function charBigramDice(a, b) {
  const ca = a.replace(/\s+/g, '');
  const cb = b.replace(/\s+/g, '');
  if (!ca || !cb) return 0;
  if (ca === cb) return 1;
  if (ca.length < 5 || cb.length < 5) return 0;

  const counts = new Map();
  for (let i = 0; i < ca.length - 1; i++) {
    const bg = ca.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i < cb.length - 1; i++) {
    const bg = cb.slice(i, i + 2);
    const left = counts.get(bg) || 0;
    if (left > 0) {
      inter++;
      counts.set(bg, left - 1);
    }
  }
  return (2 * inter) / (ca.length - 1 + (cb.length - 1));
}

/**
 * Fuzzy title similarity (0-100) between two titles.
 * Handles exact/punctuation matches, length-scaled containment, token Jaccard
 * overlap and high-confidence ES/EN cognates ("Interstellar" <-> "Interestelar",
 * "Gladiator" <-> "Gladiador", "Spider-Man" <-> "Spiderman") without letting
 * short titles match unrelated longer ones.
 */
export function titleSimilarity(rawA, rawB) {
  const a = normalizeText(rawA);
  const b = normalizeText(rawB);
  if (!a || !b) return 0;
  if (a === b) return 100;

  const compactA = a.replace(/\s+/g, '');
  const compactB = b.replace(/\s+/g, '');
  if (compactA && compactA === compactB) return 96;

  // Containment, scaled by length ratio so "Up" does not match "Up Close".
  let contain = 0;
  if (a.includes(b) || b.includes(a)) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    contain = Math.round(90 * ratio);
  }

  // Token Jaccard overlap (order-independent, robust to articles/punctuation).
  const as = new Set(tokenize(a));
  const bs = new Set(tokenize(b));
  let jaccard = 0;
  if (as.size && bs.size) {
    let inter = 0;
    for (const w of as) if (bs.has(w)) inter++;
    const union = as.size + bs.size - inter;
    if (union > 0) jaccard = Math.round(85 * (inter / union));
  }

  // Character-bigram Dice for close cognates / transliterations (threshold >= 0.72).
  const dice = charBigramDice(a, b);
  const cognate = dice >= 0.72 ? Math.round(90 * dice) : 0;

  return Math.max(contain, jaccard, cognate);
}

function abortableDelay(ms) {
  const ctx = getRequestContext();
  const signal = ctx?.signal;
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      resolve(false);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;|&#60;/gi, '<')
    .replace(/&gt;|&#62;/gi, '>')
    .replace(/&amp;|&#38;/gi, '&');
}

function appendQueryParam(rawUrl, key, value) {
  if (!rawUrl || !key || !value) return rawUrl;
  try {
    const u = new URL(rawUrl);
    u.searchParams.set(key, value);
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function stripUrlHashAndPwa(rawUrl) {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    u.searchParams.delete('source');
    return u.toString().replace(/\/+$/, '');
  } catch {
    return String(rawUrl).split('#')[0];
  }
}

function sameHostname(a, b) {
  try {
    return new URL(a).hostname.toLowerCase() === new URL(b).hostname.toLowerCase();
  } catch {
    return false;
  }
}

function buildIframeHeaders(referer = `${MOVIE_MASTER_BASE_URL}/`) {
  return buildBrowserHeaders({
    Referer: referer,
    Origin: getOrigin(referer),
    'Sec-Fetch-Dest': 'iframe',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'cross-site',
  });
}

export function parseEmbedTarget(playerUrl) {
  try {
    const u = new URL(playerUrl);
    const parts = u.pathname.split('/').filter(Boolean);
    const idx = parts.findIndex((p) => p === 'e' || p === 'embed');
    if (idx < 0 || !parts[idx + 2]) return null;
    const kind = parts[idx + 1] === 'tv' ? 'tv' : parts[idx + 1] === 'movie' ? 'movie' : null;
    const tmdb = parts[idx + 2];
    if (!kind || !/^\d+$/.test(tmdb)) return null;
    if (kind === 'tv') {
      const season = Number(parts[idx + 3]);
      const episode = Number(parts[idx + 4]);
      if (!Number.isInteger(season) || season < 0 || !Number.isInteger(episode) || episode < 1) {
        return null;
      }
      return { type: 'tv', tmdb, season, episode, lang: u.searchParams.get('lang') || '' };
    }
    return { type: 'movie', tmdb, season: null, episode: null, lang: u.searchParams.get('lang') || '' };
  } catch {
    return null;
  }
}

function buildMediaParams(target) {
  if (!target) return '';
  const base = `tmdb=${encodeURIComponent(target.tmdb)}&type=${target.type}`;
  return target.type === 'tv' ? `${base}&season=${target.season}&episode=${target.episode}` : base;
}

export function extractPmUiToken(html) {
  const m = String(html || '').match(/(?:window\.)?PM_UI\s*=\s*["']([^"']+)["']/);
  return m ? m[1].trim() : '';
}

export function extractPmPassToken(html) {
  const src = String(html || '');
  const m =
    src.match(/(?:window\.)?PM_PASS\s*=\s*["']([^"']+)["']/) ||
    src.match(/data-pass\s*=\s*["']([^"']+)["']/i);
  return m ? m[1].trim() : '';
}

function isPassEndpointValue(val) {
  const s = String(val || '').trim();
  return s.startsWith('/') || /^https?:\/\//i.test(s);
}

async function fetchSitePass(passEndpoint, pageUrl, { timeoutMs = 5000, cookie = '', renew = false } = {}) {
  const resolved = resolveUrl(pageUrl, passEndpoint);
  if (!resolved) return '';
  const url = renew ? appendQueryParam(resolved, 'renew', '1') : resolved;
  const origin = getOrigin(pageUrl);
  const headers = buildApiHeaders({
    Accept: 'application/json',
    Referer: pageUrl,
    ...(origin ? { Origin: origin } : {}),
    ...(cookie && sameHostname(url, pageUrl) ? { Cookie: cookie } : {}),
  });
  const res = await fetchJson(url, {
    headers,
    timeoutMs: Math.min(timeoutMs, 5000),
    retries: 0,
    dedupe: !renew,
  });
  if (!res.ok || !res.data || typeof res.data !== 'object') return '';
  return String(res.data.pass || res.data.token || '').trim();
}

function mapServerLang(rawLang, fallback = 'No identificado') {
  const up = String(rawLang || '').trim().toUpperCase();
  if (up === 'LAT' || up === 'LATINO') return 'Latino';
  if (up === 'ESP' || up === 'CAST' || up === 'CASTELLANO') return 'Castellano';
  if (up === 'SUB' || up === 'SUBTITULADO' || up === 'ORIGINAL') {
    return 'Subtitulado';
  }
  if (up === 'ENG' || up === 'ENGLISH' || up === 'INGLES' || up === 'INGLÉS' || up === 'EN') {
    return 'Inglés';
  }
  if (up === 'DUAL') return 'Dual';
  return langString(rawLang) || fallback;
}

const LANG_ORDER = ['Latino', 'Dual', 'Castellano', 'Subtitulado', 'Inglés'];

/**
 * Shared MovieMaster API resolver (`GET /servers` -> `GET /video`).
 * Supports both:
 *   - iframe mode (`window.PM_UI` / `window.PM_PASS`)
 *   - Money Player 2.9 `api-player.js` mode (`pass` signed by the catalog site,
 *     with automatic `renew=1` retry on 401/403 and bounded polling when the API
 *     signals `pendiente: true` on a cold cache entry).
 */
async function resolveMovieMasterApiServers(
  {
    apiOrigin,
    target,
    pmUi = '',
    pmPass = '',
    passUrl = '',
    pageUrl = '',
    referer = '',
  },
  { timeoutMs = 8000, cookie = '', providerName = 'MovieMaster', langHint = '' } = {},
) {
  if (!apiOrigin || !target) return { handled: false, streams: [] };

  let activePass = pmPass;
  if (!pmUi && !activePass && passUrl && pageUrl) {
    activePass = await fetchSitePass(passUrl, pageUrl, { timeoutMs, cookie, renew: false });
  }
  if (!pmUi && !activePass) return { handled: false, streams: [] };

  const origin = String(apiOrigin).replace(/\/+$/, '');
  const mediaParams = buildMediaParams(target);
  const reqReferer = referer || pageUrl || `${origin}/`;
  const reqOrigin = getOrigin(reqReferer) || origin;
  const apiHeaders = buildApiHeaders({
    Referer: reqReferer,
    Origin: reqOrigin,
    ...(cookie && sameHostname(origin, reqReferer) ? { Cookie: cookie } : {}),
  });

  const buildServersEndpoint = (passVal) => {
    const tokenPart = pmUi
      ? `ui=${encodeURIComponent(pmUi)}`
      : `pass=${encodeURIComponent(passVal)}`;
    const langPart = String(target.lang || '').toUpperCase() === 'ENG' ? '&lang=ENG' : '';
    return `${origin}/servers?${mediaParams}${langPart}&${tokenPart}`;
  };

  let serversRes = await fetchJson(buildServersEndpoint(activePass), {
    headers: apiHeaders,
    timeoutMs: Math.min(timeoutMs, 6000),
    retries: 1,
  });

  // `api-player.js`: if the site's pass was rejected (401/403), ask the site to renew its key once.
  if (!pmUi && (serversRes.status === 401 || serversRes.status === 403) && passUrl && pageUrl) {
    const renewed = await fetchSitePass(passUrl, pageUrl, { timeoutMs, cookie, renew: true });
    if (renewed) {
      activePass = renewed;
      serversRes = await fetchJson(buildServersEndpoint(activePass), {
        headers: apiHeaders,
        timeoutMs: Math.min(timeoutMs, 6000),
        retries: 0,
        dedupe: false,
      });
    }
  }

  // `api-player.js`: when `pendiente: true` and no servers arrived yet, poll briefly within budget.
  let pollRound = 0;
  while (
    serversRes.ok &&
    serversRes.data?.pendiente &&
    (!Array.isArray(serversRes.data?.servers) || serversRes.data.servers.length === 0) &&
    pollRound < 2 &&
    remainingBudgetMs() > 2800
  ) {
    pollRound++;
    const waited = await abortableDelay(1200);
    if (!waited) break;
    serversRes = await fetchJson(buildServersEndpoint(activePass), {
      headers: apiHeaders,
      timeoutMs: Math.min(timeoutMs, 5000),
      retries: 0,
      dedupe: false,
    });
  }

  if (!serversRes.ok || !serversRes.data) {
    return { handled: false, streams: [] };
  }

  const rawServers = Array.isArray(serversRes.data.servers) ? serversRes.data.servers : [];
  if (rawServers.length === 0) {
    return { handled: true, streams: [] };
  }

  // Prefer direct HLS/MP4 over iframe embeds and direct mode over proxy/detras, ordered LAT -> ESP -> SUB.
  const valid = [];
  const seenKeys = new Set();
  for (let idx = 0; idx < rawServers.length; idx++) {
    const s = rawServers[idx];
    const id = String(s?.id || '').trim();
    const dedupeKey = String(s?.k || id).trim();
    if (!id || seenKeys.has(dedupeKey)) continue;
    const declaredType = String(s?.type || 'hls').toLowerCase();
    if (s?.type && !/^(?:hls|mp4|iframe|embed)$/i.test(declaredType)) continue;
    seenKeys.add(dedupeKey);

    const isEmbed = declaredType === 'iframe' || declaredType === 'embed';
    const language = mapServerLang(s.lang, langString(langHint) || 'No identificado');
    const langRank = LANG_ORDER.indexOf(language);
    const penalty = (isEmbed ? 4 : 0) + (s.mode === 'proxy' ? 2 : 0) + (s.detras ? 1 : 0);
    valid.push({
      id,
      order: idx,
      language,
      quality: String(s.quality || s.res || ''),
      declaredType,
      isEmbed,
      weight: (langRank >= 0 ? langRank : 9) * 10 + penalty,
    });
  }
  valid.sort((a, b) => a.weight - b.weight || a.order - b.order);

  // Pick up to 2 options per language (max 6 total) to respect per-IP rate limits.
  const perLang = new Map();
  const picked = [];
  for (const item of valid) {
    const c = perLang.get(item.language) || 0;
    if (c >= 2) continue;
    perLang.set(item.language, c + 1);
    picked.push(item);
    if (picked.length >= 6) break;
  }

  const videoHeaders = buildApiHeaders({
    Referer: reqReferer,
    Origin: reqOrigin,
    ...(cookie && sameHostname(origin, reqReferer) ? { Cookie: cookie } : {}),
  });

  const resolved = await mapLimit(picked, 3, async (srv) => {
    const baseVideoEndpoint = `${origin}/video?${mediaParams}&noiframe=1&embed=${encodeURIComponent(srv.id)}&r=1`;
    let videoRes = await fetchJson(baseVideoEndpoint, {
      headers: videoHeaders,
      timeoutMs: Math.min(timeoutMs, 6000),
      retries: 1,
    });
    if ((!videoRes.ok && (videoRes.status === 401 || videoRes.status === 403)) && !pmUi && activePass) {
      videoRes = await fetchJson(`${baseVideoEndpoint}&pass=${encodeURIComponent(activePass)}`, {
        headers: videoHeaders,
        timeoutMs: Math.min(timeoutMs, 6000),
        retries: 0,
      });
    }
    if (!videoRes.ok || !videoRes.data) return [];

    const rawUrl = String(
      videoRes.data.url || videoRes.data.file || videoRes.data.stream || videoRes.data.src || '',
    ).trim();
    if (!rawUrl || isBlockedHostUrl(rawUrl)) return [];

    const responseType = String(videoRes.data.type || srv.declaredType || '').toLowerCase();
    const isIframeResponse = responseType === 'iframe' || responseType === 'embed';
    const format = isIframeResponse ? null : classifyMediaUrl(rawUrl, responseType);
    if (format) {
      const subtitles = Array.isArray(videoRes.data.subtitles || videoRes.data.tracks)
        ? (videoRes.data.subtitles || videoRes.data.tracks)
            .filter((t) => t?.url || t?.file)
            .map((t) => ({ url: t.url || t.file, lang: t.lang || t.srclang || 'spa' }))
        : [];
      return [
        {
          url: rawUrl,
          format,
          host: 'MovieMaster',
          provider: providerName,
          language: srv.language,
          quality: detectQuality(rawUrl, videoRes.data.quality || srv.quality),
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Referer: `${origin}/`,
            Origin: origin,
          },
          subtitles,
        },
      ];
    }

    if (/^https?:\/\//i.test(rawUrl) && !isMovieMasterDomain(rawUrl)) {
      const hostStreams = await extractStreamsFromEmbed(rawUrl, {
        referer: `${origin}/`,
        language: srv.language,
        timeoutMs: Math.min(timeoutMs, 7000),
      });
      return hostStreams.map((s) => ({
        ...s,
        provider: providerName,
        language: s.language || srv.language,
        quality: s.quality || srv.quality || '',
      }));
    }
    return [];
  });

  return { handled: true, streams: fulfilledValues(resolved) };
}

async function resolvePmUiProtocol(
  html,
  playerUrl,
  { timeoutMs = 8000, cookie = '', providerName = 'MovieMaster', langHint = '', referer = '' } = {},
) {
  const pmUi = extractPmUiToken(html);
  const rawPass = !pmUi ? extractPmPassToken(html) : '';
  const target = parseEmbedTarget(playerUrl);
  const queryPass = (() => {
    try {
      return new URL(playerUrl).searchParams.get('pass') || '';
    } catch {
      return '';
    }
  })();

  const passUrl = !pmUi && isPassEndpointValue(rawPass) ? rawPass : '';
  const pmPass = !pmUi && !passUrl ? rawPass || queryPass : queryPass;

  if ((!pmUi && !pmPass && !passUrl) || !target) return [];

  const origin = getOrigin(playerUrl) || API_BASE_URL;
  const { streams } = await resolveMovieMasterApiServers(
    {
      apiOrigin: origin,
      target,
      pmUi,
      pmPass,
      passUrl,
      pageUrl: referer || playerUrl,
      referer: playerUrl,
    },
    { timeoutMs, cookie, providerName, langHint },
  );
  return streams;
}

export function isMovieMasterDomain(url, extraOrigin = '') {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'moviemaster.lat' || host.endsWith('.moviemaster.lat')) return true;
    if (extraOrigin) {
      const extraHost = new URL(extraOrigin).hostname.toLowerCase();
      if (host === extraHost && /^\/(?:e|embed)\/(?:movie|tv)\//i.test(parsed.pathname)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** Derive a clean, normalized title from a /movie/<slug>-<year> or /series/<slug> URL. */
export function slugToTitle(url) {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    return seg.replace(/-(?:19|20)\d{2}$/, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

/** Release year encoded at the end of a movie slug (series slugs carry none). */
function slugYear(url) {
  const m = String(url || '').match(/-(19\d{2}|20\d{2})(?:[/?#]|$)/);
  return m ? Number(m[1]) : null;
}

/**
 * Clean a catalog card's text: the site concatenates "Title<rating>% <year><duration>"
 * (and prefixes series/movies with "Serie"/"Película"). Recover just the title.
 */
export function cleanCardTitle(raw, fallback = '') {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return fallback;
  if (CTA_LABEL_RE.test(t)) return fallback;
  // The "Serie"/"Película" badge is glued to the title (no space); only strip it
  // when an uppercase/digit (the real title's start) follows, so "Series…" survives.
  t = t.replace(/^(?:Serie|Pel[ií]cula)\s*(?=[A-ZÁÉÍÓÚÑ0-9])/, '').trim();
  // The title precedes the rating percentage when present.
  const pct = t.search(/\d{1,3}\s*%/);
  if (pct > 0) t = t.slice(0, pct).trim();
  // Strip a trailing year glued to a duration / season count (e.g. "19992h 11m", "20211 temporada").
  t = t
    .replace(/\s*(?:19|20)\d{2}\s*(?:\d{1,2}\s*h(?:\s*\d{1,2}\s*m)?|\d{1,3}\s*m(?:in)?|\d+\s*(?:temporadas?|seasons?))?\s*$/i, '')
    .trim();
  if (t.length < 2 || CTA_LABEL_RE.test(t)) return fallback || t;
  return t;
}

/**
 * Parse MovieMaster's `/api/suggest?q=...` JSON endpoint (`{ titles: [{ title, url, year, type }] }`).
 */
export function parseMovieMasterSuggest(payload, baseUrl = MOVIE_MASTER_BASE_URL) {
  const list = Array.isArray(payload?.titles) ? payload.titles : Array.isArray(payload) ? payload : [];
  const results = [];
  const seen = new Set();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawResolved = resolveUrl(baseUrl, item.url || item.href || '');
    const url = stripUrlHashAndPwa(rawResolved);
    if (!url || seen.has(url) || EPISODE_PATH_RE.test(url)) continue;
    seen.add(url);

    const rawType = String(item.type || '').toLowerCase();
    const type = rawType === 'series' || rawType === 'tv' || SERIES_PATH_RE.test(url) ? 'series' : 'movie';
    const slugTitle = slugToTitle(url);
    const title = String(item.title || item.name || slugTitle || '')
      .replace(/\s*\(\d{4}\)\s*$/, '')
      .trim();
    if (!title && !slugTitle) continue;

    const yearNum = Number.parseInt(String(item.year ?? ''), 10);
    const year = Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : slugYear(url);
    results.push({ url, title: title || slugTitle, slugTitle, year: year || null, type });
  }

  return results;
}

export function parseMovieMasterSearch(html, baseUrl = MOVIE_MASTER_BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const byUrl = new Map();

  $('a[href]').each((_, el) => {
    const rawHref = String($(el).attr('href') || '').trim();
    if (!rawHref || rawHref.startsWith('#')) return;
    if (EPISODE_PATH_RE.test(rawHref)) return;

    const rawResolved = resolveUrl(baseUrl, rawHref);
    if (!rawResolved) return;
    const url = stripUrlHashAndPwa(rawResolved);
    if (!url) return;

    let pathname = '';
    try {
      pathname = new URL(url).pathname;
    } catch {
      return;
    }
    if (!TITLE_PATH_RE.test(pathname)) return;
    if (/\/(?:year|genre|tag|person|movies|series|peliculas)\/?$/i.test(pathname)) return;

    const isAnchorLink = rawHref.includes('#');
    const type = SERIES_PATH_RE.test(pathname) ? 'series' : 'movie';
    const slugTitle = slugToTitle(url);
    const card = $(el).closest('article, .card, .group, li, div');
    const rawText = $(el).text().replace(/\s+/g, ' ').trim();

    const pickClean = (val) => {
      const s = String(val || '').replace(/\s+/g, ' ').trim();
      return s && !CTA_LABEL_RE.test(s) ? s : '';
    };

    const heading = pickClean($(el).find('h2, h3, h4, [class*="title" i]').first().text());
    const attrTitle = pickClean($(el).attr('title')) || pickClean($(el).attr('aria-label'));
    const imgAlt = pickClean($(el).find('img[alt]').first().attr('alt'));
    const cardCleaned = pickClean(cleanCardTitle(rawText, ''));

    // Skip pure CTA buttons ("#watch" -> "Reproducir") when we already captured the real card.
    if (isAnchorLink && !heading && !imgAlt && !cardCleaned && byUrl.has(url)) return;

    const title = (heading || attrTitle || imgAlt || cardCleaned || slugTitle)
      .replace(/\s*\(\d{4}\)\s*$/, '')
      .trim();
    if (!title && !slugTitle) return;

    // Year: movie slug is authoritative; otherwise read it from the card text
    // (handles both a standalone "2013" and a glued "20211 temporada").
    const durYear = rawText.match(/((?:19|20)\d{2})(?=\d{1,2}\s*h|\d{1,3}\s*m|\d+\s*(?:temporada|season))/i);
    const textYear = `${title} ${card.text()}`.match(/\b(19\d{2}|20\d{2})\b/);
    const year = slugYear(url) || (durYear ? Number(durYear[1]) : null) || (textYear ? Number(textYear[1]) : null);

    const existing = byUrl.get(url);
    if (!existing) {
      byUrl.set(url, { url, title: title || slugTitle, slugTitle, year, type });
    } else {
      // Upgrade a slug-derived placeholder if a richer card appears later in the DOM.
      if (existing.title === existing.slugTitle && title && title !== slugTitle) {
        existing.title = title;
      }
      if (!existing.year && year) existing.year = year;
    }
  });

  return [...byUrl.values()];
}

function mediaTitlePool(media) {
  return [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])].filter(Boolean);
}

/**
 * Locate the canonical episode permalink on a series/season page.
 * Supports both default (`/series/<slug>/season/<s>/episode/<e>`) and localized
 * (`/serie/<slug>/temporada/<s>/capitulo/<e>`) MovieMaster URL shapes, including
 * optional slug suffixes (`1-pilot`), with strict digit boundaries (`1` != `10`).
 */
export function findMovieMasterEpisode(html, baseUrl, season, episode) {
  const s = Number(season);
  const e = Number(episode);
  if (!Number.isInteger(s) || !Number.isInteger(e)) return null;
  const $ = cheerio.load(String(html || ''));
  const re = new RegExp(
    `/(?:season|temporada)/${s}(?:-[a-z0-9-]*)?/(?:episode|capitulo|episodio)/${e}(?:-[a-z0-9-]*)?(?:[/?#]|$)`,
    'i',
  );
  let found = null;
  $('a[href]').each((_, el) => {
    if (found) return;
    const raw = $(el).attr('href') || '';
    if (!/(?:season|temporada)\//i.test(raw)) return;
    const href = resolveUrl(baseUrl, raw);
    if (href && re.test(href)) found = stripUrlHashAndPwa(href);
  });
  return found;
}

/** Build the episode URL directly when the series page does not list it. */
export function movieMasterEpisodeUrl(seriesUrl, season, episode) {
  const base = String(seriesUrl || '').replace(/\/+$/, '');
  const spanishShape = /\/(?:serie|ver-serie)\//i.test(base) && !/\/series\//i.test(base);
  return spanishShape
    ? `${base}/temporada/${Number(season)}/capitulo/${Number(episode)}`
    : `${base}/season/${Number(season)}/episode/${Number(episode)}`;
}

/**
 * Score a catalog candidate. Returns { score, titleScore } where titleScore is
 * the pure title match (0-100). Callers MUST gate on titleScore so a candidate
 * can never qualify on type/year alone.
 */
export function scoreSearchCandidate(candidate, media) {
  const mediaTitles = mediaTitlePool(media).map(normalizeText).filter(Boolean);
  const candTitles = [candidate.title, candidate.slugTitle].map(normalizeText).filter(Boolean);

  let titleScore = 0;
  for (const t of mediaTitles) {
    for (const c of candTitles) titleScore = Math.max(titleScore, titleSimilarity(c, t));
  }

  let score = titleScore;
  if (candidate.type === media.type) score += 25;
  else score -= 60;

  if (media.year && candidate.year) {
    const diff = Math.abs(Number(media.year) - Number(candidate.year));
    if (diff === 0) score += 30;
    else if (diff === 1) score += 12;
    else if (diff >= 3) score -= 30;
  }

  return { score, titleScore };
}

function inferLangFromContext(text, fallback = 'No identificado') {
  const s = String(text || '').toLowerCase();
  if (/\b(?:dual|multi(?:audio|lenguaje)?)\b/i.test(s)) return 'Dual';
  if (/\b(?:esp|cast|castellano|es-es|espa[nñ]ol)\b/i.test(s)) return 'Castellano';
  if (/\b(?:sub|subtitulad[oa]?|vose)\b/i.test(s)) return 'Subtitulado';
  if (/\b(?:eng|english|ingl[eé]s|en-us|en-gb|en)\b/i.test(s)) return 'Inglés';
  if (/\b(?:orig|original|vo)\b/i.test(s)) return 'Subtitulado';
  if (/\b(?:lat|latino|latam|es-419|es-mx)\b/i.test(s)) return 'Latino';
  return fallback;
}

function parseMpConfig($, pageUrl) {
  const raw = $('#mp-config').first().html() || $('#mp-config').first().text() || '';
  if (!raw.trim()) return null;
  try {
    const cfg = JSON.parse(raw);
    if (!cfg || typeof cfg !== 'object') return null;
    return {
      papi: cfg.papi ? String(cfg.papi).replace(/\/+$/, '') : '',
      api: cfg.api ? resolveUrl(pageUrl, String(cfg.api)) : '',
      passUrl: cfg.pass ? resolveUrl(pageUrl, String(cfg.pass)) : '',
      hosts: Array.isArray(cfg.hosts) ? cfg.hosts.map((h) => String(h).toLowerCase()) : [],
    };
  } catch {
    return null;
  }
}

/**
 * Extract the full player state from a MovieMaster watch page (`title.tpl` / `episode.tpl`):
 *   - `#mp-config` JSON (Money Player 2.8/2.9 settings: `papi`, `api`, `pass`)
 *   - `.lng[data-panel]` language tabs mapped to `.dd-s#<panel>` server menus
 *   - `.facade` and `.srv` `data-embed` HTML (`<iframe src="..." data-pass="...">` and `<video>/<source>`)
 *   - `.srv[data-source]` local Money Player sources (`GET {cfg.api}{id}`)
 *   - Deduplicated MovieMaster API targets (`{ origin, target, passUrl, playerUrl }`) and external host embeds.
 */
export function extractMovieMasterPageData(html, pageUrl, apiBaseUrl = API_BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const mpConfig = parseMpConfig($, pageUrl);
  const pageOrigin = getOrigin(pageUrl);

  // Map language dropdown buttons (`.lng[data-panel]`) to their server menu IDs.
  const panelLang = new Map();
  let activeFacadeLang = '';
  $('.lng[data-panel]').each((_, el) => {
    const $btn = $(el);
    const panelId = String($btn.attr('data-panel') || '').trim();
    const codeText = $btn.find('.lng-c').first().text().trim() || $btn.text().trim();
    const lang = mapServerLang(codeText, inferLangFromContext(codeText, ''));
    if (panelId && lang) panelLang.set(panelId, lang);
    if (!activeFacadeLang && lang && $btn.attr('aria-pressed') === 'true') {
      activeFacadeLang = lang;
    }
  });
  if (!activeFacadeLang && panelLang.size > 0) {
    activeFacadeLang = panelLang.values().next().value || '';
  }

  const directStreams = [];
  const seenDirect = new Set();
  const embeds = [];
  const seenEmbeds = new Set();
  const apiTargets = [];
  const seenApiTargets = new Set();
  const moneyPlayerSources = [];
  const seenMpSources = new Set();

  const registerEmbedOrTarget = (rawSrc, { lang = '', quality = '', passAttr = '' } = {}) => {
    const url = resolveUrl(pageUrl, String(rawSrc || '').trim());
    if (!url || isBlockedHostUrl(url)) return false;

    const passUrl = passAttr
      ? resolveUrl(pageUrl, passAttr)
      : mpConfig?.passUrl || '';
    const queryLang = (() => {
      try {
        return new URL(url).searchParams.get('lang') || '';
      } catch {
        return '';
      }
    })();
    const resolvedLang =
      (queryLang ? mapServerLang(queryLang, '') : '') ||
      langString(lang) ||
      inferLangFromContext(lang, '');

    if (!seenEmbeds.has(url)) {
      seenEmbeds.add(url);
      embeds.push({
        url,
        language: resolvedLang,
        quality: detectQuality(url, quality),
        ...(passUrl ? { passUrl } : {}),
      });
    }

    const isMmApi =
      isMovieMasterDomain(url, apiBaseUrl) ||
      (mpConfig?.papi && url.startsWith(`${mpConfig.papi}/`));
    const target = isMmApi ? parseEmbedTarget(url) : null;
    if (target) {
      const origin = getOrigin(url) || mpConfig?.papi || apiBaseUrl;
      const key = `${origin}:${target.type}:${target.tmdb}:${target.season ?? 0}:${target.episode ?? 0}`;
      if (!seenApiTargets.has(key)) {
        seenApiTargets.add(key);
        apiTargets.push({
          origin,
          target,
          passUrl: passUrl || '',
          playerUrl: url,
          langHint: resolvedLang,
        });
      }
      return true;
    }
    return false;
  };

  const registerDirectVideo = (rawSrc, { lang = '', quality = '' } = {}) => {
    const url = resolveUrl(pageUrl, String(rawSrc || '').trim());
    if (!url || seenDirect.has(url) || isBlockedHostUrl(url)) return;
    const format = classifyMediaUrl(url);
    if (!format) return;
    seenDirect.add(url);
    directStreams.push({
      url,
      format,
      host: 'MovieMaster',
      provider: 'MovieMaster',
      language: mapServerLang(lang, inferLangFromContext(lang, 'No identificado')),
      quality: detectQuality(url, quality),
      headers: pageOrigin ? { Referer: `${pageOrigin}/`, Origin: pageOrigin } : {},
    });
  };

  const inspectEmbedSnippet = (snippet, langHint = '', qualityHint = '') => {
    const decoded = decodeHtmlEntities(snippet).trim();
    if (!decoded) return false;
    if (/^(?:https?:)?\/\//i.test(decoded) || decoded.startsWith('/')) {
      const directFmt = classifyMediaUrl(decoded);
      if (directFmt) {
        registerDirectVideo(decoded, { lang: langHint, quality: qualityHint });
        return false;
      }
      return registerEmbedOrTarget(decoded, { lang: langHint, quality: qualityHint });
    }
    if (!decoded.includes('<')) return false;

    const $frag = cheerio.load(decoded, null, false);
    let hadApiTarget = false;
    $frag('iframe[src], iframe[data-src]').each((_, fr) => {
      const $fr = $frag(fr);
      const src = $fr.attr('src') || $fr.attr('data-src') || '';
      const passAttr = $fr.attr('data-pass') || '';
      if (registerEmbedOrTarget(src, { lang: langHint, quality: qualityHint, passAttr })) {
        hadApiTarget = true;
      }
    });
    $frag('video[src], video source[src], source[src]').each((_, vd) => {
      const $vd = $frag(vd);
      const src = $vd.attr('src') || '';
      const q = $vd.attr('size') || $vd.attr('label') || qualityHint;
      const l = $vd.attr('srclang') || $vd.attr('label') || langHint;
      registerDirectVideo(src, { lang: l, quality: q });
    });
    return hadApiTarget;
  };

  $('iframe[src], iframe[data-src]').each((_, el) => {
    const $el = $(el);
    const src = $el.attr('src') || $el.attr('data-src') || '';
    const passAttr = $el.attr('data-pass') || '';
    const ctx = `${$el.attr('title') || ''} ${$el.parent().text() || ''}`;
    registerEmbedOrTarget(src, { lang: ctx, passAttr });
  });

  $('[data-embed], [data-source], [data-url], [data-src], [data-iframe], [data-player]').each((_, el) => {
    const $el = $(el);
    const panelId = $el.closest('.dd-s[id]').attr('id') || '';
    const isFacade = $el.hasClass('facade');
    const elemLang =
      $el.attr('data-lang') ||
      (panelId && panelLang.get(panelId)) ||
      (isFacade ? activeFacadeLang : '') ||
      inferLangFromContext($el.text(), '');
    const elemQuality = $el.attr('data-quality') || '';

    const val =
      $el.attr('data-embed') ||
      $el.attr('data-url') ||
      $el.attr('data-src') ||
      $el.attr('data-iframe') ||
      $el.attr('data-player') ||
      '';

    const wasApiTarget = val ? inspectEmbedSnippet(val, elemLang, elemQuality) : false;

    const sourceId = String($el.attr('data-source') || '').trim();
    if (sourceId && !/^0+$/.test(sourceId) && mpConfig?.api && !wasApiTarget && !seenMpSources.has(sourceId)) {
      const kind = String($el.attr('data-kind') || '').toLowerCase();
      const host = String($el.attr('data-host') || '').toLowerCase();
      const hostSupported =
        kind === 'hls' ||
        kind === 'mp4' ||
        mpConfig.hosts.length === 0 ||
        mpConfig.hosts.some((x) => host === x || host.endsWith(`.${x}`));
      if (hostSupported) {
        seenMpSources.add(sourceId);
        // Remember any fallback embed URL bound to this data-source so we only hit it if Money Player fails.
        const fallbackEmbeds = [];
        if (val) {
          const decodedVal = decodeHtmlEntities(val);
          for (const m of decodedVal.matchAll(/src\s*=\s*["']([^"']+)["']/gi)) {
            const r = resolveUrl(pageUrl, m[1]);
            if (r) fallbackEmbeds.push(r);
          }
        }
        moneyPlayerSources.push({
          id: sourceId,
          kind,
          host,
          language: elemLang || activeFacadeLang || 'No identificado',
          fallbackEmbeds,
        });
      }
    }
  });

  const decodedFull = decodeHtmlEntities(String(html || ''));
  for (const m of decodedFull.matchAll(
    /https?:\/\/(?:api(?:-encrypted)?\.)?moviemaster\.lat\/(?:e|embed)\/(?:movie|tv)\/[^"'\s<>\\]+/gi,
  )) {
    registerEmbedOrTarget(m[0]);
  }

  return {
    mpConfig,
    directStreams,
    embeds,
    apiTargets,
    moneyPlayerSources,
  };
}

export function extractMovieMasterPageEmbeds(html, pageUrl) {
  return extractMovieMasterPageData(html, pageUrl).embeds;
}

async function resolveMoneyPlayerSources(
  mpConfig,
  sources,
  pageUrl,
  { timeoutMs = 7000, cookie = '', providerName = 'MovieMaster' } = {},
) {
  if (!mpConfig?.api || !Array.isArray(sources) || sources.length === 0) {
    return { streams: [], resolvedEmbedUrls: new Set() };
  }
  const pageOrigin = getOrigin(pageUrl);
  const resolvedEmbedUrls = new Set();
  const ordered = [...sources].sort((a, b) => {
    const ia = LANG_ORDER.indexOf(mapServerLang(a.language, 'No identificado'));
    const ib = LANG_ORDER.indexOf(mapServerLang(b.language, 'No identificado'));
    return (ia >= 0 ? ia : 9) - (ib >= 0 ? ib : 9);
  });

  const results = await mapLimit(ordered.slice(0, 6), 3, async (src) => {
    const endpoint = `${mpConfig.api}${encodeURIComponent(src.id)}`;
    const headers = buildApiHeaders({
      Accept: 'application/json',
      Referer: pageUrl,
      ...(pageOrigin ? { Origin: pageOrigin } : {}),
      ...(cookie && sameHostname(endpoint, pageUrl) ? { Cookie: cookie } : {}),
    });
    const res = await fetchJson(endpoint, {
      headers,
      timeoutMs: Math.min(timeoutMs, 6000),
      retries: 0,
    });
    if (!res.ok || !res.data || res.data.ok === false) return [];

    const out = [];
    const language = mapServerLang(src.language, 'No identificado');
    const baseHeaders = {
      'User-Agent': DEFAULT_USER_AGENT,
      ...(pageOrigin ? { Referer: `${pageOrigin}/`, Origin: pageOrigin } : {}),
    };

    if (typeof res.data.hls === 'string' && res.data.hls.trim()) {
      const hlsUrl = resolveUrl(pageUrl, res.data.hls.trim());
      if (hlsUrl && !isBlockedHostUrl(hlsUrl)) {
        out.push({
          url: hlsUrl,
          format: classifyMediaUrl(hlsUrl, 'hls') || 'hls',
          host: 'MovieMaster',
          provider: providerName,
          language,
          quality: detectQuality(hlsUrl, ''),
          headers: baseHeaders,
        });
      }
    }

    if (res.data.mp4 && typeof res.data.mp4 === 'object' && !Array.isArray(res.data.mp4)) {
      const entries = Object.entries(res.data.mp4).sort(
        (a, b) => (Number.parseInt(b[0], 10) || 0) - (Number.parseInt(a[0], 10) || 0),
      );
      for (const [qLabel, rawMp4] of entries) {
        const mp4Url = resolveUrl(pageUrl, String(rawMp4 || '').trim());
        if (mp4Url && !isBlockedHostUrl(mp4Url)) {
          out.push({
            url: mp4Url,
            format: classifyMediaUrl(mp4Url, 'mp4') || 'mp4',
            host: 'MovieMaster',
            provider: providerName,
            language,
            quality: detectQuality(mp4Url, qLabel),
            headers: baseHeaders,
          });
        }
      }
    } else if (typeof res.data.mp4 === 'string' && res.data.mp4.trim()) {
      const mp4Url = resolveUrl(pageUrl, res.data.mp4.trim());
      if (mp4Url && !isBlockedHostUrl(mp4Url)) {
        out.push({
          url: mp4Url,
          format: 'mp4',
          host: 'MovieMaster',
          provider: providerName,
          language,
          quality: detectQuality(mp4Url, ''),
          headers: baseHeaders,
        });
      }
    }

    if (out.length > 0 && Array.isArray(src.fallbackEmbeds)) {
      for (const u of src.fallbackEmbeds) resolvedEmbedUrls.add(u);
    }
    return out;
  });

  return { streams: fulfilledValues(results), resolvedEmbedUrls };
}

function collectStreamsFromObject(node, context, out, seen, baseUrl) {
  if (!node) return;
  if (typeof node === 'string') {
    const resolved = resolveUrl(baseUrl, node.replace(/\\\//g, '/').trim());
    if (!resolved) return;
    const format = classifyMediaUrl(resolved);
    if (format && !seen.has(resolved)) {
      seen.add(resolved);
      const origin = getOrigin(baseUrl);
      out.directStreams.push({
        url: resolved,
        format,
        host: 'MovieMaster',
        provider: 'MovieMaster',
        language: langString(context.language) || 'No identificado',
        quality: detectQuality(resolved, context.quality),
        headers: origin ? { Referer: `${origin}/`, Origin: origin } : {},
      });
    } else if (/^https?:\/\//i.test(resolved) && !isMovieMasterDomain(resolved) && !isBlockedHostUrl(resolved)) {
      if (/\.(?:png|jpe?g|webp|gif|svg|css|js|ico|woff2?|ttf)(?:$|\?)/i.test(resolved)) return;
      if (/\/(?:e|embed|v|f|play|player|watch)\b/i.test(resolved)) {
        if (!seen.has(`embed:${resolved}`)) {
          seen.add(`embed:${resolved}`);
          out.embedUrls.push({
            url: resolved,
            language: langString(context.language) || '',
            quality: detectQuality(resolved, context.quality),
          });
        }
      }
    }
    return;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      collectStreamsFromObject(item, context, out, seen, baseUrl);
    }
    return;
  }

  if (typeof node === 'object') {
    const nextCtx = {
      language:
        node.lang ||
        node.language ||
        node.audio ||
        node.idioma ||
        context.language ||
        '',
      quality: node.quality || node.label || node.label_res || node.res || node.resolution || context.quality || '',
    };
    for (const [k, v] of Object.entries(node)) {
      const keyCtx = /^(LAT|ESP|SUB|ENG|latino|castellano|subtitulado|english)$/i.test(k)
        ? { ...nextCtx, language: k }
        : nextCtx;
      collectStreamsFromObject(v, keyCtx, out, seen, baseUrl);
    }
  }
}

export function extractFromMovieMasterPlayerText(text, playerUrl) {
  const out = { directStreams: [], embedUrls: [], apiUrls: [] };
  const seen = new Set();
  const origin = getOrigin(playerUrl) || API_BASE_URL;

  const variants = [
    String(text || ''),
    unescapeSource(String(text || '')),
    ...unpackAllDeanEdwards(String(text || '')),
    ...decodeBase64Payloads(String(text || '')),
  ];

  const langHint = (() => {
    try {
      const u = new URL(playerUrl);
      return u.searchParams.get('lang') || '';
    } catch {
      return '';
    }
  })();

  for (const chunk of variants) {
    if (!chunk) continue;
    const normalized = decodeHtmlEntities(chunk).replace(/\\\//g, '/').replace(/\\u002F/gi, '/');

    // Direct .m3u8 / .mp4 URLs
    const mediaRegex = /https?:\/\/[^\s"'`<>\\]+\.(?:m3u8|mp4)(?:[^\s"'`<>\\]*)/gi;
    for (const m of normalized.matchAll(mediaRegex)) {
      const url = m[0].replace(/[),.;]+$/, '');
      const format = classifyMediaUrl(url);
      if (format && !seen.has(url)) {
        seen.add(url);
        const start = Math.max(0, m.index - 120);
        const ctx = normalized.slice(start, m.index + m[0].length + 60);
        out.directStreams.push({
          url,
          format,
          host: 'MovieMaster',
          provider: 'MovieMaster',
          language: inferLangFromContext(ctx, langString(langHint) || 'No identificado'),
          quality: detectQuality(url, ctx),
          headers: origin ? { Referer: `${origin}/`, Origin: origin } : {},
        });
      }
    }

    // JSON object/array blocks containing "sources" / "servers" / "streams"
    for (const jsonMatch of normalized.matchAll(
      /(?:sources|servers|streams|videos|files)\s*[:=]\s*(\[[\s\S]{2,8000}?\]|\{[\s\S]{2,8000}?\})/gi,
    )) {
      try {
        const parsed = JSON.parse(jsonMatch[1]);
        collectStreamsFromObject(parsed, { language: langHint, quality: '' }, out, seen, playerUrl);
      } catch {
        // Not strict JSON; regex scan above still catches raw URLs
      }
    }

    // Internal API endpoints referenced by player JS
    for (const apiMatch of normalized.matchAll(/["']((?:https?:\/\/api\.moviemaster\.lat)?\/api\/[^"'\s<>]{3,160})["']/gi)) {
      const apiUrl = resolveUrl(playerUrl, apiMatch[1]);
      if (apiUrl && !seen.has(`api:${apiUrl}`)) {
        seen.add(`api:${apiUrl}`);
        out.apiUrls.push(apiUrl);
      }
    }

    // <source src="..."> and <video src="...">
    const $ = cheerio.load(normalized);
    $('video[src], source[src]').each((_, el) => {
      const rawSrc = $(el).attr('src');
      const resolved = resolveUrl(playerUrl, rawSrc);
      const format = classifyMediaUrl(resolved, $(el).attr('type') || '');
      if (resolved && format && !seen.has(resolved)) {
        seen.add(resolved);
        const label = `${$(el).attr('label') || ''} ${$(el).attr('size') || ''} ${$(el).attr('srclang') || ''}`;
        out.directStreams.push({
          url: resolved,
          format,
          host: 'MovieMaster',
          provider: 'MovieMaster',
          language: inferLangFromContext(label, langString(langHint) || 'No identificado'),
          quality: detectQuality(resolved, label),
          headers: origin ? { Referer: `${origin}/`, Origin: origin } : {},
        });
      }
    });

    $('iframe[src], iframe[data-src]').each((_, el) => {
      const src = resolveUrl(playerUrl, $(el).attr('src') || $(el).attr('data-src'));
      if (src && !isMovieMasterDomain(src) && !isBlockedHostUrl(src) && !seen.has(`embed:${src}`)) {
        seen.add(`embed:${src}`);
        out.embedUrls.push({
          url: src,
          language: inferLangFromContext($(el).attr('title') || '', langString(langHint)),
          quality: '',
        });
      }
    });
  }

  return out;
}

export async function resolvePlayerUrl(
  playerUrl,
  { referer = `${MOVIE_MASTER_BASE_URL}/`, langHint = '', timeoutMs = 9000, cookie = '', providerName = 'MovieMaster' } = {},
) {
  const headers = buildIframeHeaders(referer);
  if (cookie && sameHostname(playerUrl, referer)) {
    headers.Cookie = cookie;
  }
  const res = await fetchText(playerUrl, {
    headers,
    timeoutMs,
    retries: 1,
  });
  if (!res.ok || !res.text) return [];

  const finalPlayerUrl = res.url || playerUrl;
  const extracted = extractFromMovieMasterPlayerText(res.text, finalPlayerUrl);
  const streams = extracted.directStreams.map((s) => ({ ...s, provider: providerName }));

  // MovieMaster player protocol: window.PM_UI / PM_PASS -> GET /servers -> GET /video
  const pmUiStreams = await resolvePmUiProtocol(res.text, finalPlayerUrl, {
    timeoutMs,
    cookie,
    providerName,
    langHint,
    referer,
  });
  for (const s of pmUiStreams) {
    if (!streams.some((existing) => existing.url === s.url)) streams.push(s);
  }

  // Follow any discovered internal JSON/API endpoints
  for (const apiUrl of extracted.apiUrls.slice(0, 4)) {
    const apiHeaders = buildApiHeaders({ Referer: finalPlayerUrl, Origin: getOrigin(finalPlayerUrl) });
    if (cookie && sameHostname(apiUrl, referer)) {
      apiHeaders.Cookie = cookie;
    }
    const apiRes = await fetchJson(apiUrl, {
      headers: apiHeaders,
      timeoutMs: 6000,
      retries: 0,
    });
    if (apiRes.ok && apiRes.data) {
      const tmp = { directStreams: [], embedUrls: [], apiUrls: [] };
      collectStreamsFromObject(apiRes.data, { language: langHint, quality: '' }, tmp, new Set(), finalPlayerUrl);
      streams.push(...tmp.directStreams.map((s) => ({ ...s, provider: providerName })));
      extracted.embedUrls.push(...tmp.embedUrls);
    }
  }

  // Extract from any external host embeds returned by the player
  const uniqueEmbeds = [];
  const seenEmbeds = new Set();
  for (const e of extracted.embedUrls) {
    if (e?.url && !seenEmbeds.has(e.url)) {
      seenEmbeds.add(e.url);
      uniqueEmbeds.push(e);
    }
  }

  if (uniqueEmbeds.length > 0) {
    const hostResults = await mapLimit(uniqueEmbeds.slice(0, 6), 4, async (embed) => {
      const resStreams = await extractStreamsFromEmbed(embed.url, {
        referer: finalPlayerUrl,
        language: embed.language || langHint,
        timeoutMs: 8000,
      });
      return resStreams.map((s) => ({
        ...s,
        provider: providerName,
        language:
          s.language && s.language !== 'No identificado'
            ? s.language
            : embed.language || langString(langHint) || 'No identificado',
        quality: s.quality || embed.quality || '',
      }));
    });
    streams.push(...fulfilledValues(hostResults));
  }

  return streams;
}

export async function searchMovieMasterCatalog(
  media,
  { catalogBaseUrl = MOVIE_MASTER_BASE_URL, timeoutMs = 8000, cookie = '' } = {},
) {
  const queries = [];
  for (const q of mediaTitlePool(media)) {
    const clean = String(q || '')
      .replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '')
      .replace(/\s+(?:19|20)\d{2}\s*$/g, '')
      .replace(/[:\-–—]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean && !queries.some((x) => normalizeText(x) === normalizeText(clean))) queries.push(clean);
  }
  if (!queries.length) return [];

  const byUrl = new Map();
  const consider = (item) => {
    const { score, titleScore } = scoreSearchCandidate(item, media);
    // Require a genuine title match; type/year alone must never qualify.
    if (titleScore < 45 || score < 55) return;
    const prev = byUrl.get(item.url);
    if (!prev || score > prev.score || (score === prev.score && titleScore > prev.titleScore)) {
      byUrl.set(item.url, { ...item, score, titleScore });
    }
  };
  const hasConfidentHit = () => {
    for (const c of byUrl.values()) {
      if (c.type !== media.type) continue;
      if (c.titleScore >= 95) return true;
      if (c.titleScore >= 70 && media.year && c.year === Number(media.year)) return true;
    }
    return false;
  };

  for (const query of queries.slice(0, 4)) {
    // 1. Fast, unpolluted JSON search endpoint (`/api/suggest?q=...`) shipped by MovieMaster CMS.
    const suggestHeaders = buildApiHeaders({
      Accept: 'application/json',
      Referer: `${catalogBaseUrl}/`,
      ...(cookie ? { Cookie: cookie } : {}),
    });
    const suggestRes = await fetchJson(`${catalogBaseUrl}/api/suggest?q=${encodeURIComponent(query)}`, {
      headers: suggestHeaders,
      timeoutMs: Math.min(timeoutMs, 4500),
      retries: 0,
    });
    if (suggestRes.ok && suggestRes.data && typeof suggestRes.data === 'object') {
      for (const item of parseMovieMasterSuggest(suggestRes.data, catalogBaseUrl)) {
        consider(item);
      }
      if (hasConfidentHit()) break;
    }

    // 2. Full HTML search page fallback (`/search?q=...`).
    const htmlHeaders = buildBrowserHeaders({
      Referer: `${catalogBaseUrl}/`,
      ...(cookie ? { Cookie: cookie } : {}),
    });
    const res = await fetchText(`${catalogBaseUrl}/search?q=${encodeURIComponent(query)}`, {
      headers: htmlHeaders,
      timeoutMs,
      retries: 1,
    });
    if (!res.ok || !res.text) continue;

    for (const item of parseMovieMasterSearch(res.text, catalogBaseUrl)) {
      consider(item);
    }

    if (hasConfidentHit()) break;
  }

  return [...byUrl.values()].sort((a, b) => b.score - a.score || b.titleScore - a.titleScore);
}

async function resolveCatalogPageStreams(
  pageHtml,
  pageUrl,
  { apiBaseUrl, timeoutMs, cookie = '', expectedTmdbId = '' },
) {
  const collected = [];
  const pushUnique = (list) => {
    for (const s of list) {
      if (s?.url && !collected.some((x) => x.url === s.url)) collected.push(s);
    }
  };

  // 1. Structured MovieMaster CMS + Money Player 2.9 DOM extraction (preserves exact panel languages)
  const pageData = extractMovieMasterPageData(pageHtml, pageUrl, apiBaseUrl);

  // Guard against same-name remakes: if the caller knows the exact numeric TMDB ID
  // and this catalog page explicitly embeds a different TMDB ID, skip the page.
  const expectedTmdb = expectedTmdbId && /^\d+$/.test(String(expectedTmdbId)) ? String(expectedTmdbId) : '';
  if (
    expectedTmdb &&
    pageData.apiTargets.length > 0 &&
    pageData.apiTargets.every((t) => String(t.target?.tmdb || '') !== expectedTmdb)
  ) {
    return [];
  }

  pushUnique(pageData.directStreams);

  // 2. Inline media URLs / JSON source blocks on the page itself
  const inline = extractFromMovieMasterPlayerText(pageHtml, pageUrl);
  pushUnique(inline.directStreams);

  // 3. Official MovieMaster API player targets (`api-player.js`: pass -> /servers -> /video, or iframe fallback)
  if (pageData.apiTargets.length > 0) {
    const apiResults = await mapLimit(pageData.apiTargets.slice(0, 3), 2, async (apiTarget) => {
      if (apiTarget.passUrl) {
        const pass = await fetchSitePass(apiTarget.passUrl, pageUrl, { timeoutMs, cookie });
        if (pass) {
          const directApi = await resolveMovieMasterApiServers(
            {
              apiOrigin: apiTarget.origin,
              target: apiTarget.target,
              pmPass: pass,
              passUrl: apiTarget.passUrl,
              pageUrl,
              referer: pageUrl,
            },
            { timeoutMs: Math.min(timeoutMs, 9000), cookie, langHint: apiTarget.langHint },
          );
          if (directApi.handled && directApi.streams.length > 0) {
            return directApi.streams;
          }
          // Fallback if the upstream player serves inline sources / PM_UI from the iframe HTML
          return resolvePlayerUrl(appendQueryParam(apiTarget.playerUrl, 'pass', pass), {
            referer: pageUrl,
            langHint: apiTarget.langHint,
            timeoutMs: Math.min(timeoutMs, 8000),
            cookie,
          });
        }
      }
      return resolvePlayerUrl(apiTarget.playerUrl, {
        referer: pageUrl,
        langHint: apiTarget.langHint,
        timeoutMs: Math.min(timeoutMs, 8000),
        cookie,
      });
    });
    pushUnique(fulfilledValues(apiResults));
  }

  // 4. Local Money Player resolver sources (`GET {cfg.api}{data-source}`)
  let resolvedByMp = new Set();
  if (pageData.mpConfig?.api && pageData.moneyPlayerSources.length > 0) {
    const mpRes = await resolveMoneyPlayerSources(
      pageData.mpConfig,
      pageData.moneyPlayerSources,
      pageUrl,
      { timeoutMs: Math.min(timeoutMs, 7000), cookie },
    );
    pushUnique(mpRes.streams);
    resolvedByMp = mpRes.resolvedEmbedUrls;
  }

  // 5. External host embeds (only those not already resolved by Money Player)
  const externalEmbeds = [];
  const seenExternal = new Set();
  for (const emb of [...pageData.embeds, ...inline.embedUrls]) {
    if (!emb?.url || seenExternal.has(emb.url) || resolvedByMp.has(emb.url)) continue;
    const isMmApi =
      isMovieMasterDomain(emb.url, apiBaseUrl) ||
      (pageData.mpConfig?.papi && emb.url.startsWith(`${pageData.mpConfig.papi}/`));
    if (isMmApi && parseEmbedTarget(emb.url)) continue;
    seenExternal.add(emb.url);
    externalEmbeds.push(emb);
  }

  if (externalEmbeds.length > 0) {
    const embedResults = await mapLimit(externalEmbeds.slice(0, 6), 4, async (emb) => {
      if (isMovieMasterDomain(emb.url, apiBaseUrl)) {
        const urlToOpen = emb.passUrl
          ? appendQueryParam(emb.url, 'pass', await fetchSitePass(emb.passUrl, pageUrl, { timeoutMs, cookie }))
          : emb.url;
        return resolvePlayerUrl(urlToOpen, {
          referer: pageUrl,
          langHint: emb.language,
          timeoutMs: 8000,
          cookie,
        });
      }
      const res = await extractStreamsFromEmbed(emb.url, {
        referer: pageUrl,
        language: emb.language,
        timeoutMs: 8000,
      });
      return res.map((s) => ({
        ...s,
        provider: 'MovieMaster',
        language: s.language && s.language !== 'No identificado' ? s.language : emb.language || 'No identificado',
        quality: s.quality || emb.quality || '',
      }));
    });
    pushUnique(fulfilledValues(embedResults));
  }

  return collected;
}

export async function resolveMovieMasterStreams(media, config = {}) {
  const catalogBaseUrl = String(config.moviemasterBaseUrl || MOVIE_MASTER_BASE_URL).replace(/\/+$/, '');
  const apiBaseUrl = String(config.moviemasterApiUrl || API_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = config.providerTimeoutMs || 15_000;

  const collected = [];

  // 1. Direct official MovieMaster player via TMDB ID (with iframe headers).
  //    Works immediately against self-hosted / unauthenticated player endpoints;
  //    when the public API requires a site-signed `pass`, step 2 acquires it via the catalog site.
  if (media.tmdbId && /^\d+$/.test(String(media.tmdbId))) {
    if (media.type !== 'series' || (Number.isInteger(media.season) && Number.isInteger(media.episode))) {
      const playerUrl =
        media.type === 'series'
          ? `${apiBaseUrl}/e/tv/${media.tmdbId}/${media.season}/${media.episode}`
          : `${apiBaseUrl}/e/movie/${media.tmdbId}`;

      const directPlayerStreams = await resolvePlayerUrl(playerUrl, {
        referer: `${catalogBaseUrl}/`,
        timeoutMs: Math.min(timeoutMs, 8000),
      });
      collected.push(...directPlayerStreams);
    }
  }

  // 2. Catalog + site-signed `pass` / Money Player 2.9 resolution via MovieMaster CMS.
  if (collected.length === 0) {
    const candidates = await searchMovieMasterCatalog(media, {
      catalogBaseUrl,
      timeoutMs: Math.min(timeoutMs, 7000),
    });
    for (const best of candidates.slice(0, 2)) {
      let targetUrl = best.url;
      let seriesReferer = `${catalogBaseUrl}/`;
      if (media.type === 'series') {
        if (!Number.isInteger(media.season) && media.season !== 0) break;
        if (!Number.isInteger(media.episode)) break;
        const seriesRes = await fetchText(best.url, {
          headers: buildBrowserHeaders({ Referer: `${catalogBaseUrl}/` }),
          timeoutMs: Math.min(timeoutMs, 7000),
        });
        const seriesBase = seriesRes.url || best.url;
        const epUrl =
          seriesRes.ok && seriesRes.text
            ? findMovieMasterEpisode(seriesRes.text, seriesBase, media.season, media.episode)
            : null;
        targetUrl = epUrl || movieMasterEpisodeUrl(seriesBase, media.season, media.episode);
        seriesReferer = seriesBase;
      }

      const pageRes = await fetchText(targetUrl, {
        headers: buildBrowserHeaders({ Referer: seriesReferer }),
        timeoutMs: Math.min(timeoutMs, 8000),
      });
      if (!pageRes.ok || !pageRes.text) continue;

      const pageStreams = await resolveCatalogPageStreams(
        pageRes.text,
        pageRes.url || targetUrl,
        { apiBaseUrl, timeoutMs, cookie: '', expectedTmdbId: media.tmdbId },
      );
      collected.push(...pageStreams);

      if (collected.length > 0) break;
    }
  }

  return collected;
}
