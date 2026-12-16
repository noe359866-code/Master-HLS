import { TtlCache } from './utils/cache.js';
import { remainingBudgetMs } from './utils/context.js';
import { fetchJson } from './utils/http.js';
import { assertOutboundUrl } from './utils/outbound.js';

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
  const language = /^[a-z]{2,3}-[A-Z]{2}$/.test(config.catalogLanguage || '')
    ? config.catalogLanguage : 'es-MX';
  const region = /^[A-Z]{2}$/.test(config.catalogRegion || '')
    ? config.catalogRegion : 'US';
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

function compactMeta(source, type) {
  const mapped = mapPublicMeta(source, type);
  if (!mapped) return null;
  const tmdbId = nuvioTmdbId(source, type);
  return {
    ...mapped,
    // Retain only the mapping and release data needed by stream providers.
    ...(tmdbId ? { links: [{ name: 'TMDB', url: `https://www.themoviedb.org/${type === 'movie' ? 'movie' : 'tv'}/${tmdbId}` }] } : {}),
    ...(/^\d{1,12}$/.test(String(source.moviedb_id || '')) ? { moviedb_id: String(source.moviedb_id) } : {}),
    ...(typeof source.released === 'string' ? { released: source.released.slice(0, 40) } : {}),
  };
}

/** Only validated IDs are ever requested; config bases are server-owned. */
export async function fetchNuvioMeta(type, id, config = {}) {
  if (!['movie', 'series'].includes(type) || !validPublicId(id)) return null;
  const base = nuvioConfiguredBase(config);
  const key = `nuvio:${base}:${type}:${id}`;
  const cached = metadataCache.get(key);
  if (cached) return cached;
  const result = await fetchJson(`${base}/meta/${type}/${encodeURIComponent(id)}.json`, {
    timeoutMs: 3000, retries: 0, maxBytes: 2_500_000,
  });
  const meta = result.ok ? result.data?.meta : null;
  if (!meta || meta.type !== type || !validPublicId(meta.id)) return null;
  const requestedId = id.toLowerCase();
  if (requestedId.startsWith('tt') ? meta.id.toLowerCase() !== requestedId
    : meta.id.toLowerCase() !== requestedId && nuvioTmdbId(meta, type) !== requestedId.slice(5)) return null;
  const compact = compactMeta(meta, type);
  return compact ? cacheMeta(key, compact) : null;
}

export async function fetchCinemetaMeta(type, imdbId, config = {}) {
  if (!['movie', 'series'].includes(type) || !/^tt\d{5,12}$/i.test(imdbId || '')) return null;
  const base = cinematBase(config);
  const key = `cinemeta:${base}:${type}:${imdbId}`;
  const cached = metadataCache.get(key);
  if (cached) return cached;
  const result = await fetchJson(`${base}/meta/${type}/${imdbId}.json`, {
    timeoutMs: 3000, retries: 0, maxBytes: 2_500_000,
  });
  const meta = result.ok ? result.data?.meta : null;
  if (!meta || meta.type !== type || String(meta.id || meta.imdb_id).toLowerCase() !== imdbId.toLowerCase()) {
    return null;
  }
  const compact = compactMeta({ ...meta, id: meta.id || imdbId }, type);
  return compact ? cacheMeta(key, compact) : null;
}

function text(value, limit = 1000) {
  return (typeof value === 'string' ? value : Number.isFinite(value) ? String(value) : '')
    .trim().slice(0, limit);
}

function artwork(value) {
  const raw = text(value, 2000);
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password
      ? assertOutboundUrl(url.href, { allowPrivate: false }) : undefined;
  } catch { return undefined; }
}

function names(values) {
  return Array.isArray(values) ? values.map((v) => text(v, 180)).filter(Boolean).slice(0, 16) : undefined;
}

