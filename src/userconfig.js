import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  CLIENT_APP_IDS,
  TIMEOUT_MAX_MS,
  TIMEOUT_MIN_MS,
  getClientApp,
  verifyBudgetFor,
} from './clientapps.js';
import { MEDIA_HOST_RULES, SHARED_VIDEO_HOST_RULES } from './utils/allowlist.js';
import { isAudioFilter, normalizeAudioFilter } from './utils/languages.js';

/**
 * Official media-host allowlist exposed to the configurator and to `/health`,
 * so an install can be audited without reading the source. Every provider
 * declares its catalog/player/API origins and the ones that also serve media.
 */
export function getMediaAllowlist(providerIds = []) {
  const wanted = providerIds.length ? new Set(providerIds) : new Set(['moviemaster', 'lamovie', 'pelisjuanita', 'cinemaos', 'pelis182', 'spinflix', 'animeflv']);
  return [...MEDIA_HOST_RULES, ...SHARED_VIDEO_HOST_RULES]
    .filter((rule) => wanted.has(rule.id) || rule.id === 'shared-direct-embed' || rule.id === 'videoapp' || rule.id === 'vimeos' || rule.id === 'vidcloud')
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
  // Legacy personal TMDB credentials remain valid for stream metadata lookups,
  // but never enable catalog/meta resources. Accept v3 keys and longer v4 Read
  // Access Tokens, bounded by the 4000-character config segment limit.
  if (typeof obj.tmdb === 'string' && obj.tmdb.trim() && obj.tmdb.trim().length <= 1000) {
    out.tmdb = obj.tmdb.trim();
  }
  if (CONFIG_LANGS.includes(obj.lang)) out.lang = obj.lang;
  if (CONFIG_REGIONS.includes(obj.region)) out.region = obj.region;
  // Playback audio filter is independent from the metadata search locale.
  if (typeof obj.audioLanguage === 'string' && obj.audioLanguage.length <= 24 && isAudioFilter(obj.audioLanguage)) {
    out.audioLanguage = normalizeAudioFilter(obj.audioLanguage);
  }
  // Ignore the old `types` and `cats` fields: installed URLs stay usable for
  // streams, but those preferences can no longer expose Stremio shelves/fiches.
  // Extra media hosts for the playback allowlist (kept short and validated: a
  // hostname plus optional roles). Anything else is ignored, never trusted.
  if (typeof obj.hosts === 'string' && obj.hosts.trim() && obj.hosts.length <= 500) {
    const hosts = obj.hosts
      .split(/[\n,]+/)
      .map((part) => part.trim())
      .filter((part) => /^\.?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::(?:catalog|player|api|video|subtitle)(?:\|(?:catalog|player|api|video|subtitle))*)?$/i.test(part));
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
  // budget, never exceed it: the deployment stays protected. The hard
  // response cap (RESPONSE_DEADLINE_MS, 6.5 s by default) bounds it further.
  const serverMax = Math.min(base.providerTimeoutMs ?? 30_000, base.responseDeadlineMs ?? 6500);
  const floor = Math.min(TIMEOUT_MIN_MS, serverMax);
  const requested = user.timeout ? user.timeout * 1000 : (getClientApp(user.app)?.timeoutMs ?? 0);
  const providerTimeoutMs = requested
    ? Math.max(floor, Math.min(requested, serverMax))
    : base.providerTimeoutMs;
  return {
    ...base,
    tmdbApiKey: user.tmdb || base.tmdbApiKey,
    metadataLanguage: user.lang || base.metadataLanguage,
    metadataRegion: user.region || base.metadataRegion,
    audioLanguage: normalizeAudioFilter(user.audioLanguage ?? base.audioLanguage, 'all'),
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
