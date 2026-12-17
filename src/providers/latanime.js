import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { mapLimit, fulfilledValues } from '../utils/async.js';
import { buildTitleQueries, normalizeTitle, scoreTitle } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';

const DEFAULT_BASE = 'https://latanime.org';
const ANIME_PATH = /^\/anime\/([^/]+)\/?$/i;

function titleFromAnchor($, anchor, slug) {
  const img = anchor.find('img').first();
  return String(img.attr('alt') || anchor.attr('title') || anchor.find('.title, .name, h2, h3').first().text() || anchor.text() || slug)
    .replace(/\s*[—-]\s*Latanime\s*$/i, '').trim();
}

export function parseLatanimeSearch(html, pageUrl, media) {
  const $ = cheerio.load(String(html || ''));
  const page = new URL(pageUrl);
  const bestBySlug = new Map();
  $('a[href]').each((_, el) => {
    const anchor = $(el);
    const href = resolveUrl(page.href, anchor.attr('href'));
    if (!href) return;
    let url;
    try { url = new URL(href); } catch { return; }
    if (url.origin !== page.origin) return;
    const match = url.pathname.match(ANIME_PATH);
    if (!match) return;
    const slug = match[1];
    const title = titleFromAnchor($, anchor, slug.replace(/-/g, ' '));
    const score = scoreTitle(title, media);
    // A very short partial match can otherwise select a different anime with a shared word.
    if (score < 68 || (score < 95 && normalizeTitle(title).split(' ').length < 2)) return;
    const current = bestBySlug.get(slug);
    if (!current || score > current.score) bestBySlug.set(slug, { slug, title, score });
  });
  return [...bestBySlug.values()].sort((a, b) => b.score - a.score);
}

export function extractLatanimePlayerUrls(html, pageUrl) {
  const $ = cheerio.load(String(html || ''));
  const seen = new Set();
  const urls = [];
  $('a[data-player]').each((_, el) => {
    const encoded = String($(el).attr('data-player') || '').trim();
    if (!encoded) return;
    try {
      const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 === 1) return;
      const decoded = Buffer.from(normalized, 'base64').toString('utf8').trim();
      if (!/^https?:\/\//i.test(decoded)) return;
      const url = resolveUrl(pageUrl, decoded);
      if (!url || seen.has(url)) return;
      seen.add(url);
      urls.push({ url, host: String($(el).text() || '').trim().slice(0, 40) || 'Latanime' });
    } catch { /* Ignore malformed player links. */ }
  });
  return urls;
}

async function getText(url, referer, timeoutMs) {
  return fetchText(url, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    retries: 0,
  });
}

export async function resolveLatanimeStreams(media, config = {}) {
  if (!media || media.type !== 'series' || !Number.isSafeInteger(media.season) || media.season !== 1
      || !Number.isSafeInteger(media.episode) || media.episode < 1) return [];
  const queries = buildTitleQueries(media, 2).filter((q) => !/^(?:tt\d+|tmdb\s*\d+)$/i.test(q));
  if (!queries.length) return [];

  const base = String(config.latanimeBaseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 15_000);
  let best = null;
  for (const query of queries) {
    const searchUrl = `${base}/animes?q=${encodeURIComponent(query)}`;
    const search = await getText(searchUrl, `${base}/`, Math.min(timeoutMs, 4500));
    if (!search.ok || !search.text) continue;
    const matches = parseLatanimeSearch(search.text, search.url || searchUrl, media);
    if (matches[0] && (!best || matches[0].score > best.score)) best = matches[0];
    if (best?.score >= 95) break;
  }
  if (!best) return [];

  const episodeUrl = `${base}/ver/${encodeURIComponent(best.slug)}-episodio-${media.episode}`;
  const episode = await getText(episodeUrl, `${base}/anime/${encodeURIComponent(best.slug)}`, Math.min(timeoutMs, 6500));
  if (!episode.ok || !episode.text) return [];
  const players = extractLatanimePlayerUrls(episode.text, episode.url || episodeUrl).slice(0, 6);
  const results = await mapLimit(players, 3, ({ url, host }) => extractStreamsFromEmbed(url, {
    host,
    language: 'LAT',
    referer: episode.url || episodeUrl,
    timeoutMs: Math.min(timeoutMs, 6500),
  }));
  const seen = new Set();
  return fulfilledValues(results).flat().filter((stream) => {
    if (!stream?.url || seen.has(stream.url)) return false;
    seen.add(stream.url);
    return true;
  }).map((stream) => ({ ...stream, provider: 'Latanime', language: stream.language || 'LAT' }));
}
