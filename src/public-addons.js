import { TtlCache } from './utils/cache.js';
import { remainingBudgetMs } from './utils/context.js';
import { fetchJson } from './utils/http.js';

const NUVIO_BASE = 'https://catalog.nuvio.tv';
const CINEMETA_BASE = 'https://v3-cinemeta.strem.io';
// Keep only the fields we use: upstream series can carry large app_extras and
// thousands of episodes, while the free hosting tier has limited memory.
const metadataCache = new TtlCache({ maxEntries: 100, defaultTtlMs: 6 * 60 * 60 * 1000 });

export function clearPublicAddonCaches() {
  metadataCache.clear();
}

function origin(base, fallback) {
  return String(base || fallback).trim().replace(/\/+$/, '');
}

/** Nuvio's configurator uses a URL-encoded JSON path, NOT a base64 segment or query. */
export function nuvioConfiguredBase(config = {}) {
  const language = /^[a-z]{2,3}-[A-Z]{2}$/.test(config.metadataLanguage || '')
    ? config.metadataLanguage : 'es-MX';
  const region = /^[A-Z]{2}$/.test(config.metadataRegion || '')
    ? config.metadataRegion : 'US';
  const settings = encodeURIComponent(JSON.stringify({ language, region }));
  return `${origin(config.nuvioBase, NUVIO_BASE)}/${settings}`;
}

export function cinematBase(config = {}) {
  return origin(config.cinemetaBase, CINEMETA_BASE);
}

export function validPublicId(id) {
  return typeof id === 'string' && (/^tt\d{5,12}$/i.test(id) || /^tmdb:\d{1,12}$/i.test(id));
}

function cacheMeta(key, value) {
  if (remainingBudgetMs() > 0) metadataCache.set(key, value);
  return value;
}

/** Keep only the title, release year, ID equivalence and exact episode names.
 * Provider searches do not use Stremio fiches, images, trailers or synopses.
 */
function episodeKey(target) {
  return Number.isInteger(target?.season) && target.season >= 0 && Number.isInteger(target?.episode) && target.episode >= 1
    ? `${target.season}:${target.episode}` : '';
}

function compactGenres(source) {
  if (!Array.isArray(source?.genres)) return [];
  const out = [];
  for (const genre of source.genres) {
    const name = text(typeof genre === 'string' ? genre : genre?.name, 40);
    if (name && !out.some((existing) => existing.toLowerCase() === name.toLowerCase())) out.push(name);
    if (out.length >= 12) break;
  }
  return out;
}

function compactMeta(source, type, target) {
  if (!source || source.type !== type || !validPublicId(source.id) || !text(source.name, 300)) return null;
  const id = source.id.toLowerCase();
  const tmdbId = nuvioTmdbId(source, type);
  const requested = type === 'series' ? episodeKey(target) : '';
  const videos = [];
  if (type === 'series' && Array.isArray(source.videos)) {
    // A generic lookup keeps a bounded sample. A stream request needs only the
    // exact episode, even when it lies after the first 2,000 entries.
    const entries = requested ? source.videos : source.videos.slice(0, 2000);
    for (const video of entries) {
      const episode = video?.episode ?? video?.number;
      const videoId = typeof video?.id === 'string' ? video.id.toLowerCase() : '';
      if (!/^(?:tt\d{5,12}|tmdb:\d{1,12}):\d{1,3}:\d{1,4}$/.test(videoId) ||
          !Number.isInteger(video.season) || !Number.isInteger(episode) ||
          video.season < 0 || episode < 1 || videoId !== `${id}:${video.season}:${episode}`) continue;
      if (requested && `${video.season}:${episode}` !== requested) continue;
      videos.push({ id: videoId, title: text(video.title || video.name, 300) || `Episodio ${episode}`,
        season: video.season, episode });
      if (requested) break;
    }
  }
  const genres = compactGenres(source);
  return {
    id, type, name: text(source.name, 300),
    // Genres let anime-only providers skip titles that are conclusively not
    // animation instead of firing a mapping/search request for every title.
    ...(genres.length ? { genres } : {}),
    ...(text(source.releaseInfo || source.year, 40) ? { releaseInfo: text(source.releaseInfo || source.year, 40) } : {}),
    ...(text(source.released, 40) ? { released: text(source.released, 40) } : {}),
    ...(tmdbId ? { links: [{ name: 'TMDB', url: `https://www.themoviedb.org/${type === 'movie' ? 'movie' : 'tv'}/${tmdbId}` }] } : {}),
    ...(/^\d{1,12}$/.test(String(source.moviedb_id || '')) ? { moviedb_id: String(source.moviedb_id) } : {}),
    ...(type === 'series' ? { videos } : {}),
  };
}

