/*
 * AnimeFLV (animeflv.net): búsqueda por título → ficha del anime → episodio →
 * resolución de cada servidor a HLS/MP4/MKV directo.
 *
 * Adaptado de https://github.com/Pigamer37/animeflv-stremio-addon
 * (routes/animeFLV.js y lib/streamParsing.js), que a su vez adapta
 * https://github.com/ahmedrangel/animeflv-api.
 *
 * MIT License — Copyright (c) 2024 Lucas Gómez (KB)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { getRequestContext } from '../utils/context.js';
import { normalizeTitle } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';
import { classifyMediaUrl } from '../utils/stream.js';
import { animeProviderApplies, providerAllowUrl } from './media-candidate.js';

const DEFAULT_BASE_URL = 'https://www4.animeflv.net';
const PROVIDER = 'AnimeFLV';
const MAX_QUERIES = 4;
const MAX_CANDIDATES = 2;
const MAX_SERVERS = 8;
const SERVER_CONCURRENCY = 3;

// Servers that can never yield a direct HLS/MP4/MKV file playable in Stremio.
const UNSUPPORTED_SERVER_RE = /^(?:mega|zippyshare|1fichier|mediafire|pdrain|hqq)$/i;
const UNSUPPORTED_URL_RE = /mega\.nz|mediafire|1fichier|uptobox|drive\.google|zippyshare|pdrain/i;

// Type badges shown by AnimeFLV in search results.
const MOVIE_TYPE_RE = /pelicula|movie|film|especial/i;
const MAIN_SERIES_TYPE_RE = /anime|serie|series|tv/i;

// Explicit season markers: "temporada 2", "season 2", "2nd season", "part 2".
const SEASON_PATTERNS = [
  /\b(?:temporada|season|temp)\s*(\d{1,2})\b/,
  /\b(\d{1,2})\s*(?:st|nd|rd|th)\s+season\b/,
  /\b(?:part|parte)\s*(\d{1,2})\b/,
];
// Soft markers: a trailing "II" or "2". Only trusted when the requested season
// is > 1, so titles such as "Kaiju No. 8" or "Lupin III" are not read as seasons.
const ROMAN_SEASONS = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };

// Words that differ between TMDB and AnimeFLV for the very same entry.
const NOISE_WORDS = new Set([
  'the', 'la', 'el', 'los', 'las', 'un', 'una', 'de', 'del',
  'movie', 'pelicula', 'film', 'ova', 'ona', 'tv', 'serie', 'series', 'anime', 'especial', 'special',
  'latino', 'castellano', 'espanol', 'sub', 'subtitulado',
]);

const squash = (value) => String(value || '').replace(/\s+/g, ' ').trim();

/**
 * Split a title into its base name, season marker and trailing year.
 * "Shingeki no Kyojin Season 2" → { base: "shingeki no kyojin", season: 2, softSeason: null, year: null }
 */
export function analyzeTitle(title) {
  let text = normalizeTitle(title);
  let year = null;

  const yearMatch = text.match(/\s((?:19|20)\d{2})$/);
  if (yearMatch) {
    year = Number(yearMatch[1]);
    text = text.slice(0, yearMatch.index);
  }

  for (const re of SEASON_PATTERNS) {
    const m = text.match(re);
    if (m) return { base: squash(text.replace(m[0], ' ')), season: Number(m[1]), softSeason: null, year };
  }

  const roman = text.match(/\s(ii|iii|iv|v|vi|vii|viii|ix|x)$/);
  if (roman) {
    return { base: squash(text.slice(0, roman.index)), season: null, softSeason: ROMAN_SEASONS[roman[1]], year };
  }

  const trailing = text.match(/\s(\d{1,2})$/);
  if (trailing) {
    return { base: squash(text.slice(0, trailing.index)), season: null, softSeason: Number(trailing[1]), year };
  }

  return { base: text, season: null, softSeason: null, year };
}

function canonical(value) {
  return String(value || '')
    .split(' ')
    .filter((word) => word && !NOISE_WORDS.has(word))
    .join(' ');
}

