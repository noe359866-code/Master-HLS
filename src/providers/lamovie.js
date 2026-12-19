import { remainingBudgetMs } from '../utils/context.js';
import { providerAllowUrl } from './media-candidate.js';
import { resolveWpApiStreams } from './cuevana3.js';
import { resolveLaMovieHtmlStreams } from './spanish-catalogs.js';

export async function resolveLaMovieStreams(media, config = {}, { observe } = {}) {
  const baseUrl = String(config.lamovieBaseUrl || 'https://lamovie.org').replace(/\/+$/, '');
  const apiUrl = String(config.lamovieApiUrl || `${baseUrl}/wp-api/v1`).replace(/\/+$/, '');
  const requestedInterval = Number(config.lamovieMinIntervalMs ?? 1000);
  const minRequestIntervalMs = Number.isFinite(requestedInterval)
    ? Math.max(1000, Math.min(5000, requestedInterval)) : 1000;
  const allowed = [baseUrl, apiUrl].map((base) => providerAllowUrl(config, base, ['catalog', 'player', 'api'], 'lamovie'));
  const acceptUrl = (url) => allowed.some((allow) => allow(url));
  let rateLimited = false;
  const streams = await resolveWpApiStreams(media, {
    baseUrl,
    apiUrl: config.lamovieApiUrl,
    provider: 'LaMovie',
    timeoutMs: config.providerTimeoutMs,
    observe: (entry) => {
      if ([401, 403, 429].includes(entry?.response?.status)) rateLimited = true;
      observe?.(entry);
    },
    acceptUrl,
    // Keep requests sequential and bounded. No retry or HTML fallback is
    // attempted after the API signals access denial or a rate limit.
    retries: 0,
    maxSearchQueries: 2,
    maxSearchPages: 1,
    maxEpisodePages: 2,
    searchPageSize: 24,
    episodePageSize: 80,
    minRequestIntervalMs,
    maxEmbeds: 3,
    embedConcurrency: 2,
  });
  if (streams.length || rateLimited || remainingBudgetMs() < 1500) return streams;
  return resolveLaMovieHtmlStreams(media, { ...config, lamovieMinIntervalMs: minRequestIntervalMs }, {
    observe,
    maxQueries: 2,
    searchPaths: ['/?s='],
    maxEmbeds: 3,
    minRequestIntervalMs,
  });
}
