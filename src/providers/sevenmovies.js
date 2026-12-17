import { buildApiHeaders, fetchJson } from '../utils/http.js';
import { getRequestContext } from '../utils/context.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl } from '../utils/stream.js';

const DEFAULT_ORIGIN = 'https://7movies.ac';
const DEFAULT_ENCRYPT_URL = 'https://enc-dec.app/api/enc-vidlink';
const DEFAULT_VIDLINK_API = 'https://vidlink.pro/api/b';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MEDIA_USER_AGENT = 'okhttp/4.12.0';
const MAX_RESULTS = 8;

function normalizeType(type) {
  return type === 'series' ? 'tv' : type === 'movie' ? 'movie' : null;
}

function safeMediaUrl(raw, base = DEFAULT_ORIGIN) {
  if (typeof raw !== 'string' || !raw.trim() || isBlacklistedUrl(raw)) return null;
  let url;
  try {
    url = new URL(raw, base).href;
  } catch {
    return null;
  }
  const format = classifyMediaUrl(url);
  if (!format || !['hls', 'mp4'].includes(format) || isBlacklistedUrl(url)) return null;
  return { url, format };
}

function safePlaybackHeaders(...sources) {
  const headers = { 'User-Agent': MEDIA_USER_AGENT };
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [rawName, rawValue] of Object.entries(source)) {
      const name = rawName.toLowerCase();
      const value = typeof rawValue === 'string' ? rawValue.trim().slice(0, 1000) : '';
      if (!value) continue;
      if (name === 'user-agent') headers['User-Agent'] = value.includes('Mozilla') ? MEDIA_USER_AGENT : value;
      if (name === 'referer' || name === 'origin') {
        try {
          const parsed = new URL(value);
          if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
          headers[name === 'referer' ? 'Referer' : 'Origin'] = name === 'origin' ? parsed.origin : parsed.href;
        } catch { /* Ignore malformed upstream header values. */ }
      }
    }
  }
  return headers;
}

function candidate(raw, media, source, headers = {}) {
  const safe = safeMediaUrl(raw);
  if (!safe) return null;
  const quality = detectQuality(raw);
  return {
    ...safe,
    provider: '7Movies',
    quality,
    language: 'No identificado',
    title: media.title || 'Video',
    source,
    headers: safePlaybackHeaders(headers),
  };
}

/** Convert the documented VidLink quality map into this add-on's candidate shape. */
export function mapSevenMoviesResponse(payload, media = {}) {
  const stream = payload?.stream;
  if (!stream || typeof stream !== 'object') return [];
  const referer = 'https://vidlink.pro/';
  const headers = safePlaybackHeaders({ Referer: referer, Origin: 'https://vidlink.pro' });
  const rows = [];
  const seen = new Set();
  const add = (raw, qualityHint = '', qualityHeaders = {}) => {
    const item = candidate(raw, media, 'VidLink', safePlaybackHeaders(headers, stream.headers, qualityHeaders));
    if (!item || seen.has(item.url)) return;
    seen.add(item.url);
    if (qualityHint) item.quality = detectQuality(item.url, qualityHint);
    rows.push(item);
  };
  for (const [label, row] of Object.entries(stream.qualities || {})) {
    if (row && typeof row.url === 'string') add(row.url, label, row.headers);
  }
  if (typeof stream.playlist === 'string') add(stream.playlist);
  return rows.slice(0, MAX_RESULTS);
}

function validTmdbId(media) {
  const value = String(media?.tmdbId ?? '');
  return /^[1-9]\d{0,9}$/.test(value) ? value : '';
}

function isValidEpisode(media) {
  return Number.isSafeInteger(media?.season) && media.season >= 0
    && Number.isSafeInteger(media?.episode) && media.episode >= 1;
}

async function readJson(url, headers, timeoutMs) {
  const result = await fetchJson(url, { headers, timeoutMs, retries: 0, maxBytes: 2_000_000 });
  return result.ok ? result.data : null;
}

async function resolveDownloadFallback(media, type, origin, timeoutMs, signal) {
  const id = validTmdbId(media);
  const params = new URLSearchParams({ type, id });
  if (type === 'tv') {
    params.set('season', String(media.season));
    params.set('episode', String(media.episode));
  }
  const baseHeaders = buildApiHeaders({
    'User-Agent': USER_AGENT,
    Referer: `${origin}/${type}/${id}/watch`,
  });
  const list = await readJson(`${origin}/api/downloads?${params}`, baseHeaders, timeoutMs);
  if (!Array.isArray(list?.rows)) return [];
  const out = [];
  for (const row of list.rows.slice(0, 3)) {
    if (signal?.aborted) break;
    if (typeof row?.token !== 'string' || !row.token || row.token.length > 512) continue;
    const fileUrl = new URL('/api/downloads/file', origin);
    fileUrl.searchParams.set('t', row.token);
    const resolved = await readJson(fileUrl.href, baseHeaders, timeoutMs);
    const item = candidate(resolved?.url, media, '7Movies direct', {
      Referer: `${origin}/${type}/${id}/watch`,
    });
    if (item) out.push(item);
  }
  return out;
}

/** Resolve 7Movies through its documented VidLink API, with its direct-download fallback. */
export async function resolveSevenMoviesStreams(media, config = {}) {
  const type = normalizeType(media?.type);
  const id = validTmdbId(media);
  if (!type || !id || (type === 'tv' && !isValidEpisode(media))) return [];
  const timeoutMs = Math.max(1000, Math.min(
    config.perProviderTimeoutMs || 24_000,
    config.providerTimeoutMs || 30_000,
  ));
  const signal = getRequestContext()?.signal;
  const origin = String(config.sevenMoviesBaseUrl || DEFAULT_ORIGIN).replace(/\/+$/, '');
  const encryptUrl = String(config.sevenMoviesEncryptUrl || DEFAULT_ENCRYPT_URL).replace(/\/+$/, '');
  const vidlinkApi = String(config.sevenMoviesVidlinkApi || DEFAULT_VIDLINK_API).replace(/\/+$/, '');
  const headers = buildApiHeaders({ 'User-Agent': USER_AGENT });
  const encoded = await readJson(`${encryptUrl}?text=${encodeURIComponent(id)}`, headers, timeoutMs);
  const hash = typeof encoded?.result === 'string' ? encoded.result.trim() : '';
  if (!hash || hash.length > 512 || /[\r\n]/.test(hash)) return [];
  const endpoint = type === 'movie'
    ? `${vidlinkApi}/movie/${encodeURIComponent(hash)}`
    : `${vidlinkApi}/tv/${encodeURIComponent(hash)}/${media.season}/${media.episode}`;
  const payload = await readJson(endpoint, buildApiHeaders({
    'User-Agent': USER_AGENT,
    Referer: 'https://vidlink.pro/',
    Origin: 'https://vidlink.pro',
  }), timeoutMs);
  const fromVidlink = mapSevenMoviesResponse(payload, media);
  if (fromVidlink.length) return fromVidlink;
  return resolveDownloadFallback(media, type, origin, Math.min(timeoutMs, 6000), signal);
}

export const sevenMoviesConstants = Object.freeze({ DEFAULT_ORIGIN, DEFAULT_ENCRYPT_URL, DEFAULT_VIDLINK_API });
