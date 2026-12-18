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
 * `subdomains: true` matches `x.<host>` as well (needed for rotating hosts such
 * as `dah.dramafuntv.com` / `embed.vidrift.net` / `cdn.vidrift.net`).
 *
 * Live mirrors move, so every provider can override its hosts through config
 * (`*_BASE_URL`); the defaults here are the documented origins.
 */

export const MEDIA_HOST_RULES = [
  /* --------------------------------- Movy --------------------------------- */
  {
    id: 'movy',
    hosts: [
      { host: 'movy.sx', roles: ['catalog', 'player', 'api'], subdomains: true },
      { host: 'moon.goldenkite.top', roles: ['video'] },
      { host: 'olivewave.top', roles: ['video'], subdomains: true },
      { host: 'mildtrail.top', roles: ['video'], subdomains: true },
    ],
  },
  /* ----------------------------- 7Movies / VidLink ----------------------- */
  {
    id: 'sevenmovies',
    hosts: [
      { host: '7movies.ac', roles: ['catalog', 'player', 'api'], subdomains: true },
      { host: 'vidlink.pro', roles: ['player', 'api'], subdomains: true },
      { host: 'enc-dec.app', roles: ['api'], subdomains: true },
      { host: 'hakunaymatata.com', roles: ['video'], subdomains: true },
    ],
  },
  /* ------------------------------- FlyStream ----------------------------- */
  {
    id: 'flystream',
    hosts: [
      { host: 'flystream.net', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
    ],
  },

  /* ------------------------------- VideoAPI ------------------------------ */
  {
    id: 'videoapi',
    hosts: [
      { host: 'videoapi.la', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
      // VideoAPI's public generator still hands out VideoApp's player origin.
      { host: 'videoapp.zip', roles: ['player', 'video'], subdomains: true },
      { host: 'videoapp.mov', roles: ['player', 'video'], subdomains: true },
    ],
  },

  /* -------------------------------- VidRift ------------------------------ */
  {
    id: 'vidrift',
    hosts: [
      { host: 'vidrift.net', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
      { host: 'vidrift.in', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
      // Relays and pre-warmed video servers reported by live captures.
      { host: 'milkyway.cymru', roles: ['video'], subdomains: true },
      { host: 'hscow.com', roles: ['video'], subdomains: true },
      { host: 'wetki450sit.com', roles: ['video'], subdomains: true },
      { host: 'hakunaymatata.com', roles: ['video'], subdomains: true },
      // Orion / Evion / Vexon / BigBang / self-host failover relays.
      { host: 'orion-cdn.net', roles: ['video'], subdomains: true },
      { host: 'orionstream.net', roles: ['video'], subdomains: true },
    ],
  },

  /* ------------------------------- GanoVideo ----------------------------- */
  {
    id: 'ganovideo',
    hosts: [
      { host: 'ganovideo.com', roles: ['catalog', 'player', 'video'], subdomains: true },
      { host: 'ganoapp.com', roles: ['video'], subdomains: true },
    ],
  },

  /* -------------------------------- DramaFun ----------------------------- */
  {
    id: 'dramafun',
    hosts: [
      { host: 'dramafuntv.com', roles: ['catalog', 'player', 'video'], subdomains: true },
      { host: 'dah.dramafuntv.com', roles: ['catalog', 'player', 'video'] },
    ],
  },

  /* --------------------- Opt-in direct HTTP providers -------------------- */
  {
    id: 'vixsrc',
    hosts: [
      { host: 'vixsrc.to', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
      { host: 'vixcloud.co', roles: ['player', 'video'], subdomains: true },
      { host: 'vix-content.net', roles: ['video'], subdomains: true },
      { host: 'scws-content.net', roles: ['video'], subdomains: true },
    ],
  },
  {
    id: 'rgshows',
    hosts: [
      { host: 'rgshows.ru', roles: ['catalog', 'player'], subdomains: true },
      { host: 'api.rgshows.ru', roles: ['api'] },
      { host: 'lethe399key.com', roles: ['video'], subdomains: true },
      { host: 'khdiamondcdn.asia', roles: ['video'], subdomains: true },
      { host: 'moriartis.store', roles: ['video'], subdomains: true },
    ],
  },
  {
    id: 'vidzee',
    hosts: [
      { host: 'vidzee.wtf', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
    ],
  },
  {
    id: 'mp4hydra',
    hosts: [
      { host: 'mp4hydra.org', roles: ['catalog', 'player', 'api', 'video'], subdomains: true },
    ],
  },
  {
    id: 'cinehdplus',
    hosts: [
      { host: 'cinehdplus.gratis', roles: ['catalog', 'player', 'api'], subdomains: true },
      { host: 'cinehdplus.cam', roles: ['catalog', 'player', 'api'], subdomains: true },
    ],
  },
  {
    id: 'verhdlink',
    hosts: [
      { host: 'verhdlink.cam', roles: ['catalog', 'player', 'api'], subdomains: true },
    ],
  },
  {
    id: 'tungtube',
    hosts: [
      { host: 'media.tung.download', roles: ['catalog', 'player', 'api', 'subtitle'], subdomains: false },
      { host: 'v.tung.download', roles: ['video'], subdomains: false },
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
  { id: 'videoapp', hosts: [{ host: 'videoapp.mov', roles: ['player', 'video'], subdomains: true }] },
  {
    id: 'vidrift',
    hosts: [{ host: 'embed.vidrift.net', roles: ['player', 'api', 'video'], subdomains: true }],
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
