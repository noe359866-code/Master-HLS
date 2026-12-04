import * as cheerio from 'cheerio';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { buildTitleQueries, normalizeTitle, resolvePageStreams, scoreTitle } from '../utils/embeds.js';

const BASE_URL = 'https://www.area-documental.com';

/**
 * Parse Area-Documental results: every documentary links to
 * `player.php?titulo={Title}`. The title comes from the link text or the
 * `titulo` query parameter.
 */
export function parseAreaDocumentalResults(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const results = [];
  const seen = new Set();

  $('a[href*="player.php"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href) return;
    let titulo = '';
    try {
      titulo = new URL(href).searchParams.get('titulo') || '';
    } catch {
      return;
    }
    const linkText = $(el).text().trim() || $(el).find('img').attr('alt')?.trim() || '';
    const title = (linkText || titulo).trim();
    if (!title) return;
    const key = normalizeTitle(titulo || title);
    if (!key || seen.has(key)) return;
    seen.add(key);
    results.push({ url: href, title, titulo: titulo || title });
  });

  return results;
}

export async function resolveAreaDocumentalStreams(meta, config = {}) {
  // Area-Documental indexes standalone documentaries (movie type).
  if (meta.type !== 'movie') return [];

  const baseUrl = String(config.areadocumentalBaseUrl || BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  const queries = buildTitleQueries(meta, 3);
  if (!queries.length) return [];

  // 1. Search and pick the best matching documentary.
  let best = null;
  let bestScore = 0;
  for (const q of queries) {
    const res = await fetchText(`${baseUrl}/resultados.php?buscar=${encodeURIComponent(q)}`, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7500),
      retries: 0,
    });
    // If the search endpoint is down, every query fails the same way; the
    // exact-title player.php fallback below still runs, so fail fast here.
    if (!res.ok || !res.text) break;
    for (const item of parseAreaDocumentalResults(res.text, baseUrl)) {
      const score = scoreTitle(item.title, meta);
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    if (bestScore >= 95) break;
  }

  // 2. Fallback: the player accepts an exact title lookup directly.
  const playerUrls = [];
  if (best && bestScore >= 60) playerUrls.push(best.url);
  for (const t of queries.slice(0, 2)) {
    playerUrls.push(`${baseUrl}/player.php?titulo=${encodeURIComponent(t)}`);
  }

  // 3. Open the player page(s) and resolve the inline JWPlayer media.
  for (const playerUrl of [...new Set(playerUrls)].slice(0, 3)) {
    const pageRes = await fetchText(playerUrl, { headers, timeoutMs: Math.min(timeoutMs, 8500), retries: 0 });
    if (!pageRes.ok || !pageRes.text) continue;
    const streams = await resolvePageStreams(pageRes.text, pageRes.url || playerUrl, {
      provider: 'AreaDocumental',
      language: 'CAST',
      referer: `${baseUrl}/`,
      timeoutMs: Math.min(timeoutMs, 8000),
      maxEmbeds: 3,
    });
    if (streams.length > 0) return streams;
  }

  return [];
}
