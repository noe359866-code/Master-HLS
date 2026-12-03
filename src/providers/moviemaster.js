import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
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

function isBlockedHostUrl(url) {
  if (!url || isBlacklistedUrl(url)) return true;
  return /mega\.nz|1fichier|rapidgator|turbobit|nitroflare|upstore|mediafire|katfile/i.test(url);
}

function langString(raw) {
  if (!raw) return '';
  return normalizeLanguage(raw).code;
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

/** Fuzzy title similarity (0-100) between two already-normalized strings. */
export function titleSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 100;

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

  return Math.max(contain, jaccard);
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

function parseEmbedTarget(playerUrl) {
  try {
    const u = new URL(playerUrl);
    const parts = u.pathname.split('/').filter(Boolean);
    const idx = parts.findIndex((p) => p === 'e' || p === 'embed');
    if (idx < 0 || !parts[idx + 2]) return null;
    const kind = parts[idx + 1] === 'tv' ? 'tv' : parts[idx + 1] === 'movie' ? 'movie' : null;
    const tmdb = parts[idx + 2];
    if (!kind || !/^\d+$/.test(tmdb)) return null;
    return {
      type: kind,
      tmdb,
      season: kind === 'tv' ? Number(parts[idx + 3]) || 1 : null,
      episode: kind === 'tv' ? Number(parts[idx + 4]) || 1 : null,
    };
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

function mapServerLang(rawLang, fallback = 'Latino') {
  const up = String(rawLang || '').trim().toUpperCase();
  if (up === 'LAT' || up === 'LATINO') return 'Latino';
  if (up === 'ESP' || up === 'CAST' || up === 'CASTELLANO') return 'Castellano';
  if (up === 'SUB' || up === 'SUBTITULADO' || up === 'ENG') return 'Subtitulado';
  return langString(rawLang) || fallback;
}

const LANG_ORDER = ['Latino', 'Castellano', 'Subtitulado'];

async function resolvePmUiProtocol(
  html,
  playerUrl,
  { timeoutMs = 8000, cookie = '', providerName = 'MovieMaster', langHint = '' } = {},
) {
  const pmUi = extractPmUiToken(html);
  const pmPass = !pmUi ? extractPmPassToken(html) : '';
  const target = parseEmbedTarget(playerUrl);
  if ((!pmUi && !pmPass) || !target) return [];

  const origin = getOrigin(playerUrl) || API_BASE_URL;
  const mediaParams = buildMediaParams(target);
  const tokenParam = pmUi ? `ui=${encodeURIComponent(pmUi)}` : `pass=${encodeURIComponent(pmPass)}`;
  const apiHeaders = buildApiHeaders({
    Referer: playerUrl,
    Origin: origin,
    ...(cookie ? { Cookie: cookie } : {}),
  });

  const serversUrl = `${origin}/servers?${mediaParams}&${tokenParam}`;
  const serversRes = await fetchJson(serversUrl, {
    headers: apiHeaders,
    timeoutMs: Math.min(timeoutMs, 6000),
    retries: 1,
  });
  const rawServers = Array.isArray(serversRes.data?.servers) ? serversRes.data.servers : [];
  if (rawServers.length === 0) return [];

  // Prefer direct servers over proxy/wrapped ones, ordered LAT -> ESP -> SUB.
  const valid = [];
  const seenIds = new Set();
  for (const s of rawServers) {
    const id = String(s?.id || '').trim();
    if (!id || seenIds.has(id)) continue;
    if (s?.type && !/^(?:hls|mp4)$/i.test(String(s.type))) continue;
    seenIds.add(id);
    const language = mapServerLang(s.lang, langString(langHint) || 'Latino');
    const langRank = LANG_ORDER.indexOf(language);
    const penalty = (s.mode === 'proxy' ? 2 : 0) + (s.detras ? 1 : 0);
    valid.push({
      id,
      language,
      quality: String(s.quality || s.res || ''),
      declaredType: String(s.type || 'hls'),
      weight: (langRank >= 0 ? langRank : 9) * 10 + penalty,
    });
  }
  valid.sort((a, b) => a.weight - b.weight);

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
    Referer: `${origin}/`,
    Origin: origin,
    ...(cookie ? { Cookie: cookie } : {}),
  });

  const resolved = await mapLimit(picked, 3, async (srv) => {
    const extraToken = !pmUi && pmPass ? `&pass=${encodeURIComponent(pmPass)}` : '';
    const videoEndpoint = `${origin}/video?${mediaParams}&embed=${encodeURIComponent(srv.id)}&noiframe=1&r=1${extraToken}`;
    const videoRes = await fetchJson(videoEndpoint, {
      headers: videoHeaders,
      timeoutMs: Math.min(timeoutMs, 6000),
      retries: 1,
    });
    if (!videoRes.ok || !videoRes.data) return [];

    const rawUrl = String(
      videoRes.data.url || videoRes.data.file || videoRes.data.stream || videoRes.data.src || '',
    ).trim();
    if (!rawUrl || isBlockedHostUrl(rawUrl)) return [];

    const format = classifyMediaUrl(rawUrl, videoRes.data.type || srv.declaredType);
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

  return fulfilledValues(resolved);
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
 * (and prefixes series with "Serie"). Recover just the title.
 */
export function cleanCardTitle(raw, fallback = '') {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return fallback;
  // The "Serie"/"Película" badge is glued to the title (no space); only strip it
  // when an uppercase/digit (the real title's start) follows, so "Series…" survives.
  t = t.replace(/^(?:Serie|Pel[ií]cula)\s*(?=[A-ZÁÉÍÓÚÑ0-9])/, '').trim();
  // The title always precedes the rating percentage.
  const pct = t.search(/\d{1,3}\s*%/);
  if (pct > 0) t = t.slice(0, pct).trim();
  // Strip a trailing year glued to a duration / season count (e.g. "19992h 11m", "20211 temporada").
  t = t.replace(/\s*(?:19|20)\d{2}\s*(?:\d{1,2}\s*h\s*\d{1,2}\s*m|\d{1,2}\s*m|\d+\s*temporadas?)?\s*$/i, '').trim();
  if (t.length < 2) return fallback || t;
  return t;
}

export function parseMovieMasterSearch(html, baseUrl = MOVIE_MASTER_BASE_URL) {
  const $ = cheerio.load(html);
  const results = [];
  const seen = new Set();

  $('a[href*="/movie/"], a[href*="/series/"]').each((_, el) => {
    const rawHref = $(el).attr('href') || '';
    if (/\/season\/\d+\/episode\/\d+/i.test(rawHref)) return;
    const url = resolveUrl(baseUrl, rawHref);
    if (!url || seen.has(url)) return;
    // Ignore in-page anchors (#watch / #trailer) and taxonomy links.
    if (/\/(?:year|genre|person|movies|series)\/?$/i.test(rawHref) && !/\/(?:movie|series)\/[^/]+/i.test(rawHref)) return;
    seen.add(url);

    const type = /\/series\//i.test(url) ? 'series' : 'movie';
    const slugTitle = slugToTitle(url);
    const card = $(el).closest('article, .card, .group, li, div');
    const rawText = $(el).text().replace(/\s+/g, ' ').trim();

    const heading = $(el).find('h2, h3, h4, [class*="title" i]').first().text().trim();
    const attrTitle = $(el).attr('title')?.trim() || $(el).attr('aria-label')?.trim() || '';
    const imgAlt = $(el).find('img[alt]').first().attr('alt')?.trim() || '';
    const title = (heading || attrTitle || imgAlt || cleanCardTitle(rawText, slugTitle) || slugTitle)
      .replace(/\s*\(\d{4}\)\s*$/, '')
      .trim();
    if (!title && !slugTitle) return;

    // Year: movie slug is authoritative; otherwise read it from the card text
    // (handles both a standalone "2013" and a glued "20211 temporada").
    const durYear = rawText.match(/((?:19|20)\d{2})(?=\d{1,2}\s*h|\d{1,2}\s*m|\d+\s*temporada)/i);
    const textYear = `${title} ${card.text()}`.match(/\b(19\d{2}|20\d{2})\b/);
    const year = slugYear(url) || (durYear ? Number(durYear[1]) : null) || (textYear ? Number(textYear[1]) : null);

    results.push({ url, title: title || slugTitle, slugTitle, year, type });
  });

  return results;
}

function mediaTitlePool(media) {
  return [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])].filter(Boolean);
}

/**
 * Locate the canonical episode permalink on a series/season page.
 * MovieMaster uses `/series/<slug>/season/<s>/episode/<e>`; matching the exact
 * numbers (with a boundary so episode 1 never matches episode 10) is far more
 * reliable than blindly concatenating the path.
 */
export function findMovieMasterEpisode(html, baseUrl, season, episode) {
  const s = Number(season);
  const e = Number(episode);
  if (!Number.isInteger(s) || !Number.isInteger(e)) return null;
  const $ = cheerio.load(String(html || ''));
  const re = new RegExp(`/season/${s}/episode/${e}(?:[/?#]|$)`, 'i');
  let found = null;
  $('a[href*="/season/"]').each((_, el) => {
    if (found) return;
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (href && re.test(href)) found = href.split('#')[0];
  });
  return found;
}

/** Build the episode URL directly when the series page does not list it. */
export function movieMasterEpisodeUrl(seriesUrl, season, episode) {
  return `${String(seriesUrl || '').replace(/\/+$/, '')}/season/${Number(season)}/episode/${Number(episode)}`;
}

/**
 * Score a catalog candidate. Returns { score, titleScore } where titleScore is
 * the pure title match (0-100). Callers MUST gate on titleScore so a candidate
 * can never qualify on type/year alone (the old +45 type-only bug).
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

function inferLangFromContext(text, fallback = 'Latino') {
  const s = String(text || '').toLowerCase();
  if (/\b(esp|castellano|es-es|espa[nñ]ol)\b/i.test(s)) return 'Castellano';
  if (/\b(sub|subtitulado|vose|eng|english)\b/i.test(s)) return 'Subtitulado';
  if (/\b(lat|latino)\b/i.test(s)) return 'Latino';
  return fallback;
}

export function extractMovieMasterPageEmbeds(html, pageUrl) {
  const $ = cheerio.load(html);
  const embeds = [];
  const seen = new Set();

  function addEmbed(rawUrl, langHint = '', qualityHint = '') {
    const url = resolveUrl(pageUrl, String(rawUrl || '').trim());
    if (!url || seen.has(url) || isBlockedHostUrl(url)) return;
    seen.add(url);
    embeds.push({
      url,
      language: langString(langHint) || inferLangFromContext(langHint, ''),
      quality: detectQuality(url, qualityHint),
    });
  }

  $('iframe[src], iframe[data-src]').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    const ctx = `${$(el).attr('title') || ''} ${$(el).parent().text() || ''}`;
    addEmbed(src, ctx);
  });

  $('[data-embed], [data-url], [data-src], [data-iframe], [data-player]').each((_, el) => {
    const $el = $(el);
    const val =
      $el.attr('data-embed') ||
      $el.attr('data-url') ||
      $el.attr('data-src') ||
      $el.attr('data-iframe') ||
      $el.attr('data-player');
    if (val && /^(?:https?:)?\/\//i.test(val)) {
      const lang = $el.attr('data-lang') || $el.text();
      const quality = $el.attr('data-quality') || $el.text();
      addEmbed(val, lang, quality);
    } else if (val && /<iframe/i.test(val)) {
      const srcMatch = val.match(/src\s*=\s*["']([^"']+)["']/i);
      if (srcMatch) {
        const lang = $el.attr('data-lang') || (srcMatch[1].match(/[?&]lang=([A-Z]+)/i)?.[1] ?? '') || $el.text();
        addEmbed(srcMatch[1], lang, $el.attr('data-quality') || '');
      }
    }
  });

  for (const m of String(html || '').matchAll(/https?:\/\/(?:api(?:-encrypted)?\.)?moviemaster\.lat\/(?:e|embed)\/(?:movie|tv)\/[^"'\s<>\\]+/gi)) {
    addEmbed(m[0], '');
  }

  return embeds;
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
        language: langString(context.language) || 'Latino',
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
      quality: node.quality || node.label || node.res || node.resolution || context.quality || '',
    };
    for (const [k, v] of Object.entries(node)) {
      const keyCtx = /^(LAT|ESP|SUB|latino|castellano|subtitulado)$/i.test(k)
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
    const normalized = chunk.replace(/\\\//g, '/').replace(/\\u002F/gi, '/');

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
          language: inferLangFromContext(ctx, langString(langHint) || 'Latino'),
          quality: detectQuality(url, ctx),
          headers: { Referer: `${origin}/`, Origin: origin },
        });
      }
    }

    // Embedded JSON blocks inside <script> tags
    for (const jsonMatch of normalized.matchAll(/(?:sources|servers|streams|options|playlist)\s*[:=]\s*(\[[\s\S]{5,8000}?\]|\{[\s\S]{5,8000}?\})\s*[;<\n]/gi)) {
      try {
        const parsed = JSON.parse(jsonMatch[1]);
        collectStreamsFromObject(parsed, { language: langHint, quality: '' }, out, seen, playerUrl);
      } catch {
        // Ignore non-JSON JS literals
      }
    }

    // Script JSON-like objects: {"url":"...","lang":"LAT"}
    for (const objMatch of normalized.matchAll(/\{[^{}]{10,500}"(?:url|file|src|stream|hls|mp4)"\s*:\s*"[^"]+"[^{}]{0,300}\}/gi)) {
      try {
        const parsed = JSON.parse(objMatch[0]);
        collectStreamsFromObject(parsed, { language: langHint, quality: '' }, out, seen, playerUrl);
      } catch {
        // Ignore
      }
    }

    // Player API fetch paths (e.g. /api/sources/..., /api/stream/..., /api/e/...)
    for (const apiMatch of normalized.matchAll(/["']((?:https?:\/\/api\.moviemaster\.lat)?\/api\/[^"'\s<>]{3,160})["']/gi)) {
      const apiUrl = resolveUrl(playerUrl, apiMatch[1]);
      if (apiUrl && !seen.has(`api:${apiUrl}`)) {
        seen.add(`api:${apiUrl}`);
        out.apiUrls.push(apiUrl);
      }
    }
  }

  // Also parse HTML <video>/<source>/<iframe> tags if HTML
  if (/<[a-z][\s\S]*>/i.test(String(text || ''))) {
    const $ = cheerio.load(String(text));
    $('video source[src], video[src], source[src]').each((_, el) => {
      const src = resolveUrl(playerUrl, $(el).attr('src') || '');
      const format = classifyMediaUrl(src);
      if (src && format && !seen.has(src)) {
        seen.add(src);
        out.directStreams.push({
          url: src,
          format,
          host: 'MovieMaster',
          provider: 'MovieMaster',
          language: langString($(el).attr('label') || langHint) || 'Latino',
          quality: detectQuality(src, $(el).attr('size') || $(el).attr('label') || ''),
          headers: { Referer: `${origin}/`, Origin: origin },
        });
      }
    });

    $('iframe[src], iframe[data-src]').each((_, el) => {
      const src = resolveUrl(playerUrl, $(el).attr('src') || $(el).attr('data-src') || '');
      if (src && !isMovieMasterDomain(src) && !isBlockedHostUrl(src) && !seen.has(`embed:${src}`)) {
        seen.add(`embed:${src}`);
        out.embedUrls.push({
          url: src,
          language: langString(langHint) || '',
          quality: '',
        });
      }
    });
  }

  return out;
}

function sameHostname(a, b) {
  try {
    return new URL(a).hostname.toLowerCase() === new URL(b).hostname.toLowerCase();
  } catch {
    return false;
  }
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

  const extracted = extractFromMovieMasterPlayerText(res.text, res.url || playerUrl);
  const streams = extracted.directStreams.map((s) => ({ ...s, provider: providerName }));

  // Real MovieMaster player protocol: window.PM_UI -> GET /servers -> GET /video
  const pmUiStreams = await resolvePmUiProtocol(res.text, res.url || playerUrl, {
    timeoutMs,
    cookie,
    providerName,
    langHint,
  });
  for (const s of pmUiStreams) {
    if (!streams.some((existing) => existing.url === s.url)) streams.push(s);
  }

  // Follow any discovered internal JSON/API endpoints
  for (const apiUrl of extracted.apiUrls.slice(0, 4)) {
    const apiHeaders = buildApiHeaders({ Referer: res.url || playerUrl, Origin: getOrigin(res.url || playerUrl) });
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
      collectStreamsFromObject(apiRes.data, { language: langHint, quality: '' }, tmp, new Set(), res.url || playerUrl);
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
    // One dead embed must not kill the whole provider: isolate failures.
    const hostResults = await mapLimit(uniqueEmbeds.slice(0, 6), 4, async (embed) => {
      const resStreams = await extractStreamsFromEmbed(embed.url, {
        referer: res.url || playerUrl,
        language: embed.language || langHint,
        timeoutMs: 8000,
      });
      return resStreams.map((s) => ({
        ...s,
        provider: providerName,
        language: s.language || embed.language || langString(langHint) || 'Latino',
        quality: s.quality || embed.quality || '',
      }));
    });
    streams.push(...fulfilledValues(hostResults));
  }

  return streams;
}

export async function searchMovieMasterCatalog(media, { catalogBaseUrl = MOVIE_MASTER_BASE_URL, timeoutMs = 8000, cookie = '' } = {}) {
  const queries = [];
  for (const q of mediaTitlePool(media)) {
    const clean = String(q || '')
      .replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '') // "(2001)"
      .replace(/\s+(?:19|20)\d{2}\s*$/g, '') // trailing " 2001"
      .replace(/[:\-–—]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean && !queries.some((x) => normalizeText(x) === normalizeText(clean))) queries.push(clean);
  }
  if (!queries.length) return [];

  const candidates = [];
  const seen = new Set();

  for (const query of queries.slice(0, 4)) {
    const headers = buildBrowserHeaders({ Referer: `${catalogBaseUrl}/` });
    if (cookie) headers.Cookie = cookie;
    const res = await fetchText(`${catalogBaseUrl}/search?q=${encodeURIComponent(query)}`, {
      headers,
      timeoutMs,
      retries: 1,
    });
    if (!res.ok || !res.text) continue;

    for (const item of parseMovieMasterSearch(res.text, catalogBaseUrl)) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      const { score, titleScore } = scoreSearchCandidate(item, media);
      // Require a genuine title match; type/year alone must never qualify.
      if (titleScore >= 45 && score >= 55) candidates.push({ ...item, score, titleScore });
    }

    // Stop as soon as we have a confident, type-correct exact-title hit.
    if (candidates.some((c) => c.titleScore >= 95 && c.type === media.type)) break;
  }

  return candidates.sort((a, b) => b.score - a.score || b.titleScore - a.titleScore);
}

export async function resolveMovieMasterStreams(media, config = {}) {
  const catalogBaseUrl = String(config.moviemasterBaseUrl || MOVIE_MASTER_BASE_URL).replace(/\/+$/, '');
  const apiBaseUrl = String(config.moviemasterApiUrl || API_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = config.providerTimeoutMs || 15_000;

  const collected = [];

  // 1. Direct official MovieMaster player via TMDB ID (with iframe headers)
  if (media.tmdbId && /^\d+$/.test(String(media.tmdbId))) {
    if (media.type !== 'series' || (Number.isInteger(media.season) && Number.isInteger(media.episode))) {
      const playerUrl =
        media.type === 'series'
          ? `${apiBaseUrl}/e/tv/${media.tmdbId}/${media.season}/${media.episode}`
          : `${apiBaseUrl}/e/movie/${media.tmdbId}`;

      const directPlayerStreams = await resolvePlayerUrl(playerUrl, {
        referer: `${apiBaseUrl}/`,
        timeoutMs: Math.min(timeoutMs, 10_000),
      });
      collected.push(...directPlayerStreams);
    }
  }

  // 2. Fallback / supplement via demo.moviemaster.lat catalog pages.
  //    Try the best-scoring matches in order until one yields playable streams.
  if (collected.length === 0) {
    const candidates = await searchMovieMasterCatalog(media, { catalogBaseUrl, timeoutMs: Math.min(timeoutMs, 7000) });
    for (const best of candidates.slice(0, 2)) {
      let targetUrl = best.url;
      let seriesReferer = `${catalogBaseUrl}/`;
      if (media.type === 'series') {
        if (!Number.isInteger(media.season) || !Number.isInteger(media.episode)) break;
        // Open the series page and locate the exact episode permalink; fall back
        // to the canonical path when the requested season is not the one listed.
        const seriesRes = await fetchText(best.url, {
          headers: buildBrowserHeaders({ Referer: `${catalogBaseUrl}/` }),
          timeoutMs: Math.min(timeoutMs, 7000),
        });
        const seriesBase = seriesRes.url || best.url;
        const epUrl = seriesRes.ok && seriesRes.text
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

      const inline = extractFromMovieMasterPlayerText(pageRes.text, pageRes.url || targetUrl);
      collected.push(...inline.directStreams);

      const pageEmbeds = extractMovieMasterPageEmbeds(pageRes.text, pageRes.url || targetUrl);
      for (const emb of inline.embedUrls) {
        if (!pageEmbeds.some((p) => p.url === emb.url)) pageEmbeds.push(emb);
      }

      const embedResults = await mapLimit(pageEmbeds.slice(0, 6), 4, async (emb) => {
        if (isMovieMasterDomain(emb.url, apiBaseUrl)) {
          return resolvePlayerUrl(emb.url, {
            referer: pageRes.url || targetUrl,
            langHint: emb.language,
            timeoutMs: 8000,
          });
        }
        const res = await extractStreamsFromEmbed(emb.url, {
          referer: pageRes.url || targetUrl,
          language: emb.language,
          timeoutMs: 8000,
        });
        return res.map((s) => ({
          ...s,
          provider: 'MovieMaster',
          language: s.language || emb.language || 'Latino',
          quality: s.quality || emb.quality || '',
        }));
      });
      collected.push(...fulfilledValues(embedResults));

      if (collected.length > 0) break;
    }
  }

  return collected;
}
