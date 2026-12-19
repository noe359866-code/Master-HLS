import { assertOutboundUrl } from '../utils/outbound.js';
import { getRequestContext } from '../utils/context.js';
import { fetchJson, fetchText, buildApiHeaders, buildBrowserHeaders, resolveUrl } from '../utils/http.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl } from '../utils/stream.js';
import { isSignedUrlExpired } from '../utils/signed-url.js';
import { providerAllowUrl, directMediaId } from './media-candidate.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';

const DEFAULT_DEMO_URL = 'https://demo.moviemaster.lat';
const DEFAULT_API_URL = 'https://api.moviemaster.lat';
const MAX_SERVER_LOOKUPS = 4;
const MAX_SERVER_ROWS = 32;
const MAX_VIDEO_ROWS = 8;
const MAX_RESPONSE_BYTES = 768 * 1024;
const DEFAULT_MIN_INTERVAL_MS = 1000;
const SAFE_SERVER_ID = /^[a-z0-9][a-z0-9._:-]{0,179}$/i;

function cleanBase(value, fallback) {
  try {
    const url = new URL(String(value || fallback));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return fallback;
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return fallback;
  }
}

function requestInterval(config) {
  const value = config.movieMasterMinIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(DEFAULT_MIN_INTERVAL_MS, Math.min(5000, parsed)) : DEFAULT_MIN_INTERVAL_MS;
}

function serverLookupCap(config) {
  const value = Number(config.movieMasterMaxServerLookups ?? MAX_SERVER_LOOKUPS);
  return Number.isSafeInteger(value) ? Math.max(1, Math.min(8, value)) : MAX_SERVER_LOOKUPS;
}

export function buildMovieMasterPlayerUrl(media, baseUrl = DEFAULT_API_URL) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target) return null;
  const suffix = target.type === 'movie'
    ? `/e/movie/${target.id}`
    : `/e/tv/${target.id}/${target.season}/${target.episode}`;
  return new URL(suffix, cleanBase(baseUrl, DEFAULT_API_URL)).href;
}

// Reference scrapers accept any quoted PM_UI value ([^"']+). Real tokens are
// opaque session strings that may include `.`, `+` or `=` padding, so the
// previous [a-z0-9_-]-only charset could reject a perfectly valid player
// page and silently disable the provider. The token is only ever sent to the
// configured origins as a URLSearchParams value (percent-encoded), so what
// must stay excluded is whitespace/quotes and anything path-like (`/`, `..`).
const UI_TOKEN_RE = /^[A-Za-z0-9._~+\-=]{1,512}$/;

export function isSafeMovieMasterUi(token) {
  const value = String(token || '').trim();
  return UI_TOKEN_RE.test(value) && !value.includes('..');
}