function metaTitleList(meta) {
  return [meta?.title, meta?.originalTitle, ...(Array.isArray(meta?.titles) ? meta.titles : [])]
    .filter((title) => typeof title === 'string' && title.trim())
    .filter((title) => !/^(?:tt\d+|tmdb\s*\d+)$/i.test(title.trim()))
    .filter((title) => /[a-z]/i.test(title));
}

function buildMetaInfo(meta) {
  const list = metaTitleList(meta);
  const titles = new Set();
  const softTitles = new Set();
  let expectedMarker = null;

  for (const title of list) {
    const parsed = analyzeTitle(title);
    const full = canonical(parsed.base);
    if (full) titles.add(full);
    if (parsed.softSeason !== null) {
      softTitles.add(full);
      if (expectedMarker === null) expectedMarker = parsed.softSeason;
    }
  }

  let expected = null;
  if (meta?.type === 'series' && Number.isInteger(meta.season) && meta.season > 1) {
    expected = meta.season;
  } else {
    // Shows released as separate entries keep the marker in the title
    // ("Attack on Titan: Season 2" as its own series with season 1).
    for (const title of list) {
      const { season } = analyzeTitle(title);
      if (season !== null) {
        expected = season;
        break;
      }
    }
  }

  return { titles, softTitles, expected, expectedMarker, year: Number(meta?.year) || null };
}

/** A candidate must belong to the requested season and match a known title exactly. */
function matchCandidate(itemTitle, info) {
  const { base, season, softSeason, year } = analyzeTitle(itemTitle);
  const full = canonical(base);
  if (!full) return null;

  if (info.expected === null) {
    // Season 1 / movie: explicit markers identify separate entries only when
    // the requested TMDB title itself carries the same marker.
    if (season !== null) return null;
    if (softSeason !== null) {
      return softSeason === info.expectedMarker && info.softTitles.has(full) ? { year } : null;
    }
    if (info.expectedMarker !== null || !info.titles.has(full)) return null;
    return { year };
  }

  if (season === info.expected) return info.titles.has(full) ? { year } : null;
  if (season === null && info.expected > 1 && softSeason === info.expected) {
    return info.titles.has(full) || info.softTitles.has(full) ? { year } : null;
  }
  return null;
}

/** -1 rejects the entry; higher is a better type fit for the requested media. */
function typeRank(rawType, metaType) {
  const type = normalizeTitle(rawType);
  const isMovie = MOVIE_TYPE_RE.test(type);
  if (metaType === 'movie') {
    if (!isMovie) return -1;
    return /pelicula|movie|film/.test(type) ? 2 : 1;
  }
  if (isMovie) return -1;
  if (!type) return 1;
  return MAIN_SERIES_TYPE_RE.test(type) ? 2 : 1;
}

function buildQueries(meta, info = null) {
  const queries = [];
  const add = (value) => {
    const clean = squash(String(value || '').replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '').replace(/[:\-–—]+/g, ' '));
    if (!clean || !/[a-z]/i.test(clean)) return;
    if (queries.some((query) => normalizeTitle(query) === normalizeTitle(clean))) return;
    queries.push(clean);
  };

  const seasonSuffix = info?.expected && info.expected > 1 ? ` ${info.expected}` : '';
  for (const title of metaTitleList(meta)) {
    const base = analyzeTitle(title).base;
    if (seasonSuffix && base) add(`${base}${seasonSuffix}`);
    add(title);
    add(base);
  }
  return queries.slice(0, MAX_QUERIES);
}

