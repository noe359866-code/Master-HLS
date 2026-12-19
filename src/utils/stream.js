import { MEDIA_EXTENSION_ALLOWLIST, classifyContentType } from './allowlist-media.js';
import { TtlCache } from './cache.js';
import { credentialFingerprint } from './cache-key.js';
import { getRequestContext, remainingBudgetMs } from './context.js';
import { DEFAULT_USER_AGENT, fetchText, fetchWithTimeout, readBodyCapped, resolveUrl, withHttpResponse } from './http.js';
import { allowPrivateNetwork, assertOutboundUrl } from './outbound.js';
import { SIGNED_URL_SAFETY_MARGIN_MS, isSignedUrlExpired, signedUrlCacheTtlMs, signedUrlExpiryMs } from './signed-url.js';
import { audioLanguageEvidence, normalizeCandidateLanguage, normalizeLanguageValue } from './languages.js';

const BLACKLIST_PATTERNS = [
  /test-videos\.co\.uk/i,
  /big_?buck_?bunny/i,
  /sample\.mp4/i,
  /\/test\.mp4/i,
  /placeholder/i,
  /thumbnail\.vtt/i,
  /\/ads?\//i,
  /\/previews?\/.*\.mp4/i,
  /\/trailers?\/.*\.mp4/i,
];

export function isBlacklistedUrl(url) {
  if (!url || typeof url !== 'string') return true;
  return BLACKLIST_PATTERNS.some((re) => re.test(url));
}