/** Convert Nuvio/Cinemeta metadata to the Stremio shape without proxying arbitrary upstream fields. */
export function mapPublicMeta(source, type) {
  if (!source || source.type !== type || !validPublicId(source.id) || !text(source.name, 300)) return null;
  const id = source.id.toLowerCase();
  const videos = type === 'series' && Array.isArray(source.videos)
    ? source.videos.slice(0, 2000).flatMap((video) => {
      const episode = video?.episode ?? video?.number;
      const videoId = typeof video?.id === 'string' ? video.id.toLowerCase() : '';
      if (!/^(?:tt\d{5,12}|tmdb:\d{1,12}):\d{1,3}:\d{1,4}$/.test(videoId) ||
          !Number.isInteger(video.season) || !Number.isInteger(episode) ||
          video.season < 0 || episode < 1 ||
          videoId !== `${id}:${video.season}:${episode}`) return [];
      return [{
        id: videoId,
        title: text(video.title || video.name, 300) || `Episodio ${episode}`,
        season: video.season, episode,
        ...(text(video.released, 40) ? { released: text(video.released, 40) } : {}),
        ...(artwork(video.thumbnail) ? { thumbnail: artwork(video.thumbnail) } : {}),
        ...(text(video.overview || video.description) ? { overview: text(video.overview || video.description) } : {}),
      }];
    }) : [];
  const trailers = Array.isArray(source.trailers)
    ? source.trailers.filter((t) => /^[\w-]{11}$/.test(t?.source || '')).slice(0, 3)
      .map((t) => ({ source: t.source, type: text(t.type, 30) || 'Trailer' })) : [];
  return {
    id, type, name: text(source.name, 300),
    ...(artwork(source.poster) ? { poster: artwork(source.poster) } : {}),
    ...(artwork(source.background) ? { background: artwork(source.background) } : {}),
    ...(artwork(source.logo) ? { logo: artwork(source.logo) } : {}),
    ...(text(source.description) ? { description: text(source.description) } : {}),
    ...(text(source.releaseInfo || source.year, 40) ? { releaseInfo: text(source.releaseInfo || source.year, 40) } : {}),
    ...(text(source.imdbRating, 10) ? { imdbRating: text(source.imdbRating, 10) } : {}),
    ...(names(source.genres)?.length ? { genres: names(source.genres) } : {}),
    ...(names(source.cast)?.length ? { cast: names(source.cast) } : {}),
    ...(names(source.director)?.length ? { director: names(source.director) } : {}),
    ...(text(source.runtime, 40) ? { runtime: text(source.runtime, 40) } : {}),
    ...(id.startsWith('tt') ? { imdb_id: id } : {}),
    ...(trailers.length ? { trailers, trailerStreams: trailers.map((t) => ({ ytId: t.source, title: t.type })) } : {}),
    ...(type === 'series' ? { videos } : {}),
    behaviorHints: { defaultVideoId: type === 'series' ? (videos.find((v) => v.season >= 1)?.id || videos[0]?.id || id) : id },
  };
}

/** Keyless metadata, including older tmdb: IDs: Nuvio first, Cinemeta as backup. */
export async function resolvePublicMeta(target, config = {}) {
  const type = target.type;
  const id = target.imdbId || (target.tmdbId ? `tmdb:${target.tmdbId}` : null);
  if (!id) return null;
  const nuvio = await fetchNuvioMeta(type, id, config);
  const localized = mapPublicMeta(nuvio, type);
  if (localized && (type !== 'series' || localized.videos.length)) return localized;
  const imdb = target.imdbId || (/^tt\d{5,12}$/i.test(nuvio?.id || '') ? nuvio.id : null);
  const backup = mapPublicMeta(await fetchCinemetaMeta(type, imdb, config), type);
  if (!localized) return backup;
  if (!backup?.videos?.length) return localized;
  // Keep Nuvio's localized fiche; use Cinemeta's English episode list only
  // when Nuvio did not provide any episodes at all.
  return { ...localized, videos: backup.videos, behaviorHints: backup.behaviorHints };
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
