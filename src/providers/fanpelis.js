import * as cheerio from 'cheerio';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';

const BASE_URL = 'https://fanpelis.to';

/** Parse FanPelis search/catalog cards into { url, title, year, type }. */
export function parseFanPelisCards(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const results = [];
  const seen = new Set();

  $('a[href*="peliculas/"], a[href*="series/"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href || seen.has(href)) return;
    const path = new URL(href).pathname;
    const kind = path.match(/^\/(peliculas|series)\/[^/]+\/?$/i)?.[1];
    if (!kind) return;

    const card = $(el).closest('article, .card, li, div');
    const title =
      $(el).find('h2, h3, h4, .title').first().text().trim() ||
      $(el).attr('title')?.trim() ||
      $(el).find('img').attr('alt')?.trim() ||
      $(el).text().trim();
    if (!title) return;
    seen.add(href);

    const yearMatch = `${title} ${$(el).text()} ${card.text()} ${href}`.match(/\b(19\d{2}|20\d{2})\b/);
    const type = kind.toLowerCase() === 'series' ? 'series' : 'movie';
    results.push({
      url: href,
      title: title.replace(/\s*\(\d{4}\)\s*$/, '').trim(),
      year: yearMatch ? Number(yearMatch[1]) : null,
      type,
    });
  });

  return results;
}

function scoreCard(card, meta) {
  if (card.type !== meta.type) return -1;
  let score = scoreTitle(card.title, meta);
  if (score < 40) return score;
  if (meta.year && card.year) {
    const diff = Math.abs(Number(meta.year) - card.year);
    if (diff === 0) score += 25;
    else if (diff >= 3) score -= 30;
  }
  return score;
}

/** Find the matching episode link on a series page for season/episode. */
export function findFanPelisEpisode(html, baseUrl, season, episode) {
  const s = Number(season);
  const e = Number(episode);
  if (season == null || !Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < 1) return null;

  const $ = cheerio.load(String(html || ''));
  let best = null;
  let bestScore = 0;
  $('a[href*="episodio/"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href'));
    if (!href) return;
    const path = new URL(href).pathname;
    if (!/^\/episodio\//i.test(path)) return;
    const slugSeason = path.match(/(?:^|[/-])temporada-(\d+)(?=[/-]|$)/i)?.[1];
    const slugEpisode = path.match(/-episodio-(\d+)(?=[/-]|$)/i)?.[1];
    if (slugSeason != null && Number(slugSeason) !== s) return;
    if (slugEpisode != null && Number(slugEpisode) !== e) return;

    const text = $(el).text().trim();
    const fullLabel = text.match(/\b(\d+)\s*x\s*(\d+)\b/i) || text.match(/\bT\s*(\d+)\s*E\s*(\d+)\b/i);
    const shortLabel = text.match(/\b(?:episodio|EP)\s*\|?\s*(\d+)\b/i);
    let score = 0;
    if (slugSeason != null && slugEpisode != null) score = 3;
    else if (fullLabel && Number(fullLabel[1]) === s && Number(fullLabel[2]) === e) score = 2;
    else if (!fullLabel && slugSeason != null && Number(shortLabel?.[1]) === e) score = 1;
    if (score > bestScore) {
      best = href;
      bestScore = score;
    }
  });
  return best;
}

export async function resolveFanPelisStreams(meta, config = {}) {
  const baseUrl = String(config.fanpelisBaseUrl || BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  const queries = buildTitleQueries(meta, 2);
  if (!queries.length) return [];

  // 1. Search and pick the best matching movie/series page.
  let best = null;
  let bestScore = 0;
  for (const q of queries) {
    const res = await fetchText(`${baseUrl}/?s=${encodeURIComponent(q)}`, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7500),
      retries: 1,
    });
    if (!res.ok || !res.text) continue;
    for (const card of parseFanPelisCards(res.text, res.url || baseUrl)) {
      const score = scoreCard(card, meta);
      if (score > bestScore) {
        bestScore = score;
        best = card;
      }
    }
    if (bestScore >= 120) break;
  }
  if (!best || bestScore < 60) return [];

  // 2. For series, navigate to the requested episode page.
  let targetUrl = best.url;
  if (meta.type === 'series') {
    if (!(Number.isInteger(meta.season) && Number.isInteger(meta.episode))) return [];
    const seriesRes = await fetchText(best.url, { headers, timeoutMs: Math.min(timeoutMs, 8000) });
    if (!seriesRes.ok || !seriesRes.text) return [];
    const epUrl = findFanPelisEpisode(seriesRes.text, seriesRes.url || best.url, meta.season, meta.episode);
    if (!epUrl) return [];
    targetUrl = epUrl;
  }

  // 3. Open the watch page and resolve every embedded player.
  const pageRes = await fetchText(targetUrl, {
    headers: buildBrowserHeaders({ Referer: best.url }),
    timeoutMs: Math.min(timeoutMs, 8500),
  });
  if (!pageRes.ok || !pageRes.text) return [];

  return resolvePageStreams(pageRes.text, pageRes.url || targetUrl, {
    provider: 'FanPelis',
    language: 'LAT',
    referer: pageRes.url || targetUrl,
    timeoutMs: Math.min(timeoutMs, 8000),
    maxEmbeds: 6,
  });
}
