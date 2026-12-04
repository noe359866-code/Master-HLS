import * as cheerio from 'cheerio';
import { buildApiHeaders, buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';

const BASE_URL = 'https://www.documaniatv.com';
const SITEMAP_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const sitemapCache = new Map();

export function clearDocumaniaCache() {
  sitemapCache.clear();
}

/** Extract the internal video id from a `-video_{id}.html` permalink. */
export function documaniaVideoId(url) {
  const m = String(url || '').match(/video_([a-z0-9]+)\.html/i);
  return m ? m[1] : null;
}

/** Parse DocumaniaTV sitemap XML entries into { url, title, videoId }. */
export function parseDocumaniaSitemap(xmlText, baseUrl = BASE_URL) {
  const results = [];
  const seen = new Set();
  for (const m of String(xmlText || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const href = resolveUrl(baseUrl, m[1]);
    if (!href) continue;
    const videoId = documaniaVideoId(href);
    if (!videoId || seen.has(videoId)) continue;
    const slugMatch = href.match(/\/([^/]+)-video_[a-z0-9]+\.html/i);
    const title = slugMatch ? slugMatch[1].replace(/-/g, ' ').trim() : '';
    if (!title) continue;
    seen.add(videoId);
    results.push({ url: href, title, videoId });
  }
  return results;
}

async function getDocumaniaSitemapIndex(baseUrl, headers, timeoutMs) {
  const cached = sitemapCache.get(baseUrl);
  if (cached && Date.now() < cached.expiresAt) return cached.items;

  let sitemapUrls = [`${baseUrl}/uploads/sitemap-1.xml`];
  const idxRes = await fetchText(`${baseUrl}/sitemap-index.xml`, {
    headers,
    timeoutMs: Math.min(timeoutMs, 6000),
    retries: 0,
  });
  if (idxRes.ok && idxRes.text) {
    const extracted = [...idxRes.text.matchAll(/<loc>\s*([^<\s]+sitemap-\d+\.xml)\s*<\/loc>/gi)]
      .map((m) => resolveUrl(baseUrl, m[1]))
      .filter(Boolean);
    if (extracted.length > 0) sitemapUrls = extracted.slice(0, 2);
  }

  const allItems = [];
  const seen = new Set();
  for (const smUrl of sitemapUrls) {
    const smRes = await fetchText(smUrl, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7500),
      retries: 0,
    });
    if (!smRes.ok || !smRes.text) continue;
    for (const item of parseDocumaniaSitemap(smRes.text, baseUrl)) {
      if (seen.has(item.videoId)) continue;
      seen.add(item.videoId);
      allItems.push(item);
    }
  }

  if (allItems.length > 0) {
    sitemapCache.set(baseUrl, { items: allItems, expiresAt: Date.now() + SITEMAP_CACHE_TTL_MS });
  }
  return allItems;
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
      retries: 0,
    });
    // A down/hanging search endpoint fails the same way for every query:
    // bail out on the first failure so the sitemap fallback below still has
    // request budget left, instead of burning it on retries and more queries.
    if (!res.ok || !res.text) break;
    for (const item of parseDocumaniaResults(res.text, baseUrl)) {
      if (seenIds.has(item.videoId)) continue;
      seenIds.add(item.videoId);
      const score = scoreTitle(item.title, meta);
      if (score >= 55) candidates.push({ ...item, score });
    }
    if (candidates.some((c) => c.score >= 95)) break;
  }

  // Fallback to DocumaniaTV's XML sitemap when search.php is unavailable or yields no matches.
  if (!candidates.length) {
    const sitemapItems = await getDocumaniaSitemapIndex(baseUrl, headers, timeoutMs);
    for (const item of sitemapItems) {
      if (seenIds.has(item.videoId)) continue;
      const score = scoreTitle(item.title, meta);
      if (score >= 65) {
        seenIds.add(item.videoId);
        candidates.push({ ...item, score });
      }
    }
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
      // No retries: these are speculative probes and each candidate has a
      // fallback source (ajax -> page), so a hang must not eat the budget.
      const res = await fetchText(src.url, { headers: src.headers, timeoutMs: Math.min(timeoutMs, 8000), retries: 0 });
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
