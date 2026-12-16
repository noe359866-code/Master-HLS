import { fetchCinemetaMeta, fetchNuvioMeta, nuvioTmdbId } from './public-addons.js';
import { TtlCache } from './utils/cache.js';
import { credentialFingerprint } from './utils/cache-key.js';
import { remainingBudgetMs } from './utils/context.js';
import { fetchJson } from './utils/http.js';

const TMDB_API_BASE = 'https://api.themoviedb.org/3';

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

function collectTitles(detail, extraTitle = '') {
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
    // Prefer Latin American Spanish, Spain Spanish, then English
    for (const pref of ['MX', 'ES', 'US']) {
      for (const t of translations) {
        if (t?.iso_3166_1 === pref) {
          push(t?.data?.title || t?.data?.name);
        }
      }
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

/**
 * Resolve localized and original title aliases for stream providers. TMDB is
 * optional: Nuvio (configured locale) + Cinemeta (IMDb/original title) are
 * queried in parallel when no key is available, within the caller's budget.
 */
export async function resolveMediaMetadata(target, tmdbApiKey = '', tmdbApiBase = TMDB_API_BASE, addonConfig = {}) {
  const { type, imdbId: rawImdb, tmdbId: rawTmdb, season, episode } = target;
  const base = tmdbApiBase || TMDB_API_BASE;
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

  if (tmdbApiKey) {
    // 1. If only IMDb ID is known, map to TMDB via /find
    if (!tmdbId && imdbId) {
      const findRes = await tmdbFetch(`/find/${imdbId}`, tmdbApiKey, {
        external_source: 'imdb_id',
        language: 'es-MX',
      }, 5000, base);
      if (findRes) {
        const list =
          type === 'movie'
            ? [...(findRes.movie_results || []), ...(findRes.tv_results || [])]
            : [...(findRes.tv_results || []), ...(findRes.movie_results || [])];
        const first = list[0];
        if (first?.id) {
          tmdbId = String(first.id);
          title = first.title || first.name || null;
          originalTitle = first.original_title || first.original_name || null;
          year = extractYear(first.release_date || first.first_air_date);
        }
      }
    }

    // 2. Fetch full TMDB details + external_ids + translations
    if (tmdbId) {
      const endpoint = type === 'movie' ? `/movie/${tmdbId}` : `/tv/${tmdbId}`;
      const detail = await tmdbFetch(endpoint, tmdbApiKey, {
        language: 'es-MX',
        append_to_response: 'external_ids,translations',
      }, 5000, base);
      if (detail) {
        if (!imdbId && detail.external_ids?.imdb_id) {
          imdbId = String(detail.external_ids.imdb_id).toLowerCase();
        }
        title = detail.title || detail.name || title;
        originalTitle = detail.original_title || detail.original_name || originalTitle;
        year = extractYear(detail.release_date || detail.first_air_date) || year;
        titles = collectTitles(detail, title);
      }

      // 3. Episode title for series
      if (type === 'series' && Number.isInteger(season) && Number.isInteger(episode)) {
        const epDetail = await tmdbFetch(
          `/tv/${tmdbId}/season/${season}/episode/${episode}`,
          tmdbApiKey,
          { language: 'es-MX' },
          3500,
          base,
        );
        if (epDetail?.name) {
          episodeTitle = String(epDetail.name).trim();
        }
      }
    }
  }

  // 4. No key (or TMDB details failed): Nuvio supplies the localized name and
  // exact episode; Cinemeta supplies the original IMDb name and TMDB ID.
  if (titles.length === 0 || (!tmdbId && imdbId)) {
    const nuvioId = imdbId || (tmdbId ? `tmdb:${tmdbId}` : null);
    const [localized, original] = await Promise.all([
      nuvioId ? fetchNuvioMeta(type, nuvioId, addonConfig) : null,
      imdbId ? fetchCinemetaMeta(type, imdbId, addonConfig) : null,
    ]);
    const resolvedImdb = /^tt\d{5,12}$/i.test(localized?.id || '') ? localized.id.toLowerCase() : null;
    imdbId = imdbId || resolvedImdb;
    const cm = original || (resolvedImdb && remainingBudgetMs() > 600
      ? await fetchCinemetaMeta(type, resolvedImdb, addonConfig) : null);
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

  const result = {
    type,
    imdbId,
    tmdbId,
    title: title || imdbId || (tmdbId ? `TMDB ${tmdbId}` : ''),
    originalTitle: originalTitle || title || '',
    titles,
    year,
    season,
    episode,
    episodeTitle,
  };

  if (remainingBudgetMs() > 0) {
    metaCache.set(key, result, titles.length > 0 ? 6 * 60 * 60 * 1000 : 5 * 60 * 1000);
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
