import { tmdbFetch } from './tmdb.js';
import {
  clearPublicAddonCaches, cinematBase, mapPublicMeta, nuvioConfiguredBase, resolvePublicMeta, validPublicId,
} from './public-addons.js';
import { fulfilledValues, mapLimit } from './utils/async.js';
import { TtlCache } from './utils/cache.js';
import { credentialFingerprint } from './utils/cache-key.js';
import { fetchJson } from './utils/http.js';

const IMG = 'https://image.tmdb.org/t/p';
const catalogCache = new TtlCache({ maxEntries: 600, defaultTtlMs: 30 * 60 * 1000 });
const metaCache = new TtlCache({ maxEntries: 1000, defaultTtlMs: 6 * 60 * 60 * 1000 });

export function clearCatalogCaches() {
  catalogCache.clear();
  metaCache.clear();
  clearPublicAddonCaches();
}

const GENRE_NAMES = {
  movie: {
    28: 'Acción', 12: 'Aventura', 16: 'Animación', 35: 'Comedia', 80: 'Crimen', 99: 'Documental',
    18: 'Drama', 10751: 'Familia', 14: 'Fantasía', 36: 'Historia', 27: 'Terror', 10402: 'Música',
    9648: 'Misterio', 10749: 'Romance', 878: 'Ciencia ficción', 53: 'Suspense', 10752: 'Bélica', 37: 'Western',
  },
  series: {
    10759: 'Acción y aventura', 16: 'Animación', 35: 'Comedia', 80: 'Crimen', 99: 'Documental', 18: 'Drama',
    10751: 'Familia', 10762: 'Kids', 9648: 'Misterio', 10763: 'Noticias', 10764: 'Reality',
    10765: 'Sci-Fi & Fantasy', 10766: 'Soap', 10767: 'Talk', 10768: 'Guerra y política', 37: 'Western',
  },
};

const CATALOG_TYPES = ['movie', 'series'];
const PAGE_SIZE = 20;

// One editorial order for the manifest and the configurator. Keys are stable:
// changing a display name must not break installed URLs or saved selections.
const CATALOG_GROUPS = [
  { key: 'discover', label: 'Descubrir', caption: 'Estrenos, cartelera y títulos populares.', items: [
    { key: 'estrenos', label: 'Estrenos', kind: 'discover', dynamic: 'estrenos', essential: true },
    { key: 'en-cines', label: 'En cines', types: ['movie'], kind: 'now_playing', essential: true },
    { key: 'tendencia', label: 'Tendencias', kind: 'trending', essential: true },
    { key: 'populares', label: 'Populares', kind: 'popular' },
  ] },
  { key: 'platforms', label: 'Plataformas', caption: 'Disponibilidad por suscripción en la región elegida.', items: [
    { key: 'apple', label: 'Apple TV+', providers: '350' },
    { key: 'crunchyroll', label: 'Crunchyroll', providers: '283' },
    { key: 'disney', label: 'Disney+', providers: '337' },
    { key: 'max', label: 'Max', providers: '1899' },
    { key: 'netflix', label: 'Netflix', providers: '8|1796' },
    { key: 'paramount', label: 'Paramount+', providers: '2303|2616' },
    { key: 'prime', label: 'Prime Video', providers: '9|2100' },
  ] },
  { key: 'genres', label: 'Géneros', caption: 'Explora por el tipo de historia que te apetece.', items: [
    { key: 'accion', label: 'Acción', names: { series: 'Acción y aventura' }, genres: { movie: 28, series: 10759 } },
    { key: 'drama', label: 'Drama', genres: { movie: 18, series: 18 } },
  ] },
  { key: 'search', label: 'Búsqueda', caption: 'Activa los resultados de Fanpelis al buscar en Stremio.', items: [
    { key: 'buscar', label: 'Buscar', kind: 'search', essential: true },
  ] },
];

const entries = CATALOG_GROUPS.flatMap(({ items }) => items);
const SPECS = CATALOG_TYPES.flatMap((type) => entries
  .filter(({ types }) => !types || types.includes(type))
  .map(({ key, label, names, genres, kind = 'discover', providers, dynamic }) => ({
    id: `mh-${key}`, key, type, name: names?.[type] || label, kind, genre: genres?.[type], providers, dynamic,
  })));

