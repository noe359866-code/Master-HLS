import fs from 'node:fs';
import path from 'node:path';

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
    tmdbApiKey: String(env.TMDB_API_KEY || '').trim(),
    enableCatalogs: envBool(env.ENABLE_CATALOGS, true),
    catalogLanguage: String(env.CATALOG_LANGUAGE || 'es-MX').trim(),
    catalogRegion: String(env.CATALOG_REGION || 'US').trim().toUpperCase(),
    tmdbApiBase: String(env.TMDB_API_BASE || 'https://api.themoviedb.org/3').trim().replace(/\/+$/, ''),
    verifyStreams: envBool(env.VERIFY_STREAMS, true),
    publicUrl: normalizeOrigin(env.PUBLIC_URL, ''),
    providerTimeoutMs: envInt(env.PROVIDER_TIMEOUT_MS, 18_000, 2000),
    streamCacheTtlMs: envInt(env.STREAM_CACHE_TTL_MS, 30 * 60 * 1000, 1000),
    // Final stream list caps (Stremio UX: avoid 40 near-duplicate entries).
    maxStreams: envInt(env.MAX_STREAMS, 15, 1),
    maxStreamsPerProvider: envInt(env.MAX_STREAMS_PER_PROVIDER, 5, 1),
    verifyTimeoutMs: envInt(env.VERIFY_TIMEOUT_MS, 5500, 1000),
    // HTTP concurrency guards (global + per host) to avoid CDN bans.
    httpGlobalConcurrency: envInt(env.HTTP_GLOBAL_CONCURRENCY, 32, 1),
    httpHostConcurrency: envInt(env.HTTP_HOST_CONCURRENCY, 6, 1),
    logRequests: envBool(env.LOG_REQUESTS, true),
    enableFlixLatam: envBool(env.ENABLE_FLIXLATAM, true),
    enablePelis182: envBool(env.ENABLE_PELIS182, true),
    enableCineHDPlus: envBool(env.ENABLE_CINEHDPLUS, true),
    enableMovieMaster: envBool(env.ENABLE_MOVIEMASTER, true),
    enableSpinFlix: envBool(env.ENABLE_SPINFLIX, true),
    enableCuevana3: envBool(env.ENABLE_CUEVANA3, true),
    // PoseidonHD (poseidonhd2.co) is a Next.js catalog (Cuevana3/Pelisplus engine)
    // with Latino/Castellano/Subtitulado audio and TMDB-id detail URLs. The page,
    // search and player chain resolve from datacenter hosts (confirmed by the
    // "PoseidonHD2 en vivo" probe); the final video embeds reuse the same host
    // extractors as Cuevana3. On by default; opt out with ENABLE_POSEIDON=0.
    enablePoseidon: envBool(env.ENABLE_POSEIDON, true),
    enableFanPelis: envBool(env.ENABLE_FANPELIS, true),
    enablePelisForte: envBool(env.ENABLE_PELISFORTE, Boolean(env.PELISFORTE_BASE_URL)),
    enableAreaDocumental: envBool(env.ENABLE_AREADOCUMENTAL, true),
    enableDocumaniaTV: envBool(env.ENABLE_DOCUMANIATV, true),
    // MovieNerds (movienerds.site) is a client-side React SPA: the served watch
    // page is an empty `<div id="root">` shell with no player/iframe/media in the
    // HTML, so this HTML scraper resolves nothing. Disabled by default like the
    // other dead sources; opt in with ENABLE_MOVIENERDS=1 or a working mirror.
    enableMovienerds: envBool(env.ENABLE_MOVIENERDS, Boolean(env.MOVIENERDS_BASE_URL)),
    // Youplex's scraper backend (api.youplex.site) sits behind a WAF that returns 403
    // to datacenter/non-browser clients even with valid HMAC signing + browser headers
    // (confirmed via the "Youplex en vivo" GitHub Actions probe). It only resolves from
    // a browser/residential egress, so it is off by default; opt in with ENABLE_YOUPLEX=1
    // when routing through a working egress (e.g. a residential/HTTPS proxy).
    enableYouplex: envBool(env.ENABLE_YOUPLEX, false),
    // MovieBox (moviebox.ph / aoneroom) exposes mobile-app JSON APIs with no browser
    // WAF and resolves from datacenter hosts: the "MovieBox en vivo" GitHub Actions
    // probe pulled 2160p (4K) MP4 + original audio + multi-language subs from a runner.
    // On by default as the working 4K-capable source (YouPlex's WAF-blocked replacement).
    enableMoviebox: envBool(env.ENABLE_MOVIEBOX, true),
    enableCineCalidad: envBool(env.ENABLE_CINECALIDAD, true),
    enablePelisJuanita: envBool(env.ENABLE_PELISJUANITA, true),
    enableLaMovie: envBool(env.ENABLE_LAMOVIE, true),
    enableVideoApp: envBool(env.ENABLE_VIDEOAPP, true),
    enableFrikiSerie: envBool(env.ENABLE_FRIKISERIE, true),
    enableAnimeFLV: envBool(env.ENABLE_ANIMEFLV, Boolean(env.ANIMEFLV_BASE_URL)),
    enableAnimeAV1: envBool(env.ENABLE_ANIMEAV1, true),
    enableHenaojara: envBool(env.ENABLE_HENAOJARA, true),
    enableTioAnime: envBool(env.ENABLE_TIOANIME, true),
    enableLatanime: envBool(env.ENABLE_LATANIME, true),
    enablePorygonSubs: envBool(env.ENABLE_PORYGONSUBS, true),
    flixlatamBaseUrl: normalizeOrigin(env.FLIXLATAM_BASE_URL, 'https://flixlatam.com'),
    pelis182BaseUrl: normalizeOrigin(env.PELIS182_BASE_URL, 'https://pelis182.net'),
    cinehdBaseUrl: normalizeOrigin(env.CINEHDPLUS_BASE_URL, 'https://cinehdplus.org'),
    moviemasterBaseUrl: normalizeOrigin(env.MOVIEMASTER_BASE_URL || env.MOVIEMASTER_DEMO_URL, 'https://demo.moviemaster.lat'),
    moviemasterApiUrl: normalizeOrigin(env.MOVIEMASTER_API_URL, 'https://api.moviemaster.lat'),
    spinflixApiUrl: normalizeOrigin(env.SPINFLIX_API_URL, 'https://lamoviebot.tvymas.workers.dev'),
    cuevana3BaseUrl: normalizeOrigin(env.CUEVANA3_BASE_URL, 'https://cuevanas3.pro'),
    cuevana3ApiUrl: normalizeOrigin(env.CUEVANA3_API_URL, 'https://cuevanas3.pro/wp-api/v1'),
    poseidonBaseUrl: normalizeOrigin(env.POSEIDON_BASE_URL, 'https://www.poseidonhd2.co'),
    fanpelisBaseUrl: normalizeOrigin(env.FANPELIS_BASE_URL, 'https://fanpelis.to'),
    fanpelisApiUrl: normalizeOrigin(env.FANPELIS_API_URL, ''),
    pelisforteBaseUrl: normalizeOrigin(env.PELISFORTE_BASE_URL, 'https://www2.pelisforte.se'),
    areadocumentalBaseUrl: normalizeOrigin(env.AREADOCUMENTAL_BASE_URL, 'https://www.area-documental.com'),
    documaniatvBaseUrl: normalizeOrigin(env.DOCUMANIATV_BASE_URL, 'https://www.documaniatv.com'),
    movienerdsBaseUrl: normalizeOrigin(env.MOVIENERDS_BASE_URL, 'https://movienerds.site'),
    youplexBaseUrl: normalizeOrigin(env.YOUPLEX_BASE_URL, 'https://www.youplex.site'),
    youplexApiUrl: normalizeOrigin(env.YOUPLEX_API_URL, 'https://api.youplex.site'),
    youplexScraperSecret: String(env.YOUPLEX_SCRAPER_SECRET || '').trim(),
    movieboxH5ApiUrl: normalizeOrigin(env.MOVIEBOX_H5_API_URL, 'https://h5-api.aoneroom.com'),
    movieboxDetailApiUrl: normalizeOrigin(env.MOVIEBOX_DETAIL_API_URL, 'https://h5.aoneroom.com'),
    // Surface MovieBox's Español Latino (esla) / Castellano (es) audio dubs alongside
    // the original (SUB). On by default; MOVIEBOX_SPANISH=0 keeps only the original.
    movieboxSpanish: envBool(env.MOVIEBOX_SPANISH, true),
    cinecalidadBaseUrl: normalizeOrigin(env.CINECALIDAD_BASE_URL, 'https://www.cinecalidad.am'),
    cinecalidadApiUrl: normalizeOrigin(env.CINECALIDAD_API_URL, ''),
    pelisjuanitaBaseUrl: normalizeOrigin(env.PELISJUANITA_BASE_URL, 'https://pelisjuanita.org'),
    frikiserieBaseUrl: normalizeOrigin(env.FRIKISERIE_BASE_URL, 'https://www.frikiserie.com'),
    animeflvBaseUrl: normalizeOrigin(env.ANIMEFLV_BASE_URL, 'https://www4.animeflv.net'),
    animeav1BaseUrl: normalizeOrigin(env.ANIMEAV1_BASE_URL, 'https://animeav1.com'),
    henaojaraBaseUrl: normalizeOrigin(env.HENAOJARA_BASE_URL, 'https://ww1.henaojara.net'),
    tioanimeBaseUrl: normalizeOrigin(env.TIOANIME_BASE_URL, 'https://tioanime.com'),
    latanimeBaseUrl: normalizeOrigin(env.LATANIME_BASE_URL, 'https://latanime.org'),
    porygonsubsBaseUrl: normalizeOrigin(env.PORYGONSUBS_BASE_URL, 'https://porygonsubs.com'),
    videoappBaseUrl: normalizeOrigin(env.VIDEOAPP_BASE_URL, 'https://videoapp.mov'),
    lamovieBaseUrl: normalizeOrigin(env.LAMOVIE_BASE_URL, 'https://lamovie.org'),
    lamovieApiUrl: normalizeOrigin(env.LAMOVIE_API_URL, ''),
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
export function parseStremioId(type, rawId) {
  if (type !== 'movie' && type !== 'series') {
    return null;
  }

  let id = String(rawId || '').trim();
  id = id.split('?')[0].split('#')[0];
  try {
    id = decodeURIComponent(id);
  } catch {
    // Keep raw if malformed percent-encoding
  }
  id = id.replace(/\.json$/i, '').trim();
  if (!id) return null;

  const parts = id.split(':').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  let imdbId = null;
  let tmdbId = null;
  let season = null;
  let episode = null;

  if (/^tt\d{5,12}$/i.test(parts[0])) {
    imdbId = parts[0].toLowerCase();
    if (type === 'series') {
      if (parts.length < 3) return null;
      season = Number.parseInt(parts[1], 10);
      episode = Number.parseInt(parts[2], 10);
    } else if (parts.length > 1) {
      return null;
    }
  } else if (/^tmdb$/i.test(parts[0])) {
    let idx = 1;
    if (parts[idx] && /^(movie|series|tv)$/i.test(parts[idx])) {
      idx += 1;
    }
    const rawNum = parts[idx];
    if (!rawNum || !/^\d{1,12}$/.test(rawNum)) return null;
    tmdbId = rawNum;
    idx += 1;

    if (type === 'series') {
      if (parts.length < idx + 2) return null;
      season = Number.parseInt(parts[idx], 10);
      episode = Number.parseInt(parts[idx + 1], 10);
    } else if (parts.length > idx) {
      return null;
    }
  } else {
    return null;
  }

  if (type === 'series') {
    if (!Number.isInteger(season) || season < 0 || !Number.isInteger(episode) || episode < 1) {
      return null;
    }
  }

  return {
    type,
    rawId: id,
    imdbId,
    tmdbId,
    season,
    episode,
  };
}