/** Search results: every card links to /anime/<slug> and carries a type badge. */
export function parseAnimeFLVSearch(html) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('a[href]').each((_, el) => {
    const match = ($(el).attr('href') || '').match(/\/anime\/([^/?#]+)/i);
    if (!match) return;
    const slug = match[1];
    if (seen.has(slug)) return;
    seen.add(slug);

    const anchor = $(el);
    const card = anchor.closest('li, article');
    const title = squash(
      anchor.find('h3').first().text() ||
        card.find('h3').first().text() ||
        anchor.find('img[alt]').first().attr('alt') ||
        '',
    );
    if (!title) return;
    const type = squash(anchor.find('span.Type').first().text() || card.find('span.Type').first().text());
    out.push({ slug, title, type });
  });

  return out;
}

/** Read `var name = <JSON>` from an inline script, balancing braces and strings. */
function readAssignedJson(source, name) {
  const text = String(source || '');
  const start = new RegExp(`var\\s+${name}\\s*=\\s*`).exec(text);
  if (!start) return null;

  const from = start.index + start[0].length;
  const open = text[from];
  if (open !== '{' && open !== '[') return null;
  const close = open === '{' ? '}' : ']';

  let depth = 0;
  let quote = '';
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return text.slice(from, i + 1);
  }
  return null;
}

/** Anime page: `var episodes = [[1, 101], [2, 102], …]`. */
export function parseAnimeFLVEpisodes(html) {
  try {
    const rows = JSON.parse(readAssignedJson(html, 'episodes') || 'null');
    if (!Array.isArray(rows)) return [];
    return rows
      .map((row) => Number(Array.isArray(row) ? row[0] : row?.number))
      .filter((number) => Number.isInteger(number) && number >= 0);
  } catch {
    return [];
  }
}

/** Episode page: `var videos = { "SUB": [{ title, url, code }], "DUB": [...] }`. */
export function parseAnimeFLVServers(html) {
  let groups;
  try {
    groups = JSON.parse(readAssignedJson(html, 'videos') || 'null');
  } catch {
    return [];
  }
  if (!groups || typeof groups !== 'object') return [];

  const out = [];
  for (const [group, list] of Object.entries(groups)) {
    if (!Array.isArray(list)) continue;
    // SUB = Japanese audio + Spanish subtitles, DUB = Latin American Spanish.
    const language = /dub|lat/i.test(group) ? 'Latino' : 'Subtitulado';
    for (const server of list) {
      if (!server || typeof server !== 'object') continue;
      out.push({
        name: squash(server.title),
        code: squash(server.code),
        url: squash(server.url),
        language,
      });
    }
  }
  return out;
}

async function fetchPage(url, baseUrl, timeoutMs, { intervalMs = 0, acceptUrl } = {}) {
  await upstreamRequestGate(new URL(url).origin, intervalMs, { signal: getRequestContext()?.signal });
  const response = await fetchText(url, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs,
    retries: 0,
    acceptUrl,
  });
  return response.ok && response.text ? response.text : null;
}

async function searchAnimeFLV(meta, info, baseUrl, timeoutMs, gate) {
  const found = new Map();
  let order = 0;

  for (const query of buildQueries(meta, info)) {
    const html = await fetchPage(`${baseUrl}/browse?q=${encodeURIComponent(query)}`, baseUrl, timeoutMs, gate);
    if (!html) continue;

    for (const item of parseAnimeFLVSearch(html)) {
      if (found.has(item.slug)) continue;
      const match = matchCandidate(item.title, info);
      if (!match) continue;
      const rank = typeRank(item.type, meta.type);
      if (rank < 0) continue;
      found.set(item.slug, { ...item, year: match.year, typeRank: rank, order: order++ });
    }
    if (found.size > 0) break;
  }

  return [...found.values()].sort((a, b) => {
    const yearA = info.year && a.year === info.year ? 1 : 0;
    const yearB = info.year && b.year === info.year ? 1 : 0;
    if (yearA !== yearB) return yearB - yearA;
    if (a.typeRank !== b.typeRank) return b.typeRank - a.typeRank;
    // The main entry has the shortest title ("Title" beats "Title OVA").
    if (a.title.length !== b.title.length) return a.title.length - b.title.length;
    return a.order - b.order;
  });
}