// Only map shelves that Nuvio really exposes. Keep the existing mh-* IDs so
// users' saved selections survive switching between keyless and personal TMDB.
// Never label a different provider's shelf as Apple TV+/Max/etc. on fallback.
const NUVIO_SHELVES = {
  estrenos: { movie: 'new-and-upcoming-movies', series: 'new-and-returning-series' },
  tendencia: { movie: 'trending-movies', series: 'trending-series' },
  populares: { movie: 'popular-movies', series: 'popular-series' },
  netflix: { movie: 'netflix-movies', series: 'netflix-series' },
  disney: { movie: 'disney-plus-movies', series: 'disney-plus-series' },
  prime: { movie: 'prime-video-movies', series: 'prime-video-series' },
  accion: { movie: 'critically-acclaimed-movies', series: 'critically-acclaimed-series', genre: { movie: 'Action', series: 'Action & Adventure' } },
  drama: { movie: 'critically-acclaimed-movies', series: 'critically-acclaimed-series', genre: { movie: 'Drama', series: 'Drama' } },
  buscar: { movie: 'popular-movies', series: 'popular-series' },
};

/** Unique catalog keys (for user-config validation). */
export function getCatalogKeys() {
  return entries.map(({ key }) => key);
}

/** Grouped catalog options for the configuration UI. */
export function getCatalogOptions() {
  return CATALOG_GROUPS.map(({ key, label, caption, items }) => ({
    key, label, caption,
    items: items.map(({ key: itemKey, label: itemLabel, types = CATALOG_TYPES, essential = false }) => ({
      key: itemKey, label: itemLabel, types: [...types], essential,
      keylessTypes: types.filter((type) => Boolean(NUVIO_SHELVES[itemKey]?.[type])),
    })),
  }));
}

/** Manifest catalog entries, filtered by the user's config (types + keys). */
export function getCatalogManifest(config = {}) {
  const types = Array.isArray(config.catalogTypes) ? config.catalogTypes : CATALOG_TYPES;
  const keys = Array.isArray(config.catalogKeys) ? new Set(config.catalogKeys) : null;
  const keyless = !config.tmdbApiKey;
  return SPECS.filter((s) => types.includes(s.type) && (!keys || keys.has(s.key)) &&
    (!keyless || NUVIO_SHELVES[s.key]?.[s.type])).map((s) => ({
    type: s.type,
    id: s.id,
    // Nuvio includes upcoming titles; this is not the TMDB-only "in cinemas" row.
    name: keyless && s.key === 'estrenos'
      ? (s.type === 'movie' ? 'Novedades y próximos estrenos' : 'Novedades y regresos') : s.name,
    pageSize: PAGE_SIZE,
    extra: s.kind === 'search'
      ? [{ name: 'search', isRequired: true }, { name: 'skip' }]
      : [{ name: 'skip' }],
  }));
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}
function daysAgo(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return isoDate(d);
}
function yearOf(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})/);
  return m ? m[1] : undefined;
}
function img(path, size) {
  return path ? `${IMG}/${size}${path}` : undefined;
}
function rating(v) {
  return Number.isFinite(v) && v > 0 ? String(Number(v).toFixed(1)) : undefined;
}

function mapPreview(r, type) {
  if (!Number.isSafeInteger(r?.id) || r.id <= 0 || r.adult === true) return null;
  const name = [r.title, r.name, r.original_title, r.original_name]
    .find((value) => typeof value === 'string' && value.trim())?.trim();
  if (!name) return null;
  const genreMap = GENRE_NAMES[type];
  const genres = Array.isArray(r.genre_ids)
    ? r.genre_ids.map((g) => genreMap[g]).filter(Boolean).slice(0, 3)
    : undefined;
  return {
    id: `tmdb:${r.id}`,
    type,
    name,
    poster: img(r.poster_path, 'w500'),
    posterShape: 'poster',
    background: img(r.backdrop_path, 'w1280'),
    description: r.overview || undefined,
    releaseInfo: yearOf(r.release_date || r.first_air_date),
    imdbRating: rating(r.vote_average),
    genres: genres && genres.length ? genres : undefined,
  };
}

/** Parse the Stremio `extra` path segment ("skip=20&search=matrix"). */
export function parseCatalogExtra(raw) {
  // Express has already decoded route parameters: a literal '%' must not
  // cause URIError, and an encoded '&' in a title must not split the search.
  const decode = (value) => {
    try { return decodeURIComponent(value).trim(); } catch { return value.trim(); }
  };
  const out = {};
  for (const part of String(raw || '').split(/&(?=(?:skip|search|genre)=)/)) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = decode(part.slice(0, eq));
    const v = decode(part.slice(eq + 1));
    if (k) out[k] = v;
  }
  return out;
}

