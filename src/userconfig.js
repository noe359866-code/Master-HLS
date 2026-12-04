import { getCatalogKeys } from './catalog.js';
import { MEDIA_HOST_RULES } from './utils/allowlist.js';

/**
 * Official media-host allowlist exposed to the configurator and to `/health`,
 * so an install can be audited without reading the source. Every provider
 * declares its catalog/player/API origins and the ones that also serve media.
 */
export function getMediaAllowlist(providerIds = []) {
  const wanted = providerIds.length ? new Set(providerIds) : null;
  return MEDIA_HOST_RULES
    .filter((rule) => !wanted || wanted.has(rule.id))
    .map((rule) => ({
      id: rule.id,
      hosts: rule.hosts.map((host) => ({ host: host.host, roles: [...(host.roles || [])], subdomains: Boolean(host.subdomains) })),
    }));
}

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
  // Extra media hosts for the playback allowlist (kept short and validated: a
  // hostname plus optional roles). Anything else is ignored, never trusted.
  if (typeof obj.hosts === 'string' && obj.hosts.trim() && obj.hosts.length <= 500) {
    const hosts = obj.hosts
      .split(/[\n,]+/)
      .map((part) => part.trim())
      .filter((part) => /^\.?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::(?:catalog|player|api|video)(?:\|(?:catalog|player|api|video))*)?$/i.test(part));
    if (hosts.length) out.hosts = hosts.join(',');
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
    mediaHostAllowlist: [base.mediaHostAllowlist, user.hosts].filter(Boolean).join(','),
  };
}
