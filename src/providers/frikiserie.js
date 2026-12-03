import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { TtlCache } from '../utils/cache.js';
import { normalizeTitle, scoreTitle } from '../utils/embeds.js';
import { buildApiHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { isBlacklistedUrl } from '../utils/stream.js';

const BASE = 'https://www.frikiserie.com';
const PROVIDER = 'FrikiSeries';
const catalogCache = new TtlCache({ maxEntries: 8, defaultTtlMs: 30 * 60 * 1000 });
const episodesCache = new TtlCache({ maxEntries: 3, defaultTtlMs: 30 * 60 * 1000 });
const episodeLoads = new Map();

function parseCatalog(html) {
  const $ = cheerio.load(html);
  try {
    const rows = JSON.parse($('script#ng-state[type="application/json"]').text())?.['data-info'];
    if (!Array.isArray(rows)) return null;
    return rows.filter((row) => row?.tipo === 'serie' && row.irAListaVideo === true &&
      typeof row.titulo === 'string' && typeof row.slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(row.slug))
      .map(({ slug, titulo, fecha }) => ({ slug, title: titulo, year: /^(?:19|20)\d{2}$/.test(String(fecha)) ? Number(fecha) : null }));
  } catch {
    return null;
  }
}

function pickSeries(rows, media) {
  const titles = [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])]
    .filter((title) => typeof title === 'string' && !/^(?:tt\d+|tmdb\s*\d+)$/i.test(title.trim()))
    .map((title) => title.replace(/\s*\((?:19|20)\d{2}\)\s*$/, ''));
  if (!titles.length) return null;
  const wantedYear = Number(media.year) || null;
  const matches = (rows || []).filter(({ title, year }) => (!wantedYear || !year || wantedYear === year) &&
    scoreTitle(title.replace(/\s*\((?:19|20)\d{2}\)\s*$/, ''), { titles }) === 100);
  const exact = wantedYear ? matches.filter(({ year }) => year === wantedYear) : [];
  const candidates = exact.length ? exact : matches;
  return candidates.length === 1 ? candidates[0] : null;
}

async function loadCatalog(base, timeoutMs) {
  const url = new URL('/series', base);
  const cached = catalogCache.get(url.href);
  if (cached) return { url, ...cached };
  const response = await fetchText(url.href, { timeoutMs, retries: 0, maxBytes: 2_000_000 });
  const rows = response.ok && new URL(response.url || url).origin === base.origin ? parseCatalog(response.text) : null;
  const state = { rows, response: { ok: Array.isArray(rows), status: response.status, error: response.error } };
  if (rows?.length) catalogCache.set(url.href, state);
  return { url, ...state };
}

const normalizeSlug = (value) => normalizeTitle(value).replace(/ /g, '-');
const number = (value) => /^\d{1,5}$/.test(String(value ?? '')) ? Number(value) : -1;

function indexEpisodes(data) {
  if (!Array.isArray(data?.capitulos)) return null;
  const bySeries = new Map();
  for (const row of data.capitulos) {
    if (typeof row?.serie !== 'string' || typeof row.video !== 'string' || !row.video.trim()) continue;
    const season = number(row.temporada);
    const episode = number(row.capitulo);
    if (season < 0 || episode < 1) continue;
    const key = normalizeSlug(row.serie);
    if (!key) continue;
    if (!bySeries.has(key)) bySeries.set(key, new Map());
    const entries = bySeries.get(key);
    const numberKey = `${season}:${episode}`;
    // Multiple links labeled as this exact episode can be alternates; do not
    // substitute the previous/next episode based on its position in the file.
    const links = entries.get(numberKey) || [];
    if (links.length < 3 && !links.includes(row.video)) entries.set(numberKey, [...links, row.video]);
  }
  return bySeries;
}

async function loadEpisodes(base, timeoutMs) {
  const url = new URL('/assets/data/capitulos.json', base);
  const cached = episodesCache.get(url.href);
  if (cached) return { url, ...cached };
  if (episodeLoads.has(url.href)) return episodeLoads.get(url.href);
  // The public index is about 7 MB. Share a cold download, keep only the
  // compact lookup in memory, and discard invalid or truncated responses.
  const loading = (async () => {
    const response = await fetchText(url.href, {
      headers: buildApiHeaders({ Referer: new URL('/series', base).href }),
      timeoutMs, retries: 0, maxBytes: 10_000_000, redirect: 'error',
    });
    let entries = null;
    if (response.ok) {
      try { entries = indexEpisodes(JSON.parse(response.text)); } catch { /* no usable index */ }
    }
    const state = { entries, response: { status: response.status, ok: Boolean(entries), error: response.error } };
    if (entries?.size) episodesCache.set(url.href, state);
    return { url, ...state };
  })();
  episodeLoads.set(url.href, loading);
  try { return await loading; } finally { episodeLoads.delete(url.href); }
}

export async function resolveFrikiSerieStreams(media, config = {}, { observe } = {}) {
  if (media?.type !== 'series' || !Number.isSafeInteger(media.season) || media.season < 0 ||
    !Number.isSafeInteger(media.episode) || media.episode < 1) return [];
  const base = new URL(config.frikiserieBaseUrl || BASE);
  const timeout = Math.min(config.providerTimeoutMs || 15_000, 6500);
  const catalog = await loadCatalog(base, timeout);
  const matched = pickSeries(catalog.rows, media);
  observe?.({ stage: 'search', format: 'json', requestedUrl: catalog.url.href, response: catalog.response, entries: catalog.rows?.length, matched: Boolean(matched) });
  if (!matched) return [];
  const episodes = await loadEpisodes(base, timeout);
  const scoped = episodes.entries?.get(normalizeSlug(matched.slug));
  const links = scoped?.get(`${media.season}:${media.episode}`) || [];
  observe?.({ stage: 'episode', format: 'json', requestedUrl: episodes.url.href, response: episodes.response, entries: scoped?.size || 0, matched: links.length > 0 });
  if (!links.length) {
    if (episodes.response.ok) observe?.({ stage: 'episode-missing' });
    return [];
  }
  const referer = new URL(`/lista-series/${matched.slug}`, base).href;
  const streams = [];
  for (const raw of links) {
    const href = resolveUrl(referer, raw);
    if (isBlacklistedUrl(href)) continue;
    const url = new URL(href);
    if (url.username || url.password || url.origin === base.origin) continue;
    if (['ok.ru', 'www.ok.ru'].includes(url.hostname)) {
      url.pathname = url.pathname.replace(/^\/video\/(\d+)\/?$/, '/videoembed/$1');
    }
    streams.push(...await extractStreamsFromEmbed(url.href, { referer, language: 'LAT', timeoutMs: timeout }));
  }
  return streams.map((stream) => ({ ...stream, provider: PROVIDER }));
}
