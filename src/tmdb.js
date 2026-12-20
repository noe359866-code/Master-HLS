import { fetchCinemetaMeta, fetchNuvioMeta, nuvioTmdbId } from './public-addons.js';
import { TtlCache } from './utils/cache.js';
import { credentialFingerprint } from './utils/cache-key.js';
import { remainingBudgetMs } from './utils/context.js';
import { fetchJson } from './utils/http.js';

const TMDB_API_BASE = 'https://api.themoviedb.org/3';
// Missing/failed internal lookups must not hide a recovered localized title for
// six hours, or freeze a partial stream result for the normal 30-minute TTL.
export const PARTIAL_METADATA_TTL_MS = 30_000;

const metaCache = new TtlCache({ maxEntries: 1000, defaultTtlMs: 6 * 60 * 60 * 1000 });

export async function tmdbFetch(path, apiKey, params = {}, timeoutMs = 5000, baseUrl = TMDB_API_BASE) {
  if (!apiKey) return null;
  const url = new URL(`${baseUrl}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  const headers = { Accept: 'application/json' };
  const isV4Bearer = apiKey.startsWith('eyJ') || apiKey.length > 48;
  if (isV4Bearer) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    url.searchParams.set('api_key', apiKey);
  }

  const res = await fetchJson(url.toString(), { headers, timeoutMs, retries: 1 });
  return res.ok ? res.data : null;
}

function localeParts(locale = '') {
  const match = String(locale).match(/^([a-z]{2,3})-([A-Z]{2})$/);
  return match ? { language: match[1].toLowerCase(), region: match[2].toUpperCase() } : null;
}

function collectTitles(detail, extraTitle = '', locale = 'es-MX') {
  const candidates = [];
  const push = (val) => {
    const clean = String(val || '').trim();
    if (clean && !candidates.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      candidates.push(clean);
    }
  };

  push(extraTitle);
  push(detail?.title);
  push(detail?.name);

  const translations = detail?.translations?.translations;
  if (Array.isArray(translations)) {
    const preferred = localeParts(locale) || { language: 'es', region: 'MX' };
    // Try the configured locale first, then familiar Spanish/English variants,
    // then other available translations so title-based providers can search
    // catalogs published in a different language from the user's UI.
    const ordered = [...translations].sort((a, b) => {
      const rank = (entry) => {
        const lang = String(entry?.iso_639_1 || '').toLowerCase();
        const region = String(entry?.iso_3166_1 || '').toUpperCase();
        if (lang === preferred.language && region === preferred.region) return 0;
        if (lang === preferred.language) return 1;
        if (lang === 'es' && region === 'MX') return 2;
        if (lang === 'es' && region === 'ES') return 3;
        if (lang === 'en' && region === 'US') return 4;
        return 5;
      };
      return rank(a) - rank(b);
    });
    for (const translation of ordered) {
      push(translation?.data?.title || translation?.data?.name);
      // Keep the query fan-out bounded when TMDB has a very large translation list.
      if (candidates.length >= 11) break;
    }
  }

  push(detail?.original_title);
  push(detail?.original_name);
  return candidates;
}

function extractYear(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})/);
  return m ? Number.parseInt(m[1], 10) : null;
}

function validTmdbId(value) {
  return /^\d{1,12}$/.test(String(value ?? '')) && Number(value) > 0;
}

/**
 * Resolve localized and original title aliases for stream providers. TMDB is
 * optional: Nuvio (configured locale) + Cinemeta (IMDb/original title) are
 * queried in parallel when no key is available, within the caller's budget.
 */
export async function resolveMediaMetadata(target, tmdbApiKey = '', tmdbApiBase = TMDB_API_BASE, addonConfig = {}) {
  const { type, imdbId: rawImdb, tmdbId: rawTmdb, season, episode } = target;
  const base = tmdbApiBase || TMDB_API_BASE;
  const metadataLanguage = localeParts(addonConfig.metadataLanguage) ? addonConfig.metadataLanguage : 'es-MX';
  const key = JSON.stringify([
    type, rawImdb, rawTmdb, season, episode, base, credentialFingerprint(tmdbApiKey),
    addonConfig.nuvioBase, addonConfig.cinemetaBase, addonConfig.metadataLanguage, addonConfig.metadataRegion,
  ]);
  const cached = metaCache.get(key);
  if (cached) return cached;

  let imdbId = rawImdb || null;
  let tmdbId = rawTmdb || null;
  let title = null;
  let originalTitle = null;
  let titles = [];
  let year = null;
  let episodeTitle = null;
  let metadataIncomplete = false;
  // Genre names (localized where the source provides them). Only used as a
  // fail-open scope signal for anime-only providers; never for matching.
  const genres = [];
  const pushGenres = (list) => {
    if (!Array.isArray(list)) return;
    for (const genre of list) {
      const name = String(typeof genre === 'string' ? genre : genre?.name || '').trim().slice(0, 40);
      if (name && !genres.some((existing) => existing.toLowerCase() === name.toLowerCase())) genres.push(name);
      if (genres.length >= 12) break;
    }
  };

  if (tmdbApiKey) {
    // 1. If only IMDb ID is known, map to TMDB via /find
    if (!tmdbId && imdbId) {
      const findRes = await tmdbFetch(`/find/${imdbId}`, tmdbApiKey, {
        external_source: 'imdb_id',
        language: metadataLanguage,
      }, 5000, base);
      if (!findRes) metadataIncomplete = true;
      if (findRes) {
        // IMDb IDs can occasionally match another media type. Never borrow
        // its TMDB ID for a movie/series supplied by a different catalog.
        const list = type === 'movie' ? findRes.movie_results : findRes.tv_results;
        const first = Array.isArray(list) ? list[0] : null;
        if (validTmdbId(first?.id)) {
          tmdbId = String(first.id);
          title = first.title || first.name || null;
          originalTitle = first.original_title || first.original_name || null;
          year = extractYear(first.release_date || first.first_air_date);
          // TMDB genre id 16 is Animation in both the movie and TV lists.
          if (Array.isArray(first.genre_ids) && first.genre_ids.includes(16)) pushGenres(['Animation']);
        }
      }
    }

    // 2. Fetch full TMDB details + external_ids + translations
    if (tmdbId) {
      const endpoint = type === 'movie' ? `/movie/${tmdbId}` : `/tv/${tmdbId}`;
      const detail = await tmdbFetch(endpoint, tmdbApiKey, {
        language: metadataLanguage,
        append_to_response: 'external_ids,translations',
      }, 5000, base);
      const detailMatches = validTmdbId(detail?.id) && Number(detail.id) === Number(tmdbId);
      if (!detailMatches) metadataIncomplete = true;
      if (detailMatches) {
        if (!imdbId && /^tt\d{5,12}$/i.test(String(detail.external_ids?.imdb_id || ''))) {
          imdbId = String(detail.external_ids.imdb_id).toLowerCase();
        }
        title = detail.title || detail.name || title;
        originalTitle = detail.original_title || detail.original_name || originalTitle;
        year = extractYear(detail.release_date || detail.first_air_date) || year;
        titles = collectTitles(detail, title, metadataLanguage);
        pushGenres(detail.genres);
      }

      // 3. Episode title for series
      if (type === 'series' && Number.isInteger(season) && Number.isInteger(episode)) {
        const epDetail = await tmdbFetch(
          `/tv/${tmdbId}/season/${season}/episode/${episode}`,
          tmdbApiKey,
          { language: metadataLanguage },
          3500,
          base,
        );
        const episodeMatches = epDetail &&
          (epDetail.season_number == null || epDetail.season_number === season) &&
          (epDetail.episode_number == null || epDetail.episode_number === episode);
        if (!episodeMatches) metadataIncomplete = true;
        if (episodeMatches && epDetail.name) {
          episodeTitle = String(epDetail.name).trim();
        }
      }
    }
  }

  // 4. No key, failed TMDB lookup or missing episode: Nuvio supplies the
  // localized name and exact episode; Cinemeta supplies the original IMDb
  // name and TMDB ID. Legacy personal keys must not block the public fallback.
  const needsEpisode = type === 'series' && Number.isInteger(season) &&
    Number.isInteger(episode) && !episodeTitle;
  if (titles.length === 0 || (!tmdbId && imdbId) || needsEpisode) {
    const nuvioId = imdbId || (tmdbId ? `tmdb:${tmdbId}` : null);
    let [localized, original] = await Promise.all([
      nuvioId ? fetchNuvioMeta(type, nuvioId, addonConfig, target) : null,
      imdbId ? fetchCinemetaMeta(type, imdbId, addonConfig, target) : null,
    ]);
    const resolvedImdb = /^tt\d{5,12}$/i.test(localized?.id || '') ? localized.id.toLowerCase() : null;
    imdbId = imdbId || resolvedImdb;
    const cm = original || (resolvedImdb && remainingBudgetMs() > 600
      ? await fetchCinemetaMeta(type, resolvedImdb, addonConfig, target) : null);
    // Nuvio's IMDb-id meta lookup intermittently returns an empty `meta` for
    // titles it does catalogue, while the TMDB-id lookup is reliable. When
    // the parallel Cinemeta lookup just supplied the TMDB id, retry the
    // localized lookup by that id instead of losing the Spanish title: with
    // only Cinemeta's English title, Spanish-titled catalogues (LaMovie)
    // find nothing via their API and fall back to a slow HTML scrape.
    const cmTmdbId = cm?.moviedb_id && /^\d{1,12}$/.test(String(cm.moviedb_id))
      ? String(cm.moviedb_id) : null;
    if (!localized && cmTmdbId && nuvioId?.startsWith('tt') && remainingBudgetMs() > 900) {
      localized = await fetchNuvioMeta(type, `tmdb:${cmTmdbId}`, addonConfig, target, {
        timeoutMs: Math.min(2500, Math.max(700, remainingBudgetMs() - 250)),
      });
    }
    // Even a genuine 404 could become available later (e.g. newly indexed in
    // Nuvio). Cache the usable partial response briefly, never for six hours.
    if ((nuvioId && !localized) || (imdbId && !cm)) metadataIncomplete = true;
    tmdbId = tmdbId || (cm?.moviedb_id && /^\d{1,12}$/.test(String(cm.moviedb_id))
      ? String(cm.moviedb_id) : null) || nuvioTmdbId(localized, type);
    title = title || localized?.name || cm?.name || null;
    originalTitle = originalTitle || cm?.name || localized?.name || null;
    year = year || extractYear(localized?.releaseInfo || localized?.released || cm?.releaseInfo || cm?.year);
    if (type === 'series' && Number.isInteger(season) && Number.isInteger(episode) && !episodeTitle) {
      const video = [localized, cm].flatMap((source) => Array.isArray(source?.videos) ? source.videos : [])
        .find((v) => v?.season === season && (v.episode === episode || v.number === episode));
      episodeTitle = video?.title || video?.name || null;
    }
    pushGenres(localized?.genres);
    pushGenres(cm?.genres);
    const seen = new Set();
    for (const candidate of [title, localized?.name, cm?.name, originalTitle]) {
      const clean = typeof candidate === 'string' ? candidate.trim() : '';
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        titles.push(clean);
      }
    }
  }

  if (titles.length === 0 && title) titles = [title];
  if (needsEpisode && !episodeTitle) metadataIncomplete = true;

  const result = {
    type,
    imdbId,
    tmdbId,
    title: title || imdbId || (tmdbId ? `TMDB ${tmdbId}` : ''),
    originalTitle: originalTitle || title || '',
    titles,
    year,
    genres,
    season,
    episode,
    episodeTitle,
    metadataIncomplete,
  };

  if (remainingBudgetMs() > 0) {
    metaCache.set(key, result, metadataIncomplete || titles.length === 0
      ? PARTIAL_METADATA_TTL_MS : 6 * 60 * 60 * 1000);
  }
  return result;
}

export function formatTitleLabel(meta) {
  if (!meta) return '';
  const base = meta.title || meta.imdbId || (meta.tmdbId ? `TMDB ${meta.tmdbId}` : '');
  if (meta.type === 'series' && Number.isInteger(meta.season) && Number.isInteger(meta.episode)) {
    const s = String(meta.season).padStart(2, '0');
    const e = String(meta.episode).padStart(2, '0');
    const epPart = meta.episodeTitle ? ` — ${meta.episodeTitle}` : '';
    return `${base} · S${s}E${e}${epPart}`;
  }
  return meta.year ? `${base} (${meta.year})` : base;
}
