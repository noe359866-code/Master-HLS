import { mapLimit, fulfilledValues } from '../utils/async.js';
import { fetchJson } from '../utils/http.js';
import { detectQuality, normalizeLanguage, qualityScore } from '../utils/stream.js';

/**
 * P2P (torrent) sources — HARD-GATED to 1080p–4K.
 *
 * Upstreams are public Stremio addons that expose `infoHash` streams played by
 * Stremio's own torrent engine (no debrid, no server-side proxying):
 *   - Torrentio (default, no account needed): multi-indexer public scraper.
 *   - MediaFusion / Comet (optional): the user pastes their own configured
 *     manifest URL from each addon's /configure page.
 *
 * Every candidate is re-validated here: anything below 1080p, above 4K, unknown
 * resolution, CAM/TS/screener, or without a valid infoHash is dropped — even if
 * the upstream mislabels it.
 */

const TORRENTIO_BASE = 'https://torrentio.strem.fun';
const MIN_HEIGHT = 1080; // hard floor: never configurable below this
const MAX_HEIGHT = 2160; // hard ceiling: 4K

// Well-known public trackers to help Stremio's engine find peers fast.
const PUBLIC_TRACKERS = [
  'tracker:http://tracker.opentrackr.org:1337/announce',
  'tracker:udp://open.stealth.si:80/announce',
  'tracker:udp://exodus.desync.com:6969/announce',
  'tracker:udp://tracker.torrent.eu.org:451/announce',
  'tracker:udp://open.demonii.com:1337/announce',
];

const INFOHASH_RE = /^(?:[a-f0-9]{40}|[a-z2-7]{32})$/i;
const BAD_RELEASE_RE = /\b(?:cam(?:rip)?|hdcam|hd-?cam|telesync|hd-?ts|telecine|screener|scr|ts-scr)\b/i;

/** Normalize any configured upstream URL to a bare addon base (no /manifest.json). */
export function normalizeUpstreamBase(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 800 || !/^https?:\/\//i.test(s)) return '';
  return s.replace(/\/manifest\.json(?:\?.*)?$/i, '').replace(/\/+$/, '');
}

/** Build the upstream stream URL for a media target (IMDb id required). */
export function p2pStreamUrl(base, media) {
  const clean = normalizeUpstreamBase(base);
  const imdb = String(media?.imdbId || '').trim();
  if (!clean || !/^tt\d+$/.test(imdb)) return null;
  let id = imdb;
  if (media.type === 'series') {
    if (!Number.isInteger(media.season) || !Number.isInteger(media.episode)) return null;
    id = `${imdb}:${media.season}:${media.episode}`;
  }
  return `${clean}/stream/${media.type}/${id}.json`;
}

/** Map our language picker to Torrentio's `language=` values (priority, not a hard filter). */
export const P2P_LANGUAGES = {
  es: 'spanish,latino',
  lat: 'latino',
  cast: 'spanish',
  en: 'english',
  all: '',
};

/**
 * Torrentio option path: Spanish priority + quality/size sort by default,
 * pre-filtering low qualities server-side. The hard 1080p–4K gate is applied
 * locally afterwards regardless of what the upstream returns.
 */
export function torrentioBase(baseUrl = TORRENTIO_BASE, { language = 'es' } = {}) {
  const clean = normalizeUpstreamBase(baseUrl) || TORRENTIO_BASE;
  const lang = P2P_LANGUAGES[language] ?? P2P_LANGUAGES.es;
  const opts = ['qualityfilter=480p,720p,scr,cam', 'sort=qualitysize', 'limit=6'];
  if (lang) opts.push(`language=${lang}`);
  return `${clean}/${opts.join('|')}`;
}

/** Detect release source/tags (REMUX, BluRay, WEB-DL, HDR, DV…) from the release text. */
export function parseReleaseTags(text) {
  const s = String(text || '');
  const tags = [];
  const remux = /\bremux\b/i.test(s);
  const bluray = /\b(?:blu-?ray|bdremux|bdrip|brrip|bd-?rip)\b/i.test(s);
  const webdl = /\bweb-?dl\b/i.test(s);
  const webrip = /\bweb-?rip\b/i.test(s);
  if (remux) tags.push('REMUX');
  else if (bluray) tags.push('BluRay');
  else if (webdl) tags.push('WEB-DL');
  else if (webrip) tags.push('WEBRip');
  if (/\bdolby\s*vision\b|\bDV\b|\bDoVi\b/i.test(s)) tags.push('DV');
  if (/\bHDR10\+\b/i.test(s)) tags.push('HDR10+');
  else if (/\bHDR10\b/i.test(s)) tags.push('HDR10');
  else if (/\bHDR\b/i.test(s)) tags.push('HDR');
  if (/\b(?:x265|h\.?265|hevc)\b/i.test(s)) tags.push('x265');
  if (/\bAV1\b/i.test(s)) tags.push('AV1');
  const tier = remux ? 3 : bluray ? 2 : webdl || webrip ? 1 : 0;
  return { tags, tier, remux };
}

/** Spanish audio detection from the release text (LAT / CAST / DUAL). */
export function detectSpanish(text) {
  const s = String(text || '');
  if (/latino|\blat\b|🇲/i.test(s)) return 'LAT';
  if (/dual|multi(?:audio)?/i.test(s)) return 'DUAL';
  if (/castellano|\bcast\b|español|\bspanish\b|\besp\b|🇪/i.test(s)) return 'CAST';
  return null;
}

