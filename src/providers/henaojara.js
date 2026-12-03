/*
 * Henaojara (ww1.henaojara.net): resolutor de streams directos HLS/MP4 (sin catálogo).
 * Soporta fichas SUB y entradas dobladas separadas (-latino / -castellano).
 *
 * Adaptado de https://github.com/Pigamer37/animeflv-stremio-addon
 * (routes/henaojara.js), MIT License — Copyright (c) 2024 Lucas Gómez (KB).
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
  typeRank,
} from './animeflv.js';

const DEFAULT_BASE_URL = 'https://ww1.henaojara.net';
const PROVIDER = 'Henaojara';
const UNSUPPORTED_URL_RE = /mega\.nz|mediafire|1fichier|uptobox|drive\.google|zippyshare|pdrain/i;

const squash = (value) => String(value || '').replace(/\s+/g, ' ').trim();

function hexToUtf8(hex) {
  const clean = String(hex || '').trim();
  if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2 !== 0) return '';
  let out = '';
  for (let i = 0; i < clean.length; i += 2) {
    out += String.fromCharCode(Number.parseInt(clean.slice(i, i + 2), 16));
  }
  return out.trim();
}

export function inferHenaojaraLanguage(slug, title = '') {
  const probe = `${slug} ${title}`.toLowerCase();
  if (/\blatino\b|-latino\b/.test(probe)) return 'Latino';
  if (/\bcastellano\b|-castellano\b/.test(probe)) return 'Castellano';
  return 'Subtitulado';
}

export function parseHenaojaraSearch(html) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('article').each((_, el) => {
    const card = $(el);
    const rawHref = card.find('a[href*="anime/"]').first().attr('href') || '';
    const slug = rawHref.match(/anime\/([^/?#]+)/i)?.[1];
    if (!slug || seen.has(slug)) return;
    seen.add(slug);

    const title = squash(card.find('h3').first().text() || card.find('img[alt]').first().attr('alt') || '');
    if (!title) return;
    const type = squash(card.find('figure a b, span.type, .badge').first().text());
    out.push({ slug, title, type, language: inferHenaojaraLanguage(slug, title) });
  });

  return out;
}

export function parseHenaojaraEpisodes(html) {
  try {
    const raw = readAssignedJson(html, 'eps');
    const rows = JSON.parse(raw || 'null');
    if (!Array.isArray(rows)) return [];
    return rows
      .map((row) => Number(Array.isArray(row) ? row[0] : row?.number))
      .filter((n) => Number.isInteger(n) && n >= 0);
  } catch {
    return [];
  }
}

export function parseHenaojaraEncryptedOptions(serverHtml, language = 'Subtitulado') {
  const $ = cheerio.load(String(serverHtml || ''));
  const out = [];
  $('li[encrypt]').each((_, el) => {
    const decoded = hexToUtf8($(el).attr('encrypt'));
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

export async function resolveHenaojaraStreams(meta, config = {}) {
  const baseUrl = String(config.henaojaraBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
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
    const searchUrl = new URL(`${baseUrl}/animes`);
    searchUrl.searchParams.set('buscar', query);
    const html = await fetchPage(searchUrl.href, baseUrl, pageTimeoutMs);
    if (!html) continue;

    for (const item of parseHenaojaraSearch(html)) {
      if (found.has(item.slug)) continue;
      const match = matchCandidate(item.title, info);
      if (!match) continue;
      const rank = typeRank(item.type, meta.type);
      if (rank < 0) continue;
      found.set(item.slug, { ...item, year: match.year, typeRank: rank, order: order++ });
    }
    if (found.size > 0) break;
  }

  // Prefer dubbed entries first (Latino -> Castellano -> Subtitulado) and merge up to 3 matching variants.
  const langPriority = { Latino: 3, Castellano: 2, Subtitulado: 1 };
  const candidates = [...found.values()].sort((a, b) => {
    const lp = (langPriority[b.language] || 0) - (langPriority[a.language] || 0);
    if (lp !== 0) return lp;
    if (a.typeRank !== b.typeRank) return b.typeRank - a.typeRank;
    return a.order - b.order;
  });

  const episodeNumber = isSeries ? meta.episode : 1;
  const collected = [];

  for (const candidate of candidates.slice(0, 3)) {
    const animeHtml = await fetchPage(`${baseUrl}/anime/${candidate.slug}`, baseUrl, pageTimeoutMs);
    if (animeHtml) {
      const eps = parseHenaojaraEpisodes(animeHtml);
      if (isSeries && eps.length > 0 && !eps.includes(episodeNumber)) continue;
      if (!isSeries && eps.length > 1) continue;
    }

    const epUrl = `${baseUrl}/ver/${candidate.slug}-${episodeNumber}`;
    const epHtml = await fetchPage(epUrl, baseUrl, pageTimeoutMs);
    if (!epHtml) continue;

    const $ = cheerio.load(epHtml);
    const encryptedToken = squash($('.opt').attr('data-encrypt'));
    if (!encryptedToken) continue;

    const hjRes = await fetchText(`${baseUrl}/hj`, {
      method: 'POST',
      headers: buildBrowserHeaders({
        Accept: '*/*',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: epUrl,
        Origin: baseUrl,
      }),
      body: `acc=opt&i=${encodeURIComponent(encryptedToken)}`,
      timeoutMs: pageTimeoutMs,
      retries: 0,
      dedupe: false,
    });
    if (!hjRes.ok || !hjRes.text) continue;

    const servers = parseHenaojaraEncryptedOptions(hjRes.text, candidate.language);
    if (servers.length === 0) continue;

    const resolved = await mapLimit(servers.slice(0, 6), 3, (server) =>
      resolveServer(server, { referer: epUrl, timeoutMs: embedTimeoutMs }),
    );
    collected.push(...fulfilledValues(resolved));
  }

  return toCandidates(collected, PROVIDER);
}
