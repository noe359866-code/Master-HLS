import * as cheerio from 'cheerio';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';

const BASE_URL = 'https://www2.pelisforte.se';

/** Parse PelisForte movie cards ("Ver pelicula") into { url, title, year }. */
export function parsePelisForteCards(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const results = [];
  const seen = new Set();

  $('a[href*="/pelicula/"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href || seen.has(href)) return;
    seen.add(href);

    const card = $(el).closest('article, .card, li, .movie');
    const title =
      $(el).find('h2, h3, h4, .title').first().text().trim() ||
      $(el).attr('title')?.trim() ||
      $(el).find('img').attr('alt')?.trim() ||
      $(el).text().trim();
    if (!title) return;

    const yearSource = `${title} ${href} ${$(el).text()} ${card.text()}`;
    const yearMatch =
      yearSource.match(/\b(19\d{2}|20\d{2})\b/) ||
      yearSource.match(/(?:^|\D)(19\d{2}|20[0-3]\d)(?=\D|$)/);
    results.push({
      url: href,
      title: title
        .replace(/^Image\s+/i, '')
        .replace(/\s*[-–|]\s*PelisForte.*$/i, '')
        .replace(/\s*\(\d{4}\)\s*$/, '')
        .replace(/\s*Ver pelicula\s*$/i, '')
        .trim(),
      year: yearMatch ? Number(yearMatch[1]) : null,
    });
  });

  return results;
}

function scoreCard(card, meta) {
  let score = scoreTitle(card.title, meta);
  if (score < 40) return score;
  if (meta.year && card.year) {
    const diff = Math.abs(Number(meta.year) - card.year);
    if (diff === 0) score += 25;
    else if (diff >= 3) score -= 30;
  }
  return score;
}

export async function resolvePelisForteStreams(meta, config = {}) {
  // PelisForte is a movies-only catalog.
  if (!meta || meta.type !== 'movie') return [];

  const baseUrl = String(config.pelisforteBaseUrl || BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  const queries = buildTitleQueries(meta, 2);
  if (!queries.length) return [];

  let best = null;
  let bestScore = 0;
  for (const q of queries) {
    const res = await fetchText(`${baseUrl}/?s=${encodeURIComponent(q)}`, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7500),
      retries: 1,
    });
    if (!res.ok || !res.text) continue;
    for (const card of parsePelisForteCards(res.text, baseUrl)) {
      const score = scoreCard(card, meta);
      if (score > bestScore) {
        bestScore = score;
        best = card;
      }
    }
    if (bestScore >= 120) break;
  }
  if (!best || bestScore < 60) return [];

  const pageRes = await fetchText(best.url, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs: Math.min(timeoutMs, 8500),
  });
  if (!pageRes.ok || !pageRes.text) return [];

  // resolvePageStreams filters out 1fichier/Pixeldrain/Uptobox download links.
  return resolvePageStreams(pageRes.text, pageRes.url || best.url, {
    provider: 'PelisForte',
    language: 'No identificado',
    referer: best.url,
    timeoutMs: Math.min(timeoutMs, 8000),
    maxEmbeds: 6,
  });
}
