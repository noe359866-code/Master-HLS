import * as cheerio from 'cheerio';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';

const BASE_URL = 'https://fanpelis.to';

/** Parse FanPelis search/catalog cards into { url, title, year, type }. */
export function parseFanPelisCards(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const results = [];
  const seen = new Set();

  $('a[href*="/peliculas/"], a[href*="/series/"], a[href*="/episodio/"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href || seen.has(href)) return;
    if (/\/genero\/|\/fecha-de-estreno\//i.test(href)) return;
    seen.add(href);

    const card = $(el).closest('article, .card, li, div');
    const title =
      $(el).find('h2, h3, h4, .title').first().text().trim() ||
      $(el).attr('title')?.trim() ||
      $(el).find('img').attr('alt')?.trim() ||
      $(el).text().trim();
    if (!title) return;

    const yearMatch = `${title} ${$(el).text()} ${card.text()} ${href}`.match(/\b(19\d{2}|20\d{2})\b/);
    const type = href.includes('/series/') || href.includes('/episodio/') ? 'series' : 'movie';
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
  const $ = cheerio.load(String(html || ''));
  const s = Number(season);
  const e = Number(episode);
  const links = [];
  $('a[href*="/episodio/"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (href) links.push({ href, text: $(el).text().trim() });
  });

  // Slug pattern: ...-temporada-{s}-episodio-{e}
  const slugRe = new RegExp(`-temporada-${s}-episodio-${e}(?:[/?#]|$)`, 'i');
  for (const l of links) if (slugRe.test(l.href)) return l.href;

  // Label pattern: "EP | 3", "episodio 3", "3x05", "T1 E3"
  const labelRe = new RegExp(`(?:\\b${s}\\s*[xX]\\s*0?${e}\\b)|(?:episodio\\s*0?${e}\\b)|(?:\\bEP\\s*\\|?\\s*0?${e}\\b)`, 'i');
  const sameSeason = links.filter((l) => new RegExp(`temporada-${s}(?:[/?#-]|$)`, 'i').test(l.href));
  const pool = sameSeason.length > 0 ? sameSeason : links;
  for (const l of pool) if (labelRe.test(l.text)) return l.href;

  return null;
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
    for (const card of parseFanPelisCards(res.text, baseUrl)) {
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
    const epUrl = findFanPelisEpisode(seriesRes.text, baseUrl, meta.season, meta.episode);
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
    referer: targetUrl,
    timeoutMs: Math.min(timeoutMs, 8000),
    maxEmbeds: 6,
  });
}
