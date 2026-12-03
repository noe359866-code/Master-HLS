/*
 * Latanime (latanime.org): resolutor de streams directos HLS/MP4 (sin catálogo).
 * Combina automáticamente las versiones Latino, Castellano y Subtitulado de la misma temporada.
 *
 * Adaptado de https://github.com/Pigamer37/animeflv-stremio-addon
 * (routes/latanime.js), MIT License — Copyright (c) 2024 Lucas Gómez (KB).
 */
import * as cheerio from 'cheerio';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { normalizeTitle } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText } from '../utils/http.js';
import {
  analyzeTitle,
  buildMetaInfo,
  matchCandidate,
  resolveServer,
  toCandidates,
  typeRank,
} from './animeflv.js';

const DEFAULT_BASE_URL = 'https://latanime.org';
const PROVIDER = 'Latanime';
const UNSUPPORTED_URL_RE = /mega\.nz|mediafire|1fichier|uptobox|drive\.google|zippyshare|pdrain/i;

const squash = (value) => String(value || '').replace(/\s+/g, ' ').trim();

/**
 * Clean Latanime's dub/quality suffixes and normalize "S2" -> "Season 2" so
 * matchCandidate can validate the exact season and language.
 */
export function parseLatanimeTitle(rawTitle) {
  let base = squash(rawTitle);
  let language = 'Subtitulado';
  let isCatalan = false;
  let seasonTag = null;
  let prev = '';

  do {
    prev = base;
    base = base
      .replace(/\s+(latino|castellano|catal[aá]n)$/i, (_, lang) => {
        const l = lang.toLowerCase();
        if (l === 'latino') language = 'Latino';
        else if (l === 'castellano') language = 'Castellano';
        else isCatalan = true;
        return '';
      })
      .replace(/\s+(?:\d{3,4}p|cr|hd)$/i, '');
    if (seasonTag === null) {
      base = base.replace(/\s+s(\d{1,2})$/i, (_, n) => {
        seasonTag = Number(n);
        return '';
      });
    }
  } while (base !== prev);

  const normalizedForMatch = seasonTag && seasonTag > 1 ? `${base} Season ${seasonTag}` : base;
  return { cleanTitle: normalizedForMatch, base, language, isCatalan };
}

export function parseLatanimeSearch(html) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('a[href*="/anime/"]').each((_, el) => {
    const anchor = $(el);
    if (anchor.find('h3').length === 0) return;
    const slug = (anchor.attr('href') || '').match(/\/anime\/([^/?#]+)/i)?.[1];
    if (!slug || seen.has(slug)) return;
    seen.add(slug);

    const title = squash(anchor.find('h3').first().text());
    if (!title) return;
    const label = squash(anchor.find('span.opacity-75, span').first().text());
    const parsed = parseLatanimeTitle(title);
    if (parsed.isCatalan) return; // Evita etiquetar catalán como castellano/latino.

    out.push({
      slug,
      title,
      cleanTitle: parsed.cleanTitle,
      language: parsed.language,
      type: /pel[ií]cula|movie/i.test(label) ? 'Película' : 'Anime',
    });
  });

  return out;
}

export function parseLatanimeServers(html, fallbackLanguage = 'Subtitulado') {
  const $ = cheerio.load(String(html || ''));
  const heading = squash($('h2').first().text()).replace(/\s+-\s+\d+$/, '');
  const parsedHeading = heading ? parseLatanimeTitle(heading) : null;
  const language =
    parsedHeading && parsedHeading.language !== 'Subtitulado' ? parsedHeading.language : fallbackLanguage;

  const out = [];
  $('a.play-video[data-player]').each((_, el) => {
    const encoded = squash($(el).attr('data-player'));
    if (!encoded) return;
    let decoded = '';
    try {
      decoded = Buffer.from(encoded, 'base64').toString('utf8').trim();
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(decoded) || UNSUPPORTED_URL_RE.test(decoded)) return;
    out.push({ name: 'Embed', code: decoded, url: '', language });
  });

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

function buildBaseQueries(meta) {
  const out = [];
  const list = [meta?.title, meta?.originalTitle, ...(Array.isArray(meta?.titles) ? meta.titles : [])].filter(Boolean);
  for (const t of list) {
    const base = analyzeTitle(t).base;
    if (!base || !/[a-z]/i.test(base)) continue;
    if (!out.some((q) => normalizeTitle(q) === normalizeTitle(base))) out.push(base);
    if (out.length >= 4) break;
  }
  return out;
}

export async function resolveLatanimeStreams(meta, config = {}) {
  const baseUrl = String(config.latanimeBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const isSeries = meta?.type === 'series';
  if (!isSeries && meta?.type !== 'movie') return [];
  if (isSeries && (!Number.isInteger(meta.season) || !Number.isInteger(meta.episode) || meta.season < 1 || meta.episode < 1)) {
    return [];
  }

  const info = buildMetaInfo(meta);
  if (info.titles.size === 0) return [];

  const pageTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 8000);
  const embedTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 7000);

  // Latanime's search is literal: search the base title without season numbers.
  const found = new Map();
  let order = 0;
  for (const query of buildBaseQueries(meta)) {
    const searchUrl = new URL(`${baseUrl}/buscar`);
    searchUrl.searchParams.set('q', query);
    const html = await fetchPage(searchUrl.href, baseUrl, pageTimeoutMs);
    if (!html) continue;

    for (const item of parseLatanimeSearch(html)) {
      if (found.has(item.slug)) continue;
      const match = matchCandidate(item.cleanTitle, info);
      if (!match) continue;
      const rank = typeRank(item.type, meta.type);
      if (rank < 0) continue;
      found.set(item.slug, { ...item, year: match.year, typeRank: rank, order: order++ });
    }
    if (found.size > 0) break;
  }

  const langPriority = { Latino: 3, Castellano: 2, Subtitulado: 1 };
  const candidates = [...found.values()].sort((a, b) => {
    const lp = (langPriority[b.language] || 0) - (langPriority[a.language] || 0);
    if (lp !== 0) return lp;
    return a.order - b.order;
  });

  const episodeNumber = isSeries ? meta.episode : 1;
  const collected = [];

  // Merge up to 3 matching dub/sub entries (e.g. Latino + Castellano + Sub).
  for (const candidate of candidates.slice(0, 3)) {
    const epUrl = `${baseUrl}/ver/${candidate.slug}-episodio-${episodeNumber}`;
    const epHtml = await fetchPage(epUrl, baseUrl, pageTimeoutMs);
    if (!epHtml) continue;

    const servers = parseLatanimeServers(epHtml, candidate.language);
    if (servers.length === 0) continue;

    const resolved = await mapLimit(servers.slice(0, 6), 3, (server) =>
      resolveServer(server, { referer: epUrl, timeoutMs: embedTimeoutMs }),
    );
    collected.push(...fulfilledValues(resolved));
  }

  return toCandidates(collected, PROVIDER);
}