/** Only validated IDs are ever requested; config bases are server-owned. */
export async function fetchNuvioMeta(type, id, config = {}, target, { timeoutMs = 3000 } = {}) {
  if (!['movie', 'series'].includes(type) || !validPublicId(id)) return null;
  const base = nuvioConfiguredBase(config);
  const key = `nuvio:${base}:${type}:${id}:${type === 'series' ? episodeKey(target) : ''}`;
  const cached = metadataCache.get(key);
  if (cached) return cached;
  const result = await fetchJson(`${base}/meta/${type}/${encodeURIComponent(id)}.json`, {
    timeoutMs, retries: 0, maxBytes: 2_500_000,
  });
  const meta = result.ok ? result.data?.meta : null;
  if (!meta || meta.type !== type || !validPublicId(meta.id)) return null;
  const requestedId = id.toLowerCase();
  if (requestedId.startsWith('tt') ? meta.id.toLowerCase() !== requestedId
    : meta.id.toLowerCase() !== requestedId && nuvioTmdbId(meta, type) !== requestedId.slice(5)) return null;
  const compact = compactMeta(meta, type, target);
  return compact ? cacheMeta(key, compact) : null;
}

export async function fetchCinemetaMeta(type, imdbId, config = {}, target) {
  if (!['movie', 'series'].includes(type) || !/^tt\d{5,12}$/i.test(imdbId || '')) return null;
  const base = cinematBase(config);
  const key = `cinemeta:${base}:${type}:${imdbId}:${type === 'series' ? episodeKey(target) : ''}`;
  const cached = metadataCache.get(key);
  if (cached) return cached;
  const result = await fetchJson(`${base}/meta/${type}/${imdbId}.json`, {
    timeoutMs: 3000, retries: 0, maxBytes: 2_500_000,
  });
  const meta = result.ok ? result.data?.meta : null;
  if (!meta || meta.type !== type || String(meta.id || meta.imdb_id).toLowerCase() !== imdbId.toLowerCase()) {
    return null;
  }
  const compact = compactMeta({ ...meta, id: meta.id || imdbId }, type, target);
  return compact ? cacheMeta(key, compact) : null;
}

function text(value, limit = 1000) {
  return (typeof value === 'string' ? value : Number.isFinite(value) ? String(value) : '')
    .trim().slice(0, limit);
}

/** Nuvio exposes a TMDB source link for some IMDb titles; validate it before using it as an ID. */
export function nuvioTmdbId(meta, type) {
  for (const link of Array.isArray(meta?.links) ? meta.links : []) {
    if (link?.name !== 'TMDB' || typeof link.url !== 'string') continue;
    try {
      const url = new URL(link.url);
      const prefix = type === 'movie' ? 'movie' : 'tv';
      const match = url.pathname.match(new RegExp(`^/${prefix}/(\\d{1,12})/?$`));
      if (url.protocol === 'https:' && url.hostname === 'www.themoviedb.org' && match) return match[1];
    } catch { /* Ignore malformed source links. */ }
  }
  return null;
}
