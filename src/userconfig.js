import { getCatalogKeys } from './catalog.js';

export const CONFIG_LANGS = ['es-MX', 'es-ES', 'en-US', 'pt-BR', 'fr-FR', 'de-DE', 'it-IT'];
export const CONFIG_REGIONS = ['US', 'MX', 'ES', 'AR', 'CO', 'CL', 'PE', 'BR', 'GB', 'CA', 'DE', 'FR', 'IT'];

/** Encode a user config object into a URL-safe path segment. */
export function encodeUserConfig(obj) {
  return Buffer.from(JSON.stringify(obj || {}), 'utf8').toString('base64url');
}

/**
 * Decode + validate a user config segment. Returns a sanitized object or null.
 * The TMDB key travels in the URL (base64, not encrypted) — it is the user's own
 * key, exactly like other configurable Stremio addons.
 */
export function parseUserConfig(raw) {
  if (!raw || typeof raw !== 'string' || raw.length > 4000) return null;
  let obj;
  try {
    obj = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const out = {};
  // Accept both TMDB credentials: the v3 API key (32 hex chars) AND the v4 Read
  // Access Token (a JWT that typically runs ~250-350 chars). The old 200-char cap
  // silently dropped v4 tokens — the credential TMDB recommends — so catalogs came
  // back empty for anyone pasting their Read Access Token. 1000 is comfortably above
  // any real TMDB token while still bounded by the 4000-char segment limit below.
  if (typeof obj.tmdb === 'string' && obj.tmdb.trim() && obj.tmdb.trim().length <= 1000) {
    out.tmdb = obj.tmdb.trim();
  }
  if (CONFIG_LANGS.includes(obj.lang)) out.lang = obj.lang;
  if (CONFIG_REGIONS.includes(obj.region)) out.region = obj.region;
  if (Array.isArray(obj.types)) {
    const t = [...new Set(obj.types.filter((x) => x === 'movie' || x === 'series'))];
    if (t.length) out.types = t;
  }
  if (Array.isArray(obj.cats)) {
    const valid = new Set(getCatalogKeys());
    out.cats = [...new Set(obj.cats.filter((x) => valid.has(x)))];
  }
  // Allowlist preserves legacy installation URLs while ignoring retired settings.
  for (const key of ['maxStreams', 'maxStreamsPerProvider']) {
    if (Number.isSafeInteger(obj[key]) && obj[key] > 0) out[key] = obj[key];
  }
  return out;
}

/** Merge a validated user config over the server base config. */
export function mergeConfig(base, user) {
  if (!user) return base;
  return {
    ...base,
    tmdbApiKey: user.tmdb || base.tmdbApiKey,
    catalogLanguage: user.lang || base.catalogLanguage,
    catalogRegion: user.region || base.catalogRegion,
    catalogTypes: user.types || ['movie', 'series'],
    catalogKeys: Array.isArray(user.cats) ? user.cats : null,
    maxStreams: Math.min(user.maxStreams ?? Infinity, base.maxStreams ?? 15),
    maxStreamsPerProvider: Math.min(user.maxStreamsPerProvider ?? Infinity, base.maxStreamsPerProvider ?? 5),
  };
}