/** Subtitles are handed to the playback client: never emit unsafe or private URLs. */
export function sanitizeSubtitle(subtitle, fallback = 'spa') {
  const raw = typeof subtitle?.url === 'string' ? subtitle.url.trim() : '';
  if (!/^https?:\/\//i.test(raw) || isBlacklistedUrl(raw)) return null;
  try {
    const parsed = new URL(assertOutboundUrl(raw, { allowPrivate: false }));
    if (parsed.username || parsed.password) return null;
    const lang = typeof subtitle.lang === 'string' ? subtitle.lang.trim().slice(0, 32) : '';
    return { url: raw, lang: lang || fallback };
  } catch { return null; }
}

/**
 * Strictly classify whether a URL is a playable media stream:
 *   - `hls`  → HLS playlist (.m3u8)
 *   - `mp4`  → progressive MP4 (.mp4)
 *   - `mkv`  → progressive Matroska (.mkv), verified by its EBML signature
 *   - `dash` → MPEG-DASH manifest (.mpd); downgraded to HLS/MP4 during
 *              verification because not every Stremio client plays DASH.
 * Rejects HTML embed pages, Mega links, AVI, images, and subtitle files,
 * plus any path whose extension is not on the media allowlist.
 */
export function classifyMediaUrl(url, declaredType = '') {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (isBlacklistedUrl(trimmed)) return null;

  let pathname = '';
  let search = '';
  try {
    const parsed = new URL(trimmed);
    pathname = parsed.pathname.toLowerCase();
    search = parsed.search.toLowerCase();
  } catch {
    return null;
  }

  const typeHint = String(declaredType || '').toLowerCase();
  const hasHlsHint = /(?:mpegurl|hls|m3u8)/i.test(typeHint);
  const hasMkvHint = /(?:matroska|\bmkv\b)/i.test(typeHint);
  const hasMkvQuery = /(?:^|[?&])(?:format|type|output|protocol)=(?:mkv|matroska)\b/i.test(search);
  const hasMkvPath = /\.mkv(?:$|[/?#&;])/i.test(pathname + search)
    || /\/mkv(?:\/|$)/i.test(pathname);

  // Explicitly reject non-stream extensions
  if (/\.(?:html?|php|js|css|jpe?g|png|gif|webp|svg|vtt|srt|ass|zip|rar|torrent|avi|flv|wmv|ts|m4s)$/i.test(pathname)) {
    // Exception: streamtape get_video?id=...&stream=1 is MP4 even if no extension, and php endpoints are rejected unless explicitly streamtape
    if (!/streamtape\.[^/]+\/get_video/i.test(trimmed)) {
      return null;
    }
  }

  // Only media extensions/paths may pass: a `.jpg`/`.html`/`.zip` URL can
  // never become a stream even if a provider declares it as one.
  // Allow `.txt` ONLY when an extractor explicitly declares HLS (several CDNs
  // serve `#EXTM3U` master playlists under `.txt`, verified live before delivery).
  if (pathname && !MEDIA_EXTENSION_ALLOWLIST.test(pathname) && /\.(?:[a-z0-9]{2,5})$/.test(pathname)) {
    if (!(hasHlsHint && /\.txt$/i.test(pathname))) {
      return null;
    }
  }

  // A concrete MKV path is authoritative even if an upstream API supplied a
  // contradictory MIME hint. Extensionless Matroska URLs are handled below.
  if (hasMkvPath) return 'mkv';

  if (
    /\.m3u8(?:$|[/?#&;])/i.test(pathname + search) ||
    /\/m3u8(?:\/|$)/i.test(pathname) ||
    /\(format=m3u8/i.test(pathname) ||
    /(?:^|[?&])(?:format|type|output|protocol)=(?:m3u8|hls)\b/i.test(search) ||
    hasHlsHint
  ) {
    return 'hls';
  }

  if (
    /\.mp4(?:$|[/?#&;])/i.test(pathname + search) ||
    /video\/mp4/i.test(typeHint) ||
    typeHint === 'mp4' ||
    /streamtape\.[^/]+\/get_video/i.test(trimmed)
  ) {
    return 'mp4';
  }

  if (
    /\.mpd(?:$|[/?#&;])/i.test(pathname + search) ||
    /\/dash(?:\/|$)/i.test(pathname) ||
    /(?:^|[?&])(?:format|type|output|protocol)=(?:mpd|dash)\b/i.test(search) ||
    /dash\+xml|mpeg-dash|application\/dash/i.test(typeHint)
  ) {
    return 'dash';
  }

  // Keep the existing path precedence for HLS/MP4/DASH, while allowing an
  // extensionless endpoint to identify itself as Matroska through its MIME.
  // Concrete MKV paths were already handled above.
  if (hasMkvHint || hasMkvQuery) return 'mkv';

  return null;
}

/** Content-Type check for verified responses (shared with the allowlist). */
export function isMediaContentType(raw) {
  return classifyContentType(raw);
}

export function normalizeLanguage(rawLang = '') {
  // Keep the established provider-facing aliases (notably ESP -> CAST and
  // VO/JAP/original -> SUB). New audio metadata uses normalizeLanguageValue
  // directly and therefore retains distinct canonical codes such as ESP/TUR.
  return normalizeLanguageValue(rawLang, { legacyAliases: true });
}

const QUALITY_ALIASES = [
  [/\b(?:2160p?|4k|uhd)\b/i, '4K'],
  [/\b(?:1440p?|qhd)\b/i, '1440p'],
  [/\b(?:1080p?|fhd|full\s*hd)\b/i, '1080p'],
  [/\b720p?\b/i, '720p'],
  [/\b576p?\b/i, '576p'],
  [/\b480p?\b/i, '480p'],
  [/\b360p?\b/i, '360p'],
  [/\b240p?\b/i, '240p'],
];

export function detectQuality(url = '', label = '', detectedHeight = 0) {
  const combined = `${label} ${url}`;
  // Cam/telecine rips are flagged first: a poor source trumps any resolution
  // claim, so they always sort below a real HD/WEB source.
  if (/\b(?:cam(?:rip)?|hdcam|telesync|hdts|ts-scr|screener)\b/i.test(combined)) return 'CAM';
  // A height measured from the playlist RESOLUTION is authoritative and beats
  // whatever the provider wrote in the label or URL.
  if (Number.isFinite(detectedHeight) && detectedHeight > 0) {
    if (detectedHeight >= 2000) return '4K';
    if (detectedHeight >= 1400) return '1440p';
    if (detectedHeight >= 1000) return '1080p';
    if (detectedHeight >= 700) return '720p';
    if (detectedHeight >= 560) return '576p';
    if (detectedHeight >= 460) return '480p';
    return `${detectedHeight}p`;
  }
  for (const [re, value] of QUALITY_ALIASES) {
    if (re.test(combined)) return value;
  }
  // Keep an explicit nonstandard provider claim (e.g. VidRift's 960p), but
  // never treat it as measured or invent a marketing tier from it.
  const numeric = String(label || '').match(/\b(\d{3,4})p\b/i);
  if (numeric && Number(numeric[1]) > 0) return `${Number(numeric[1])}p`;
  // No measured height and no recognizable token: don't invent an "HD" claim.
  return 'Auto';
}

/**
 * Resolve a candidate's quality and whether it was actually measured.
 * `measured` is true only when the height came from the playlist (RESOLUTION),
 * not from a provider's text claim — so the UI can flag estimates with "~".
 */
export function qualityEvidence(candidate = {}) {
  const height = Number(candidate.detectedHeight) || 0;
  const quality = detectQuality(candidate.url, candidate.quality, height);
  const measured = height > 0 && quality !== 'CAM';
  return { quality, measured };
}

export function qualityScore(quality = '') {
  const q = String(quality || '').toLowerCase();
  if (q === '4k' || q === '2160p') return 2160;
  if (q === '1440p') return 1440;
  if (q === '1080p') return 1080;
  if (q === '720p') return 720;
  if (q === '576p') return 576;
  if (q === '480p') return 480;
  if (q === '360p') return 360;
  if (q === '240p') return 240;
  if (q === 'cam') return 120;
  const numeric = q.match(/^(\d{3,4})p$/);
  if (numeric) return Number(numeric[1]);
  return 500; // HD / Auto adaptive
}

function parseMaxHeightFromM3u8(text) {
  let maxH = 0;
  const re = /RESOLUTION=\d+x(\d+)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const h = Number.parseInt(m[1], 10);
    if (Number.isFinite(h) && h > maxH) maxH = h;
  }
  return maxH;
}

/** Parse #EXT-X-STREAM-INF variants (bandwidth, height, uri) from a master playlist. */
function parseHlsVariants(text) {
  const lines = String(text || '').split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = line.slice('#EXT-X-STREAM-INF:'.length);
    const bandwidth = Number(attrs.match(/BANDWIDTH=(\d+)/i)?.[1]) || 0;
    const height = Number(attrs.match(/RESOLUTION=\d+x(\d+)/i)?.[1]) || 0;
    let uri = '';
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next || next.startsWith('#')) continue;
      uri = next;
      break;
    }
    if (bandwidth > 0 || height > 0) variants.push({ bandwidth, height, uri });
  }
  return variants;
}

const HLS_AD_SEGMENT_RE = /tiktokcdn|ad-site|\/ad\//i;

/**
 * Some player backends (documented for MovieMaster) answer with a playlist
 * whose segments are really an advertisement served from an ad CDN, reusing a
 * plausible duration. The tell is the segment host, not the playlist shape,
 * so only URI lines are inspected — never `#` tag text, which keeps ordinary
 * titles/comments from false-positiving. A master playlist carries variant
 * URIs instead of segments; callers scan the fetched media playlist.
 */
export function hlsPlaylistHasAdSegments(text) {
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#EXTM3U')) continue;
    if (line.startsWith('#')) {
      // URI attributes inside tags (keys, maps, alternate renditions) can
      // also point at the ad CDN; scan only the URI="..." values.
      const uri = line.match(/URI="([^"]+)"/i)?.[1];
      if (uri && HLS_AD_SEGMENT_RE.test(uri)) return true;
      continue;
    }
    if (HLS_AD_SEGMENT_RE.test(line)) return true;
  }
  return false;
}

/** Sum #EXTINF segment durations and tell VOD (has ENDLIST) from live. */
function parseHlsDuration(text) {
  const body = String(text || '');
  let seconds = 0;
  const re = /#EXTINF:([\d.]+)/gi;
  let m;
  while ((m = re.exec(body)) !== null) seconds += Number(m[1]) || 0;
  return { seconds, live: !/#EXT-X-ENDLIST/i.test(body) };
}

function classifyAudioTrackTags(tags) {
  const codes = [];
  for (const raw of tags) {
    const evidence = audioLanguageEvidence(raw);
    for (const code of evidence.codes) if (!codes.includes(code)) codes.push(code);
  }
  if (codes.length > 2) return 'MULTI';
  if (codes.length === 2) return 'DUAL';
  if (codes.length === 1) {
    // Keep the legacy HLS convention for an unspecified Spanish track; the
    // provider-specific filter can still distinguish ESP when explicitly known.
    return codes[0] === 'ESP' ? 'LAT' : codes[0];
  }
  return '';
}

/** Detect audio language(s) declared in HLS `#EXT-X-MEDIA:TYPE=AUDIO` tags. */
export function detectHlsAudioLanguage(text = '') {
  const tags = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!/^#EXT-X-MEDIA:/i.test(trimmed) || !/TYPE=AUDIO/i.test(trimmed)) continue;
    const lang = trimmed.match(/LANGUAGE="([^"]+)"/i)?.[1] || '';
    const name = trimmed.match(/NAME="([^"]+)"/i)?.[1] || '';
    if (lang || name) tags.push(`${lang} ${name}`.trim());
  }
  return classifyAudioTrackTags(tags);
}

/** Detect audio language(s) declared in DASH `<AdaptationSet>` audio tags. */
export function detectDashAudioLanguage(xml = '') {
  const tags = [];
  for (const m of String(xml || '').matchAll(/<AdaptationSet\b([^>]*)>/gi)) {
    const attrs = m[1];
    if (!/contentType="audio"|mimeType="audio\//i.test(attrs)) continue;
    const lang = attrs.match(/\blang="([^"]+)"/i)?.[1] || '';
    if (lang) tags.push(lang);
  }
  return classifyAudioTrackTags(tags);
}

function resolveVerifiedLanguage(currentLang, detectedLanguage) {
  if (!detectedLanguage) return currentLang;
  const currentCode = normalizeLanguage(currentLang).code;
  if (currentCode === 'UNK' || currentCode === 'ORG') return detectedLanguage;
  // The legacy correction is limited to Spanish/English labels. An explicit
  // Turkish/Russian/other provider label must not be overwritten merely because
  // one HLS rendition declares English audio.
  if (detectedLanguage === 'DUAL' && ['LAT', 'CAST', 'ESP', 'ENG', 'SUB'].includes(currentCode)) {
    return 'DUAL';
  }
  if (detectedLanguage === 'ENG' && ['LAT', 'CAST', 'ESP', 'SUB'].includes(currentCode)) {
    return 'ENG';
  }
  return currentLang;
}

/** Rough bitrate (bits/s) by resolution, used only when a playlist omits BANDWIDTH. */
function bitrateForHeight(height) {
  const h = Number(height) || 0;
  if (h >= 2000) return 15_000_000;
  if (h >= 1400) return 9_000_000;
  if (h >= 1000) return 5_000_000;
  if (h >= 700) return 2_500_000;
  if (h >= 560) return 1_500_000;
  if (h >= 460) return 1_200_000;
  if (h >= 360) return 800_000;
  if (h > 0) return 500_000;
  return 2_500_000;
}

/* ------------------------------ DASH parsing ----------------------------- */

/**
 * Find the highest `height="…"` advertised by an MPD, either in
 * `<AdaptationSet maxHeight>` or the `height` attribute of its representations.
 */
export function parseDashMaxHeight(xml = '') {
  let maxH = 0;
  for (const m of String(xml || '').matchAll(/(?:max)?[Hh]eight="(\d{2,4})"/g)) {
    const h = Number.parseInt(m[1], 10);
    if (Number.isFinite(h) && h > maxH && h <= 4320) maxH = h;
  }
  return maxH;
}

/**
 * Pull playable variants out of an MPD: HLS (`.m3u8`) or progressive MP4
 * `BaseURL`s when the packager published them, otherwise the highest DASH
 * representation (whose init+segment URLs we can turn into an HLS-like entry).
 */
export function parseDashVariants(xml = '') {
  const text = String(xml || '');
  const variants = [];
  for (const m of text.matchAll(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/gi)) {
    const uri = m[1].trim();
    if (/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(uri)) variants.push({ uri, height: 0, bandwidth: 0 });
  }
  for (const m of text.matchAll(/<Representation\b[^>]*>/gi)) {
    const tag = m[0];
    const id = tag.match(/\bid="([^"]+)"/i)?.[1] || '';
    const bandwidth = Number(tag.match(/\bbandwidth="(\d+)"/i)?.[1]) || 0;
    const height = Number(tag.match(/\bheight="(\d+)"/i)?.[1]) || 0;
    const codecs = tag.match(/\bcodecs="([^"]+)"/i)?.[1] || '';
    if (id) variants.push({ uri: id, height, bandwidth, codecs, representation: true });
  }
  return variants;
}

