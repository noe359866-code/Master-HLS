import * as cheerio from 'cheerio';
import { buildApiHeaders, buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';

const BASE_URL = 'https://www.documaniatv.com';

/** Extract the internal video id from a `-video_{id}.html` permalink. */
export function documaniaVideoId(url) {
  const m = String(url || '').match(/video_([a-z0-9]+)\.html/i);
  return m ? m[1] : null;
}

/** Parse DocumaniaTV search/listing cards into { url, title, videoId }. */
export function parseDocumaniaResults(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const results = [];
  const seen = new Set();

  $('a[href*="-video_"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href) return;
    const videoId = documaniaVideoId(href);
    if (!videoId || seen.has(videoId)) return;

    const title =
      $(el).attr('title')?.trim() ||
      $(el).find('h2, h3, h4, .title').first().text().trim() ||
      $(el).find('img').attr('alt')?.trim() ||
      $(el).text().trim();
    if (!title) return;
    seen.add(videoId);
    results.push({ url: href, title: title.trim(), videoId });
  });

  return results;
}

export async function resolveDocumaniaTVStreams(meta, config = {}) {
  // DocumaniaTV indexes standalone documentaries (movie type).
  if (meta.type !== 'movie') return [];

  const baseUrl = String(config.documaniatvBaseUrl || BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  const queries = buildTitleQueries(meta, 3);
  if (!queries.length) return [];

  // 1. Search and rank matching documentaries.
  const candidates = [];
  const seenIds = new Set();
  for (const q of queries) {
    const res = await fetchText(`${baseUrl}/search.php?keywords=${encodeURIComponent(q)}`, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7500),
      retries: 1,
    });
    if (!res.ok || !res.text) continue;
    for (const item of parseDocumaniaResults(res.text, baseUrl)) {
      if (seenIds.has(item.videoId)) continue;
      seenIds.add(item.videoId);
      const score = scoreTitle(item.title, meta);
      if (score >= 55) candidates.push({ ...item, score });
    }
    if (candidates.some((c) => c.score >= 95)) break;
  }
  candidates.sort((a, b) => b.score - a.score);
  if (!candidates.length) return [];

  // 2. Resolve the player for the best matches. The site loads its player
  //    via ajax.php?p=video&do=getplayer&vid={id}; fall back to the page.
  for (const cand of candidates.slice(0, 3)) {
    const ajaxUrl = `${baseUrl}/ajax.php?p=video&do=getplayer&vid=${encodeURIComponent(cand.videoId)}&aid=3&player=detail`;
    const sources = [
      { url: ajaxUrl, headers: buildApiHeaders({ Referer: cand.url, 'X-Requested-With': 'XMLHttpRequest' }) },
      { url: cand.url, headers },
    ];

    for (const src of sources) {
      const res = await fetchText(src.url, { headers: src.headers, timeoutMs: Math.min(timeoutMs, 8000) });
      if (!res.ok || !res.text) continue;
      const streams = await resolvePageStreams(res.text, res.url || cand.url, {
        provider: 'DocumaniaTV',
        language: 'CAST',
        referer: cand.url,
        timeoutMs: Math.min(timeoutMs, 8000),
        maxEmbeds: 3,
      });
      if (streams.length > 0) return streams;
    }
  }

  return [];
}
