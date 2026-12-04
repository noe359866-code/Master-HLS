import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';
import { buildMediaHostRules, isAllowlistedHost } from '../utils/allowlist.js';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';

/**
 * GanoVideo (ganovideo.com) — Spanish WordPress catalog (movies + series).
 *
 * Detail pages live at `/peliculas/<slug>-<year>/` and `/series/<slug>/`; the
 * movie page publishes its sources as a "Fuentes de vídeo" list whose entries
 * hop to `/play/...`, so the adapter follows those links and hands the player
 * page to the shared embed resolver. Search is the WordPress `?s=` route, used
 * only to locate the player for a title TMDB already identified — the addon
 * never publishes this site's catalog.
 *
 * The layout is a moving target (and Cloudflare fronts the site), so the
 * adapter ships disabled by default; enable it with ENABLE_GANOVIDEO=1 or set
 * GANOVIDEO_BASE_URL to a working mirror.
 */

const PROVIDER = 'GanoVideo';
const DEFAULT_BASE = 'https://ganovideo.com';
const LANGUAGE = 'LAT';

/**
 * Parse catalog/search cards into `{ url, title, year, type }`.
 * `hostRules` is the allowlist to enforce (defaults to the shared one).
 */
export function parseGanoVideoCards(html, baseUrl = DEFAULT_BASE, { hostRules } = {}) {
  const source = String(html || '');
  const cards = [];
  const seen = new Set();
  const linkRe = /href="([^"]*\/(peliculas?|series?)\/[a-z0-9][a-z0-9-]*\/?)"[^>]*>([\s\S]{0,400}?)<\/a>/gi;

  let match;
  while ((match = linkRe.exec(source)) !== null) {
    const [, href, section, inner] = match;
    const url = resolveUrl(baseUrl, href);
    // The catalog is the only origin we scrape: mirrors must be allowlisted.
    if (!url || seen.has(url) || !isAllowlistedHost(url, ['catalog'], hostRules ? { rules: hostRules } : {})) continue;

    const label = inner
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    const slug = href.replace(/\/+$/, '').split('/').pop();
    // Cards render as "Title 2026 Película" (or just the poster alt text).
    const title = label.replace(/\s*\b(19\d{2}|20\d{2})\b.*$/, '').replace(/\s*(?:Película|SERIE)\s*$/i, '').trim()
      || slug.replace(/-/g, ' ');
    if (title.length < 2) continue;

    seen.add(url);
    const yearMatch = `${label} ${slug}`.match(/\b(19\d{2}|20\d{2})\b/);
    cards.push({
      url,
      title,
      year: yearMatch ? Number(yearMatch[1]) : null,
      type: /^series?$/i.test(section) ? 'series' : 'movie',
    });
  }
  return cards;
}

/** Collect the `/play/...` source links a detail page publishes. */
export function parseGanoVideoSources(html, baseUrl = DEFAULT_BASE, { hostRules } = {}) {
  const urls = [];
  const seen = new Set();
  const source = String(html || '');
  const re = /href="([^"]*\/play\/[^"]+)"/gi;

  let match;
  while ((match = re.exec(source)) !== null) {
    const url = resolveUrl(baseUrl, match[1].replace(/&amp;/g, '&'));
    // Source hops must stay on the player allowlist (/play is the site's own).
    if (!url || seen.has(url) || !isAllowlistedHost(url, ['player', 'catalog'], hostRules ? { rules: hostRules } : {})) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

function scoreCard(card, media) {
  if (card.type !== media.type) return 0;
  let score = scoreTitle(card.title, media);
  if (score < 40) return score;
  if (media.year && card.year) {
    const diff = Math.abs(Number(media.year) - card.year);
    if (diff === 0) score += 25;
    else if (diff >= 3) score -= 30;
  }
  return score;
}

/** Series pages list every episode; match on the "temporada N capitulo M" text. */
export function pickGanoVideoEpisode(html, media, baseUrl = DEFAULT_BASE) {
  const source = String(html || '');
  const season = Number(media.season);
  const episode = Number(media.episode);
  const blockRe = /href="([^"]+)"[^>]*>([\s\S]{0,300}?)<\/a>/gi;

  let match;
  while ((match = blockRe.exec(source)) !== null) {
    const [, href, inner] = match;
    const text = `${inner} ${href}`.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    const seasonMatch = text.match(/temporada\s*(\d+)|\/temporada[-/](\d+)/i);
    const episodeMatch = text.match(/cap[ií]tulo\s*(\d+)|\/capitulo[-/](\d+)|episodio\s*(\d+)/i);
    const foundSeason = Number(seasonMatch?.[1] || seasonMatch?.[2] || season);
    const foundEpisode = Number(episodeMatch?.[1] || episodeMatch?.[2] || episodeMatch?.[3] || 0);
    if (foundSeason !== season || foundEpisode !== episode) continue;
    const url = resolveUrl(baseUrl, href);
    if (url) return url;
  }
  return '';
}

