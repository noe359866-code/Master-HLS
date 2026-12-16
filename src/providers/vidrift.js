import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText } from '../utils/http.js';
import { classifyMediaUrl, isBlacklistedUrl } from '../utils/stream.js';

/**
 * VidRift (vidrift.net) — keyless embed keyed by TMDB (and AniList) ids.
 *
 * Documented routes:
 *   https://embed.vidrift.net/embed/movie/{tmdb}
 *   https://embed.vidrift.net/embed/tv/{tmdb}/{season}/{episode}
 *   https://embed.vidrift.net/embed/anilist/{anilist}/{episode}
 *
 * The `referrerpolicy="origin"` header on the iframe is a hard requirement: the
 * player only answers requests that come from its own origin, so every call
 * below sends `Referer`/`Origin` headers.
 *
 * Resolution order (cheapest first):
 *   1. `var embedMeta = {...}` on the embed page — pre-warmed `orionStreams`
 *      (HLS manifests with their rendition `rungs`) plus the failover mirrors
 *      `evionUrl` / `vexonUrl` / `bigbangUrl` / `selfhostUrl`.
 *   2. `/api/boot/{movie|tv}/<id>[/<season>/<episode>]` — the player's own boot
 *      payload (same `orionStreams` shape plus a `playbackToken`).
 *   3. `/api/source/<path>?token=…&provider=<server>` — token-gated per-server
 *      JSON (`streams[]` with `url`/`proxyUrl`, `rungs`, `maxRes`).
 * Subtitles are read from the per-stream `subtitleListUrl` track list.
 */

const PROVIDER = 'VidRift';
const DEFAULT_EMBED_BASE = 'https://embed.vidrift.net';
const LANGUAGE = 'ENG';
const MAX_TOKEN_SERVERS = 4;

