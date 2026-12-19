/**
 * Media-host allowlist for direct playback.
 *
 * The addon hands Stremio direct HLS (.m3u8), MP4 (.mp4) and MKV (.mkv)
 * candidates; actual playback still depends on the client and its codecs.
 * DASH manifests (.mpd) are also accepted but downgraded to their best HLS/MP4
 * inside the manifest (see `classifyMediaUrl`), because Stremio's players do
 * not play `.mpd` on every platform.
 *
 * Besides the format, every candidate URL must point at a *video* host: the
 * players' own origins, CDNs and relays listed below, or any host that
 * explicitly serves a media path/extension. Anything else — embed pages,
 * download lockers, ads, image/asset hosts — is dropped before verification.
 *
 * `MEDIA_HOST_RULES` is the shared allowlist. Roles:
 *   - `catalog`     the site/catalog origin (fetched for search + detail pages);
 *   - `player`      the player/embed origin the extractor reads;
 *   - `api`         the JSON API origin the extractor queries;
 *   - `video`       an origin that also serves the media (CDN, relay, stream).
 *   - `subtitle`    an origin that serves only subtitle tracks (not video).
 * `subdomains: true` matches `x.<host>` as well for upstreams with rotating
 * subdomains. The default rules intentionally list only registered sources
 * and shared embed hosts used by their extractors.
 *
 * Live mirrors move, so every provider can override its hosts through config
 * (`*_BASE_URL`); the defaults here are the documented origins.
 */

export const MEDIA_HOST_RULES = [
  /* --------------------- Requested MovieMaster / LaMovie / PelisJuanita --- */
  {
    id: 'moviemaster',
    hosts: [
      { host: 'demo.moviemaster.lat', roles: ['catalog', 'player'], subdomains: false },
      { host: 'api.moviemaster.lat', roles: ['catalog', 'player', 'api', 'video'], subdomains: false },
    ],
  },
  {
    id: 'lamovie',
    hosts: [{ host: 'lamovie.org', roles: ['catalog', 'player', 'api'], subdomains: true }],
  },
  {
    id: 'pelisjuanita',
    hosts: [{ host: 'pelisjuanita.org', roles: ['catalog', 'player', 'api'], subdomains: true }],
  },
  {
    id: 'pelis182',
    hosts: [{ host: 'pelis182.net', roles: ['catalog', 'player', 'api'], subdomains: true }],
  },
  {
    id: 'spinflix',
    hosts: [
      { host: 'lamoviebot.tvymas.workers.dev', roles: ['api'], subdomains: false },
      { host: 'spinoff.link', roles: ['player'], subdomains: false },
    ],
  },
  {
    id: 'animeflv',
    hosts: [{ host: 'animeflv.net', roles: ['catalog', 'player', 'api'], subdomains: true }],
  },
  /* --------------------- CinemaOS (MegaPlay, GPLv3 adaptation) ----------- */
  {
    id: 'cinemaos',
    hosts: [
      { host: 'arm.haglund.dev', roles: ['api'], subdomains: false },
      { host: 'megaplay.buzz', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
    ],
  },
  /* --------------------- Shared direct embed extractors ------------------ */
  {
    id: 'shared-direct-embed',
    hosts: [
      { host: 'dropload.io', roles: ['player', 'video'], subdomains: true },
      { host: 'dropload.tv', roles: ['player', 'video'], subdomains: true },
      { host: 'dr0pstream.com', roles: ['player', 'video'], subdomains: true },
      { host: 'dropcdn.io', roles: ['video'], subdomains: true },
      { host: 'supervideo.cc', roles: ['player', 'video'], subdomains: true },
      { host: 'supervideo.tv', roles: ['player', 'video'], subdomains: true },
      { host: 'savefiles.com', roles: ['player', 'video'], subdomains: true },
      { host: 'streamhls.to', roles: ['player', 'video'], subdomains: true },
      { host: 'vidora.stream', roles: ['player', 'video'], subdomains: true },
      { host: 'fsst.online', roles: ['player', 'video'], subdomains: true },
      { host: 'secvideo1.online', roles: ['video'], subdomains: true },
      { host: 'filevideo1.com', roles: ['video'], subdomains: true },
      { host: 'dmovies.top', roles: ['video'], subdomains: true },
      { host: 'gxplayer.xyz', roles: ['player', 'video'], subdomains: true },
      { host: 'mixdrop.ag', roles: ['player', 'video'], subdomains: true },
      { host: 'streamtape.com', roles: ['player', 'video'], subdomains: true },
      { host: 'dood.to', roles: ['player', 'video'], subdomains: true },
      { host: 'serversicuro.cc', roles: ['video'], subdomains: true },
    ],
  },
];

/**
 * Player/CDN origins the shared host extractors already know how to resolve even
 * when they are not declared by a provider rule above. They are accepted as
 * `video` hosts only: the URL still has to be HLS/MP4/MKV (or a DASH manifest we
 * can downgrade), so an embed page can never leak through as a stream.
 */
export const SHARED_VIDEO_HOST_RULES = [
  {
    id: 'videoapp',
    hosts: [
      { host: 'videoapp.mov', roles: ['player', 'video'], subdomains: true },
      { host: 'videoapp.zip', roles: ['player'], subdomains: true },
      { host: 'videoapi.la', roles: ['player'], subdomains: true },
    ],
  },
  {
    id: 'vimeos',
    hosts: ['vimeos.net', 'vimeos.com', 'vimeos.zip', 'vimeos.xyz', 'vimeos.site', 'vimeos.org', 'lamovie.link']
      .map((host) => ({ host, roles: ['player', 'video'], subdomains: true })),
  },
  {
    id: 'vidcloud',
    hosts: [
      { host: 'vidcloud.pro', roles: ['player', 'video'], subdomains: true },
      { host: 'vidcloud.upns.pro', roles: ['player', 'video'], subdomains: true },
      { host: 'upcloud.to', roles: ['player', 'video'], subdomains: true },
      { host: 'megacloud.tv', roles: ['player', 'video'], subdomains: true },
    ],
  },
];

/* Hosts registered at runtime (tests and embedders). They are *additive* — they
 * can never remove an official rule — and are read by every lookup, including
 * the default `MEDIA_HOST_RULES` one. */
const REGISTERED_RULES = [];

/**
 * Register extra allowlist hosts for this process (same shape as a rule:
 * `[{ id, hosts: [{ host, roles, subdomains }] }]`). Used by the test suite's
 * fixture domains and by embedders that whitelist their own CDN at boot.
 */
export function registerMediaHosts(rules) {
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (rule && Array.isArray(rule.hosts) && rule.hosts.length) REGISTERED_RULES.push(rule);
  }
  return REGISTERED_RULES.length;
}

