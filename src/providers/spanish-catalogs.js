import * as cheerio from 'cheerio';
import { getRequestContext, remainingBudgetMs } from '../utils/context.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';
import { providerAllowUrl } from './media-candidate.js';
import { resolveWpApiStreams } from './cuevana3.js';

// These adapters use public, server-rendered catalog and player pages. No
// private API endpoints or provider-specific player protocols are assumed.
const DETAIL_PATH = /^\/(peliculas?|movies?|series?|tvshows?|tv)\/([^/]+)\/?$/i;
const EPISODE_PATH = /\/(?:episodios?|capitulos?|episodes?)\/|\/(?:episodio|capitulo|episode)-/i;

function catalogLink(page, raw) {
  const href = resolveUrl(page.href, raw);
  if (!href) return null;
  const url = new URL(href);
  if (url.origin !== page.origin || url.username || url.password) return null;
  url.hash = '';
  return url;
}

function pickDetail(html, pageUrl, media, { detailPath, matchSlug }) {
  const page = new URL(pageUrl);
  const $ = cheerio.load(html);
  let best = null;
  $('a[href]').each((_, el) => {
    const anchor = $(el);
    const url = catalogLink(page, anchor.attr('href'));
    const path = url?.pathname.match(detailPath);
    if (!path) return;
    const type = /^(?:ver-)?(?:pelicula|movie)/i.test(path[1]) ? 'movie' : 'series';
    if (type !== media.type) return;

    const card = anchor.closest('article, .item, .result-item, .search-result, li');
    const firstBlock = anchor.children('div, span, p').first().text().trim();
    const rawTitle = anchor.find('h1, h2, h3, h4, h5, h6, .title, .entry-title').first().text().trim()
      || anchor.attr('title')?.trim()
      || anchor.find('img[alt]').first().attr('alt')?.trim()
      || (firstBlock && firstBlock.length <= 120 ? firstBlock : '')
      || anchor.text().trim();
    const title = rawTitle
      .replace(/^ver\s+/i, '').replace(/\s+online$/i, '').replace(/\s+\(?(?:19|20)\d{2}\)?$/i, '').trim();
    // Some catalog links wrap the entire card, including the synopsis, so
    // their anchor text is not a usable title. Restrict the slug fallback to
    // providers with observed title-only permalinks.
    const slugTitle = matchSlug ? path[2].replace(/-(?:19|20)\d{2}$/, '').replace(/-/g, ' ') : '';
    const similarity = Math.max(scoreTitle(title, media), scoreTitle(slugTitle, media));
    if (similarity < 66) return;
    const year = (rawTitle.match(/\s+\(?((?:19|20)\d{2})\)?(?:\s+online)?$/i)
      || card.find('[itemprop="datePublished"], time, .year, .release').first().text().match(/\b((?:19|20)\d{2})\b/)
      || path[2].match(/-((?:19|20)\d{2})$/))?.[1];
    const difference = media.year && year ? Math.abs(Number(year) - Number(media.year)) : null;
    if (difference !== null && difference > 1) return;
    const score = similarity + (difference === 0 ? 20 : difference === 1 ? -5 : 0);
    if (!best || score > best.score) best = { url: url.href, referer: page.href, score };
  });
  return best;
}

