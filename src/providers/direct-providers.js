import { extractMediaUrlsFromText } from '../extractors/hosts.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { SIGNED_URL_SAFETY_MARGIN_MS, isSignedUrlExpired, signedUrlExpiryMs } from '../utils/signed-url.js';
import {
  UNKNOWN_LANGUAGE,
  dedupeMediaCandidates,
  directMediaId,
  mediaCandidate,
  providerAllowUrl,
} from './media-candidate.js';

const VIXSRC_BASE = 'https://vixsrc.to';
const RGSHOWS_BASE = 'https://api.rgshows.ru';
const RGSHOWS_REFERER = 'https://www.rgshows.ru/';
const VIDZEE_BASE = 'https://player.vidzee.wtf';
const VIDZEE_REFERER = 'https://core.vidzee.wtf/';
const UNSIGNED_DIRECT_CACHE_TTL_MS = 5 * 60 * 1000;

function normalizedBase(value, fallback) {
  return String(value || fallback).replace(/\/+$/, '');
}

function normalizedReferer(value, fallback) {
  try {
    const url = new URL(String(value || fallback));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return fallback;
    return `${url.origin}/`;
  } catch {
    return fallback;
  }
}

/** Read a balanced JS object literal without evaluating any of its contents. */
export function readBalancedJsObject(text, start) {
  const source = String(text || '');
  if (start < 0 || source[start] !== '{') return '';
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  return '';
}

function jsStringProperty(block, name) {
  const escapedName = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(block || '').match(new RegExp(`["']?${escapedName}["']?\\s*:\\s*(["'])(.*?)\\1`, 'i'));
  if (!match) return '';
  return match[2]
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\x26/gi, '&')
    .trim();
}

export function buildVixSrcUrl(media, baseUrl = VIXSRC_BASE) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target) return null;
  const base = normalizedBase(baseUrl, VIXSRC_BASE);
  return target.type === 'movie'
    ? `${base}/movie/${target.id}`
    : `${base}/tv/${target.id}/${target.season}/${target.episode}`;
}

function vixSrcCandidate(rawUrl, pageUrl, { quality = '', format = 'hls', allowUrl, now = Date.now() } = {}) {
  const url = resolveUrl(pageUrl, rawUrl);
  if (!url || isSignedUrlExpired(url, now, SIGNED_URL_SAFETY_MARGIN_MS)) return null;
  if (allowUrl) {
    try { if (!allowUrl(url)) return null; } catch { return null; }
  }
  return mediaCandidate(url, {
    baseUrl: pageUrl,
    provider: 'VixSrc',
    referer: pageUrl,
    quality,
    format,
    allowUrl,
    unsignedCacheTtlMs: UNSIGNED_DIRECT_CACHE_TTL_MS,
    now,
  });
}

function hasVixSrcSignature(rawUrl, now) {
  try {
    const url = new URL(rawUrl);
    const token = url.searchParams.get('token') || '';
    return /^[a-z0-9_-]{8,256}$/i.test(token)
      && signedUrlExpiryMs(url.href) !== null
      && !isSignedUrlExpired(url.href, now, SIGNED_URL_SAFETY_MARGIN_MS);
  } catch {
    return false;
  }
}

/**
 * Parse both VixSrc forms seen in fixtures: `/playlist/{id}` plus token fields,
 * and an already-direct signed `.m3u8`. Existing query parameters are preserved.
 */