/** Remove every runtime-registered host (test teardown). */
export function resetMediaHosts() {
  REGISTERED_RULES.length = 0;
}

/**
 * Return the base allowlist plus extra rules (`extra` wins on ties because it is
 * merged last). Always a fresh array, so per-install overrides never mutate the
 * shared constant.
 */
export function withExtraHostRules(rules, extra) {
  if (!Array.isArray(extra) || extra.length === 0) return rules;
  return [...rules, ...extra];
}

function flattenRules(rules) {
  const out = [];
  for (const rule of [...(Array.isArray(rules) ? rules : []), ...REGISTERED_RULES]) {
    for (const entry of rule?.hosts || []) {
      out.push({ id: rule.id, ...entry, host: String(entry.host || '').toLowerCase() });
    }
  }
  return out;
}

/** Parse a URL, returning null for anything that is not http(s). */
function parseUrl(raw) {
  const value = String(raw || '').trim();
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url;
  } catch {
    return null;
  }
}

export function hostMatches(hostname, entry) {
  const host = String(hostname || '').toLowerCase();
  if (!host || !entry?.host) return false;
  if (host === entry.host) return true;
  return Boolean(entry.subdomains) && host.endsWith(`.${entry.host}`);
}

/**
 * Find the allowlist entry for a URL host.
 * Returns `{ host, rule, roles }` or null when the host is not allowlisted.
 */
export function findHostRule(rawUrl, { rules = MEDIA_HOST_RULES } = {}) {
  const url = rawUrl instanceof URL ? rawUrl : parseUrl(rawUrl);
  if (!url) return null;
  const entries = flattenRules([...rules, ...SHARED_VIDEO_HOST_RULES]);
  // Prefer the most specific (longest) host, e.g. dah.dramafuntv.com over dramafuntv.com.
  let best = null;
  for (const entry of entries) {
    if (!hostMatches(url.hostname, entry)) continue;
    if (!best || entry.host.length > best.host.length) best = entry;
  }
  return best ? { host: best.host, rule: best.id, roles: best.roles || [] } : null;
}

/** True when the host is on the allowlist with one of the requested roles. */
export function isAllowlistedHost(rawUrl, roles = [], options = {}) {
  const match = findHostRule(rawUrl, options);
  if (!match) return false;
  if (!roles.length) return true;
  return roles.some((role) => match.roles.includes(role));
}

/**
 * Build the effective allowlist: the shared rules plus any operator override in
 * `MEDIA_HOST_ALLOWLIST` (`host[:role|role]`, comma separated). Custom entries
 * are always subdomain-inclusive and require explicit roles (default `video`).
 */
export function buildMediaHostRules(config = {}) {
  const raw = String(config?.mediaHostAllowlist || '').trim();
  if (!raw) return MEDIA_HOST_RULES;
  const extra = raw
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [hostAndRole, roleList] = part.split(':');
      const roles = String(roleList || 'video')
        .split(/[|+]/)
        .map((role) => role.trim().toLowerCase())
        .filter((role) => ['catalog', 'player', 'api', 'video', 'subtitle'].includes(role));
      const host = hostAndRole.trim().toLowerCase().replace(/^\./, '');
      if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host) && host !== 'localhost') {
        return null;
      }
      return { id: 'custom', hosts: [{ host, roles: roles.length ? roles : ['video'], subdomains: true }] };
    })
    .filter(Boolean);
  return withExtraHostRules(MEDIA_HOST_RULES, extra);
}

/**
 * Pick the first URL from `urls` whose host is allowlisted with one of `roles`.
 * Used to probe mirror variants only on origins the operator trusts.
 */
export function firstAllowlistedUrl(urls, roles = [], options = {}) {
  for (const raw of Array.isArray(urls) ? urls : []) {
    if (isAllowlistedHost(raw, roles, options)) return raw;
  }
  return '';
}

/** Allowlisted hosts for a provider id (or every provider when omitted). */
export function allowedHostsFor(providerId, roles = [], { rules = MEDIA_HOST_RULES } = {}) {
  const entries = flattenRules(rules).filter((entry) => !providerId || entry.id === providerId);
  return entries
    .filter((entry) => !roles.length || roles.some((role) => (entry.roles || []).includes(role)))
    .map((entry) => entry.host);
}
