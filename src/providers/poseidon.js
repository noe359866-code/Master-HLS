import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { buildApiHeaders, buildBrowserHeaders, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { detectQuality, isBlacklistedUrl } from '../utils/stream.js';
import { buildTitleQueries, normalizeTitle, scoreTitle } from '../utils/embeds.js';

const DEFAULT_BASE_URL = 'https://www.poseidonhd2.co';
const PROVIDER = 'PoseidonHD';

// PoseidonHD2 is a Next.js site (the same engine family as Cuevana3/Pelisplus).
// Movie pages live at /pelicula/{tmdbId}/{slug} and series at /serie/{tmdbId}/{slug};
// both embed a __NEXT_DATA__ script whose pageProps.thisMovie.videos /
// pageProps.episode.videos are grouped by audio language (latino / spanish /
// english). Each video has { cyberlocker, result, quality }; `result` points at
// player.poseidonhd2.co/player.php, which exposes `var url = '<real embed>'`
// (streamwish / voe / vidhide / filemoon / streamtape / dood…). The real embed is
// then resolved by the shared host extractors, exactly like the other providers.
//
// NOTE: the video embed hosts (streamwish/voe/…) serve a JS anti-bot challenge to
// known datacenter ASNs (e.g. GitHub Actions runners on Azure), so the live CI
// probe confirms the page/search/player chain but cannot pull the final media from
// the runner. The embed step reuses the same extractors as the production Cuevana3
// provider and resolves from the deployment egress.

const PLAYER_RE = /player\.poseidon|\/player\.php/i;
const EMBED_HOST_RE =
  /streamwish|hlswish|wishembed|wishfast|awish|vidhide|filelions|luluvdo|morencius|voe\.|voesx|\bvoe\b|filemoon|streamtape|strtape|strp2p|dood|mixdrop|uqload|okru|ok\.ru|yourupload|vimeos|vidmoly|vidguard/i;

const LANG_PRIORITY = { LAT: 0, CAST: 1, SUB: 2 };

/** Map a PoseidonHD audio-language key to the addon's LAT / CAST / SUB codes. */
export function poseidonLanguage(key) {
  const k = normalizeTitle(key);
  if (/latino|latinoamerica/.test(k) || k === 'lat') return 'LAT';
  if (/castellano|espanol|espana|spanish/.test(k) || k === 'es') return 'CAST';
  return 'SUB'; // english / ingles / subtitulado / original
}

/** Parse the Next.js __NEXT_DATA__ JSON blob from a PoseidonHD page. */
export function parsePoseidonNextData(html) {
  const m = String(html || '').match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

/** Extract movie/series detail links (with their TMDB id) from a search page. */
export function parsePoseidonSearch(html, baseUrl) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const m = href.match(/\/(pelicula|serie)\/(\d+)\/([a-z0-9-]+)/i);
    if (!m) return;
    const abs = resolveUrl(baseUrl, href);
    if (!abs || seen.has(abs)) return;
    seen.add(abs);
    out.push({
      type: m[1].toLowerCase() === 'pelicula' ? 'movie' : 'series',
      tmdbId: m[2],
      slug: m[3],
      url: abs,
      title: ($(el).attr('title') || $(el).text() || '').replace(/\s+/g, ' ').trim(),
    });
  });
  return out;
}

/** Pick the search result for this media: exact TMDB id first, then title score. */
export function pickPoseidonResult(results, media) {
  const want = media?.type === 'movie' ? 'movie' : 'series';
  const pool = (results || []).filter((r) => r.type === want);
  if (media?.tmdbId) {
    const byId = pool.find((r) => String(r.tmdbId) === String(media.tmdbId));
    if (byId) return byId;
  }
  let best = null;
  let bestScore = 0;
  for (const r of pool) {
    const s = scoreTitle(r.title, media);
    if (s > bestScore) {
      bestScore = s;
      best = r;
    }
  }
  return bestScore >= 90 ? best : null;
}

/** Read the per-language video map for a movie or episode page. */
export function poseidonVideos(data, type) {
  const pp = data?.props?.pageProps || {};
  const node = type === 'movie' ? pp.thisMovie : pp.episode;
  const videos = node?.videos;
  return videos && typeof videos === 'object' ? videos : null;
}