export function parseVixSrcPage(html, pageUrl, { now = Date.now(), allowUrl } = {}) {
  const marker = String(html || '').search(/window\.masterPlaylist\s*=\s*\{/i);
  if (marker < 0) {
    return dedupeMediaCandidates(extractMediaUrlsFromText(html, pageUrl)
      .filter((media) => hasVixSrcSignature(media.url, now))
      .map((media) => vixSrcCandidate(media.url, pageUrl, { quality: media.quality, format: media.format, allowUrl, now })));
  }

  const brace = String(html).indexOf('{', marker);
  const block = readBalancedJsObject(html, brace);
  const rawUrl = jsStringProperty(block, 'url');
  const token = jsStringProperty(block, 'token');
  const expires = jsStringProperty(block, 'expires');
  if (!rawUrl || !/^[a-z0-9_-]{8,256}$/i.test(token) || !/^\d{10,13}$/.test(expires)) return [];

  let playlist;
  try {
    playlist = new URL(resolveUrl(pageUrl, rawUrl) || '');
  } catch {
    return [];
  }
  if (!/\.m3u8$/i.test(playlist.pathname)) {
    if (!/\/playlist\/[^/]+\/?$/i.test(playlist.pathname)) return [];
    playlist.pathname = `${playlist.pathname.replace(/\/+$/, '')}.m3u8`;
  }
  // Set only the contract fields; never add lang=en or discard existing params.
  playlist.searchParams.set('token', token);
  playlist.searchParams.set('expires', expires);
  playlist.searchParams.set('h', '1');
  if (isSignedUrlExpired(playlist.href, now, SIGNED_URL_SAFETY_MARGIN_MS)) return [];
  return [vixSrcCandidate(playlist.href, pageUrl, { allowUrl, now })].filter(Boolean);
}

export async function resolveVixSrcStreams(media, config = {}, { observe } = {}) {
  const baseUrl = normalizedBase(config.vixsrcBaseUrl, VIXSRC_BASE);
  const pageUrl = buildVixSrcUrl(media, baseUrl);
  if (!pageUrl) return [];
  const timeoutMs = Math.min(config.providerTimeoutMs || 12_000, 8000);
  const fetchAllow = providerAllowUrl(config, baseUrl, ['catalog', 'player', 'api'], 'vixsrc');
  if (!fetchAllow(pageUrl)) return [];
  const page = await fetchText(pageUrl, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs,
    retries: 0,
    acceptUrl: fetchAllow,
  });
  if (!page.ok || !page.text) {
    observe?.({ stage: 'player', matched: false });
    return [];
  }
  const streams = parseVixSrcPage(page.text, page.url || pageUrl, {
    allowUrl: providerAllowUrl(config, baseUrl, ['video'], 'vixsrc'),
  });
  observe?.({ stage: 'player', matched: streams.length > 0, entries: streams.length });
  return streams;
}

export function buildRgShowsApiUrl(media, baseUrl = RGSHOWS_BASE) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target) return null;
  const base = normalizedBase(baseUrl, RGSHOWS_BASE);
  return target.type === 'movie'
    ? `${base}/main/movie/${target.id}`
    : `${base}/main/tv/${target.id}/${target.season}/${target.episode}`;
}

export function parseRgShowsPayload(payload, {
  baseUrl = RGSHOWS_BASE,
  referer = RGSHOWS_REFERER,
  allowUrl,
} = {}) {
  const stream = payload?.stream;
  const rawUrl = stream?.url;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return [];
  let declaredType = stream?.format || stream?.mime || stream?.contentType || stream?.type || '';
  try {
    const resolved = resolveUrl(baseUrl, rawUrl);
    if (!resolved) return [];
    const parsed = new URL(resolved);
    // RgShows must not become an alias that recursively calls VidZee.
    if (parsed.hostname.toLowerCase().split('.').includes('vidzee')) return [];
    if (/\.txt$/i.test(parsed.pathname)) declaredType = 'hls';
  } catch { /* mediaCandidate performs the definitive validation. */ }
  return [mediaCandidate(rawUrl, {
    baseUrl,
    provider: 'RgShows',
    referer,
    origin: getOrigin(referer),
    format: declaredType,
    allowUrl,
    unsignedCacheTtlMs: UNSIGNED_DIRECT_CACHE_TTL_MS,
  })].filter(Boolean);
}

