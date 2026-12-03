/*
 * TioAnime (tioanime.com): resolutor de streams directos HLS/MP4 (sin catálogo).
 *
 * Adaptado de https://github.com/Pigamer37/animeflv-stremio-addon
 * (routes/tioanime.js), MIT License — Copyright (c) 2024 Lucas Gómez (KB).
 */
import * as cheerio from 'cheerio';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { buildBrowserHeaders, fetchText } from '../utils/http.js';
import {
  buildMetaInfo,
  buildQueries,
  matchCandidate,
  readAssignedJson,
  resolveServer,
  toCandidates,
} from './animeflv.js';

const DEFAULT_BASE_URL = 'https://tioanime.com';
const PROVIDER = 'TioAnime';
const UNSUPPORTED_SERVER_RE = /^(?:mega|zippyshare|1fichier|mediafire|pdrain|hqq)$/i;

const squash = (value) => String(value || '').replace(/\s+/g, ' ').trim();

export function parseTioAnimeSearch(html) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('a[href*="/anime/"]').each((_, el) => {
    const anchor = $(el);
    const slug = (anchor.attr('href') || '').match(/\/anime\/([^/?#]+)/i)?.[1];
    if (!slug || seen.has(slug)) return;
    const card = anchor.closest('li, article');
    const title = squash(anchor.find('h3').first().text() || card.find('h3').first().text() || '');
    if (!title) return;
    seen.add(slug);
    out.push({ slug, title });
  });

  return out;
}

export function parseTioAnimeEpisodes(html) {
  try {
    const rows = JSON.parse(readAssignedJson(html, 'episodes') || 'null');
    if (!Array.isArray(rows)) return [];
    return rows.map(Number).filter((n) => Number.isInteger(n) && n >= 0);
  } catch {
    return [];
  }
}

export function parseTioAnimeServers(html) {
  try {
    const rows = JSON.parse(readAssignedJson(html, 'videos') || 'null');
    if (!Array.isArray(rows)) return [];
    const out = [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const name = squash(row[0]);
      const code = squash(row[1]);
      if (!code || UNSUPPORTED_SERVER_RE.test(name)) continue;
      out.push({ name: name || 'Embed', code, url: '', language: 'Subtitulado' });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchPage(url, baseUrl, timeoutMs) {
  const res = await fetchText(url, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs,
    retries: 0,
  });
  return res.ok && res.text ? res.text : null;
}

export async function resolveTioAnimeStreams(meta, config = {}) {
  const baseUrl = String(config.tioanimeBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const isSeries = meta?.type === 'series';
  if (!isSeries && meta?.type !== 'movie') return [];
  if (isSeries && (!Number.isInteger(meta.season) || !Number.isInteger(meta.episode) || meta.season < 1 || meta.episode < 1)) {
    return [];
  }

  const info = buildMetaInfo(meta);
  if (info.titles.size === 0) return [];

  const pageTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 8000);
  const embedTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 7000);

  const found = new Map();
  let order = 0;
  for (const query of buildQueries(meta, info)) {
    const searchUrl = new URL(`${baseUrl}/directorio`);
    searchUrl.searchParams.set('q', query);
    for (const t of isSeries ? ['0', '2', '3'] : ['1']) {
      searchUrl.searchParams.append('type[]', t);
    }
    searchUrl.searchParams.set('year', `1950,${new Date().getFullYear() + 1}`);
    searchUrl.searchParams.set('status', '2');
    searchUrl.searchParams.set('sort', 'recent');

    const html = await fetchPage(searchUrl.href, baseUrl, pageTimeoutMs);
    if (!html) continue;

    for (const item of parseTioAnimeSearch(html)) {
      if (found.has(item.slug)) continue;
      const match = matchCandidate(item.title, info);
      if (!match) continue;
      found.set(item.slug, { ...item, year: match.year, order: order++ });
    }
    if (found.size > 0) break;
  }

  const candidates = [...found.values()].sort((a, b) => {
    const yearA = info.year && a.year === info.year ? 1 : 0;
    const yearB = info.year && b.year === info.year ? 1 : 0;
    if (yearA !== yearB) return yearB - yearA;
    if (a.title.length !== b.title.length) return a.title.length - b.title.length;
    return a.order - b.order;
  });

  const episodeNumber = isSeries ? meta.episode : 1;

  for (const candidate of candidates.slice(0, 2)) {
    const animeHtml = await fetchPage(`${baseUrl}/anime/${candidate.slug}`, baseUrl, pageTimeoutMs);
    if (!animeHtml) continue;

    const episodes = parseTioAnimeEpisodes(animeHtml);
    if (isSeries && episodes.length > 0 && !episodes.includes(episodeNumber)) continue;
    if (!isSeries && episodes.length > 1) continue;

    const epUrl = `${baseUrl}/ver/${candidate.slug}-${episodeNumber}`;
    const epHtml = await fetchPage(epUrl, baseUrl, pageTimeoutMs);
    if (!epHtml) continue;

    const servers = parseTioAnimeServers(epHtml);
    if (servers.length === 0) continue;

    const resolved = await mapLimit(servers.slice(0, 8), 3, (server) =>
      resolveServer(server, { referer: epUrl, timeoutMs: embedTimeoutMs }),
    );
    const streams = toCandidates(fulfilledValues(resolved), PROVIDER);
    if (streams.length > 0) return streams;
  }

  return [];
}
