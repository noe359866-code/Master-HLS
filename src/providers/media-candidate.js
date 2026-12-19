import { buildMediaHostRules, isAllowlistedHost, withExtraHostRules } from '../utils/allowlist.js';
import { resolveUrl } from '../utils/http.js';
import { assertOutboundUrl } from '../utils/outbound.js';
import { SIGNED_URL_SAFETY_MARGIN_MS, isSignedUrlExpired } from '../utils/signed-url.js';
import { classifyMediaUrl, isBlacklistedUrl, sanitizeSubtitle } from '../utils/stream.js';

export const UNKNOWN_LANGUAGE = 'No identificado';

/**
 * Rules for one explicitly configured provider origin. The origin is trusted
 * only for that provider invocation; arbitrary hosts found in its HTML are not
 * added to the process-wide allowlist.
 */
export function providerHostRules(config = {}, baseUrl = '', id = 'configured-provider') {
  const rules = buildMediaHostRules(config);
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (!host) return rules;
    // A custom catalog origin is not implicitly a trusted media CDN in strict
    // mode. Video requires an explicit video rule (official or operator-added).
    const roles = ['catalog', 'player', 'api', ...(!config.strictMediaHostAllowlist ? ['video', 'subtitle'] : [])];
    return withExtraHostRules(rules, [{
      id,
      hosts: [{ host, roles, subdomains: false }],
    }]);
  } catch {
    return rules;
  }
}

export function providerAllowUrl(config = {}, baseUrl = '', roles = ['video'], id = 'configured-provider') {
  let validBase = true;
  try {
    const parsed = new URL(baseUrl);
    validBase = ['http:', 'https:'].includes(parsed.protocol)
      && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  } catch {
    validBase = false;
  }
  if (!validBase) return () => false;
  const rules = providerHostRules(config, baseUrl, id);
  const configuredRules = buildMediaHostRules(config);
  const videoOnly = roles.length === 1 && roles[0] === 'video';
  return (url) => {
    try {
      // Official/operator rules are evaluated independently so the temporary
      // base rule cannot shadow a less-specific official video grant.
      if (isAllowlistedHost(url, roles, { rules: configuredRules })) return true;
      if (config.strictMediaHostAllowlist && videoOnly) return false;
      return isAllowlistedHost(url, roles, { rules });
    } catch {
      return false;
    }
  };
}

/**
 * Scope gate for anime-only providers (CinemaOS/MegaPlay, AnimeFLV).
 * Fail-open: when metadata carries no genres we cannot rule animation out,
 * so the provider still runs exactly as before. When genres are known and
 * none is animation ("Animation"/"Animación"), the title is conclusively
 * not anime and the provider's mapping/search requests are skipped.
 */
export function animeProviderApplies(media) {
  const genres = Array.isArray(media?.genres) ? media.genres : [];
  if (!genres.length) return true;
  return genres.some((genre) => /anim/i.test(String(typeof genre === 'string' ? genre : genre?.name || '')));
}

/** Validate the ID-driven portion shared by the direct HTTP providers. */
export function directMediaId(media, { allowSeasonZero = true } = {}) {
  const id = String(media?.tmdbId ?? '');
  if (!/^[1-9]\d{0,11}$/.test(id)) return null;
  if (media?.type === 'movie') return { id, type: 'movie' };
  if (media?.type !== 'series') return null;
  const { season, episode } = media;
  const minimumSeason = allowSeasonZero ? 0 : 1;
  if (!Number.isSafeInteger(season) || season < minimumSeason) return null;
  if (!Number.isSafeInteger(episode) || episode < 1) return null;
  return { id, type: 'series', season, episode };
}

export function mediaQuality(value) {
  const label = String(value ?? '').trim();
  if (/^\d{3,4}$/.test(label)) return `${Number(label)}p`;
  return label.slice(0, 40);
}

/** Build one bounded, direct HLS/MP4/MKV/DASH candidate without executing page JS. */
export function mediaCandidate(rawUrl, {
  baseUrl = '',
  provider,
  host = provider,
  language = UNKNOWN_LANGUAGE,
  quality = '',
  referer = '',
  origin = '',
  subtitles = [],
  format = '',
  allowUrl,
  allowSubtitleUrl,
  audioLanguages,
  languageLabel = '',
  unsignedCacheTtlMs,
  now = Date.now(),
} = {}) {
  const url = resolveUrl(baseUrl || undefined, String(rawUrl || '').trim());
  if (!url || isBlacklistedUrl(url) || isSignedUrlExpired(url, now, SIGNED_URL_SAFETY_MARGIN_MS)) return null;
  try {
    const parsed = new URL(assertOutboundUrl(url));
    if (parsed.username || parsed.password) return null;
  } catch {
    return null;
  }
  const allowed = allowUrl || ((value) => isAllowlistedHost(value, ['video'], { rules: buildMediaHostRules() }));
  const isAllowed = (value) => {
    try { return Boolean(allowed(value)); } catch { return false; }
  };
  const subtitleAllowed = allowSubtitleUrl || allowed;
  const isSubtitleAllowed = (value) => {
    try { return Boolean(subtitleAllowed(value)); } catch { return false; }
  };
  if (!isAllowed(url)) return null;
  const mediaFormat = classifyMediaUrl(url, format);
  if (!mediaFormat) return null;

  const headers = {};
  if (referer) headers.Referer = String(referer);
  if (origin) headers.Origin = String(origin);
  const safeSubtitles = (Array.isArray(subtitles) ? subtitles : []).slice(0, 30).map((subtitle) => {
    const urlValue = resolveUrl(baseUrl || undefined, String(subtitle?.url || subtitle?.src || subtitle?.file || ''));
    if (!urlValue || !isSubtitleAllowed(urlValue)) return null;
    return sanitizeSubtitle({
      url: urlValue,
      lang: subtitle?.lang || subtitle?.srclang || subtitle?.label || subtitle?.language || 'und',
    }, 'und');
  }).filter(Boolean);

  return {
    url,
    format: mediaFormat,
    provider,
    host,
    language: String(language || UNKNOWN_LANGUAGE).trim().slice(0, 60) || UNKNOWN_LANGUAGE,
    quality: mediaQuality(quality),
    headers,
    subtitles: safeSubtitles,
    ...(Array.isArray(audioLanguages) ? {
      audioLanguages: [...new Set(audioLanguages
        .map((code) => String(code || '').trim().toUpperCase())
        .filter((code) => /^[A-Z]{2,8}$/.test(code)))].slice(0, 16),
    } : {}),
    ...(languageLabel ? { languageLabel: String(languageLabel).trim().slice(0, 160) } : {}),
    ...(Number.isFinite(Number(unsignedCacheTtlMs)) && Number(unsignedCacheTtlMs) > 0
      ? { unsignedCacheTtlMs: Number(unsignedCacheTtlMs) }
      : {}),
  };
}

export function dedupeMediaCandidates(candidates) {
  const out = [];
  const seen = new Set();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate?.url || seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    out.push(candidate);
  }
  return out;
}