function episodeNumbers(path) {
  const match = path.match(/(?:[/-])(?:temporada|season)[/-](\d+)[/-](?:episodio|capitulo|episode)[/-](\d+)(?=[/-]|$)/i)
    || path.match(/(?:[/-])s(\d+)e(\d+)(?=[/-]|$)/i)
    || path.match(/(?:[/-])(\d+)x(\d+)(?=[/-]|$)/i);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function pickEpisode(html, pageUrl, { season, episode }) {
  const page = new URL(pageUrl);
  const $ = cheerio.load(html);
  let best = null;
  $('a[href]').each((_, el) => {
    const anchor = $(el);
    const url = catalogLink(page, anchor.attr('href'));
    if (!url || !EPISODE_PATH.test(url.pathname)) return;
    const fromPath = episodeNumbers(url.pathname);
    const numbers = anchor.closest('li').find('.numerando').first().text().trim();
    const fromLabel = numbers.match(/^(\d+)\s*[-x]\s*(\d+)$/i);
    if (fromPath && (fromPath[0] !== season || fromPath[1] !== episode)) return;
    if (fromLabel && (Number(fromLabel[1]) !== season || Number(fromLabel[2]) !== episode)) return;
    const score = fromPath ? 2 : fromLabel ? 1 : 0;
    if (score && (!best || score > best.score)) best = { url: url.href, score };
  });
  return best?.url || null;
}

function catalogResolver(provider, baseKey, defaultBase, {
  detailPath = DETAIL_PATH, matchSlug = false,
  maxQueries = 2, searchPaths = ['/?s=', '/buscar?q='], maxEmbeds = 5,
  minRequestIntervalMs = 0,
} = {}) {
  return async (media, config = {}, { observe } = {}) => {
    if (!media || !['movie', 'series'].includes(media.type)) return [];
    if (media.type === 'series' && (!Number.isSafeInteger(media.season) || media.season < 0 ||
      !Number.isSafeInteger(media.episode) || media.episode < 1)) return [];
    const queries = buildTitleQueries(media, 2).filter((q) => !/^(?:tt\d+|tmdb\s*\d+)$/i.test(q));
    if (!queries.length) return [];

    const base = String(config[baseKey] || defaultBase).replace(/\/+$/, '');
    const budget = config.providerTimeoutMs || 15_000;
    const configuredInterval = Number(config.lamovieMinIntervalMs ?? minRequestIntervalMs);
    const interval = Number.isFinite(configuredInterval) ? Math.max(0, Math.min(5000, configuredInterval)) : 0;
    const acceptUrl = providerAllowUrl(config, base, ['catalog', 'player', 'api'], provider.toLowerCase());
    const load = async (url, referer, maximum) => {
      await upstreamRequestGate(new URL(url).origin, interval, { signal: getRequestContext()?.signal });
      return fetchText(url, {
        headers: buildBrowserHeaders({ Referer: referer }), timeoutMs: Math.min(budget, maximum), retries: 0,
        maxBytes: 2_000_000, acceptUrl,
      });
    };

    let best = null;
    let upstreamBlocked = false;
    // Keep HTML fallback to the observed same-origin search routes and an
    // explicit query cap; a 401/403/429 is a stop signal, never a reason to fan out.
    for (const path of searchPaths) {
      for (const query of queries.slice(0, Math.max(1, Math.min(4, maxQueries)))) {
        const url = `${base}${path}${encodeURIComponent(query)}`;
        const result = await load(url, `${base}/`, 3500);
        const detail = result.ok && result.text ? pickDetail(result.text, result.url || url, media, { detailPath, matchSlug }) : null;
        observe?.({ stage: 'search', requestedUrl: url, response: result, matched: Boolean(detail) });
        if ([401, 403, 429].includes(result.status)) upstreamBlocked = true;
        if (detail && (!best || detail.score > best.score)) best = detail;
        if (upstreamBlocked || best?.score >= (media.year ? 120 : 100)) break;
      }
      if (upstreamBlocked || best) break;
    }
    if (upstreamBlocked) return [];
    if (!best) return [];

    let watch = await load(best.url, best.referer, 5000);
    observe?.({ stage: 'detail', requestedUrl: best.url, response: watch });
    if (!watch.ok || !watch.text) return [];
    let watchUrl = watch.url || best.url;
    if (media.type === 'series') {
      const episodeUrl = pickEpisode(watch.text, watchUrl, media);
      if (!episodeUrl) {
        observe?.({ stage: 'episode-missing' });
        return [];
      }
      watch = await load(episodeUrl, watchUrl, 5000);
      observe?.({ stage: 'episode', requestedUrl: episodeUrl, response: watch });
      if (!watch.ok || !watch.text) return [];
      watchUrl = watch.url || episodeUrl;
      const finalPath = new URL(watchUrl).pathname;
      const finalEpisode = episodeNumbers(finalPath);
      if (!EPISODE_PATH.test(finalPath) || (finalEpisode && (finalEpisode[0] !== media.season || finalEpisode[1] !== media.episode))) {
        observe?.({ stage: 'episode-mismatch' });
        return [];
      }
    }
    return resolvePageStreams(watch.text, watchUrl, {
      provider, referer: watchUrl, language: 'No identificado',
      timeoutMs: Math.min(budget, 6000), maxEmbeds: Math.max(1, Math.min(8, maxEmbeds)), scanSameOrigin: false,
    });
  };
}

export const resolveCineCalidadHtmlStreams = catalogResolver('CineCalidad', 'cinecalidadBaseUrl', 'https://www.cinecalidad.am', {
  detailPath: /^\/(ver-pelicula|ver-serie|peliculas?|movies?|series?)\/([^/]+)\/?$/i,
  matchSlug: true,
});

export async function resolveCineCalidadStreams(media, config = {}, { observe } = {}) {
  const configuredBase = String(config.cinecalidadBaseUrl || 'https://www.cinecalidad.am').replace(/\/+$/, '');
  const isOfficialCineCalidadHost = /^https?:\/\/(?:www\.)?cinecalidad\.(?:am|org|gg|lat|so|ms)$/i.test(configuredBase);
  const apiUrl = String(config.cinecalidadApiUrl || '').trim();

  if (apiUrl || isOfficialCineCalidadHost) {
    const wpBase = /^https?:\/\/(?:www\.)?cinecalidad\.org$/i.test(configuredBase)
      ? configuredBase
      : 'https://cinecalidad.org';
    const hasHtmlFallback = !/^https?:\/\/(?:www\.)?cinecalidad\.org$/i.test(configuredBase);
    const streams = await resolveWpApiStreams(media, {
      baseUrl: wpBase,
      apiUrl: apiUrl || `${wpBase}/wp-api/v1`,
      provider: 'CineCalidad',
      timeoutMs: hasHtmlFallback ? Math.min(config.providerTimeoutMs || 15_000, 7500) : config.providerTimeoutMs,
      observe,
    });
    if (streams.length || remainingBudgetMs() < 1500) return streams;
    if (!hasHtmlFallback) return [];
  }

  return resolveCineCalidadHtmlStreams(media, config, { observe });
}

export const resolveLaMovieHtmlStreams = catalogResolver('LaMovie', 'lamovieBaseUrl', 'https://lamovie.org', {
  maxQueries: 2,
  searchPaths: ['/?s='],
  maxEmbeds: 3,
});