function publicPreview(row, type) {
  if (row?.adult === true || !validPublicId(row?.id)) return null;
  const meta = mapPublicMeta(row, type);
  if (!meta) return null;
  const { id, name, poster, background, description, releaseInfo, imdbRating, genres } = meta;
  return { id, type, name, poster, posterShape: 'poster', background, description, releaseInfo, imdbRating, genres };
}

async function resolveKeylessCatalog(spec, extra, config) {
  const shelf = NUVIO_SHELVES[spec.key];
  if (!shelf?.[spec.type]) return { metas: [] };
  const search = String(extra.search || '').trim().slice(0, 120);
  if (spec.kind === 'search' && !search) return { metas: [] };
  const skip = Math.min(10_000, Math.max(0, Number.parseInt(extra.skip, 10) || 0));
  const base = nuvioConfiguredBase(config);
  const cmBase = cinematBase(config);
  const cacheKey = JSON.stringify(['keyless', base, cmBase, spec.type, spec.id, skip, search]);
  const cached = catalogCache.get(cacheKey);
  if (cached) return cached;

  const extras = [];
  if (spec.kind === 'search') extras.push(`search=${encodeURIComponent(search)}`);
  if (shelf.genre?.[spec.type]) extras.push(`genre=${encodeURIComponent(shelf.genre[spec.type])}`);
  if (skip) extras.push(`skip=${skip}`);
  const resource = `catalog/${spec.type}/${shelf[spec.type]}${extras.length ? `/${extras.join('&')}` : ''}.json`;
  const nuvio = await fetchJson(`${base}/${resource}`, { timeoutMs: 4500, retries: 0 });
  let rows = nuvio.ok && Array.isArray(nuvio.data?.metas) ? nuvio.data.metas : [];
  let ok = nuvio.ok && Array.isArray(nuvio.data?.metas);

  // Only search may fall back to Cinemeta. Replacing a Netflix shelf with an
  // unrelated top list when Nuvio is unavailable would misrepresent it.
  if (spec.kind === 'search' && !rows.some((row) => publicPreview(row, spec.type))) {
    const cmExtra = [`search=${encodeURIComponent(search)}`, ...(skip ? [`skip=${skip}`] : [])].join('&');
    const cm = await fetchJson(`${cmBase}/catalog/${spec.type}/top/${cmExtra}.json`, { timeoutMs: 3500, retries: 0 });
    if (cm.ok && Array.isArray(cm.data?.metas)) {
      rows = cm.data.metas;
      ok = true;
    }
  }
  const seen = new Set();
  const metas = [];
  for (const row of rows) {
    const preview = publicPreview(row, spec.type);
    if (!preview || seen.has(preview.id)) continue;
    seen.add(preview.id);
    metas.push(preview);
    if (metas.length >= PAGE_SIZE) break;
  }
  const result = { metas };
  // A failed upstream request is not proof that a shelf is empty.
  if (ok) catalogCache.set(cacheKey, result, metas.length ? 30 * 60 * 1000 : 2 * 60 * 1000);
  return result;
}