export function extractMovieMasterUi(html) {
  // Accept both the `window.PM_UI = "..."` assignment and the JSON-style
  // `"PM_UI": "..."` config form; the token still has to be a single
  // quote-closed value without path separators or traversal sequences.
  const match = String(html || '').match(/(?:window\s*\.\s*)?["']?PM_UI["']?\s*[:=]\s*(["'])([^\s"'<>]{1,512})\1/i);
  return match && isSafeMovieMasterUi(match[2]) ? match[2] : '';
}

function movieMasterParams(target) {
  const params = new URLSearchParams({
    tmdb: target.id,
    type: target.type === 'movie' ? 'movie' : 'tv',
  });
  if (target.type === 'series') {
    params.set('season', String(target.season));
    params.set('episode', String(target.episode));
  }
  return params;
}

export function buildMovieMasterServersUrl(media, ui, baseUrl = DEFAULT_API_URL) {
  const target = directMediaId(media, { allowSeasonZero: true });
  const token = String(ui || '').trim();
  if (!target || !isSafeMovieMasterUi(token)) return null;
  const params = movieMasterParams(target);
  params.set('ui', token);
  return new URL(`/servers?${params}`, cleanBase(baseUrl, DEFAULT_API_URL)).href;
}

export function buildMovieMasterVideoUrl(media, serverId, ui, baseUrl = DEFAULT_API_URL) {
  const target = directMediaId(media, { allowSeasonZero: true });
  const id = String(serverId || '').trim();
  const token = String(ui || '').trim();
  if (!target || !SAFE_SERVER_ID.test(id) || !isSafeMovieMasterUi(token)) return null;
  const params = movieMasterParams(target);
  params.set('embed', id);
  params.set('noiframe', '1');
  params.set('r', '1');
  params.set('ui', token);
  return new URL(`/video?${params}`, cleanBase(baseUrl, DEFAULT_API_URL)).href;
}

function getServerId(server) {
  for (const key of ['id', 'server_id', 'serverId', 'key']) {
    const value = server?.[key];
    if ((typeof value === 'string' || typeof value === 'number') && SAFE_SERVER_ID.test(String(value))) {
      return String(value);
    }
  }
  return '';
}

function languageLabel(value) {
  const language = String(value || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  if (/^(?:LAT|LATINO|LATAM|ESP-LAT|ES-MX)$/.test(language)) return 'Latino';
  if (/^(?:ESP|CAST|CASTELLANO|CASTILIAN|ES-ES)$/.test(language)) return 'Castellano';
  if (/^(?:SUB|SUBTITULADO|VOSE|ORIGINAL-SUB)$/.test(language)) return 'Subtitulado';
  if (/^(?:ENG|EN|ENGLISH)$/.test(language)) return 'Inglés';
  return 'No identificado';
}

function serverPriority(server) {
  const language = String(server?.lang || server?.language || '').trim().toUpperCase();
  const rank = /^(?:LAT|LATINO|LATAM)$/.test(language) ? 0
    : /^(?:ESP|CAST|CASTELLANO)$/.test(language) ? 1
      : /^(?:SUB|SUBTITULADO|VOSE)$/.test(language) ? 2
        : /^(?:ENG|EN|ENGLISH)$/.test(language) ? 3 : 4;
  const proxy = /proxy/i.test(String(server?.mode || '')) ? 1 : 0;
  return [rank, proxy];
}

export function selectMovieMasterServers(payload, { max = MAX_SERVER_LOOKUPS } = {}) {
  if (!Array.isArray(payload?.servers)) return [];
  const seen = new Set();
  const servers = [];
  for (const server of payload.servers.slice(0, MAX_SERVER_ROWS)) {
    const id = getServerId(server);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    servers.push(server);
  }
  servers.sort((a, b) => {
    const [langA, proxyA] = serverPriority(a);
    const [langB, proxyB] = serverPriority(b);
    return langA - langB || proxyA - proxyB;
  });
  const cap = Number.isSafeInteger(Number(max)) ? Math.max(1, Math.min(8, Number(max))) : MAX_SERVER_LOOKUPS;
  return servers.slice(0, cap);
}

function videoRows(payload, server) {
  const rows = [];
  const add = (entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const url = entry.url || entry.src || entry.file || entry.stream_url;
    if (typeof url === 'string' && url.trim()) rows.push(entry);
  };
  add(payload);
  for (const key of ['data', 'stream', 'video']) add(payload?.[key]);
  for (const key of ['sources', 'streams', 'files']) {
    const list = payload?.[key] ?? payload?.data?.[key] ?? payload?.stream?.[key] ?? payload?.video?.[key];
    if (Array.isArray(list)) for (const entry of list.slice(0, MAX_VIDEO_ROWS)) add(entry);
  }
  return rows.slice(0, MAX_VIDEO_ROWS).map((row) => ({
    ...row,
    lang: row.lang || row.language || server?.lang || server?.language,
    quality: row.quality || row.resolution || server?.quality || server?.resolution,
  }));
}

function makeCandidate(entry, server, { apiBase, playerUrl, provider = 'MovieMaster' }) {
  const rawUrl = entry.url || entry.src || entry.file || entry.stream_url;
  const url = resolveUrl(apiBase, rawUrl);
  if (!url || isBlacklistedUrl(url) || isSignedUrlExpired(url)) return null;
  try {
    const parsed = new URL(assertOutboundUrl(url));
    if (parsed.username || parsed.password) return null;
  } catch {
    return null;
  }
  const declaredType = entry.type || entry.format || entry.mime || entry.contentType || entry.content_type || '';
  const format = classifyMediaUrl(url, declaredType);
  if (!['hls', 'mp4', 'mkv'].includes(format)) return null;
  const language = languageLabel(entry.lang || entry.language || server?.lang || server?.language);
  const referer = `${new URL(apiBase).origin}/`;
  return {
    url,
    format,
    provider,
    host: 'MovieMaster',
    language,
    quality: detectQuality(url, entry.quality || entry.resolution || server?.quality || server?.resolution),
    headers: { Referer: referer },
    sourcePage: playerUrl,
  };
}

function makeApiAcceptUrl(config, bases) {
  const checks = bases.map((base) => providerAllowUrl(config, base, ['catalog', 'player', 'api'], 'moviemaster'));
  const origins = new Set(bases.map((base) => {
    try { return new URL(base).origin; } catch { return ''; }
  }).filter(Boolean));
  return (candidate) => {
    try {
      if (!origins.has(new URL(candidate).origin)) return false;
      return checks.some((allow) => allow(candidate));
    } catch {
      return false;
    }
  };
}

async function throttledGet(url, { intervalMs, headers, timeoutMs, maxBytes, acceptUrl, json = false }) {
  const ctx = getRequestContext();
  await upstreamRequestGate(new URL(url).origin, intervalMs, { signal: ctx?.signal });
  const options = {
    headers,
    timeoutMs,
    retries: 0,
    maxBytes,
    acceptUrl,
  };
  return json ? fetchJson(url, options) : fetchText(url, options);
}

/**
 * Resolve direct MovieMaster HLS/MP4/MKV candidates. The iframe is inspected
 * without executing scripts, then the public `/servers` and `/video` JSON
 * endpoints are queried sequentially. A conservative per-origin gate, no
 * retries, a 4-server cap, and an immediate stop on HTTP 429 bound API use.
 */
export async function resolveMovieMasterStreams(media, config = {}, { observe } = {}) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target) return [];

  const demoBase = cleanBase(config.movieMasterDemoUrl, DEFAULT_DEMO_URL);
  const apiBase = cleanBase(config.movieMasterApiUrl, DEFAULT_API_URL);
  const pageBases = [...new Set([demoBase, apiBase])];
  const intervalMs = requestInterval(config);
  const maxLookups = serverLookupCap(config);
  const acceptUrl = makeApiAcceptUrl(config, pageBases);
  const timeoutMs = Math.max(1000, Math.min(config.providerTimeoutMs || 12_000, 8000));
  let ui = '';
  let playerUrl = '';
  let pageResponse = null;

  for (const base of pageBases) {
    const requestedUrl = buildMovieMasterPlayerUrl(media, base);
    if (!requestedUrl) continue;
    const response = await throttledGet(requestedUrl, {
      intervalMs,
      headers: buildBrowserHeaders({
        Referer: `${base}/`,
        'Sec-Fetch-Dest': 'iframe',
        'Sec-Fetch-Mode': 'navigate',
      }),
      timeoutMs,
      maxBytes: MAX_RESPONSE_BYTES,
      acceptUrl,
    });
    const nextUi = response.ok ? extractMovieMasterUi(response.text) : '';
    observe?.({
      stage: 'player', format: 'html', requestedUrl, response,
      matched: Boolean(nextUi), entries: nextUi ? 1 : 0,
    });
    // A denial or outage on one player origin (the demo host commonly 403s
    // datacenter IPs) must not abandon the provider: the alternate base is a
    // different origin and may still serve the player. Only after every base
    // has failed do we give up, so this stays at most two player requests.
    if (nextUi) {
      ui = nextUi;
      playerUrl = response.url || requestedUrl;
      pageResponse = response;
      break;
    }
  }
  if (!ui || !playerUrl || !pageResponse) return [];

  const referer = playerUrl;
  // PM_UI is a session token issued by the player origin that served the
  // page. Reference scrapers query /servers (and /video) on that same origin;
  // we previously always used the configured API origin, so a token issued
  // by the demo host could be rejected (or return no servers) on the API
  // host and the provider gave up. Try the issuing origin first, then the
  // configured API origin once, unless the failure was a rate limit.
  let issuingOrigin = '';
  try { issuingOrigin = new URL(playerUrl).origin; } catch { issuingOrigin = ''; }
  let apiOrigin = '';
  try { apiOrigin = new URL(apiBase).origin; } catch { apiOrigin = ''; }
  const serversBases = [...new Set([issuingOrigin, apiOrigin].filter(Boolean))];
  let servers = [];
  let videoBase = apiBase;
  for (const base of serversBases) {
    const serversUrl = buildMovieMasterServersUrl(media, ui, base);
    if (!serversUrl || !acceptUrl(serversUrl)) continue;
    const serverResponse = await throttledGet(serversUrl, {
      intervalMs,
      headers: buildApiHeaders({ Referer: referer }),
      timeoutMs,
      maxBytes: MAX_RESPONSE_BYTES,
      acceptUrl,
      json: true,
    });
    const serverRows = Array.isArray(serverResponse.ok ? serverResponse.data?.servers : null)
      ? serverResponse.data.servers
      : [];
    servers = selectMovieMasterServers({ servers: serverRows }, { max: maxLookups });
    observe?.({
      stage: 'servers', format: 'json', requestedUrl: serversUrl, response: serverResponse,
      matched: servers.length > 0, entries: Math.min(serverRows.length, MAX_SERVER_ROWS),
    });
    if (servers.length > 0) {
      videoBase = base;
      break;
    }
    if (serverResponse.status === 429) return [];
  }
  if (servers.length === 0) return [];

  const streams = [];
  const seen = new Set();
  for (const server of servers) {
    const serverId = getServerId(server);
    const videoUrl = buildMovieMasterVideoUrl(media, serverId, ui, videoBase);
    if (!videoUrl) continue;
    const response = await throttledGet(videoUrl, {
      intervalMs,
      headers: buildApiHeaders({ Referer: referer }),
      timeoutMs,
      maxBytes: MAX_RESPONSE_BYTES,
      acceptUrl,
      json: true,
    });
    const rows = response.ok ? videoRows(response.data, server) : [];
    const candidates = rows.map((row) => makeCandidate(row, server, { apiBase: videoBase, playerUrl })).filter(Boolean);
    for (const candidate of candidates) {
      if (seen.has(candidate.url)) continue;
      seen.add(candidate.url);
      streams.push(candidate);
    }
    observe?.({
      stage: 'video', format: 'json', requestedUrl: videoUrl, response,
      matched: candidates.length > 0, entries: rows.length,
    });
    // Do not probe other mirrors after an upstream rate-limit or access denial.
    if ([401, 403, 429].includes(response.status)) break;
    if (streams.length >= 5) break;
  }

  // NOTE: no playlist pre-fetch here to hunt MovieMaster's ad-CDN injection.
  // The shared verifier already downloads each playlist, detects ad segment
  // hosts there (hlsPlaylistHasAdSegments) and the orchestrator drops those
  // candidates; fetching again in the provider would burn one-time signed
  // URLs and double the probe cost.
  return streams.slice(0, 5);
}

export const MOVIEMASTER_DEFAULTS = Object.freeze({
  demoUrl: DEFAULT_DEMO_URL,
  apiUrl: DEFAULT_API_URL,
  maxServerLookups: MAX_SERVER_LOOKUPS,
  minIntervalMs: DEFAULT_MIN_INTERVAL_MS,
});
