import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  CLIENT_APP_IDS,
  TIMEOUT_MAX_MS,
  TIMEOUT_MIN_MS,
  getClientApp,
  verifyBudgetFor,
} from './clientapps.js';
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

// Legacy, readable segments remain valid so existing Stremio installations do
// not break. The installer now uses encrypted segments whenever a key is set.
export function encodeUserConfig(obj) {
  return Buffer.from(JSON.stringify(obj || {}), 'utf8').toString('base64url');
}

const TOKEN_PREFIX = 'v2_';
const TOKEN_AAD = Buffer.from('fanpelis-user-config-v2');

export function encryptUserConfig(obj, secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('CONFIG_SECRET must contain at least 32 characters');
  }
  const key = createHash('sha256').update(secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(TOKEN_AAD);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return TOKEN_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

/** Decode and validate either an encrypted segment or an old installation URL. */
export function parseUserConfig(raw, secret = '') {
  if (!raw || typeof raw !== 'string' || raw.length > 4000) return null;
  let obj;
  try {
    if (raw.startsWith(TOKEN_PREFIX)) {
      if (!secret || secret.length < 32) return null;
      const payload = Buffer.from(raw.slice(TOKEN_PREFIX.length), 'base64url');
      if (payload.length < 30) return null;
      const decipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(secret).digest(), payload.subarray(0, 12));
      decipher.setAAD(TOKEN_AAD);
      decipher.setAuthTag(payload.subarray(12, 28));
      obj = JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8'));
    } else {
      obj = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    }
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
  // Client app (Stremio, Nuvio, Wuplay, …) picks the time budget; `timeout`
  // (seconds) is the optional fine-tuning on top of that preset.
  if (CLIENT_APP_IDS.includes(obj.app)) out.app = obj.app;
  if (Number.isSafeInteger(obj.timeout)) {
    const seconds = obj.timeout;
    if (seconds * 1000 >= TIMEOUT_MIN_MS && seconds * 1000 <= TIMEOUT_MAX_MS) out.timeout = seconds;
  }
  return out;
}

/** Merge a validated user config over the server base config. */
export function mergeConfig(base, user) {
  if (!user) return base;
  // The app preset (or the user's own seconds) can only shorten the server
  // budget, never exceed it: the deployment stays protected.
  const serverMax = base.providerTimeoutMs ?? 18_000;
  const floor = Math.min(TIMEOUT_MIN_MS, serverMax);
  const requested = user.timeout ? user.timeout * 1000 : (getClientApp(user.app)?.timeoutMs ?? 0);
  const providerTimeoutMs = requested
    ? Math.max(floor, Math.min(requested, serverMax))
    : base.providerTimeoutMs;
  return {
    ...base,
    tmdbApiKey: user.tmdb || base.tmdbApiKey,
    catalogLanguage: user.lang || base.catalogLanguage,
    catalogRegion: user.region || base.catalogRegion,
    catalogTypes: user.types || ['movie', 'series'],
    catalogKeys: Array.isArray(user.cats) ? user.cats : null,
    maxStreams: Math.min(user.maxStreams ?? Infinity, base.maxStreams ?? 15),
    maxStreamsPerProvider: Math.min(user.maxStreamsPerProvider ?? Infinity, base.maxStreamsPerProvider ?? 5),
    // Verification shrinks with the budget so the whole response still fits in
    // the time the chosen app is willing to wait.
    providerTimeoutMs,
    verifyTimeoutMs: providerTimeoutMs === base.providerTimeoutMs
      ? base.verifyTimeoutMs
      : verifyBudgetFor(providerTimeoutMs, base.verifyTimeoutMs ?? 5_500),
    mediaHostAllowlist: [base.mediaHostAllowlist, user.hosts].filter(Boolean).join(','),
  };
}
