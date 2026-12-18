import { randomUUID } from 'node:crypto';
import { buildTitleQueries, scoreTitle } from '../utils/embeds.js';
import { buildApiHeaders, fetchJson, getOrigin, resolveUrl } from '../utils/http.js';
import {
  UNKNOWN_LANGUAGE,
  dedupeMediaCandidates,
  directMediaId,
  mediaCandidate,
  providerAllowUrl,
} from './media-candidate.js';

const DEFAULT_BASE = 'https://mp4hydra.org';
const SERVER_NAMES = ['Beta', 'Beta#3'];
const UNSIGNED_CACHE_TTL_MS = 5 * 60 * 1000;

export function mp4HydraSlug(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Ordered localized/original slug attempts; movies also try without year. */
export function mp4HydraAttempts(media) {
  const target = directMediaId(media, { allowSeasonZero: false });
  if (!target) return [];
  const titles = buildTitleQueries(media, 3);
  const year = Number(media.year);
  const hasYear = Number.isSafeInteger(year) && year >= 1900 && year <= 2100;
  const attempts = titles.map((title) => ({
    title,
    slug: mp4HydraSlug(title),
    includeYear: media.type === 'movie' && hasYear,
  }));
  if (media.type === 'movie') {
    attempts.push(...titles.map((title) => ({ title, slug: mp4HydraSlug(title), includeYear: false })));
  }
  const seen = new Set();
  return attempts.filter((attempt) => {
    const slug = attempt.includeYear ? `${attempt.slug}-${year}` : attempt.slug;
    if (!attempt.slug || seen.has(slug)) return false;
    seen.add(slug);
    attempt.slug = slug;
    return true;
  }).slice(0, 6);
}

export function mp4HydraFormBody(media, attempt, boundary) {
  const value = JSON.stringify([{
    s: attempt.slug,
    t: media.type === 'series' ? 'tv' : 'movie',
    se: media.type === 'series' ? media.season : null,
    ep: media.type === 'series' ? media.episode : null,
  }]);
  const field = (name, content) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${content}\r\n`;
  return `${field('v', '8')}${field('z', value)}--${boundary}--\r\n`;
}

function cleanTitleEvidence(value) {
  return String(value || '')
    .replace(/\bS\d{1,3}E\d{1,4}\b/gi, ' ')
    .replace(/\b\d{3,4}p\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function mp4HydraTitleMatches(value, media) {
  const raw = String(value || '');
  const years = [...raw.matchAll(/\b(?:19|20)\d{2}\b/g)].map((match) => match[0]);
  const year = Number(media?.year);
  const hasYear = Number.isSafeInteger(year) && year >= 1900 && year <= 2100;
  if (media?.type === 'movie' && hasYear && years.length > 0 && !years.includes(String(year))) return false;
  // Years are evidence to check, not part of the title similarity itself.
  const candidate = cleanTitleEvidence(raw.replace(/\b(?:19|20)\d{2}\b/g, ' '));
  if (!candidate) return false;
  if (scoreTitle(candidate, media) >= 80) return true;
  const candidateSlug = mp4HydraSlug(candidate);
  return buildTitleQueries(media, 6).some((title) => candidateSlug && candidateSlug === mp4HydraSlug(title));
}

function episodeCode(media) {
  return `S${String(media.season).padStart(2, '0')}E${String(media.episode).padStart(2, '0')}`;
}

/** Select only title-verified movies or the exact requested SxxEyy episode. */
export function selectMp4HydraItems(payload, media) {
  const playlist = Array.isArray(payload?.playlist) ? payload.playlist.filter((item) => item && typeof item === 'object') : [];
  if (!playlist.length || !directMediaId(media, { allowSeasonZero: false })) return [];
  const globalTitles = [payload?.title, payload?.name, payload?.show_title]
    .filter((value) => typeof value === 'string' && value.trim());
  const globalTitleMatch = globalTitles.some((value) => mp4HydraTitleMatches(value, media));
  // An explicit but conflicting movie title is not rescued by a stale playlist
  // entry. If the response has no global title, item-level evidence may be used.
  if (media.type === 'movie' && globalTitles.length > 0 && !globalTitleMatch) return [];

  if (media.type === 'series') {
    const wanted = episodeCode(media);
    const item = playlist.find((entry) => String(entry?.title || '').trim().toUpperCase() === wanted);
    if (!item) return [];
    return (globalTitleMatch || mp4HydraTitleMatches(item.show_title || item.name, media)) ? [item] : [];
  }

  return playlist.filter((item) => mp4HydraTitleMatches(item.show_title || item.title || item.name, media));
}

export function parseMp4HydraPayload(payload, media, {
  baseUrl = DEFAULT_BASE,
  referer = `${DEFAULT_BASE}/`,
  allowUrl,
  allowSubtitleUrl = allowUrl,
} = {}) {
  const items = selectMp4HydraItems(payload, media).slice(0, 8);
  const servers = payload?.servers && typeof payload.servers === 'object' ? payload.servers : {};
  const streams = [];
  for (const serverName of SERVER_NAMES) {
    if (!Object.hasOwn(servers, serverName) || typeof servers[serverName] !== 'string') continue;
    const serverBase = resolveUrl(baseUrl, servers[serverName]);
    if (!serverBase) continue;
    for (const item of items) {
      if (typeof item.src !== 'string' || !item.src.trim()) continue;
      const subtitles = Array.isArray(item.subs) ? item.subs : [];
      const candidate = mediaCandidate(item.src, {
        baseUrl: serverBase,
        provider: 'MP4Hydra',
        referer,
        quality: item.quality || item.label,
        language: UNKNOWN_LANGUAGE,
        subtitles: subtitles.map((subtitle) => ({
          url: subtitle?.src || subtitle?.url || subtitle?.file,
          lang: subtitle?.label || subtitle?.lang || subtitle?.language,
        })),
        allowUrl,
        allowSubtitleUrl,
        unsignedCacheTtlMs: UNSIGNED_CACHE_TTL_MS,
      });
      if (candidate) streams.push(candidate);
    }
  }
  return dedupeMediaCandidates(streams);
}

export async function resolveMP4HydraStreams(media, config = {}, { observe } = {}) {
  const attempts = mp4HydraAttempts(media);
  if (!attempts.length) return [];
  const baseUrl = String(config.mp4hydraBaseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  let endpoint;
  try {
    endpoint = new URL(`${baseUrl}/info2`);
    endpoint.searchParams.set('v', '8');
  } catch {
    return [];
  }
  const timeoutMs = Math.min(config.providerTimeoutMs || 12_000, 7000);
  const fetchAllow = providerAllowUrl(config, baseUrl, ['api', 'catalog'], 'mp4hydra');
  const mediaAllow = providerAllowUrl(config, baseUrl, ['video'], 'mp4hydra');
  const subtitleAllow = providerAllowUrl(config, baseUrl, ['video', 'subtitle'], 'mp4hydra');
  if (!fetchAllow(endpoint.href)) return [];

  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index];
    const boundary = `----fanpelis-${randomUUID()}`;
    const type = media.type === 'series' ? 'tv' : 'movie';
    const referer = `${baseUrl}/${type}/${attempt.slug}`;
    const response = await fetchJson(endpoint.href, {
      method: 'POST',
      body: mp4HydraFormBody(media, attempt, boundary),
      headers: {
        ...buildApiHeaders({ Referer: referer, Origin: getOrigin(baseUrl) }),
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      timeoutMs,
      retries: 0,
      dedupe: false,
      acceptUrl: fetchAllow,
    });
    const streams = response.ok ? parseMp4HydraPayload(response.data, media, {
      baseUrl,
      referer: `${baseUrl}/`,
      allowUrl: mediaAllow,
      allowSubtitleUrl: subtitleAllow,
    }) : [];
    observe?.({ stage: 'api', matched: streams.length > 0, entries: streams.length, format: 'json', attempt: index + 1 });
    if (streams.length) return streams;
  }
  return [];
}