/**
 * Prefer something every Stremio client can play: HLS first, then a progressive
 * MP4, and only then the DASH manifest itself (labelled `dash`).
 */
export function pickPlayableFromDash(xml, manifestUrl) {
  const variants = parseDashVariants(xml);
  const hls = variants.find((v) => /\.m3u8(?:[?#]|$)/i.test(v.uri));
  if (hls) {
    const url = resolveUrl(manifestUrl, hls.uri);
    if (url) return { url, format: 'hls' };
  }
  const mp4 = variants.filter((v) => /\.mp4(?:[?#]|$)/i.test(v.uri));
  if (mp4.length) {
    const url = resolveUrl(manifestUrl, mp4[0].uri);
    if (url) return { url, format: 'mp4' };
  }
  return null;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/* Verification results are shared across requests: many providers resolve
 * the same CDN URL, and re-probing it on every Stremio call wastes seconds. */
const verifyCache = new TtlCache({ maxEntries: 1000, defaultTtlMs: 5 * 60 * 1000 });
const VERIFY_OK_TTL = 5 * 60 * 1000;
const VERIFY_DEAD_TTL = 45 * 1000;

function verifiedCacheTtl(candidate, finalUrl = '') {
  const urls = [candidate?.url, finalUrl].filter(Boolean);
  const hasKnownExpiry = urls.some((url) => signedUrlExpiryMs(url) !== null);
  const configured = Number(candidate?.cacheTtlMs);
  const unsigned = Number(candidate?.unsignedCacheTtlMs);
  const fallback = !hasKnownExpiry && Number.isFinite(unsigned) && unsigned > 0 ? unsigned : VERIFY_OK_TTL;
  const maximum = Number.isFinite(configured) && configured > 0
    ? Math.min(VERIFY_OK_TTL, configured, fallback)
    : Math.min(VERIFY_OK_TTL, fallback);
  return Math.min(
    maximum,
    ...urls.map((url) => signedUrlCacheTtlMs(url, maximum)),
  );
}

function cacheVerifiedFacts(cacheKey, candidate, facts) {
  if (!cacheKey) return false;
  const urls = [candidate?.url, facts?.finalUrl].filter(Boolean);
  if (urls.some((url) => isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS))) {
    verifyCache.delete(cacheKey);
    return false;
  }
  const ttl = verifiedCacheTtl(candidate, facts?.finalUrl);
  // TtlCache's minimum is one second. Never extend a shorter signed lifetime.
  if (ttl >= 1000) verifyCache.set(cacheKey, { dead: false, facts }, ttl);
  return ttl > 0;
}

export function clearVerifyCache() {
  verifyCache.clear();
}

function playbackHeaders(headers) {
  const normalized = new Headers({ 'User-Agent': DEFAULT_USER_AGENT });
  for (const [name, value] of new Headers(headers || {})) normalized.set(name, value);
  return normalized;
}

/** The same CDN URL can require different Referer/Origin or credentials per provider. */
export function candidateIdentity(candidate) {
  try {
    return credentialFingerprint(JSON.stringify([
      candidate.url, [...playbackHeaders(candidate.headers)].sort(([a], [b]) => a.localeCompare(b)),
      candidate.playbackCredentialOrigin || '', candidate.cookieDomain || '',
    ]));
  } catch {
    return null; // malformed provider headers must not crash the whole resolution
  }
}

function verifyCacheKey(candidate, { allowPrivate = false, cachePolicy = '' } = {}) {
  // A stream authenticated under one set of headers must not validate another
  // user's URL; avoid putting tokens or signed query strings in the Map key.
  // Private egress and the authorization namespace are part of the identity:
  // a permissive probe must never satisfy a restrictive context (or vice versa).
  const identity = candidateIdentity(candidate);
  const policy = typeof cachePolicy === 'string' ? cachePolicy.slice(0, 8192) : '';
  return identity ? credentialFingerprint(JSON.stringify([
    identity, candidate.format, allowPrivate === true, credentialFingerprint(policy),
  ])) : null;
}

function looksLikeHtml(snippet) {
  const head = snippet.slice(0, 512).toLowerCase();
  return head.includes('<!doctype html') || head.includes('<html') || head.includes('<head') || head.includes('<script');
}

/** Read only a small binary prefix; never buffer a progressive video file. */
async function readBytesCapped(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let length = 0;
  try {
    while (length < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      const chunk = value.subarray(0, maxBytes - length);
      chunks.push(chunk);
      length += chunk.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function hasMkvSignature(bytes) {
  return bytes?.length >= 4
    && bytes[0] === 0x1a && bytes[1] === 0x45
    && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

/**
 * Verify that an extracted HLS, MP4 or MKV URL actually responds with media content.
 * Returns the candidate enriched with finalUrl / detectedHeight / videoSize.
 */
async function verifyCandidateStreamInternal(
  candidate,
  timeoutMs = 5500,
  { bypassCache = false, allowUrl, onIncomplete, onAdPlaylist, allowPrivate = allowPrivateNetwork, cachePolicy = '' } = {},
) {
  const privateAllowed = allowPrivate === true;
  const kind = classifyMediaUrl(candidate?.url, candidate?.format || candidate?.declaredType);
  if (!kind || isSignedUrlExpired(candidate?.url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS)
    || (allowUrl && !allowUrl(candidate.url, candidate))) return null;
  // The same policy must hold on every HTTP redirect and on the final URL,
  // including entries served by the short-lived verification cache. Expiry is
  // enforced even when the caller did not supply a separate host callback.
  const acceptUrl = (url) => {
    try {
      assertOutboundUrl(url, { allowPrivate: privateAllowed });
    } catch {
      return false;
    }
    return !isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS)
      && (!allowUrl || allowUrl(url, candidate));
  };
  let cacheKey;
  try {
    cacheKey = verifyCacheKey(candidate, { allowPrivate: privateAllowed, cachePolicy });
  } catch {
    return null; // malformed provider headers must not fail the entire request
  }
  if (!cacheKey) return null;
  // A closure cannot be serialized safely as a cache namespace: two functions
  // with identical source can close over different users or host rules. Callers
  // with a URL callback must supply an explicit policy ID, otherwise verification
  // still runs but no facts (including negative facts) are shared.
  const shareCache = !allowUrl || (typeof cachePolicy === 'string' && cachePolicy.trim().length > 0);
  if (!bypassCache && shareCache) {
    const cached = verifyCache.get(cacheKey);
    if (cached) {
      const cachedUrl = cached.facts?.finalUrl || candidate.url;
      if (isSignedUrlExpired(candidate.url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS)
        || isSignedUrlExpired(cachedUrl, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS)) {
        verifyCache.delete(cacheKey);
        return null;
      }
      if (cached.dead || (acceptUrl && !acceptUrl(cachedUrl))) return null;
      return {
        ...candidate,
        ...cached.facts,
        language: resolveVerifiedLanguage(candidate.language, cached.facts.detectedLanguage),
        // A DASH manifest may have resolved to a playable HLS/MP4 rendition.
        // Keep that format on a cache hit instead of labeling it DASH again.
        format: cached.facts.format || kind,
        verified: true,
      };
    }
  }

  const markDead = () => {
    if (shareCache) verifyCache.set(cacheKey, { dead: true }, VERIFY_DEAD_TTL);
    return null;
  };
  // A transport timeout or cancellation is not evidence that the stream is
  // dead. Let the caller distinguish an incomplete probe from a completed
  // negative verification so it can avoid caching an incomplete response.
  const markIncomplete = () => {
    if (typeof onIncomplete === 'function') onIncomplete();
    return null;
  };

  const headers = Object.fromEntries(playbackHeaders(candidate.headers));
  // Never use a playback grant or session cookie on a different target origin.
  if (!vimeosPlaybackCredential(candidate, candidate.url)) delete headers['x-xvs-playback'];
  if (candidate.provider === 'FlyStream' && !flystreamPlaybackCookie(candidate, candidate.url)) {
    delete headers.cookie;
  }

  try {
    if (kind === 'dash') {
      const res = await fetchText(candidate.url, { headers, timeoutMs, retries: 0, maxBytes: 1_000_000, acceptUrl, allowPrivate: privateAllowed });
      if (!res.ok) return res.status === 0 ? markIncomplete() : markDead();
      if (/attachment/i.test(res.contentDisposition)) return markDead();
      if (!/<MPD[\s>]/i.test(res.text)) return markDead();

      const manifestUrl = res.url || candidate.url;
      const declaredHeight = parseDashMaxHeight(res.text) || candidate.detectedHeight || 0;
      const dashLang = detectDashAudioLanguage(res.text);

      // 1. The packager may also publish HLS/MP4 renditions: use those.
      const playable = pickPlayableFromDash(res.text, manifestUrl);
      if (playable) {
        const next = { ...candidate, url: playable.url, format: playable.format };
        if (declaredHeight && !next.detectedHeight) next.detectedHeight = declaredHeight;
        const verified = await verifyCandidateStream(next, timeoutMs, {
          bypassCache: true,
          allowUrl,
          onIncomplete,
          onAdPlaylist,
          allowPrivate: privateAllowed,
          cachePolicy,
        });
        if (verified) {
          const detectedLanguage = verified.detectedLanguage || dashLang;
          const facts = {
            finalUrl: verified.finalUrl || playable.url,
            format: verified.format,
            detectedHeight: verified.detectedHeight || declaredHeight,
            ...(detectedLanguage ? { detectedLanguage } : {}),
            ...(verified.videoSize ? { videoSize: verified.videoSize, videoSizeEstimated: verified.videoSizeEstimated } : {}),
          };
          cacheVerifiedFacts(shareCache ? cacheKey : null, candidate, facts);
          return {
            ...candidate,
            ...facts,
            language: resolveVerifiedLanguage(candidate.language, detectedLanguage),
            format: verified.format,
            verified: true,
          };
        }
        return markDead();
      }

      // 2. No HLS/MP4 rendition: keep the manifest itself, but flag it as DASH
      //    so the UI says so and the client falls back to its DASH support.
      const facts = {
        finalUrl: manifestUrl,
        detectedHeight: declaredHeight,
        dashOnly: true,
        ...(dashLang ? { detectedLanguage: dashLang } : {}),
      };
      cacheVerifiedFacts(shareCache ? cacheKey : null, candidate, facts);
      return {
        ...candidate,
        ...facts,
        language: resolveVerifiedLanguage(candidate.language, dashLang),
        format: 'dash',
        verified: true,
      };
    }

    if (kind === 'hls') {
      const res = await fetchText(candidate.url, { headers, timeoutMs, retries: 0, maxBytes: 1_000_000, acceptUrl, allowPrivate: privateAllowed });
      if (!res.ok) return res.status === 0 ? markIncomplete() : markDead();
      if (/attachment/i.test(res.contentDisposition)) return markDead();
      const playlistText = String(res.text || '').replace(/^\uFEFF/, '').trimStart();
      if (!/^#EXTM3U(?:\r?\n|$)/.test(playlistText)) return markDead();

      const playlistUrl = res.url || candidate.url;
      const variants = parseHlsVariants(playlistText);
      let detectedHeight = parseMaxHeightFromM3u8(playlistText) || candidate.detectedHeight || 0;
      const detectedLanguage = detectHlsAudioLanguage(playlistText);
      let videoSize = 0;

      if (variants.length > 0) {
        // Master playlist: the best variant gives the real height and bitrate.
        const best = variants.slice().sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth))[0];
        detectedHeight = best.height || detectedHeight;
        // Fetch that variant's media playlist to learn the total duration, then
        // estimate the weight as bitrate x duration (HLS has no single file size).
        const variantUrl = resolveUrl(playlistUrl, best.uri);
        if (variantUrl && best.bandwidth > 0) {
          const vres = !acceptUrl || acceptUrl(variantUrl)
            ? await fetchText(variantUrl, { headers, timeoutMs: Math.min(timeoutMs, 4000), retries: 0, maxBytes: 1_000_000, acceptUrl, allowPrivate: privateAllowed })
            : { ok: false, text: '' };
          if (!vres.ok && vres.status === 0 && typeof onIncomplete === 'function') onIncomplete();
          const variantText = String(vres.text || '').replace(/^\uFEFF/, '').trimStart();
          if (vres.ok && /^#EXTM3U/.test(variantText)) {
            // An ad-injected variant verifies as a perfectly valid playlist;
            // only its segment hosts betray it. Never badge it as verified,
            // and tell the caller so it can drop the candidate outright
            // instead of re-offering it as merely "unverified".
            if (hlsPlaylistHasAdSegments(variantText)) {
              onAdPlaylist?.(candidate);
              return markDead();
            }
            const { seconds, live } = parseHlsDuration(variantText);
            if (!live && seconds > 0) videoSize = Math.round((best.bandwidth / 8) * seconds);
          }
        }
      } else {
        // Direct media playlist whose segments are really an ad: same tell.
        if (hlsPlaylistHasAdSegments(playlistText)) {
          onAdPlaylist?.(candidate);
          return markDead();
        }
        // Media playlist: sum the segment durations directly and estimate the
        // bitrate from the resolution when the playlist omits BANDWIDTH.
        const { seconds, live } = parseHlsDuration(playlistText);
        if (!live && seconds > 0) {
          const bw = bitrateForHeight(detectedHeight || qualityScore(candidate.quality));
          videoSize = Math.round((bw / 8) * seconds);
        }
      }

      const facts = {
        finalUrl: playlistUrl,
        detectedHeight,
        ...(detectedLanguage ? { detectedLanguage } : {}),
        ...(videoSize > 0 ? { videoSize, videoSizeEstimated: true } : {}),
      };
      cacheVerifiedFacts(shareCache ? cacheKey : null, candidate, facts);
      return {
        ...candidate,
        ...facts,
        language: resolveVerifiedLanguage(candidate.language, detectedLanguage),
        format: 'hls',
        verified: true,
      };
    }

    // Progressive MP4/MKV verification: HEAD first, then a bounded Range GET
    // when needed. MKV always gets a body probe so an HTML/JSON error page
    // cannot pass merely by declaring a Matroska Content-Type.
    let res = await fetchWithTimeout(candidate.url, {
      method: 'HEAD',
      headers,
      timeoutMs,
      retries: 0,
      acceptUrl,
      allowPrivate: privateAllowed,
    });

    if (res.status === 0) return markIncomplete(); // opaque/transport failure is not proof of a dead URL
    const headRes = res;
    const shouldProbe = [403, 405, 501].includes(res.status)
      || (kind === 'mkv' && (res.status === 200 || res.status === 206));
    let probeBytes = null;
    let probeUrl = '';
    if (shouldProbe) {
      const probe = await withHttpResponse(candidate.url, {
        headers: { ...headers, Range: 'bytes=0-1023' },
        timeoutMs,
        retries: 0,
        acceptUrl,
        allowPrivate: privateAllowed,
      }, async (response, effectiveUrl) => ({
        response,
        effectiveUrl,
        snippet: kind === 'mkv' || !response.ok ? '' : await readBodyCapped(response, 512),
        bytes: kind === 'mkv' && response.ok ? await readBytesCapped(response, 16) : null,
      }));
      if (kind !== 'mkv' && looksLikeHtml(probe.snippet)) return markDead();
      res = probe.response;
      probeBytes = probe.bytes;
      probeUrl = probe.effectiveUrl || '';
      if (res.status === 0) return markIncomplete();
    }

    const okStatus = res.status === 200 || res.status === 206;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const clRaw = res.headers.get('content-length') || headRes.headers.get('content-length');
    const contentLength = clRaw ? Number.parseInt(clRaw, 10) : null;
    const rangeTotal = (res.headers.get('content-range') || headRes.headers.get('content-range') || '')
      .match(/\/(\d+)\s*$/)?.[1];
    let videoSize = rangeTotal ? Number.parseInt(rangeTotal, 10) : null;
    if (!videoSize && res.status === 200 && contentLength > 0) videoSize = contentLength;
    if (!videoSize && kind === 'mkv' && headRes.status === 200) {
      const headLength = Number.parseInt(headRes.headers.get('content-length') || '', 10);
      if (headLength > 0) videoSize = headLength;
    }

    const hasAttachment = [headRes, res].some((response) =>
      /attachment/i.test(response.headers.get('content-disposition') || ''));
    if (!okStatus || hasAttachment) return markDead();
    // Content allowlist: only media types pass (an HTML error page or a JSON
    // notice served from a media host is not a stream). For MKV the EBML
    // signature is authoritative, so a misconfigured video/* MIME is harmless;
    // explicit HTML, JSON, HLS and DASH responses remain rejected.
    const contentType = classifyContentType(ct);
    if (kind === 'mkv') {
      if (!hasMkvSignature(probeBytes) || ['blocked', 'hls', 'dash'].includes(contentType)) return markDead();
    } else if (contentType !== 'mp4' && contentType !== 'video') {
      return markDead();
    }
    if (kind !== 'mkv' && res.status === 200 && contentLength !== null && contentLength > 0 && contentLength < 10_000) {
      return markDead();
    }

    const finalUrl = res.url || probeUrl || candidate.url;
    const finalFormat = classifyMediaUrl(finalUrl, kind);
    // Never reuse MP4/MKV facts after a redirect changed the container. The
    // caller can discover the new URL independently and verify it as its own
    // format instead of receiving a mislabeled or insufficiently checked file.
    if (!finalFormat || finalFormat !== kind) return markDead();
    const facts = {
      finalUrl,
      format: finalFormat,
      ...(videoSize > 0 ? { videoSize } : {}),
    };
    if (acceptUrl && !acceptUrl(facts.finalUrl)) return null;
    cacheVerifiedFacts(shareCache ? cacheKey : null, candidate, facts);
    return { ...candidate, ...facts, format: finalFormat, verified: true };
  } catch {
    // A failed or cancelled request is not proof that the URL is invalid.
    markIncomplete();
    return null;
  }
}

/** Validate the effective result as well as every request hop. */
export async function verifyCandidateStream(candidate, timeoutMs = 5500, options = {}) {
  const verified = await verifyCandidateStreamInternal(candidate, timeoutMs, options);
  if (!verified) return null;
  const targetUrl = verified.finalUrl || verified.url;
  if ([verified.url, targetUrl].some((url) => url
    && isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS))) return null;
  if (!classifyMediaUrl(targetUrl, verified.format || verified.declaredType)
    || !serializableTargetUrl(verified, options.allowUrl, options.allowPrivate)) return null;
  return verified;
}

export async function verifyCandidatesParallel(
  candidates,
  { timeoutMs = 5500, concurrency = 8, bypassCache = false, allowUrl, onIncomplete, onAdPlaylist, allowPrivate = allowPrivateNetwork, cachePolicy = '' } = {},
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const results = new Array(candidates.length).fill(null);
  let cursor = 0;
  const markIncomplete = () => {
    if (typeof onIncomplete === 'function') onIncomplete();
  };
  const markAdPlaylist = (candidate) => {
    if (typeof onAdPlaylist === 'function') onAdPlaylist(candidate);
  };

  async function worker() {
    while (cursor < candidates.length && !getRequestContext()?.signal?.aborted && remainingBudgetMs() > 0) {
      const idx = cursor++;
      results[idx] = await verifyCandidateStream(candidates[idx], timeoutMs, {
        bypassCache,
        allowUrl,
        onIncomplete: markIncomplete,
        onAdPlaylist: markAdPlaylist,
        allowPrivate,
        cachePolicy,
      });
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker());
  await Promise.all(workers);
  // A deadline can expire between workers, leaving candidates that were never
  // probed. That is an incomplete verification pass, even if no individual
  // fetch returned a transport timeout.
  if (cursor < candidates.length || getRequestContext()?.signal?.aborted) markIncomplete();
  return results.filter(Boolean);
}

/**
 * Convert an internal candidate stream into a direct Stremio Addon Stream object
 * (no server-side proxy or retransmission).
 */
/** A small, consistent quality-tier dot so the list reads cleanly at a glance. */
export function qualityBadge(quality = '') {
  const q = String(quality || '').toUpperCase();
  if (q === '4K' || q === '1440P') return '🟣';
  if (q === '1080P') return '🔵';
  if (q === '720P') return '🟢';
  if (q === '576P' || q === '480P') return '🟡';
  if (q === '360P' || q === '240P') return '🟠';
  if (q === 'CAM') return '🔴';
  return '⚪';
}

/** Short marketing tier for a resolution (UHD/QHD/FHD/HD/SD), shown next to it. */
export function qualityTier(quality = '') {
  const q = String(quality || '').toUpperCase();
  if (q === '4K' || q === '2160P') return 'UHD';
  if (q === '1440P') return 'QHD';
  if (q === '1080P') return 'FHD';
  if (q === '720P') return 'HD';
  if (q === '576P' || q === '480P' || q === '360P' || q === '240P') return 'SD';
  return ''; // Auto / CAM / non-standard heights carry no marketing tier.
}

function formatSubtitleBadge(subtitles) {
  if (!Array.isArray(subtitles) || subtitles.length === 0) return '';
  const map = { spa: 'ES', es: 'ES', eng: 'EN', en: 'EN', por: 'PT', pt: 'PT' };
  const langs = [];
  for (const s of subtitles) {
    const raw = String(s?.lang || 'spa').trim().toLowerCase();
    const code = map[raw] || raw.toUpperCase().slice(0, 3) || 'ES';
    if (!langs.includes(code)) langs.push(code);
  }
  return langs.length ? `💬 Sub ${langs.slice(0, 3).join('/')}` : '';
}

function urlOrigin(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
  } catch {
    return '';
  }
}

function urlHostname(value) {
  try {
    return new URL(value).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
}

/** Only Vimeos may turn its short-lived playback grant into a client header. */
export function vimeosPlaybackCredential(candidate, targetUrl = candidate?.finalUrl || candidate?.url) {
  if (String(candidate?.host || '').toLowerCase() !== 'vimeos') return '';
  const value = candidate?.headers?.['X-XVS-Playback'] ?? candidate?.headers?.['x-xvs-playback'];
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/i.test(value)) return '';
  // Older in-memory candidates have no explicit scope; their original URL is
  // the only safe fallback. A changed finalUrl must never inherit the grant.
  const credentialOrigin = String(candidate?.playbackCredentialOrigin || urlOrigin(candidate?.url)).toLowerCase();
  return credentialOrigin && credentialOrigin === urlOrigin(targetUrl) ? value : '';
}

/** FlyStream's cookie is limited to the configured provider and its subdomains. */
function flystreamPlaybackCookie(candidate, targetUrl = candidate?.finalUrl || candidate?.url) {
  if (candidate?.provider !== 'FlyStream') return '';
  const value = candidate?.headers?.Cookie ?? candidate?.headers?.cookie;
  if (typeof value !== 'string' || !value.trim() || value.length > 16_000) return '';
  const referer = candidate?.headers?.Referer || candidate?.headers?.referer || '';
  const scope = String(candidate?.cookieDomain || urlHostname(referer)).toLowerCase().replace(/^\./, '');
  const targetHost = urlHostname(targetUrl);
  if (!scope || !targetHost || (targetHost !== scope && !targetHost.endsWith(`.${scope}`))) return '';
  return value;
}

function serializableTargetUrl(candidate, allowUrl, allowPrivate = allowPrivateNetwork) {
  const targetUrl = candidate?.finalUrl || candidate?.url;
  if (typeof targetUrl !== 'string' || !targetUrl) return '';
  const urls = [...new Set([candidate?.url, targetUrl].filter(Boolean))];
  try {
    for (const value of urls) {
      if (typeof value !== 'string') return '';
      const parsed = new URL(assertOutboundUrl(value, { allowPrivate: allowPrivate === true }));
      if (parsed.username || parsed.password) return '';
      if (allowUrl && !allowUrl(value, candidate)) return '';
    }
  } catch {
    return '';
  }
  return targetUrl;
}

export function sanitizeSubtitleTracks(candidate, { allowUrl, allowSubtitleUrl } = {}) {
  if (!Array.isArray(candidate?.subtitles)) return [];
  return candidate.subtitles
    .map((subtitle) => sanitizeSubtitle(subtitle))
    .filter(Boolean)
    .filter((subtitle) => !isSignedUrlExpired(subtitle.url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS))
    .filter((subtitle) => {
      const allowed = allowSubtitleUrl || allowUrl;
      if (!allowed) return true;
      try { return Boolean(allowed(subtitle.url, candidate)); } catch { return false; }
    });
}

export function toStremioStream(candidate, { titleLabel = '', allowUrl, allowSubtitleUrl } = {}) {
  const targetUrl = serializableTargetUrl(candidate, allowUrl);
  if (!targetUrl || [candidate?.url, targetUrl].some((url) =>
    url && isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS))) return null;
  const format = classifyMediaUrl(targetUrl, candidate?.format || candidate?.declaredType);
  if (!format) return null;
  const formatTag = format === 'dash' ? 'DASH' : format.toUpperCase();
  const { quality, measured } = qualityEvidence(candidate);
  const lang = normalizeCandidateLanguage(candidate);
  const languageLabel = typeof candidate.languageLabel === 'string' && candidate.languageLabel.trim()
    ? candidate.languageLabel.trim()
    : lang.label;

  const referer = candidate.headers?.Referer || candidate.headers?.referer || '';
  const origin = candidate.headers?.Origin || candidate.headers?.origin || '';
  const playbackCredential = vimeosPlaybackCredential(candidate, targetUrl);
  const sessionCookie = flystreamPlaybackCookie(candidate, targetUrl);

  // Clean, provider-free labels. A resolution we only got from the provider's
  // text (not measured from the playlist) is prefixed "~" so it reads as an
  // estimate, never a guaranteed quality. Measured resolutions stay clean.
  const estimatedQuality = !measured && quality !== 'Auto' && quality !== 'CAM';
  const qualityLabel = estimatedQuality ? `~${quality}` : quality;
  const tier = qualityTier(quality);
  // 4K is the one exception to the provider-free design: show its source so any
  // rare UHD stream is identifiable. Hosts are never exposed, and every quality
  // below 4K keeps its provider-free label.
  const providerName = String(candidate.provider || '').trim();
  const uhdSource = quality === '4K' && providerName ? ` · ${providerName}` : '';
  const name = `${qualityBadge(quality)} ${qualityLabel}${tier ? ` · ${tier}` : ''} · ${formatTag}${uhdSource}`;

  const validSubtitles = sanitizeSubtitleTracks(candidate, { allowUrl, allowSubtitleUrl })
    .map((subtitle, index) => ({ id: `sub-${index + 1}`, ...subtitle }));

  // Weight: exact for MP4 (Content-Length), approximate for HLS (bitrate x
  // duration) — the latter is prefixed "≈" so the user knows it is an estimate.
  const sizeLabel = formatBytes(candidate.videoSize);
  const sizePrefix = candidate.videoSizeEstimated ? '≈ ' : '';
  const subBadge = formatSubtitleBadge(validSubtitles);
  const statusBadge = candidate.verified ? '✓ Verificado' : '⚠ No verificado';
  const dashBadge = candidate.dashOnly ? '⚠ DASH' : '';

  const infoParts = [languageLabel];
  if (subBadge) infoParts.push(subBadge);
  if (sizeLabel) infoParts.push(`💾 ${sizePrefix}${sizeLabel}`);
  infoParts.push(statusBadge);
  if (dashBadge) infoParts.push(dashBadge);

  const cleanTitle = String(titleLabel || '').trim();
  const titlePrefix = /·\s*S\d{2}E\d{2}\b/.test(cleanTitle) ? '📺' : '🎬';
  const titleLines = [];
  if (cleanTitle) titleLines.push(`${titlePrefix} ${cleanTitle}`);
  titleLines.push(infoParts.join('  ·  '));
  const title = titleLines.join('\n');

  const streamObj = {
    name,
    title,
    url: targetUrl,
    behaviorHints: {
      bingeGroup: `fanpelis-${lang.code.toLowerCase()}-${format}`,
      notWebReady: Boolean(referer || origin || playbackCredential || sessionCookie),
    },
  };

  if (Number.isFinite(candidate.videoSize) && candidate.videoSize > 0) {
    streamObj.behaviorHints.videoSize = candidate.videoSize;
  }

  const userAgent = candidate.headers?.['User-Agent'] || candidate.headers?.['user-agent'] || DEFAULT_USER_AGENT;
  if (referer || origin || playbackCredential || sessionCookie
    || candidate.headers?.['User-Agent'] || candidate.headers?.['user-agent']) {
    streamObj.behaviorHints.proxyHeaders = {
      request: {
        'User-Agent': userAgent,
        ...(referer ? { Referer: referer } : {}),
        ...(origin ? { Origin: origin } : {}),
        ...(playbackCredential ? { 'X-XVS-Playback': playbackCredential } : {}),
        ...(sessionCookie ? { Cookie: sessionCookie } : {}),
      },
    };
  }

  if (validSubtitles.length > 0) {
    streamObj.subtitles = validSubtitles;
  }

  return streamObj;
}
