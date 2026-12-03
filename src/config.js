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
    unlimplayApiKey: String(env.UNLIMPLAY_API_KEY || '').trim(),
    verifyStreams: envBool(env.VERIFY_STREAMS, true),
    publicUrl: normalizeOrigin(env.PUBLIC_URL, ''),
    providerTimeoutMs: envInt(env.PROVIDER_TIMEOUT_MS, 18_000, 2000),
    streamCacheTtlMs: envInt(env.STREAM_CACHE_TTL_MS, 30 * 60 * 1000, 1000),
    enableFlixLatam: envBool(env.ENABLE_FLIXLATAM, true),
    enableUnLimPlay: envBool(env.ENABLE_UNLIMPLAY, true),
    enablePelis182: envBool(env.ENABLE_PELIS182, true),
    enableCineHDPlus: envBool(env.ENABLE_CINEHDPLUS, true),
    enableMovieMaster: envBool(env.ENABLE_MOVIEMASTER, true),
    enableUltraPelisHD: envBool(env.ENABLE_ULTRAPELISHD, true),
    enableSpinFlix: envBool(env.ENABLE_SPINFLIX, true),
    enableCuevana3: envBool(env.ENABLE_CUEVANA3, true),
    flixlatamBaseUrl: normalizeOrigin(env.FLIXLATAM_BASE_URL, 'https://flixlatam.com'),
    unlimplayBaseUrl: normalizeOrigin(env.UNLIMPLAY_BASE_URL, 'https://unlimplay.com'),
    pelis182BaseUrl: normalizeOrigin(env.PELIS182_BASE_URL, 'https://pelis182.net'),
    cinehdBaseUrl: normalizeOrigin(env.CINEHDPLUS_BASE_URL, 'https://cinehdplus.org'),
    moviemasterDemoUrl: normalizeOrigin(env.MOVIEMASTER_DEMO_URL, 'https://demo.moviemaster.lat'),
    moviemasterApiUrl: normalizeOrigin(env.MOVIEMASTER_API_URL, 'https://api.moviemaster.lat'),
    ultrapelisBaseUrl: normalizeOrigin(env.ULTRAPELISHD_BASE_URL, 'https://ultrapelishd.com'),
    ultrapelisCookie: String(env.ULTRAPELISHD_COOKIE || '').trim(),
    spinflixApiUrl: normalizeOrigin(env.SPINFLIX_API_URL, 'https://lamoviebot.tvymas.workers.dev'),
    cuevana3BaseUrl: normalizeOrigin(env.CUEVANA3_BASE_URL, 'https://cuevanas3.pro'),
    cuevana3ApiUrl: normalizeOrigin(env.CUEVANA3_API_URL, 'https://cuevanas3.pro/wp-api/v1'),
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
