import fs from 'node:fs';
import path from 'node:path';
import { normalizeAudioFilter } from './utils/languages.js';

// Load local .env file if present (Node 22 built-in, safe no-op otherwise)
try {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
} catch {
  // Ignore missing or unreadable .env
}

export function envBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

export function envInt(value, fallback, min = 1) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function normalizeOrigin(url, fallback) {
  const raw = String(url || fallback || '').trim().replace(/\/+$/, '');
  if (!raw) return fallback;
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

export function getBaseConfig(env = process.env) {
  return {
    port: envInt(env.PORT, 7000, 1),
    // TMDB remains optional for stream metadata and older personal links; it
    // never enables a catalog or meta resource on this addon.
    tmdbApiKey: String(env.TMDB_API_KEY || '').trim(),
    // Preserve existing deployment settings as fallbacks for internal lookups.
    metadataLanguage: String(env.METADATA_LANGUAGE || env.CATALOG_LANGUAGE || 'es-MX').trim(),
    metadataRegion: String(env.METADATA_REGION || env.CATALOG_REGION || 'US').trim().toUpperCase(),
    // Optional playback filter; metadata language remains independent.
    audioLanguage: normalizeAudioFilter(env.AUDIO_LANGUAGE_FILTER, 'all'),
    // Nuvio/Cinemeta only identify titles and IDs during stream resolution.
    // Bases are deployment-only overrides (also used by offline HTTP fixtures).
    nuvioBase: normalizeOrigin(env.NUVIO_BASE_URL, 'https://catalog.nuvio.tv'),
    cinemetaBase: normalizeOrigin(env.CINEMETA_BASE_URL, 'https://v3-cinemeta.strem.io'),
    tmdbApiBase: String(env.TMDB_API_BASE || 'https://api.themoviedb.org/3').trim().replace(/\/+$/, ''),
    verifyStreams: envBool(env.VERIFY_STREAMS, true),
    publicUrl: normalizeOrigin(env.PUBLIC_URL, ''),
    configSecret: String(env.CONFIG_SECRET || ''),
    debugToken: String(env.DEBUG_TOKEN || ''),
    requestsPerMinute: envInt(env.REQUESTS_PER_MINUTE, 60, 1),
    maxActiveResolutions: envInt(env.MAX_ACTIVE_RESOLUTIONS, 8, 1),
    trustProxyHops: envInt(env.TRUST_PROXY_HOPS, 0, 0),
    providerTimeoutMs: envInt(env.PROVIDER_TIMEOUT_MS, 30_000, 2000),
    perProviderTimeoutMs: envInt(env.PER_PROVIDER_TIMEOUT_MS, 24_000, 1000),
    // Hard cap for a whole stream response (metadata + providers +
    // verification): only content resolved inside this window is returned,
    // stragglers are cancelled and reported as timed out. Raise/lower it with
    // RESPONSE_DEADLINE_MS; never exceeds 30 s.
    responseDeadlineMs: Math.min(30_000, envInt(env.RESPONSE_DEADLINE_MS, 6500, 1000)),
    streamCacheTtlMs: envInt(env.STREAM_CACHE_TTL_MS, 30 * 60 * 1000, 1000),
    // Final stream list caps (Stremio UX: avoid 40 near-duplicate entries).
    maxStreams: envInt(env.MAX_STREAMS, 15, 1),
    maxStreamsPerProvider: envInt(env.MAX_STREAMS_PER_PROVIDER, 5, 1),
    verifyTimeoutMs: envInt(env.VERIFY_TIMEOUT_MS, 5500, 1000),
    // HTTP concurrency guards (global + per host) to avoid CDN bans.
    httpGlobalConcurrency: envInt(env.HTTP_GLOBAL_CONCURRENCY, 32, 1),
    httpHostConcurrency: envInt(env.HTTP_HOST_CONCURRENCY, 6, 1),
    logRequests: envBool(env.LOG_REQUESTS, true),
    // Extra media hosts for the playback allowlist (`host[:role|role]`, comma
    // separated). Only HLS/MP4/MKV (and DASH downgraded to HLS/MP4) ever pass.
    mediaHostAllowlist: String(env.MEDIA_HOST_ALLOWLIST || '').trim(),
    // These are the only providers exposed by the addon.
    strictMediaHostAllowlist: envBool(env.STRICT_MEDIA_HOST_ALLOWLIST, false),
    enablePelisJuanita: envBool(env.ENABLE_PELISJUANITA, true),
    enableLaMovie: envBool(env.ENABLE_LAMOVIE, true),
    enableCinemaOS: envBool(env.ENABLE_CINEMAOS, true),
    cinemaOsArmBaseUrl: normalizeOrigin(env.CINEMAOS_ARM_BASE_URL, 'https://arm.haglund.dev/api/v2'),
    cinemaOsMegaPlayBaseUrl: normalizeOrigin(env.CINEMAOS_MEGAPLAY_BASE_URL, 'https://megaplay.buzz'),
    cinemaOsMinIntervalMs: Math.min(envInt(env.CINEMAOS_MIN_INTERVAL_MS, 500, 0), 5000),
    enablePelis182: envBool(env.ENABLE_PELIS182, true),
    pelis182BaseUrl: normalizeOrigin(env.PELIS182_BASE_URL, 'https://pelis182.net'),
    pelis182MinIntervalMs: Math.min(envInt(env.PELIS182_MIN_INTERVAL_MS, 1000, 0), 5000),
    enableSpinFlix: envBool(env.ENABLE_SPINFLIX, true),
    spinflixApiUrl: normalizeOrigin(env.SPINFLIX_API_URL, 'https://lamoviebot.tvymas.workers.dev'),
    spinflixMinIntervalMs: Math.min(envInt(env.SPINFLIX_MIN_INTERVAL_MS, 500, 0), 5000),
    enableAnimeFLV: envBool(env.ENABLE_ANIMEFLV, true),
    animeflvBaseUrl: normalizeOrigin(env.ANIMEFLV_BASE_URL, 'https://www4.animeflv.net'),
    animeflvMinIntervalMs: Math.min(envInt(env.ANIMEFLV_MIN_INTERVAL_MS, 1000, 0), 5000),
    enableMovieMaster: envBool(env.ENABLE_MOVIEMASTER, true),
    pelisjuanitaBaseUrl: normalizeOrigin(env.PELISJUANITA_BASE_URL, 'https://pelisjuanita.org'),
    pelisjuanitaMinIntervalMs: Math.min(envInt(env.PELISJUANITA_MIN_INTERVAL_MS, 1000, 1000), 5000),
    lamovieBaseUrl: normalizeOrigin(env.LAMOVIE_BASE_URL, 'https://lamovie.org'),
    lamovieApiUrl: normalizeOrigin(env.LAMOVIE_API_URL, ''),
    lamovieMinIntervalMs: Math.min(envInt(env.LAMOVIE_MIN_INTERVAL_MS, 1000, 1000), 5000),
    movieMasterDemoUrl: normalizeOrigin(env.MOVIEMASTER_DEMO_URL, 'https://demo.moviemaster.lat'),
    movieMasterApiUrl: normalizeOrigin(env.MOVIEMASTER_API_URL, 'https://api.moviemaster.lat'),
    movieMasterMaxServerLookups: Math.min(envInt(env.MOVIEMASTER_MAX_SERVER_LOOKUPS, 4, 1), 8),
    movieMasterMinIntervalMs: Math.min(envInt(env.MOVIEMASTER_MIN_INTERVAL_MS, 1000, 1000), 5000),
  };
}

/**
 * Parse Stremio stream target ID.
 * Supports:
 *   - tt0137523
 *   - tt0903747:1:3
 *   - tmdb:550
 *   - tmdb:movie:550
 *   - tmdb:1396:1:1
 *   - tmdb:series:1396:1:1
 *   - tmdb:tv:1396:1:1
 */
export function parseStremioId(type, rawId, { requireEpisode = true } = {}) {
  if (type !== 'movie' && type !== 'series') {
    return null;
  }

  let id = String(rawId || '').trim();
  try {
    id = decodeURIComponent(id);
  } catch {
    // Keep raw if malformed percent-encoding
  }
  id = id.replace(/\.json$/i, '').trim();
  if (!id) return null;

  // IDs are supplied by another addon's catalog. Never accept extra fields,
  // a mismatched typed prefix (movie vs TV), or partly parsed episode numbers:
  // treating them as valid could show a stream for the wrong title/episode.
  const imdb = id.match(type === 'movie'
    ? /^(tt\d{5,12})$/i
    : /^(tt\d{5,12})(?::(\d{1,3}):(\d{1,4}))?$/i);
  const tmdb = imdb ? null : id.match(type === 'movie'
    ? /^tmdb:(?:movie:)?(\d{1,12})$/i
    : /^tmdb:(?:(?:series|tv):)?(\d{1,12})(?::(\d{1,3}):(\d{1,4}))?$/i);
  if (!imdb && !tmdb) return null;

  const imdbId = imdb ? imdb[1].toLowerCase() : null;
  const tmdbId = tmdb ? tmdb[1] : null;
  const seasonText = imdb?.[2] ?? tmdb?.[2];
  const episodeText = imdb?.[3] ?? tmdb?.[3];
  if (type === 'series' && requireEpisode && seasonText === undefined) return null;
  const season = seasonText === undefined ? null : Number(seasonText);
  const episode = episodeText === undefined ? null : Number(episodeText);
  if (season !== null && (!Number.isSafeInteger(season) || season < 0 ||
      !Number.isSafeInteger(episode) || episode < 1)) return null;

  return {
    type,
    rawId: id,
    imdbId,
    tmdbId,
    season,
    episode,
  };
}
