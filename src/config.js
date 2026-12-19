import fs from 'node:fs';
import path from 'node:path';

// Local .env (Node 22 nativo; no-op si no existe)
try {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
} catch {
  // Sin .env está bien: Beamup/Render inyectan las variables.
}

/** Formatos directos que este addon puede entregar. Nada más. */
export const ALL_FORMATS = ['hls', 'mp4', 'mkv', 'dash', 'webm'];

export const FORMAT_LABELS = {
  hls: 'HLS',
  mp4: 'MP4',
  mkv: 'MKV',
  dash: 'DASH',
  webm: 'WebM',
};

export function envBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

export function envInt(value, fallback, min = 1) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function normalizeOrigin(url, fallback = '') {
  const raw = String(url || fallback || '').trim().replace(/\/+$/, '');
  if (!raw) return fallback;
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

/** "hls,mp4, mkv" -> ['hls','mp4','mkv'] (solo valores conocidos, sin duplicados). */
export function parseFormats(value, fallback = ALL_FORMATS) {
  const list = Array.isArray(value)
    ? value
    : String(value || '').split(',').map((v) => v.trim().toLowerCase());
  const picked = list.filter((f) => ALL_FORMATS.includes(f));
  const unique = [...new Set(picked)];
  return unique.length ? unique : [...fallback];
}

/**
 * Fuentes propias configuradas por el operador (STREAM_SOURCES).
 * Formato: [{"name":"mi-fuente","baseUrl":"https://fuente.example.com"}]
 * Contrato en README.md. Sin nombres/baseUrl válidos se descarta la entrada.
 */
export function parseStreamSources(value) {
  if (!value) return [];
  let parsed;
  try {
    parsed = typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of parsed.slice(0, 10)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawBase = String(entry.baseUrl || entry.base_url || entry.url || '').trim();
    if (!/^https?:\/\//i.test(rawBase)) continue;
    const baseUrl = normalizeOrigin(rawBase, '');
    if (!baseUrl) continue;
    let origin;
    try {
      origin = new URL(baseUrl).origin;
    } catch {
      continue;
    }
    if (seen.has(origin)) continue;
    seen.add(origin);
    out.push({
      name: String(entry.name || new URL(origin).hostname).slice(0, 40),
      baseUrl: origin,
    });
  }
  return out;
}

export function getBaseConfig(env = process.env) {
  return {
    port: envInt(env.PORT, 7000, 1),
    publicUrl: normalizeOrigin(env.PUBLIC_URL, ''),
    formats: parseFormats(env.MEDIA_FORMATS),
    verifyStreams: envBool(env.VERIFY_STREAMS, true),
    verifyTimeoutMs: envInt(env.VERIFY_TIMEOUT_MS, 5500, 1000),
    providerTimeoutMs: envInt(env.PROVIDER_TIMEOUT_MS, 15000, 2000),
    maxStreams: envInt(env.MAX_STREAMS, 15, 1),
    maxStreamsPerProvider: envInt(env.MAX_STREAMS_PER_PROVIDER, 5, 1),
    requestsPerMinute: envInt(env.REQUESTS_PER_MINUTE, 60, 1),
    maxActiveResolutions: envInt(env.MAX_ACTIVE_RESOLUTIONS, 8, 1),
    trustProxyHops: envInt(env.TRUST_PROXY_HOPS, 0, 0),
    allowPrivateNetwork: envBool(env.ALLOW_PRIVATE_NETWORK, false),
    debugToken: String(env.DEBUG_TOKEN || '').trim(),
    // Fuentes de streams (ver providers.js)
    enableArchive: envBool(env.ENABLE_ARCHIVE, true),
    archiveBase: normalizeOrigin(env.ARCHIVE_BASE_URL, 'https://archive.org'),
    streamSources: parseStreamSources(env.STREAM_SOURCES),
    // Metadatos internos: solo asocian un ID a un título para buscar.
    // Este addon NO publica recursos catalog/meta.
    cinemetaBase: normalizeOrigin(env.CINEMETA_BASE_URL, 'https://v3-cinemeta.strem.io'),
    nuvioBase: normalizeOrigin(env.NUVIO_BASE_URL, 'https://catalog.nuvio.tv'),
  };
}

/**
 * Parsea el ID que envía Stremio.
 *   película: tt0137523 | tmdb:550 | tmdb:movie:550
 *   serie:    tt0903747:1:1 | tmdb:1396:1:1 | tmdb:series:1396:1:1
 * En series se exige temporada+episodio: sin episodio no hay stream válido.
 */
export function parseStremioId(type, rawId, { requireEpisode = true } = {}) {
  if (type !== 'movie' && type !== 'series') return null;
  let id = String(rawId || '').trim();
  try {
    id = decodeURIComponent(id);
  } catch {
    // conserva el raw
  }
  id = id.replace(/\.json$/i, '').trim();
  if (!id) return null;

  const imdb = id.match(
    type === 'movie'
      ? /^(tt\d{5,12})$/i
      : /^(tt\d{5,12})(?::(\d{1,3}):(\d{1,4}))?$/i,
  );
  const tmdb = imdb
    ? null
    : id.match(
        type === 'movie'
          ? /^tmdb:(?:movie:)?(\d{1,12})$/i
          : /^tmdb:(?:(?:series|tv):)?(\d{1,12})(?::(\d{1,3}):(\d{1,4}))?$/i,
      );
  if (!imdb && !tmdb) return null;

  const seasonText = imdb?.[2] ?? tmdb?.[2];
  const episodeText = imdb?.[3] ?? tmdb?.[3];
  if (type === 'series' && requireEpisode && seasonText === undefined) return null;
  if ((seasonText === undefined) !== (episodeText === undefined)) return null;

  const season = seasonText === undefined ? null : Number(seasonText);
  const episode = episodeText === undefined ? null : Number(episodeText);
  if (season !== null && (!Number.isInteger(season) || season < 0 || season > 999)) return null;
  if (episode !== null && (!Number.isInteger(episode) || episode < 1 || episode > 9999)) return null;

  return {
    type,
    imdbId: imdb ? imdb[1].toLowerCase() : null,
    tmdbId: tmdb ? tmdb[1] : null,
    season,
    episode,
    raw: id,
    /** ID canónico para pedir streams a una fuente: tt… o tmdb:… (+ :S:E). */
    canonicalId:
      (imdb ? imdb[1].toLowerCase() : `tmdb:${tmdb[1]}`) +
      (season !== null ? `:${season}:${episode}` : ''),
  };
}

// --- Dominio Beamup -----------------------------------------------------
// Mismo esquema que el addon anterior: proyecto `fanpelis-stremio` y
// dominio público https://<hash>-fanpelis-stremio.baby-beamup.club
// Dentro de la red de Beamup, Nginx reenvía como Host solo la etiqueta
// interna `<hash>-fanpelis-stremio` (sin dominio); la reconstruimos.
const BEAMUP_SLUG = '[a-f0-9]{12}-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const BEAMUP_PUBLIC_HOST = new RegExp(`^(${BEAMUP_SLUG}\\.baby-beamup\\.club)(?::443)?$`, 'i');
const BEAMUP_INTERNAL_HOST = new RegExp(`^(${BEAMUP_SLUG})(?::[0-9]+)?$`, 'i');

function headerAuthority(value) {
  const raw = String(value || '').trim();
  if (!raw || /[\s,/@\\?#]/.test(raw)) return '';
  try {
    const url = new URL(`http://${raw}`);
    return url.hostname && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
      ? url.host
      : '';
  } catch {
    return '';
  }
}

function forwardedValue(header, hops) {
  if (!hops || !header) return '';
  const parts = String(header).split(',').map((v) => v.trim());
  return parts[Math.max(0, parts.length - hops)] || '';
}

export function getPublicBaseUrl(req, config) {
  if (config?.publicUrl) return config.publicUrl;

  const hops = Number.isFinite(Number(config?.trustProxyHops))
    ? Math.max(0, Math.floor(Number(config.trustProxyHops)))
    : 0;
  const rawHost = headerAuthority(req.headers?.host);

  const publicMatch = rawHost.match(BEAMUP_PUBLIC_HOST);
  if (publicMatch) return `https://${publicMatch[1].toLowerCase()}`;
  const internalMatch = rawHost.match(BEAMUP_INTERNAL_HOST);
  if (internalMatch) return `https://${internalMatch[1].toLowerCase()}.baby-beamup.club`;

  const forwardedHost = headerAuthority(forwardedValue(req.headers?.['x-forwarded-host'], hops));
  const forwardedPublic = forwardedHost.match(BEAMUP_PUBLIC_HOST);
  if (forwardedPublic) return `https://${forwardedPublic[1].toLowerCase()}`;
  const forwardedInternal = forwardedHost.match(BEAMUP_INTERNAL_HOST);
  if (forwardedInternal) return `https://${forwardedInternal[1].toLowerCase()}.baby-beamup.club`;

  const host = forwardedHost || rawHost;
  const protoHeader = forwardedValue(req.headers?.['x-forwarded-proto'], hops).toLowerCase();
  const proto = /^(?:http|https)$/.test(protoHeader)
    ? protoHeader
    : req.socket?.encrypted
      ? 'https'
      : 'http';
  return host ? `${proto}://${host}` : `http://127.0.0.1:${config?.port || 7000}`;
}

/** IP de cliente solo si el proxy está marcado como de confianza. */
export function getClientIp(req, config) {
  const hops = Number.isFinite(Number(config?.trustProxyHops))
    ? Math.max(0, Math.floor(Number(config.trustProxyHops)))
    : 0;
  return forwardedValue(req.headers?.['x-forwarded-for'], hops) || req.socket?.remoteAddress || 'unknown';
}
