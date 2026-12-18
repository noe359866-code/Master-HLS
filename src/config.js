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
    // One shared egress IP (Beamup/Render behind a proxy) puts every client in
    // the same per-IP bucket: the old 60/min default froze the whole instance
    // behind 429s while browsing. 300 leaves headroom for a shared proxy while
    // maxActiveResolutions still bounds concurrent work per process.
    requestsPerMinute: envInt(env.REQUESTS_PER_MINUTE, 300, 1),
    maxActiveResolutions: envInt(env.MAX_ACTIVE_RESOLUTIONS, 8, 1),
    trustProxyHops: envInt(env.TRUST_PROXY_HOPS, 0, 0),
    providerTimeoutMs: envInt(env.PROVIDER_TIMEOUT_MS, 30_000, 2000),
    perProviderTimeoutMs: envInt(env.PER_PROVIDER_TIMEOUT_MS, 24_000, 1000),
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
    // When true, drop streams whose final CDN host is not in MEDIA_HOST_RULES /
    // MEDIA_HOST_ALLOWLIST. Disabled by default so rotating CDNs used by
    // SpinFlix, Cuevana3, Pelis182 and embed extractors work.
    strictMediaHostAllowlist: envBool(env.STRICT_MEDIA_HOST_ALLOWLIST, false),
    // The provider session cookie is exposed in FlyStream's stream row so the
    // player's HLS requests can clear the site challenge. Operators on public
    // shared hosts should explicitly set ENABLE_FLYSTREAM=0.
    enableMovy: envBool(env.ENABLE_MOVY, true),
    enableSevenMovies: envBool(env.ENABLE_7MOVIES, true),
    enableFlyStream: envBool(env.ENABLE_FLYSTREAM, true),
    enableAnimeLatam: envBool(env.ENABLE_ANIMELATAM, true),
    enableAnimeFLV: envBool(env.ENABLE_ANIMEFLV, true),
    enableFlixLatam: envBool(env.ENABLE_FLIXLATAM, true),
    enableLatanime: envBool(env.ENABLE_LATANIME, true),
    enablePelis182: false,
    enableSpinFlix: false,
    enableCuevana3: false,
    enableFanPelis: false,
    enableYouplex: false,
    enableCineCalidad: false,
    enablePelisJuanita: false,
    enableLaMovie: false,
    enableVideoApp: false,
    enableVideoAPI: false,
    enableVidRift: false,
    enableGanoVideo: false,
    enableDramaFun: false,
    enableAnimeAV1: false,
    // New direct HTTP sources are deliberately opt-in until live validation.
    enableVixSrc: envBool(env.ENABLE_VIXSRC, false),
    enableRgShows: envBool(env.ENABLE_RGSHOWS, false),
    enableVidZee: envBool(env.ENABLE_VIDZEE, false),
    enableMP4Hydra: envBool(env.ENABLE_MP4HYDRA, false),
    enableCineHDPlus: envBool(env.ENABLE_CINEHDPLUS, false),
    enableVerHdLink: envBool(env.ENABLE_VERHDLINK, false),
    enableTungTube: envBool(env.ENABLE_TUNG_TUBE, false),
    movyBaseUrl: normalizeOrigin(env.MOVY_BASE_URL, 'https://www.movy.sx'),
    sevenMoviesBaseUrl: normalizeOrigin(env.SEVENMOVIES_BASE_URL, 'https://7movies.ac'),
    sevenMoviesEncryptUrl: String(env.SEVENMOVIES_ENCRYPT_URL || 'https://enc-dec.app/api/enc-vidlink').trim(),
    sevenMoviesVidlinkApi: String(env.SEVENMOVIES_VIDLINK_API || 'https://vidlink.pro/api/b').trim(),
    flystreamBaseUrl: normalizeOrigin(env.FLYSTREAM_BASE_URL, 'https://flystream.net'),
    animeLatamBaseUrl: normalizeOrigin(env.ANIMELATAM_BASE_URL, 'https://anine-latam.vercel.app'),
    pelis182BaseUrl: normalizeOrigin(env.PELIS182_BASE_URL, 'https://pelis182.net'),
    spinflixApiUrl: normalizeOrigin(env.SPINFLIX_API_URL, 'https://lamoviebot.tvymas.workers.dev'),
    cuevana3BaseUrl: normalizeOrigin(env.CUEVANA3_BASE_URL, 'https://cuevanas3.pro'),
    cuevana3ApiUrl: normalizeOrigin(env.CUEVANA3_API_URL, 'https://cuevanas3.pro/wp-api/v1'),
    fanpelisBaseUrl: normalizeOrigin(env.FANPELIS_BASE_URL, 'https://fanpelis.to'),
    fanpelisApiUrl: normalizeOrigin(env.FANPELIS_API_URL, ''),
    flixlatamBaseUrl: normalizeOrigin(env.FLIXLATAM_BASE_URL, 'https://flixlatam.com'),
    latanimeBaseUrl: normalizeOrigin(env.LATANIME_BASE_URL, 'https://latanime.org'),
    youplexBaseUrl: normalizeOrigin(env.YOUPLEX_BASE_URL, 'https://www.youplex.site'),
    youplexApiUrl: normalizeOrigin(env.YOUPLEX_API_URL, 'https://api.youplex.site'),
    youplexScraperSecret: String(env.YOUPLEX_SCRAPER_SECRET || '').trim(),
    cinecalidadBaseUrl: normalizeOrigin(env.CINECALIDAD_BASE_URL, 'https://www.cinecalidad.am'),
    cinecalidadApiUrl: normalizeOrigin(env.CINECALIDAD_API_URL, ''),
    pelisjuanitaBaseUrl: normalizeOrigin(env.PELISJUANITA_BASE_URL, 'https://pelisjuanita.org'),
    animeflvBaseUrl: normalizeOrigin(env.ANIMEFLV_BASE_URL, 'https://www4.animeflv.net'),
    animeav1BaseUrl: normalizeOrigin(env.ANIMEAV1_BASE_URL, 'https://animeav1.com'),
    videoappBaseUrl: normalizeOrigin(env.VIDEOAPP_BASE_URL, 'https://videoapp.mov'),
    videoapiBaseUrl: normalizeOrigin(env.VIDEOAPI_BASE_URL, 'https://videoapi.la'),
    vidriftBaseUrl: normalizeOrigin(env.VIDRIFT_BASE_URL, 'https://embed.vidrift.net'),
    ganovideoBaseUrl: normalizeOrigin(env.GANOVIDEO_BASE_URL, 'https://ganovideo.com'),
    dramafunBaseUrl: normalizeOrigin(env.DRAMAFUN_BASE_URL, 'https://dah.dramafuntv.com'),
    lamovieBaseUrl: normalizeOrigin(env.LAMOVIE_BASE_URL, 'https://lamovie.org'),
    lamovieApiUrl: normalizeOrigin(env.LAMOVIE_API_URL, ''),
    vixsrcBaseUrl: normalizeOrigin(env.VIXSRC_BASE_URL, 'https://vixsrc.to'),
    rgshowsBaseUrl: normalizeOrigin(env.RGSHOWS_BASE_URL, 'https://api.rgshows.ru'),
    rgshowsRefererUrl: normalizeOrigin(env.RGSHOWS_REFERER_URL, 'https://www.rgshows.ru'),
    vidzeeBaseUrl: normalizeOrigin(env.VIDZEE_BASE_URL, 'https://player.vidzee.wtf'),
    vidzeeRefererUrl: normalizeOrigin(env.VIDZEE_REFERER_URL, 'https://core.vidzee.wtf'),
    mp4hydraBaseUrl: normalizeOrigin(env.MP4HYDRA_BASE_URL, 'https://mp4hydra.org'),
    cinehdplusBaseUrl: normalizeOrigin(env.CINEHDPLUS_BASE_URL, 'https://cinehdplus.gratis'),
    verhdlinkBaseUrl: normalizeOrigin(env.VERHDLINK_BASE_URL, 'https://verhdlink.cam'),
    tungtubeBaseUrl: normalizeOrigin(env.TUNGTUBE_BASE_URL, 'https://media.tung.download'),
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