export async function resolveCatalog({ type, id, extra = {} }, config = {}) {
  if (!config.enableCatalogs) return { metas: [] };
  const spec = SPECS.find((s) => s.id === id && s.type === type);
  if (!spec) return { metas: [] };
  if (Array.isArray(config.catalogTypes) && !config.catalogTypes.includes(type)) return { metas: [] };
  if (Array.isArray(config.catalogKeys) && !config.catalogKeys.includes(spec.key)) return { metas: [] };
  if (!config.tmdbApiKey) return resolveKeylessCatalog(spec, extra, config);

  const lang = config.catalogLanguage || 'es-MX';
  const region = config.catalogRegion || 'US';
  const base = config.tmdbApiBase;
  const key = config.tmdbApiKey;
  const skip = Math.max(0, Number(extra.skip) || 0);
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const search = String(extra.search || '').trim();
  const media = type === 'series' ? 'tv' : 'movie';

  const cacheKey = JSON.stringify([type, id, page, search, lang, region, base, credentialFingerprint(key)]);
  const cached = catalogCache.get(cacheKey);
  if (cached) return cached;

  let data = null;
  if (spec.kind === 'search') {
    if (!search) return { metas: [] };
    data = await tmdbFetch(`/search/${media}`, key, { query: search, language: lang, page, include_adult: false }, 6000, base);
  } else if (spec.kind === 'trending') {
    data = await tmdbFetch(`/trending/${media}/week`, key, { language: lang, page }, 6000, base);
  } else if (spec.kind === 'now_playing') {
    data = await tmdbFetch('/movie/now_playing', key, { language: lang, page, region }, 6000, base);
  } else if (spec.kind === 'popular') {
    data = await tmdbFetch(`/${media}/popular`, key, { language: lang, page, region }, 6000, base);
  } else {
    // discover
    const params = { language: lang, page, include_adult: false, sort_by: 'popularity.desc' };
    if (spec.providers) {
      params.with_watch_providers = spec.providers;
      params.watch_region = region;
      params.with_watch_monetization_types = 'flatrate';
    } else if (spec.genre) {
      params.with_genres = String(spec.genre);
      params['vote_count.gte'] = 50;
    } else if (spec.dynamic === 'estrenos') {
      params['vote_count.gte'] = type === 'series' ? 5 : 10;
      if (type === 'series') {
        params.sort_by = 'first_air_date.desc';
        params['first_air_date.lte'] = isoDate(new Date());
        params['first_air_date.gte'] = daysAgo(90);
      } else {
        params.sort_by = 'primary_release_date.desc';
        params['primary_release_date.lte'] = isoDate(new Date());
        params['primary_release_date.gte'] = daysAgo(60);
        params.region = region;
      }
    }
    data = await tmdbFetch(`/discover/${media}`, key, params, 6000, base);
  }

  const metas = [];
  const seen = new Set();
  for (const row of Array.isArray(data?.results) ? data.results : []) {
    const card = mapPreview(row, type);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    metas.push(card);
  }
  const result = { metas };
  catalogCache.set(cacheKey, result, metas.length ? 30 * 60 * 1000 : 2 * 60 * 1000);
  return result;
}

function pickLogo(images) {
  const logos = images?.logos;
  if (!Array.isArray(logos) || !logos.length) return undefined;
  const best =
    logos.find((l) => l.iso_639_1 === 'es') ||
    logos.find((l) => l.iso_639_1 === 'en') ||
    logos[0];
  return img(best?.file_path, 'w500');
}

function pickTrailers(videos) {
  const list = (videos?.results || []).filter((v) => v.site === 'YouTube' && /trailer|teaser/i.test(v.type));
  return list.slice(0, 3).map((v) => ({ title: v.name || 'Tráiler', ytId: v.key }));
}

function mapSeasonEpisodes(tmdbId, seasonNumber, episodes) {
  return (Array.isArray(episodes) ? episodes : []).map((ep) => ({
    id: `tmdb:${tmdbId}:${seasonNumber}:${ep.episode_number}`,
    title: ep.name || `Episodio ${ep.episode_number}`,
    season: seasonNumber,
    episode: ep.episode_number,
    released: ep.air_date ? `${ep.air_date}T00:00:00.000Z` : undefined,
    thumbnail: img(ep.still_path, 'w300'),
    overview: ep.overview || undefined,
  }));
}

async function buildSeriesVideos(tmdbId, detail, config) {
  const rawSeasons = Array.isArray(detail.seasons) ? detail.seasons : [];
  let seasons = rawSeasons.filter((s) => Number.isInteger(s.season_number) && s.season_number >= 1);
  if (seasons.length === 0) {
    seasons = rawSeasons.filter((s) => Number.isInteger(s.season_number) && s.season_number >= 0);
  }
  const lang = config.catalogLanguage || 'es-MX';
  const capped = seasons.slice(0, 40);
  if (capped.length === 0) return [];

  const collected = [];
  const missing = [];

  // For multi-season series/anime (>4 seasons), batch up to 20 seasons per TMDB
  // append_to_response request instead of firing 20-40 separate HTTP calls.
  if (capped.length > 4) {
    for (let i = 0; i < capped.length; i += 20) {
      const chunk = capped.slice(i, i + 20);
      const append = chunk.map((s) => `season/${s.season_number}`).join(',');
      const batch = await tmdbFetch(
        `/tv/${tmdbId}`,
        config.tmdbApiKey,
        { language: lang, append_to_response: append },
        8000,
        config.tmdbApiBase,
      );
      for (const s of chunk) {
        const seasonData = batch?.[`season/${s.season_number}`];
        if (Array.isArray(seasonData?.episodes)) {
          collected.push(...mapSeasonEpisodes(tmdbId, s.season_number, seasonData.episodes));
        } else {
          missing.push(s);
        }
      }
    }
  } else {
    missing.push(...capped);
  }

  if (missing.length > 0) {
    const groups = await mapLimit(missing, 5, async (s) => {
      const data = await tmdbFetch(
        `/tv/${tmdbId}/season/${s.season_number}`,
        config.tmdbApiKey,
        { language: lang },
        6000,
        config.tmdbApiBase,
      );
      return mapSeasonEpisodes(tmdbId, s.season_number, data?.episodes);
    });
    collected.push(...fulfilledValues(groups));
  }

  return collected.sort((a, b) => a.season - b.season || a.episode - b.episode);
}