async function resolveServer(server, { referer, timeoutMs }) {
  const raw = server.code || server.url;
  if (!raw) return [];

  let url = raw.startsWith('//') ? `https:${raw}` : raw;
  if (!/^https?:\/\//i.test(url)) url = resolveUrl(referer, url) || '';
  if (!url || UNSUPPORTED_URL_RE.test(url)) return [];

  // AnimeFLV/AnimeAV1 HLS server advertises /play/… and serves the playlist directly at /m3u8/…
  if (/^hls$/i.test(server.name) && /\/play\//i.test(url)) {
    const hlsUrl = url.replace('/play/', '/m3u8/');
    const origin = getOrigin(hlsUrl);
    return [
      {
        url: hlsUrl,
        format: 'hls',
        host: 'HLS',
        language: server.language || 'Subtitulado',
        quality: '',
        headers: origin ? { Referer: referer || `${origin}/`, Origin: origin } : {},
        subtitles: [],
      },
    ];
  }

  return extractStreamsFromEmbed(url, { referer, language: server.language, timeoutMs });
}

function toCandidates(streams, providerName = PROVIDER) {
  const out = [];
  const seen = new Set();
  for (const stream of streams) {
    if (!stream?.url || seen.has(stream.url)) continue;
    const format = classifyMediaUrl(stream.url, stream.format);
    if (!format) continue;
    seen.add(stream.url);
    out.push({ ...stream, format, provider: providerName });
  }
  return out;
}

export { buildMetaInfo, matchCandidate, typeRank, buildQueries, readAssignedJson, toCandidates, resolveServer };

export async function resolveAnimeFLVStreams(meta, config = {}) {
  const baseUrl = String(config.animeflvBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const isSeries = meta?.type === 'series';
  if (!isSeries && meta?.type !== 'movie') return [];
  if (isSeries) {
    const { season, episode } = meta;
    // Season 0 (specials) is not part of AnimeFLV's numbered episode list.
    if (!Number.isSafeInteger(season) || !Number.isSafeInteger(episode) || season < 1 || episode < 1) return [];
  }

  // AnimeFLV only catalogues anime: with known non-animation genres, skip
  // the search fan-out entirely (fail-open when genres are unknown).
  if (!animeProviderApplies(meta)) return [];

  const info = buildMetaInfo(meta);
  if (info.titles.size === 0) return [];

  const requestedInterval = Number(config.animeflvMinIntervalMs ?? 1000);
  const gate = {
    intervalMs: Number.isFinite(requestedInterval) ? Math.max(0, Math.min(5000, requestedInterval)) : 1000,
    acceptUrl: providerAllowUrl(config, baseUrl, ['catalog', 'player', 'api'], 'animeflv'),
  };
  const pageTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 9000);
  const embedTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 7000);
  const candidates = await searchAnimeFLV(meta, info, baseUrl, pageTimeoutMs, gate);
  const episodeNumber = isSeries ? meta.episode : 1;

  for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
    const animePage = await fetchPage(`${baseUrl}/anime/${candidate.slug}`, baseUrl, pageTimeoutMs, gate);
    if (!animePage) continue;

    const episodes = parseAnimeFLVEpisodes(animePage);
    if (isSeries && episodes.length > 0 && !episodes.includes(episodeNumber)) continue;
    if (!isSeries && episodes.length > 1) continue;

    const episodeUrl = `${baseUrl}/ver/${candidate.slug}-${episodeNumber}`;
    const episodePage = await fetchPage(episodeUrl, baseUrl, pageTimeoutMs, gate);
    if (!episodePage) continue;

    const servers = parseAnimeFLVServers(episodePage).filter(
      (server) => (server.code || server.url) && !UNSUPPORTED_SERVER_RE.test(server.name),
    );
    if (servers.length === 0) continue;

    const resolved = await mapLimit(servers.slice(0, MAX_SERVERS), SERVER_CONCURRENCY, (server) =>
      resolveServer(server, { referer: episodeUrl, timeoutMs: embedTimeoutMs }),
    );
    const streams = toCandidates(fulfilledValues(resolved));
    if (streams.length > 0) return streams;
  }

  return [];
}