export async function resolveGanoVideoStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (media.type === 'series' && (!Number.isInteger(media.season) || !Number.isInteger(media.episode))) return [];

  const baseUrl = String(config.ganovideoBaseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 10_000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  const hostRules = buildMediaHostRules(config);
  const queries = buildTitleQueries(media, 2);
  if (!queries.length) return [];

  let best = null;
  let bestScore = 0;

  for (const query of queries) {
    const search = await fetchText(`${baseUrl}/?s=${encodeURIComponent(query)}`, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7000),
      retries: 0,
    });
    observe?.({ stage: 'search', requestedUrl: search.url, response: search });
    if (!search.ok || !search.text) continue;
    for (const card of parseGanoVideoCards(search.text, baseUrl, { hostRules })) {
      const score = scoreCard(card, media);
      if (score > bestScore) {
        bestScore = score;
        best = card;
      }
    }
    if (bestScore >= 120) break;
  }
  if (!best || bestScore < 60) return [];

  let pageUrl = best.url;
  const detail = await fetchText(pageUrl, { headers, timeoutMs, retries: 0 });
  observe?.({ stage: 'detail', requestedUrl: pageUrl, response: detail });
  if (!detail.ok || !detail.text) return [];

  if (media.type === 'series') {
    const episodeUrl = pickGanoVideoEpisode(detail.text, media, pageUrl);
    if (!episodeUrl) return [];
    pageUrl = episodeUrl;
  }

  // 1. The player/source links the page publishes.
  const out = [];
  const seen = new Set();
  for (const source of parseGanoVideoSources(detail.text, pageUrl, { hostRules }).slice(0, 4)) {
    const player = await fetchText(source, {
      headers: buildBrowserHeaders({ Referer: pageUrl }),
      timeoutMs: Math.min(timeoutMs, 7000),
      retries: 0,
    });
    observe?.({ stage: 'player', requestedUrl: source, response: player });
    if (!player.ok || !player.text) continue;
    const streams = await resolvePageStreams(player.text, player.url || source, {
      provider: PROVIDER,
      language: LANGUAGE,
      referer: source,
      timeoutMs: Math.min(timeoutMs, 7000),
      maxEmbeds: 5,
    });
    for (const stream of streams) {
      if (seen.has(stream.url)) continue;
      seen.add(stream.url);
      out.push(stream);
    }
  }
  if (out.length) return out;

  // 2. The detail page itself may already carry the player.
  if (pageUrl !== best.url) {
    const episodePage = await fetchText(pageUrl, { headers: buildBrowserHeaders({ Referer: best.url }), timeoutMs, retries: 0 });
    observe?.({ stage: 'episode', requestedUrl: pageUrl, response: episodePage });
    if (episodePage.ok && episodePage.text) {
      return resolvePageStreams(episodePage.text, episodePage.url || pageUrl, {
        provider: PROVIDER,
        language: LANGUAGE,
        referer: pageUrl,
        timeoutMs: Math.min(timeoutMs, 8000),
        maxEmbeds: 5,
      });
    }
    return [];
  }

  return resolvePageStreams(detail.text, detail.url || pageUrl, {
    provider: PROVIDER,
    language: LANGUAGE,
    referer: pageUrl,
    timeoutMs: Math.min(timeoutMs, 8000),
    maxEmbeds: 5,
  });
}
