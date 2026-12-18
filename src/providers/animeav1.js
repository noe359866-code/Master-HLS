/*
 * AnimeAV1 (animeav1.com): resolutor de streams directos HLS/MP4/MKV (sin catálogo).
 *
 * Adaptado de https://github.com/Pigamer37/animeflv-stremio-addon
 * (routes/animeav1.js y lib/streamParsing.js), MIT License — Copyright (c) 2024 Lucas Gómez (KB).
 */
import * as cheerio from 'cheerio';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { buildBrowserHeaders, fetchText } from '../utils/http.js';
import {
  buildMetaInfo,
  buildQueries,
  matchCandidate,
  resolveServer,
  toCandidates,
  typeRank,
} from './animeflv.js';

const DEFAULT_BASE_URL = 'https://animeav1.com';
const PROVIDER = 'AnimeAV1';
const UNSUPPORTED_SERVER_RE = /^(?:mega|zippyshare|1fichier|mediafire|pdrain|hqq)$/i;

const squash = (value) => String(value || '').replace(/\s+/g, ' ').trim();

export function parseAnimeAV1Search(html) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('article').each((_, el) => {
    const card = $(el);
    const href = card.find('a[href*="/media/"]').first().attr('href') || '';
    const slug = href.match(/\/media\/([^/?#]+)/i)?.[1];
    if (!slug || seen.has(slug)) return;
    seen.add(slug);

    const title = squash(
      card.find('header h3, h3').first().text() || card.find('img[alt]').first().attr('alt') || '',
    );
    if (!title) return;
    const type = squash(card.find('figure + div > div, span.type, .badge').first().text());
    out.push({ slug, title, type });
  });

  return out;
}

export function parseAnimeAV1Info(html) {
  const text = String(html || '');
  const countMatch = text.match(/episodesCount\s*:\s*(\d+)/);
  const yearMatch = text.match(/startDate\s*:\s*["'](\d{4})/);
  const epMatches = [...text.matchAll(/\{\s*(?:id\s*:\s*\d+\s*,\s*)?number\s*:\s*(\d+)/g)].map((m) => Number(m[1]));
  const episodes = [...new Set(epMatches)].filter((n) => Number.isInteger(n) && n >= 0);
  const episodesCount = countMatch
    ? Number(countMatch[1])
    : episodes.length > 0
      ? Math.max(...episodes)
      : null;
  return {
    year: yearMatch ? Number(yearMatch[1]) : null,
    episodes,
    episodesCount,
  };
}

function extractServerBlock(script, group, lang) {
  const block = String(script || '').match(new RegExp(
    `["']?${group}["']?\\s*:\\s*\\{((?:\\s*["']?\\w+["']?\\s*:\\s*\\[[\\s\\S]*?\\],?\\s*)*)\\}`,
  ))?.[1];
  if (!block) return '';
  return block.match(new RegExp(`["']?\\b${lang}\\b["']?\\s*:\\s*(\\[[\\s\\S]*?\\])`))?.[1] || '';
}

function extractObjectChunks(arrayLiteral) {
  const text = String(arrayLiteral || '');
  const chunks = [];
  let depth = 0;
  let start = -1;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0 && --depth === 0 && start >= 0) {
        chunks.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return chunks;
}

export function parseAnimeAV1Servers(html) {
  const $ = cheerio.load(String(html || ''));
  const script =
    $('script')
      .map((_, el) => $(el).html() || '')
      .get()
      .find((s) => /["']?(?:embeds|downloads)["']?\s*:/.test(s) || s.includes('kit.start(')) || String(html || '');

  const out = [];
  const seen = new Set();
  // AnimeAV1 may publish a playable mirror only under `downloads`. Treat it
  // like an embed candidate, never as a stream until resolveServer verifies its URL.
  for (const group of ['embeds', 'downloads']) {
    for (const [key, language] of [
      ['DUB', 'Latino'],
      ['SUB', 'Subtitulado'],
    ]) {
      const block = extractServerBlock(script, group, key);
      if (!block) continue;
      for (const chunk of extractObjectChunks(block)) {
        const name = squash(chunk.match(/["']?server["']?\s*:\s*["']([^"']+)["']/)?.[1]);
        const link = squash(chunk.match(/["']?url["']?\s*:\s*["']([^"']+)["']/)?.[1]);
        if (!link || UNSUPPORTED_SERVER_RE.test(name) || seen.has(`${key}:${link}`)) continue;
        seen.add(`${key}:${link}`);
        out.push({ name: name || 'Embed', code: group === 'embeds' ? link : '',
          url: group === 'downloads' ? link : '', language });
      }
    }
  }
  return out;
}

async function fetchPage(url, baseUrl, timeoutMs) {
  const res = await fetchText(url, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs,
    retries: 0,
  });
  return res.ok && res.text ? res.text : null;
}

export async function resolveAnimeAV1Streams(meta, config = {}) {
  const baseUrl = String(config.animeav1BaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const isSeries = meta?.type === 'series';
  if (!isSeries && meta?.type !== 'movie') return [];
  if (isSeries && (!Number.isSafeInteger(meta.season) || !Number.isSafeInteger(meta.episode) || meta.season < 1 || meta.episode < 1)) {
    return [];
  }

  const info = buildMetaInfo(meta);
  if (info.titles.size === 0) return [];

  const pageTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 8000);
  const embedTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 7000);

  const found = new Map();
  let order = 0;
  for (const query of buildQueries(meta, info)) {
    const searchUrl = new URL(`${baseUrl}/catalogo`);
    searchUrl.searchParams.set('search', query);
    for (const cat of isSeries ? ['tv-anime', 'ova', 'especial'] : ['pelicula']) {
      searchUrl.searchParams.append('category', cat);
    }
    const html = await fetchPage(searchUrl.href, baseUrl, pageTimeoutMs);
    if (!html) continue;
    for (const item of parseAnimeAV1Search(html)) {
      if (found.has(item.slug)) continue;
      const match = matchCandidate(item.title, info);
      if (!match) continue;
      const rank = typeRank(item.type, meta.type);
      if (rank < 0) continue;
      found.set(item.slug, { ...item, year: match.year, typeRank: rank, order: order++ });
    }
    if (found.size > 0) break;
  }

  const candidates = [...found.values()].sort((a, b) => {
    const yearA = info.year && a.year === info.year ? 1 : 0;
    const yearB = info.year && b.year === info.year ? 1 : 0;
    if (yearA !== yearB) return yearB - yearA;
    if (a.typeRank !== b.typeRank) return b.typeRank - a.typeRank;
    if (a.title.length !== b.title.length) return a.title.length - b.title.length;
    return a.order - b.order;
  });

  const episodeNumber = isSeries ? meta.episode : 1;

  for (const candidate of candidates.slice(0, 2)) {
    const infoHtml = await fetchPage(`${baseUrl}/media/${candidate.slug}`, baseUrl, pageTimeoutMs);
    if (infoHtml) {
      const { episodes, episodesCount } = parseAnimeAV1Info(infoHtml);
      if (isSeries) {
        if (episodes.length > 0 && !episodes.includes(episodeNumber)) continue;
        if (episodesCount !== null && episodeNumber > episodesCount) continue;
      } else if (episodesCount !== null && episodesCount > 1) {
        continue;
      }
    }

    const epUrl = `${baseUrl}/media/${candidate.slug}/${episodeNumber}`;
    const epHtml = await fetchPage(epUrl, baseUrl, pageTimeoutMs);
    if (!epHtml) continue;

    const servers = parseAnimeAV1Servers(epHtml);
    if (servers.length === 0) continue;

    const resolved = await mapLimit(servers.slice(0, 8), 3, (server) =>
      resolveServer(server, { referer: epUrl, timeoutMs: embedTimeoutMs }),
    );
    const streams = toCandidates(fulfilledValues(resolved), PROVIDER);
    if (streams.length > 0) return streams;
  }

  return [];
}