function parseSeeders(text) {
  const m = String(text || '').match(/(?:👤|seeders?)\s*[:\s]?\s*(\d+)/i);
  return m ? Number.parseInt(m[1], 10) : 0;
}

function parseSizeBytes(text) {
  const m = String(text || '').match(/(?:💾|size)\s*[:\s]?\s*([\d.,]+)\s*(TB|GB|MB)\b/i);
  if (!m) return 0;
  const n = Number.parseFloat(m[1].replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return 0;
  const unit = m[2].toUpperCase();
  const mult = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? 1024 ** 3 : 1024 ** 2;
  return Math.round(n * mult);
}

function releaseName(stream) {
  const title = String(stream?.title || '');
  const first = title.split('\n')[0].trim();
  return first || String(stream?.name || '').split('\n').pop().trim();
}

/**
 * Convert one upstream Stremio stream into a P2P candidate, or null when it
 * fails the hard 1080p–4K gate. Exported for tests.
 */
export function toP2PCandidate(stream, { minHeight = MIN_HEIGHT, profile = 'all', spanishOnly = false } = {}) {
  if (!stream || typeof stream !== 'object') return null;
  const infoHash = String(stream.infoHash || '').trim().toLowerCase();
  if (!INFOHASH_RE.test(infoHash)) return null; // P2P only: no debrid/http URLs

  const text = `${stream.name || ''}\n${stream.title || ''}`;
  if (BAD_RELEASE_RE.test(text)) return null;

  const quality = detectQuality('', text);
  const height = qualityScore(quality);
  const floor = Math.max(MIN_HEIGHT, Number(minHeight) || MIN_HEIGHT);
  if (height < floor || height > MAX_HEIGHT) return null; // unknown => 500 => dropped

  const { tags, tier, remux } = parseReleaseTags(text);
  if (profile === 'remux' && !remux) return null; // "Solo REMUX" hard filter

  const spanish = detectSpanish(text);
  if (spanishOnly && !spanish) return null; // "Solo español" hard filter
  const { code } = normalizeLanguage(spanish || 'sub');

  const fileIdx = Number.isInteger(stream.fileIdx) && stream.fileIdx >= 0 ? stream.fileIdx : undefined;
  const videoSize = parseSizeBytes(text);
  const filename = stream.behaviorHints?.filename || releaseName(stream);

  return {
    provider: 'P2P',
    format: 'torrent',
    infoHash,
    ...(fileIdx !== undefined ? { fileIdx } : {}),
    quality,
    language: code,
    seeders: parseSeeders(text),
    ...(videoSize > 0 ? { videoSize } : {}),
    releaseTitle: releaseName(stream),
    releaseTags: tags,
    sourceTier: tier,
    filename,
    sources: [...PUBLIC_TRACKERS, `dht:${infoHash}`],
  };
}

async function fetchUpstream(base, media, timeoutMs) {
  const url = p2pStreamUrl(base, media);
  if (!url) return [];
  const res = await fetchJson(url, { timeoutMs, retries: 0, maxBytes: 4_000_000 });
  if (!res.ok || !Array.isArray(res.data?.streams)) return [];
  return res.data.streams;
}

export async function resolveP2PStreams(media, config = {}) {
  if (!media?.imdbId) return [];

  const bases = [];
  if (config.p2pTorrentio !== false) {
    // A user-pasted Torrentio config URL wins over the built-in options: it is
    // used verbatim (their language/providers/sort), still hard-gated locally.
    const own = normalizeUpstreamBase(config.torrentioConfigUrl);
    bases.push(own || torrentioBase(config.torrentioBaseUrl, { language: config.p2pLanguage || 'es' }));
  }
  const mf = normalizeUpstreamBase(config.mediafusionUrl);
  if (mf) bases.push(mf);
  const comet = normalizeUpstreamBase(config.cometUrl);
  if (comet) bases.push(comet);
  if (bases.length === 0) return [];

  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  const minHeight = Number(config.p2pMinQuality) === 2160 ? 2160 : MIN_HEIGHT;
  const profile = ['all', 'prefer', 'remux'].includes(config.p2pProfile) ? config.p2pProfile : 'prefer';
  const spanishOnly = Boolean(config.p2pSpanishOnly);

  const settled = await mapLimit(bases, 3, (base) => fetchUpstream(base, media, timeoutMs));
  const all = fulfilledValues(settled);

  const seen = new Set();
  const candidates = [];
  for (const raw of all) {
    const c = toP2PCandidate(raw, { minHeight, profile, spanishOnly });
    if (!c) continue;
    const key = `${c.infoHash}:${c.fileIdx ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(c);
  }

  // Quality first; with the REMUX/BluRay preference profile, better sources
  // outrank worse ones at the same resolution; then the healthiest swarm.
  candidates.sort((a, b) => {
    const qa = qualityScore(a.quality);
    const qb = qualityScore(b.quality);
    if (qb !== qa) return qb - qa;
    if (profile === 'prefer' && (b.sourceTier || 0) !== (a.sourceTier || 0)) {
      return (b.sourceTier || 0) - (a.sourceTier || 0);
    }
    return (b.seeders || 0) - (a.seeders || 0);
  });
  return candidates.slice(0, 12);
}
