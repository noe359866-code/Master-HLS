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
    // TMDB remains optional for stream metadata and older personal links; it
    // never enables a catalog or meta resource on this addon.
    tmdbApiKey: String(env.TMDB_API_KEY || '').trim(),
    // Preserve existing deployment settings as fallbacks for internal lookups.
    metadataLanguage: String(env.METADATA_LANGUAGE || env.CATALOG_LANGUAGE || 'es-MX').trim(),
    metadataRegion: String(env.METADATA_REGION || env.CATALOG_REGION || 'US').trim().toUpperCase(),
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
    // Extra media hosts for the playback allowlist (`host[:role|role]`, comma
    // separated). Only HLS/MP4 (and DASH downgraded to HLS/MP4) ever pass.
    mediaHostAllowlist: String(env.MEDIA_HOST_ALLOWLIST || '').trim(),
    // When true, drop streams whose final CDN host is not in MEDIA_HOST_RULES /
    // MEDIA_HOST_ALLOWLIST. Disabled by default so rotating CDNs used by
    // SpinFlix, Cuevana3, Pelis182 and embed extractors work.
    strictMediaHostAllowlist: envBool(env.STRICT_MEDIA_HOST_ALLOWLIST, false),
    enablePelis182: envBool(env.ENABLE_PELIS182, true),
    enableSpinFlix: envBool(env.ENABLE_SPINFLIX, true),
    enableCuevana3: envBool(env.ENABLE_CUEVANA3, true),
    enableFanPelis: envBool(env.ENABLE_FANPELIS, true),
    enablePelisForte: envBool(env.ENABLE_PELISFORTE, Boolean(env.PELISFORTE_BASE_URL)),
    // FlixLatam (flixlatam.com / embed69.org) attempts LAT/CAST/SUB playback
    // with Anubis PoW + AES-CBC link decryption; live CDN availability varies.
    enableFlixLatam: envBool(env.ENABLE_FLIXLATAM, true),
    // Youplex's scraper backend (api.youplex.site) sits behind a WAF that returns 403
    // to datacenter/non-browser clients even with valid HMAC signing + browser headers
    // (confirmed via the "Youplex en vivo" GitHub Actions probe). It only resolves from
    // a browser/residential egress, so it is off by default; opt in with ENABLE_YOUPLEX=1
    // when routing through a working egress (e.g. a residential/HTTPS proxy).
    enableYouplex: envBool(env.ENABLE_YOUPLEX, false),
    // --- Proveedores curados por defecto -------------------------------------
    // El plan gratis de Render (512 MB, 0.1 CPU, 750 h/mes compartidas) no aguanta
    // 11 scrapeos en paralelo: las peticiones se pisan, la verificación se queda sin
    // presupuesto y el servicio puede acabar suspendido por volumen de tráfico
    // saliente. Por carga se habilitan Pelis182, SpinFlix, Cuevana3, FanPelis,
    // FlixLatam y AnimeAV1; activación no significa disponibilidad garantizada.
    // En el sondeo directo del 15-12-2026 solo Pelis182 (con alias español) y
    // AnimeAV1 dieron streams para las muestras. La ruta antigua sin TMDB
    // entregó 0: Cinemeta solo aportó el título inglés de Interstellar.
    // Ahora Nuvio configurado también aporta el título localizado cuando está disponible.
    // CineCalidad, PelisJuanita, LaMovie, VideoApp y VideoAPI tampoco
    // verificaron esas muestras: comparten parte
    // de la cadena de reproducción VideoApp/Vimeos y quedan apagados por defecto.
    // No se ha validado aquí la disponibilidad del despliegue Render.
    // Todos siguen disponibles activándolos con `ENABLE_*=1`.
    enableCineCalidad: envBool(env.ENABLE_CINECALIDAD, false),
    enablePelisJuanita: envBool(env.ENABLE_PELISJUANITA, false),
    enableLaMovie: envBool(env.ENABLE_LAMOVIE, false),
    enableVideoApp: envBool(env.ENABLE_VIDEOAPP, false),
    // VideoAPI (videoapi.la) serves a public TMDB-keyed player (`/e/movie/{tmdb}`,
    // `/e/tv/{tmdb}/{temporada}/{episodio}`). It is the same player contract as
    // VideoApp (it even hands out `videoapp.zip` embeds): it only resolves the
    // stream for a TMDB id, nothing else.
    enableVideoAPI: envBool(env.ENABLE_VIDEOAPI, false),
    // VidRift (vidrift.net) exposes a keyless TMDB-keyed embed
    // (`embed.vidrift.net/embed/{movie|tv}/…`) that answers with its own
    // `/api/boot` + `/api/source` JSON, but datacenter egresses receive 403.
    // Off by default; opt in with ENABLE_VIDRIFT=1 on a non-blocked network.
    enableVidRift: envBool(env.ENABLE_VIDRIFT, false),
    // GanoVideo (ganovideo.com), DramaFun (dah.dramafuntv.com) and FlixHQ
    // (flixhqz.com) have no TMDB-keyed player: their only entry point is the
    // site's own search/catalog, which this addon never lists. Nuvio and
    // Cinemeta identify requested titles internally. They stay OFF by default and only look up
    // the player for a title resolved by those metadata services; opt in with
    // ENABLE_GANOVIDEO / ENABLE_DRAMAFUN / ENABLE_FLIXHQ=1.
    enableGanoVideo: envBool(env.ENABLE_GANOVIDEO, false),
    enableDramaFun: envBool(env.ENABLE_DRAMAFUN, false),
    enableFlixHQ: envBool(env.ENABLE_FLIXHQ, false),
    enableAnimeFLV: envBool(env.ENABLE_ANIMEFLV, Boolean(env.ANIMEFLV_BASE_URL)),
    enableAnimeAV1: envBool(env.ENABLE_ANIMEAV1, true),
    pelis182BaseUrl: normalizeOrigin(env.PELIS182_BASE_URL, 'https://pelis182.net'),
    spinflixApiUrl: normalizeOrigin(env.SPINFLIX_API_URL, 'https://lamoviebot.tvymas.workers.dev'),
    cuevana3BaseUrl: normalizeOrigin(env.CUEVANA3_BASE_URL, 'https://cuevanas3.pro'),
    cuevana3ApiUrl: normalizeOrigin(env.CUEVANA3_API_URL, 'https://cuevanas3.pro/wp-api/v1'),
    fanpelisBaseUrl: normalizeOrigin(env.FANPELIS_BASE_URL, 'https://fanpelis.to'),
    fanpelisApiUrl: normalizeOrigin(env.FANPELIS_API_URL, ''),
    pelisforteBaseUrl: normalizeOrigin(env.PELISFORTE_BASE_URL, 'https://www2.pelisforte.se'),
    flixlatamBaseUrl: normalizeOrigin(env.FLIXLATAM_BASE_URL, 'https://flixlatam.com'),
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
    flixhqBaseUrl: normalizeOrigin(env.FLIXHQ_BASE_URL, 'https://flixhqz.com'),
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
export function parseStremioId(type, rawId, { requireEpisode = true } = {}) {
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
      if (parts.length >= 3) {
        season = Number.parseInt(parts[1], 10);
        episode = Number.parseInt(parts[2], 10);
      } else if (requireEpisode || parts.length > 1) {
        return null;
      }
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
      if (parts.length >= idx + 2) {
        season = Number.parseInt(parts[idx], 10);
        episode = Number.parseInt(parts[idx + 1], 10);
      } else if (requireEpisode || parts.length > idx) {
        return null;
      }
    } else if (parts.length > idx) {
      return null;
    }
  } else {
    return null;
  }

  if (type === 'series' && (requireEpisode || season !== null || episode !== null)) {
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