/** VidRift builds every link from its own origin, so relative URLs are expected. */
export function absoluteVidRiftUrl(raw, baseUrl = DEFAULT_EMBED_BASE) {
  const value = String(raw || '').trim();
  if (!value) return null;
  try {
    const url = new URL(value, `${baseUrl.replace(/\/+$/, '')}/`);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Build the public embed URL for a TMDB id. */
export function buildVidRiftEmbedUrl(media, baseUrl = DEFAULT_EMBED_BASE) {
  const id = String(media?.tmdbId ?? '');
  if (!/^[1-9]\d{0,9}$/.test(id)) return null;

  if (media?.type === 'movie') return new URL(`/embed/movie/${id}`, baseUrl).href;
  if (media?.type !== 'series') return null;

  const { season, episode } = media;
  if (!Number.isSafeInteger(season) || season < 1) return null;
  if (!Number.isSafeInteger(episode) || episode < 1) return null;
  return new URL(`/embed/tv/${id}/${season}/${episode}`, baseUrl).href;
}

/**
 * Slice a balanced `{…}` literal starting at `start`. Returns '' when the
 * braces never close (truncated page), so a malformed payload can never throw.
 */
export function readBalancedObject(text, start) {
  const source = String(text || '');
  if (!source || start < 0 || source[start] !== '{') return '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return '';
}

/** Extract and parse `var embedMeta = {...}` from the player HTML. */
export function parseVidRiftEmbedMeta(html) {
  const text = String(html || '');
  const marker = text.search(/var\s+embedMeta\s*=/);
  if (marker < 0) return null;
  const brace = text.indexOf('{', marker);
  const json = readBalancedObject(text, brace);
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function maxRungHeight(rungs) {
  if (!Array.isArray(rungs)) return 0;
  return rungs.reduce((best, rung) => {
    const height = Number(rung?.height);
    return Number.isInteger(height) && height > 0 && height <= 4320 ? Math.max(best, height) : best;
  }, 0);
}

function heightFromMaxRes(maxRes) {
  const value = Number(maxRes);
  if (!Number.isInteger(value) || value <= 0) return 0;
  const height = value < 16 ? value * 240 : value;
  return height <= 4320 ? height : 0;
}

function normaliseLanguage(name) {
  const text = String(name || '').toLowerCase();
  if (!text) return '';
  if (/dual|multi(?:audio|lenguaje)?/.test(text)) return 'DUAL';
  if (/latino|latam|latin american|español latino|spanish \(la\)/.test(text)) return 'LAT';
  if (/castellano|spain|españa|spanish/.test(text)) return 'CAST';
  if (/subtitulad|\bsub\b|vose/.test(text)) return 'SUB';
  if (/\b(?:english|ingl[eé]s|eng|en)\b/.test(text)) return 'ENG';
  if (/hindi|tamil|telugu|kannada|malayalam|bengali|marathi|punjabi/.test(text)) return 'SUB';
  if (/original/.test(text)) return 'ENG';
  return '';
}

/** Collect direct HLS/DASH candidates from a `streams[]`/`orionStreams[]` array. */
export function streamsFromVidRiftList(list, { baseUrl = DEFAULT_EMBED_BASE, maxRes = 0, language = LANGUAGE } = {}) {
  const out = [];
  const seen = new Set();
  const declared = heightFromMaxRes(maxRes);

  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry.url || entry.proxyUrl || entry.src || '';
    const url = absoluteVidRiftUrl(raw, baseUrl);
    const format = classifyMediaUrl(url);
    if (!url || !format || seen.has(url) || isBlacklistedUrl(url)) continue;
    seen.add(url);

    // Rungs/maxRes are the provider's claims, not a measured HLS resolution.
    // Only playlist verification may populate detectedHeight and remove "~".
    const height = Math.max(maxRungHeight(entry.rungs), declared);
    out.push({
      url,
      format,
      host: PROVIDER,
      provider: PROVIDER,
      language: entry.language || normaliseLanguage(entry.label || entry.name) || language,
      quality: height > 0 ? `${height}p` : '',
      headers: { Referer: `${baseUrl.replace(/\/+$/, '')}/`, Origin: baseUrl.replace(/\/+$/, '') },
      subtitles: [],
      _subtitleListUrl: typeof entry.subtitleListUrl === 'string' ? entry.subtitleListUrl.trim() : '',
    });
  }
  return out;
}

/** Every direct candidate the embed payload offers, most specific source first. */
export function vidRiftCandidates(meta, { baseUrl = DEFAULT_EMBED_BASE } = {}) {
  if (!meta || typeof meta !== 'object') return [];

  const out = streamsFromVidRiftList(meta.orionStreams, { baseUrl });
  if (out.length) return out;

  const list = [];
  for (const key of ['evionUrl', 'vexonUrl', 'bigbangUrl', 'selfhostUrl']) {
    const value = meta[key];
    if (typeof value === 'string' && value.trim()) {
      list.push({ url: value, name: `${PROVIDER} ${key.replace(/Url$/, '')}` });
    }
  }
  return streamsFromVidRiftList(list, { baseUrl });
}

/** One-line description of what an embed page advertised (for observe/debug). */
export function describeVidRiftMeta(meta) {
  if (!meta) return { orion: 0, mirrors: 0, token: false };
  const mirrors = ['evionUrl', 'vexonUrl', 'bigbangUrl', 'selfhostUrl'].filter((key) => meta[key]).length;
  return {
    orion: Array.isArray(meta.orionStreams) ? meta.orionStreams.length : 0,
    mirrors,
    token: Boolean(meta.playbackToken),
    unreleased: Boolean(meta.unreleased),
  };
}

async function readSubtitles(subtitleListUrl, { baseUrl, timeoutMs }) {
  const url = absoluteVidRiftUrl(subtitleListUrl, baseUrl);
  if (!url) return [];
  const origin = baseUrl.replace(/\/+$/, '');
  const response = await fetchJson(url, {
    headers: buildApiHeaders({ Referer: `${origin}/`, Origin: origin }),
    timeoutMs,
    retries: 0,
  });
  if (!response.ok || !response.data) return [];

  const tracks = Array.isArray(response.data.tracks) ? response.data.tracks : [];
  return tracks
    .slice(0, 30)
    .map((track) => {
      const trackUrl = absoluteVidRiftUrl(track?.url, baseUrl);
      if (!trackUrl) return null;
      return {
        url: trackUrl,
        lang: String(track.lang || track.label || '').toLowerCase().slice(0, 3) || 'spa',
      };
    })
    .filter(Boolean);
}

/**
 * Ask the token-gated `/api/source` endpoint on the listed servers until one
 * answers with a usable stream list.
 */
async function resolveFromToken(baseUrl, path, token, { parent = '', timeoutMs }) {
  const origin = baseUrl.replace(/\/+$/, '');
  const providers = ['orion', 'titan', 'atlas', 'lyra'];
  const jobs = providers.slice(0, MAX_TOKEN_SERVERS).map(async (provider) => {
    const url = new URL(`${origin}/api/source/${path}`);
    url.searchParams.set('token', token);
    url.searchParams.set('provider', provider);
    if (parent) url.searchParams.set('parent', parent);
    const response = await fetchJson(url.href, {
      headers: buildApiHeaders({ Referer: `${origin}/`, Origin: origin }),
      timeoutMs,
      retries: 0,
    });
    if (!response.ok || !response.data) return [];
    return streamsFromVidRiftList(response.data.streams, {
      baseUrl: origin,
      maxRes: response.data.maxRes,
    });
  });

  for (const result of await Promise.all(jobs)) {
    if (result.length) return result;
  }
  return [];
}

export async function resolveVidRiftStreams(media, config = {}, { observe } = {}) {
  const baseUrl = String(config.vidriftBaseUrl || DEFAULT_EMBED_BASE).replace(/\/+$/, '');
  const embedUrl = buildVidRiftEmbedUrl(media, baseUrl);
  if (!embedUrl) return [];

  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 8000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/`, Origin: baseUrl });

  let candidates = [];

  // 1. The embed page's pre-warmed payload.
  const page = await fetchText(embedUrl, { headers, timeoutMs, retries: 0 });
  observe?.({ stage: 'embed', requestedUrl: embedUrl, response: page });
  let meta = null;
  if (page.ok && page.text) {
    meta = parseVidRiftEmbedMeta(page.text);
    observe?.({ stage: 'embed-meta', meta: describeVidRiftMeta(meta) });
    candidates = vidRiftCandidates(meta, { baseUrl });
  }

  // 2. The player's boot endpoint, when the page carried no pre-warmed streams.
  let token = String(meta?.playbackToken || '');
  const path = media.type === 'movie'
    ? `movie/${media.tmdbId}`
    : `tv/${media.tmdbId}/${media.season}/${media.episode}`;

  if (candidates.length === 0) {
    const url = new URL(`${baseUrl}/api/boot/${path}`);
    url.searchParams.set('type', media.type);
    url.searchParams.set('id', String(media.tmdbId));
    url.searchParams.set('source', '0');
    url.searchParams.set('provider', '');
    url.searchParams.set('shell', '1');
    if (media.type === 'series') {
      url.searchParams.set('season', String(media.season));
      url.searchParams.set('episode', String(media.episode));
    }
    const boot = await fetchJson(url.href, { headers: buildApiHeaders({ Referer: `${baseUrl}/` }), timeoutMs, retries: 0 });
    observe?.({ stage: 'boot', requestedUrl: url.href, response: boot });
    if (boot.ok && boot.data) {
      token = String(boot.data.meta?.playbackToken || token);
      candidates = vidRiftCandidates(boot.data.meta || boot.data, { baseUrl });
    }
  }

  // 3. Token-gated per-server sources.
  if (candidates.length === 0 && token) {
    candidates = await resolveFromToken(baseUrl, path, token, { parent: String(meta?.parent || ''), timeoutMs });
  }

  if (candidates.length === 0) return [];

  // Subtitles are best-effort; they never gate the stream itself.
  const withSubtitles = await Promise.all(
    candidates.slice(0, 4).map(async ({ _subtitleListUrl, ...stream }) => {
      if (!_subtitleListUrl) return stream;
      const subtitles = await readSubtitles(_subtitleListUrl, { baseUrl, timeoutMs }).catch(() => []);
      return subtitles.length ? { ...stream, subtitles } : stream;
    }),
  );

  return [...withSubtitles, ...candidates.slice(4).map(({ _subtitleListUrl, ...stream }) => stream)];
}
