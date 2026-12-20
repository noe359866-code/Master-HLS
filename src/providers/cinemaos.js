import { createDecipheriv } from 'node:crypto';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { getRequestContext, remainingBudgetMs } from '../utils/context.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, resolveUrl } from '../utils/http.js';
import { providerAllowUrl, mediaCandidate, dedupeMediaCandidates, animeProviderApplies } from './media-candidate.js';

// Adapted from the MegaPlay scraper in CinemaOS TV App (GPL-3.0). See THIRD_PARTY_NOTICES.md.
// Differences from upstream: AES is decrypted locally with node:crypto (no crypto-js and no
// remote enc-dec.app fallback), HTTP goes through the addon's budgeted, allowlisted fetchers,
// and only direct HLS candidates that pass the shared media policy are returned.
const DEFAULT_ARM_BASE_URL = 'https://arm.haglund.dev/api/v2';
const DEFAULT_MEGAPLAY_BASE_URL = 'https://megaplay.buzz';
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_TARGETS = 4;
const MAX_STREAMS = 8;
const AES_KEY = 'i?LMTAx0Q6,:}50U';
const AES_IV = "W0;27ToaUpl_P%'c";
const PLAYER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

function cleanBase(value, fallback) {
  try {
    const url = new URL(String(value || fallback));
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function endpoint(base, path, params = {}) {
  try {
    const url = new URL(`${String(base).replace(/\/+$/, '')}/${String(path).replace(/^\/+/, '')}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    return url.href;
  } catch {
    return null;
  }
}

function safeNumericId(value) {
  const raw = String(value ?? '').trim();
  return /^[1-9]\d{0,11}$/.test(raw) ? raw : '';
}

function safeEpisode(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 999 ? value : null;
}

function externalAnimeId(raw) {
  const match = String(raw ?? '').trim().match(/^(kitsu|anilist|mal|myanimelist):(\d{1,12})$/i);
  if (!match) return null;
  return { source: match[1].toLowerCase() === 'mal' ? 'myanimelist' : match[1].toLowerCase(), id: match[2] };
}

/** Build the safe ARM mapping URL for a TMDB id or an external anime id. */
export function buildCinemaOSMappingUrl(media, armBaseUrl = DEFAULT_ARM_BASE_URL) {
  if (!media || !['movie', 'series'].includes(media.type)) return null;
  const base = cleanBase(armBaseUrl, DEFAULT_ARM_BASE_URL);
  if (!base) return null;
  const external = externalAnimeId(media.tmdbId);
  if (external) return endpoint(base, 'ids', external);
  const tmdbId = safeNumericId(String(media.tmdbId ?? '').replace(/^tmdb:/i, ''));
  return tmdbId ? endpoint(base, 'themoviedb', { id: tmdbId }) : null;
}

/** Choose the anime entry for a requested TMDB season (ARM often files every cour under season 1). */
function tvRowsForSeason(rows, season) {
  const tvRows = rows.filter((row) => row && ['TV', 'ONA'].includes(String(row.media || '').toUpperCase())
    && (row.myanimelist || row.anilist));
  const explicit = tvRows.filter((row) => Number(row['themoviedb-season']) === season);
  if (explicit.length) return explicit;
  const unspecified = tvRows.filter((row) => row['themoviedb-season'] == null);
  if (season === 1 && unspecified.length) return unspecified;
  if (season === 1) return tvRows.slice(0, 1);
  const key = (row) => Number(row.anilist || row.myanimelist || 0);
  const sorted = [...tvRows].sort((a, b) => key(a) - key(b));
  return sorted.length >= season ? [sorted[season - 1]] : [];
}

function uniqueTargets(rows, episode) {
  const output = [];
  const seen = new Set();
  for (const row of rows) {
    const mal = safeNumericId(row?.myanimelist ?? row?.mal);
    const anilist = safeNumericId(row?.anilist);
    if (!mal && !anilist) continue;
    const key = `${mal}|${anilist}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({ mal, anilist, episode });
    if (output.length >= MAX_TARGETS) break;
  }
  return output;
}

async function resolveAnimeTargets(media, armBase, requestAllowUrl, timeoutMs, observe, intervalMs = 0) {
  const requestedUrl = buildCinemaOSMappingUrl(media, armBase);
  if (!requestedUrl || !requestAllowUrl(requestedUrl)) return [];
  const episode = media.type === 'series' ? safeEpisode(media.episode) : 1;
  if (!episode) return [];
  await upstreamRequestGate(new URL(requestedUrl).origin, intervalMs, { signal: getRequestContext()?.signal });
  const response = await fetchJson(requestedUrl, {
    headers: buildApiHeaders(),
    timeoutMs,
    retries: 0,
    maxBytes: 256_000,
    acceptUrl: requestAllowUrl,
  });
  if (!response.ok) {
    observe?.({ stage: 'mapping', format: 'json', requestedUrl, response, matched: false, entries: 0 });
    return [];
  }

  let targets = [];
  if (externalAnimeId(media.tmdbId)) {
    const row = response.data && typeof response.data === 'object' && !Array.isArray(response.data) ? response.data : null;
    targets = row ? uniqueTargets([row], episode) : [];
  } else if (Array.isArray(response.data)) {
    const rows = response.data.slice(0, 80);
    if (media.type === 'movie') {
      targets = uniqueTargets(rows.filter((row) => String(row?.media || '').toUpperCase() === 'MOVIE'), 1);
    } else {
      const season = Number.isSafeInteger(media.season) ? media.season : null;
      if (season !== null && season >= 1 && season <= 99) targets = uniqueTargets(tvRowsForSeason(rows, season), episode);
    }
  }
  observe?.({ stage: 'mapping', format: 'json', requestedUrl, response, matched: targets.length > 0, entries: targets.length });
  return targets;
}

/** Decrypt MegaPlay's AES-256-CBC `enc` field locally. Returns a plain object or null. */
export function decryptCinemaOSEnc(enc) {
  if (typeof enc !== 'string' || !enc || enc.length > 1_000_000) return null;
  try {
    const key = Buffer.alloc(32);
    Buffer.from(AES_KEY, 'utf8').copy(key);
    const iv = Buffer.from(AES_IV, 'utf8');
    const ciphertext = Buffer.from(enc.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (!ciphertext.length || ciphertext.length % 16 !== 0) return null;
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const value = JSON.parse(plaintext);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function payloadSourceUrls(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  let merged = { ...payload };
  if (payload.enc !== undefined) {
    const decrypted = decryptCinemaOSEnc(payload.enc);
    if (!decrypted) return [];
    merged = { ...merged, ...decrypted };
  }
  delete merged.enc;

  const values = [];
  const add = (value) => { if (typeof value === 'string' && /^https?:\/\//i.test(value)) values.push(value); };
  add(merged.file);
  if (typeof merged.sources === 'string') add(merged.sources);
  else if (merged.sources && typeof merged.sources === 'object' && !Array.isArray(merged.sources)) add(merged.sources.file);
  else if (Array.isArray(merged.sources)) for (const source of merged.sources.slice(0, 8)) add(source?.file || source?.url);
  return [...new Set(values)].slice(0, 8);
}

async function resolveCategory(target, category, {
  megaBase, timeoutMs, requestAllowUrl, allowVideo, observe, intervalMs = 0,
}) {
  const idPath = target.mal ? `mal/${target.mal}` : target.anilist ? `ani/${target.anilist}` : '';
  if (!idPath) return [];
  const origin = new URL(megaBase).origin;
  const pageUrl = endpoint(megaBase, `stream/${idPath}/${target.episode}/${category}`);
  if (!pageUrl || !requestAllowUrl(pageUrl)) return [];

  await upstreamRequestGate(new URL(pageUrl).origin, intervalMs, { signal: getRequestContext()?.signal });
  const page = await fetchText(pageUrl, {
    headers: buildBrowserHeaders({ Origin: origin, Referer: `${origin}/`, 'User-Agent': PLAYER_UA }),
    timeoutMs,
    retries: 0,
    maxBytes: 256_000,
    acceptUrl: requestAllowUrl,
  });
  const fileId = page.ok && page.text
    ? page.text.match(/<title>\s*File\s+(\d{1,12})\s*-\s*MegaPlay\s*<\/title>/i)?.[1]
    : '';
  if (!fileId) {
    observe?.({ stage: `page-${category}`, format: 'html', requestedUrl: pageUrl, response: page, matched: false, entries: 0 });
    return [];
  }

  const sourcesUrl = endpoint(megaBase, 'stream/getSources', { id: fileId, platform: 'OTHER' });
  if (!sourcesUrl || !requestAllowUrl(sourcesUrl)) return [];
  await upstreamRequestGate(new URL(sourcesUrl).origin, intervalMs, { signal: getRequestContext()?.signal });
  const response = await fetchJson(sourcesUrl, {
    headers: buildApiHeaders({ Origin: origin, Referer: `${origin}/`, 'User-Agent': PLAYER_UA }),
    timeoutMs,
    retries: 0,
    maxBytes: MAX_RESPONSE_BYTES,
    acceptUrl: requestAllowUrl,
  });
  const audio = category === 'dub' ? 'ENG' : 'JPN';
  const candidates = response.ok ? payloadSourceUrls(response.data).map((rawUrl) => mediaCandidate(rawUrl, {
    baseUrl: megaBase,
    provider: 'CinemaOS',
    host: 'MegaPlay',
    language: audio,
    audioLanguages: [audio],
    referer: `${origin}/`,
    origin,
    allowUrl: allowVideo,
    subtitles: [],
    languageLabel: category === 'dub' ? 'English dub' : 'Japanese audio',
  })).filter(Boolean) : [];
  observe?.({
    stage: `sources-${category}`, format: 'json', requestedUrl: sourcesUrl, response,
    matched: candidates.length > 0, entries: candidates.length,
  });
  return candidates.map((candidate) => ({
    ...candidate,
    name: `CinemaOS · MegaPlay · ${category === 'dub' ? 'DUB' : 'SUB'}`,
    title: `MegaPlay · ${category === 'dub' ? 'English dub' : 'Japanese audio'} · HLS`,
    audioLanguageCanonical: true,
  })).filter((candidate) => candidate.format === 'hls');
}

/** Resolve CinemaOS's MegaPlay anime source to validated direct HLS candidates only. */
export async function resolveCinemaOSStreams(media, config = {}, { observe } = {}) {
  const armBase = cleanBase(config.cinemaOsArmBaseUrl, DEFAULT_ARM_BASE_URL);
  const megaBase = cleanBase(config.cinemaOsMegaPlayBaseUrl, DEFAULT_MEGAPLAY_BASE_URL);
  if (!armBase || !megaBase || !media || !['movie', 'series'].includes(media.type)) return [];
  // MegaPlay/ARM only maps anime. With known non-animation genres (the vast
  // majority of general-catalog requests) don't burn an ARM mapping call.
  if (!animeProviderApplies(media)) return [];

  const armAllowUrl = providerAllowUrl(config, armBase, ['api'], 'cinemaos');
  const megaAllowUrl = providerAllowUrl(config, megaBase, ['catalog', 'player', 'api'], 'cinemaos');
  const requestAllowUrl = (url) => armAllowUrl(url) || megaAllowUrl(url);
  const allowVideo = providerAllowUrl(config, megaBase, ['video'], 'cinemaos');
  // This resolver was the only upstream-facing provider with no per-origin
  // pacing: one title can fan out to ~17 ARM/MegaPlay requests, and many
  // concurrent users multiplied that unthrottled. Pace it like the others
  // (configurable via CINEMAOS_MIN_INTERVAL_MS through user config).
  const requestedInterval = Number(config.cinemaOsMinIntervalMs ?? 500);
  const intervalMs = Number.isFinite(requestedInterval)
    ? Math.max(0, Math.min(5000, requestedInterval)) : 500;
  const budgetMs = remainingBudgetMs();
  if (budgetMs < 700) return [];
  const timeoutMs = Math.max(250, Math.min(config.providerTimeoutMs || 12_000, 7000, budgetMs - 200));
  const targets = await resolveAnimeTargets(media, armBase, requestAllowUrl, timeoutMs, observe, intervalMs);
  if (!targets.length) return [];

  const settled = await mapLimit(targets, 2, async (target) => {
    if (remainingBudgetMs() < 500) return [];
    const perCategory = await Promise.all(['sub', 'dub'].map((category) => resolveCategory(target, category, {
      megaBase,
      timeoutMs: Math.max(250, Math.min(timeoutMs, remainingBudgetMs() - 150)),
      requestAllowUrl,
      allowVideo,
      observe,
      intervalMs,
    }).catch(() => [])));
    return perCategory.flat();
  });

  return dedupeMediaCandidates(fulfilledValues(settled)).slice(0, MAX_STREAMS);
}
