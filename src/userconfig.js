import { getCatalogKeys } from './catalog.js';
import { normalizeUpstreamBase } from './providers/p2p.js';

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
  if (typeof obj.tmdb === 'string' && obj.tmdb.trim() && obj.tmdb.trim().length <= 200) {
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
  // Playback preferences. Limits are also capped by the deployment settings.
  for (const key of ['maxStreams', 'maxStreamsPerProvider']) {
    if (Number.isSafeInteger(obj[key]) && obj[key] > 0) out[key] = obj[key];
  }
  if (obj.direct === 0 || obj.direct === 1) out.direct = obj.direct;
  // P2P (1080p–4K only, enforced server-side regardless of what the URL says).
  if (obj.p2p === 0 || obj.p2p === 1) out.p2p = obj.p2p;
  if (obj.p2pMin === 1080 || obj.p2pMin === 2160) out.p2pMin = obj.p2pMin;
  if (obj.trio === 0 || obj.trio === 1) out.trio = obj.trio;
  if (['es', 'lat', 'cast', 'en', 'all'].includes(obj.p2pLang)) out.p2pLang = obj.p2pLang;
  if (['all', 'prefer', 'remux'].includes(obj.p2pProfile)) out.p2pProfile = obj.p2pProfile;
  if (obj.esOnly === 0 || obj.esOnly === 1) out.esOnly = obj.esOnly;
  const mf = normalizeUpstreamBase(obj.mf);
  if (mf) out.mf = mf;
  const comet = normalizeUpstreamBase(obj.comet);
  if (comet) out.comet = comet;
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
    enableDirectStreams: user.direct === undefined ? base.enableDirectStreams !== false : user.direct === 1,
    enableP2P: user.p2p === undefined ? base.enableP2P : user.p2p === 1,
    p2pMinQuality: user.p2pMin || base.p2pMinQuality || 1080,
    p2pTorrentio: user.trio === undefined ? base.p2pTorrentio : user.trio === 1,
    p2pLanguage: user.p2pLang || base.p2pLanguage || 'es',
    p2pProfile: user.p2pProfile || base.p2pProfile || 'prefer',
    p2pSpanishOnly: user.esOnly === undefined ? base.p2pSpanishOnly : user.esOnly === 1,
    mediafusionUrl: user.mf !== undefined ? user.mf : base.mediafusionUrl,
    cometUrl: user.comet !== undefined ? user.comet : base.cometUrl,
  };
}