/** Build the episode page URL from a series detail URL: /serie/{id}/{slug}/temporada/{s}/episodio/{e}. */
export function poseidonEpisodePath(seriesUrl, season, episode) {
  const u = new URL(seriesUrl);
  const base = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${base}/temporada/${Number(season)}/episodio/${Number(episode)}`;
}

/**
 * Resolve a PoseidonHD player URL to the real embed URL.
 * player.php exposes `var url = '…'`. When that value is a relative token it is
 * POSTed to {origin}/r.php; an fs.{host} URL is resolved via fs.{host}/r.php?h=…
 * (mirrors the alfa/Kodi channel logic). Absolute embed URLs pass straight through.
 */
export async function resolvePoseidonEmbed(resultUrl, baseUrl, timeoutMs = 6500) {
  const url = String(resultUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  if (EMBED_HOST_RE.test(url) && !PLAYER_RE.test(url)) return url;

  const res = await fetchText(url, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs,
    retries: 0,
  });
  if (!res.ok || !res.text) return EMBED_HOST_RE.test(url) ? url : null;

  const m = res.text.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i);
  if (!m) return EMBED_HOST_RE.test(url) ? url : null;
  let real = m[1];

  if (!/^https?:\/\//i.test(real)) {
    const origin = getOrigin(res.url || url) || baseUrl;
    const post = await fetchText(`${origin}/r.php`, {
      method: 'POST',
      body: `data=${encodeURIComponent(real)}`,
      headers: buildApiHeaders({ Referer: res.url || url, 'Content-Type': 'application/x-www-form-urlencoded' }),
      timeoutMs,
      retries: 0,
    });
    if (post.ok) {
      const finalUrl = post.url && !/\/r\.php$/i.test(post.url) ? post.url : null;
      real = finalUrl || (post.text.match(/https?:\/\/[^\s'"<>]+/) || [])[0] || real;
    }
  }

  if (/^https?:\/\/fs\./i.test(real)) {
    const hid = (real.match(/[?&]h=([A-Za-z0-9]+)/) || [])[1];
    if (hid) {
      const fsOrigin = getOrigin(real);
      const post = await fetchText(`${fsOrigin}/r.php`, {
        method: 'POST',
        body: `h=${encodeURIComponent(hid)}`,
        headers: buildApiHeaders({ Referer: real, 'Content-Type': 'application/x-www-form-urlencoded' }),
        timeoutMs,
        retries: 0,
      });
      if (post.ok && post.url && !/\/r\.php$/i.test(post.url)) real = post.url;
    }
  }

  return /^https?:\/\//i.test(real) ? real : null;
}

export async function resolvePoseidonStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (
    media.type === 'series' &&
    (!Number.isInteger(media.season) || media.season < 1 || !Number.isInteger(media.episode) || media.episode < 1)
  ) {
    return [];
  }

  const baseUrl = String(config.poseidonBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const timeout = Math.min(config.providerTimeoutMs || 15_000, 6500);
  const queries = buildTitleQueries(media, 3).filter((q) => !/^(?:tt\d+|tmdb\s*\d+)$/i.test(q));
  if (!queries.length) return [];

  // Search → match by TMDB id (preferred) or title. PoseidonHD carries the TMDB id
  // in every detail URL, so an id match is exact even when titles are localized.
  let matched = null;
  for (const q of queries.slice(0, 3)) {
    const searchUrl = `${baseUrl}/search?${new URLSearchParams({ q })}`;
    const res = await fetchText(searchUrl, {
      headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
      timeoutMs: timeout,
      retries: 0,
    });
    const results = res.ok ? parsePoseidonSearch(res.text, baseUrl) : [];
    matched = pickPoseidonResult(results, media);
    observe?.({
      stage: 'search',
      format: 'html',
      requestedUrl: searchUrl,
      response: { ok: res.ok, status: res.status, error: res.error },
      entries: results.length,
      matched: Boolean(matched),
    });
    if (matched) break;
  }
  if (!matched) return [];

  const pageUrl = media.type === 'movie' ? matched.url : poseidonEpisodePath(matched.url, media.season, media.episode);
  const pageRes = await fetchText(pageUrl, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs: timeout,
    retries: 0,
  });
  const data = pageRes.ok ? parsePoseidonNextData(pageRes.text) : null;
  const videos = poseidonVideos(data, media.type);
  observe?.({
    stage: 'page',
    format: 'html',
    requestedUrl: pageUrl,
    response: { ok: pageRes.ok, status: pageRes.status, error: pageRes.error },
    matched: Boolean(videos),
  });
  if (!videos) return [];

  const embeds = [];
  for (const [langKey, list] of Object.entries(videos)) {
    if (!Array.isArray(list)) continue;
    const language = poseidonLanguage(langKey);
    for (const v of list) {
      if (!v || typeof v.result !== 'string' || !/^https?:\/\//i.test(v.result)) continue;
      if (isBlacklistedUrl(v.result)) continue;
      embeds.push({ result: v.result, language, cyberlocker: String(v.cyberlocker || ''), quality: String(v.quality || '') });
    }
  }
  if (!embeds.length) return [];

  // Resolve the most valuable audio first so LAT/CAST win the provider budget.
  embeds.sort((a, b) => (LANG_PRIORITY[a.language] ?? 3) - (LANG_PRIORITY[b.language] ?? 3));

  const seen = new Set();
  const groups = await mapLimit(embeds.slice(0, 6), 3, async (emb) => {
    const real = await resolvePoseidonEmbed(emb.result, baseUrl, timeout);
    if (!real || isBlacklistedUrl(real) || seen.has(real)) return [];
    seen.add(real);
    const referer = PLAYER_RE.test(emb.result) ? emb.result : `${baseUrl}/`;
    const extracted = await extractStreamsFromEmbed(real, {
      host: emb.cyberlocker,
      language: emb.language,
      referer,
      timeoutMs: timeout,
    });
    const fallbackQuality = detectQuality(real, emb.quality);
    return extracted.map((s) => ({ ...s, provider: PROVIDER, quality: s.quality || fallbackQuality }));
  });

  return fulfilledValues(groups);
}
