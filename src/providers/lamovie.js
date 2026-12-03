import { remainingBudgetMs } from '../utils/context.js';
import { resolveWpApiStreams } from './cuevana3.js';
import { resolveLaMovieHtmlStreams } from './spanish-catalogs.js';

export async function resolveLaMovieStreams(media, config = {}, { observe } = {}) {
  const baseUrl = String(config.lamovieBaseUrl || 'https://lamovie.org').replace(/\/+$/, '');
  const streams = await resolveWpApiStreams(media, {
    baseUrl,
    apiUrl: config.lamovieApiUrl,
    provider: 'LaMovie',
    timeoutMs: config.providerTimeoutMs,
    observe,
  });
  if (streams.length || remainingBudgetMs() < 1500) return streams;
  return resolveLaMovieHtmlStreams(media, config, { observe });
}