export async function resolveRgShowsStreams(media, config = {}, { observe } = {}) {
  const baseUrl = normalizedBase(config.rgshowsBaseUrl, RGSHOWS_BASE);
  const apiUrl = buildRgShowsApiUrl(media, baseUrl);
  if (!apiUrl) return [];
  const referer = normalizedReferer(config.rgshowsRefererUrl, RGSHOWS_REFERER);
  const fetchAllow = providerAllowUrl(config, baseUrl, ['api', 'catalog'], 'rgshows');
  if (!fetchAllow(apiUrl)) return [];
  const response = await fetchJson(apiUrl, {
    headers: buildApiHeaders({ Referer: referer, Origin: getOrigin(referer) }),
    timeoutMs: Math.min(config.providerTimeoutMs || 12_000, 8000),
    retries: 0,
    acceptUrl: fetchAllow,
  });
  const streams = response.ok ? parseRgShowsPayload(response.data, {
    baseUrl,
    referer,
    allowUrl: providerAllowUrl(config, baseUrl, ['video'], 'rgshows'),
  }) : [];
  observe?.({ stage: 'api', matched: streams.length > 0, entries: streams.length, format: 'json' });
  return streams;
}

export function buildVidZeeApiUrl(media, baseUrl = VIDZEE_BASE, server = 3) {
  const target = directMediaId(media, { allowSeasonZero: false });
  const serverNumber = Number(server);
  if (!target || !Number.isSafeInteger(serverNumber) || serverNumber < 1 || serverNumber > 20) return null;
  try {
    const url = new URL(`${normalizedBase(baseUrl, VIDZEE_BASE)}/api/server`);
    url.searchParams.set('id', target.id);
    url.searchParams.set('sr', String(serverNumber));
    if (target.type === 'series') {
      url.searchParams.set('ss', String(target.season));
      url.searchParams.set('ep', String(target.episode));
    }
    return url.href;
  } catch {
    return null;
  }
}

export function parseVidZeePayload(payload, {
  baseUrl = VIDZEE_BASE,
  referer = VIDZEE_REFERER,
  allowUrl,
} = {}) {
  const entries = Array.isArray(payload?.url)
    ? payload.url
    : (typeof payload?.link === 'string' ? [payload] : []);
  const streams = entries.slice(0, 12).map((entry) => {
    const item = typeof entry === 'string' ? { link: entry } : entry;
    if (!item || typeof item !== 'object') return null;
    const type = String(item.format || item.mime || item.protocol || '').toLowerCase();
    const declaredType = /mpegurl|hls|m3u8/.test(type) ? 'hls'
      : (/matroska|\bmkv\b/.test(type) ? 'mkv' : (/mp4/.test(type) ? 'mp4' : ''));
    return mediaCandidate(item.link || item.url, {
      baseUrl,
      provider: 'VidZee',
      referer,
      quality: item.name || item.quality || item.label || item.type,
      language: item.language || item.lang || UNKNOWN_LANGUAGE,
      format: declaredType,
      allowUrl,
      unsignedCacheTtlMs: UNSIGNED_DIRECT_CACHE_TTL_MS,
    });
  });
  return dedupeMediaCandidates(streams.filter(Boolean));
}

export async function resolveVidZeeStreams(media, config = {}, { observe } = {}) {
  const baseUrl = normalizedBase(config.vidzeeBaseUrl, VIDZEE_BASE);
  const referer = normalizedReferer(config.vidzeeRefererUrl, VIDZEE_REFERER);
  if (!directMediaId(media, { allowSeasonZero: false })) return [];
  const timeoutMs = Math.min(config.providerTimeoutMs || 12_000, 7000);
  const fetchAllow = providerAllowUrl(config, baseUrl, ['api', 'player'], 'vidzee');
  const mediaAllow = providerAllowUrl(config, baseUrl, ['video'], 'vidzee');
  const settled = await Promise.all([3, 4, 5].map(async (server) => {
    const apiUrl = buildVidZeeApiUrl(media, baseUrl, server);
    if (!fetchAllow(apiUrl)) return [];
    const response = await fetchJson(apiUrl, {
      headers: buildApiHeaders({ Referer: referer }),
      timeoutMs,
      retries: 0,
      acceptUrl: fetchAllow,
    });
    const streams = response.ok ? parseVidZeePayload(response.data, { baseUrl, referer, allowUrl: mediaAllow }) : [];
    observe?.({ stage: 'api', matched: streams.length > 0, entries: streams.length, format: 'json', server });
    return streams;
  }));
  return dedupeMediaCandidates(settled.flat());
}