/** Full metadata for a catalog item, incl. localized keyless IMDb episodes. */
export async function resolveTmdbMeta(target, config = {}) {
  const type = target.type === 'series' ? 'series' : 'movie';
  if (!config.tmdbApiKey) {
    return { meta: await resolvePublicMeta({ ...target, type }, config) };
  }
  const media = type === 'series' ? 'tv' : 'movie';
  const lang = config.catalogLanguage || 'es-MX';
  const base = config.tmdbApiBase;
  const key = config.tmdbApiKey;

  let tmdbId = target.tmdbId ? String(target.tmdbId) : null;
  if (!tmdbId && target.imdbId) {
    const find = await tmdbFetch(`/find/${target.imdbId}`, key, { external_source: 'imdb_id', language: lang }, 5000, base);
    const first = (type === 'series' ? find?.tv_results : find?.movie_results)?.[0];
    tmdbId = first?.id ? String(first.id) : null;
    if (!tmdbId) {
      return { meta: await resolvePublicMeta({ ...target, type }, config) };
    }
  }
  if (!tmdbId) return { meta: null };

  const cacheKey = `meta:${type}:${tmdbId}:${lang}:${base}:${credentialFingerprint(key)}`;
  const cached = metaCache.get(cacheKey);
  if (cached) return cached;

  const append = type === 'series'
    ? 'external_ids,images,videos,credits,content_ratings'
    : 'external_ids,images,videos,credits,release_dates';
  let detail = await tmdbFetch(`/${media}/${tmdbId}`, key, {
    language: lang,
    include_image_language: 'es,en,null',
    append_to_response: append,
  }, 7000, base);
  if (!detail?.id) {
    // Fallback with minimal append_to_response in case images/videos timed out
    detail = await tmdbFetch(`/${media}/${tmdbId}`, key, {
      language: lang,
      append_to_response: 'external_ids',
    }, 6000, base);
  }
  if (!detail?.id) {
    return { meta: await resolvePublicMeta({ ...target, type }, config) };
  }

  const name = detail.title || detail.name || detail.original_title || detail.original_name;
  const year = yearOf(detail.release_date || detail.first_air_date);
  const endYear = yearOf(detail.last_air_date);
  const releaseInfo = type === 'series'
    ? (detail.status === 'Ended' && endYear && endYear !== year ? `${year}-${endYear}` : `${year || ''}-`)
    : year;
  const runtimeMin = type === 'movie' ? detail.runtime : (detail.episode_run_time || [])[0];
  const cast = (detail.credits?.cast || []).slice(0, 8).map((c) => c.name).filter(Boolean);
  const director = type === 'movie'
    ? (detail.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name).slice(0, 3)
    : (detail.created_by || []).map((c) => c.name).slice(0, 3);
  const trailerStreams = pickTrailers(detail.videos);

  const meta = {
    id: `tmdb:${tmdbId}`,
    type,
    name,
    poster: img(detail.poster_path, 'w500'),
    posterShape: 'poster',
    background: img(detail.backdrop_path, 'original'),
    logo: pickLogo(detail.images),
    description: detail.overview || undefined,
    releaseInfo: releaseInfo || undefined,
    imdbRating: rating(detail.vote_average),
    runtime: runtimeMin ? `${runtimeMin} min` : undefined,
    genres: (detail.genres || []).map((g) => g.name).filter(Boolean),
    cast: cast.length ? cast : undefined,
    director: director.length ? director : undefined,
    country: (detail.production_countries || []).map((c) => c.iso_3166_1).join(', ') || undefined,
    language: detail.original_language || undefined,
    imdb_id: detail.external_ids?.imdb_id || undefined,
    status: detail.status || undefined,
    trailerStreams: trailerStreams.length ? trailerStreams : undefined,
    trailers: trailerStreams.map((t) => ({ source: t.ytId, type: 'Trailer' })),
    behaviorHints: { defaultVideoId: type === 'series' ? `tmdb:${tmdbId}:1:1` : `tmdb:${tmdbId}` },
  };

  if (type === 'series') {
    meta.videos = await buildSeriesVideos(tmdbId, detail, config);
  }

  const result = { meta };
  metaCache.set(cacheKey, result, 6 * 60 * 60 * 1000);
  return result;
}
