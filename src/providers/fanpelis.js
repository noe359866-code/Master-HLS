import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { detectQuality, isBlacklistedUrl } from '../utils/stream.js';
import { normalizeVideoAppUrl, resolveVideoAppPlayer } from './videoapp.js';

const BASE_URL = 'https://fanpelis.to';
const VIDEOAPP_HOST_RE = /^(?:www\.)?(?:videoapp\.(?:mov|zip|lat|org|site)|videoapi\.la)$/i;
const UNSUPPORTED_HOST_RE = /mega\.nz|mediafire\.com|1fichier|uptobox|^magnet:/i;

function normalizeFanPelisLanguage(rawLang = '') {
  const plain = String(rawLang || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!plain) return 'No identificado';
  if (/dual|multi/.test(plain) || (/latino/.test(plain) && /ingles|english/.test(plain))) return 'DUAL';
  if (/castellano|\bespana\b|\besp\b/.test(plain)) return 'CAST';
  if (/subtitulad|\bsub\b|vose/.test(plain) && !/dual|latino/.test(plain)) return 'SUB';
  if (/\b(?:english|ingles|eng|en)\b/.test(plain)) return 'ENG';
  if (/\b(?:latino|latam|lat|espanol)\b/.test(plain)) return 'LAT';
  return 'No identificado';
}

function extractApiYear(post) {
  const raw = `${post?.release_date || ''} ${post?.title || ''}`;
  const m = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

export function pickFanPelisApiPost(posts, meta) {
  if (!Array.isArray(posts)) return null;
  const allowedTypes = meta.type === 'movie' ? ['movies'] : ['tvshows', 'animes'];

  let best = null;
  let bestScore = 0;

  for (const post of posts) {
    if (!post || !post._id || !allowedTypes.includes(String(post.type || '').toLowerCase())) continue;

    const cleanTitle = String(post.title || '').replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '').trim();
    const origTitle = String(post.original_title || '').trim();
    const titleScore = Math.max(
      cleanTitle ? scoreTitle(cleanTitle, meta) : 0,
      origTitle ? scoreTitle(origTitle, meta) : 0,
    );
    if (titleScore < 55) continue;

    let score = titleScore;
    const postYear = extractApiYear(post);
    if (meta.year && postYear) {
      const diff = Math.abs(Number(meta.year) - postYear);
      if (diff === 0) score += 25;
      else if (diff >= 3) score -= 30;
    }

    if (score > bestScore) {
      bestScore = score;
      best = post;
    }
  }

  return bestScore >= 60 ? best : null;
}

/**
 * Pick matching episode entries from `/api/rest/episodes?post_id=<id>`,
 * ordering the canonical slug first and `-2` mirror reuploads second.
 */
export function pickFanPelisApiEpisodes(episodes, meta) {
  if (!Array.isArray(episodes)) return [];
  const s = Number(meta.season);
  const e = Number(meta.episode);
  if (!Number.isInteger(s) || !Number.isInteger(e)) return [];

  const matches = episodes.filter((ep) => {
    if (!ep || !ep._id) return false;
    if (Number(ep.season_number) !== s || Number(ep.episode_number) !== e) return false;
    // The API request is already scoped by post_id (its local catalog ID).
    // `show_id` is a site-side relation, not necessarily a TMDB ID.
    return true;
  });

  return matches.sort((a, b) => {
    const aMirror = /-\d+$/.test(String(a.slug || '').replace(new RegExp(`-episodio-${e}`), ''));
    const bMirror = /-\d+$/.test(String(b.slug || '').replace(new RegExp(`-episodio-${e}`), ''));
    if (aMirror !== bMirror) return aMirror ? 1 : -1;
    return Number(a._id) - Number(b._id);
  });
}

/** Parse FanPelis search/catalog cards into { url, title, year, type }. */
export function parseFanPelisCards(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(String(html || ''));
  const results = [];
  const seen = new Set();

  $('a[href*="peliculas/"], a[href*="series/"], a[href*="animes/"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href || seen.has(href)) return;
    const path = new URL(href).pathname;
    const kind = path.match(/^\/(peliculas|series|animes)\/[^/]+\/?$/i)?.[1];
    if (!kind) return;

    const card = $(el).closest('article, .card, li');
    const title =
      $(el).find('h2, h3, h4, .title').first().text().trim() ||
      $(el).attr('title')?.trim() ||
      $(el).find('img').attr('alt')?.trim() ||
      $(el).text().trim();
    if (!title) return;
    seen.add(href);

    const yearMatch = `${title} ${$(el).text()} ${card.text()} ${href}`.match(/\b(19\d{2}|20\d{2})\b/);
    const type = kind.toLowerCase() === 'peliculas' ? 'movie' : 'series';
    results.push({
      url: href,
      title: title.replace(/\s*\(\d{4}\)\s*$/, '').trim(),
      year: yearMatch ? Number(yearMatch[1]) : null,
      type,
    });
  });

  return results;
}

function scoreCard(card, meta) {
  if (card.type !== meta.type) return -1;
  let score = scoreTitle(card.title, meta);
  if (score < 40) return score;
  if (meta.year && card.year) {
    const diff = Math.abs(Number(meta.year) - card.year);
    if (diff === 0) score += 25;
    else if (diff >= 3) score -= 30;
  }
  return score;
}

/** Find all matching episode links (including `-2` reuploads) on a series page for season/episode. */
export function findFanPelisEpisodes(html, baseUrl, season, episode) {
  const s = Number(season);
  const e = Number(episode);
  if (season == null || !Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < 1) return [];

  const $ = cheerio.load(String(html || ''));
  const matches = [];
  const seen = new Set();

  $('a[href*="episodio/"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href'));
    if (!href || seen.has(href)) return;
    const path = new URL(href).pathname;
    if (!/^\/episodio\//i.test(path)) return;
    const slugSeason = path.match(/(?:^|[/-])temporada-(\d+)(?=[/-]|$)/i)?.[1];
    // Support both `-episodio-3` and FanPelis mirror reuploads like `-episodio-3-2`,
    // while still rejecting `-episodio-30`.
    const epMatch = path.match(/-episodio-(\d+)(?:-([2-9]))?(?=\/|$)/i);
    const slugEpisode = epMatch?.[1];
    const isMirrorSuffix = Boolean(epMatch?.[2]);
    if (slugSeason != null && Number(slugSeason) !== s) return;
    if (slugEpisode != null && Number(slugEpisode) !== e) return;
    if (slugEpisode == null && /-episodio-\d+/i.test(path)) return;

    const text = $(el).text().trim();
    const fullLabel = text.match(/\b(\d+)\s*x\s*(\d+)\b/i) || text.match(/\bT\s*(\d+)\s*E\s*(\d+)\b/i);
    const shortLabel = text.match(/\b(?:episodio|EP)\s*\|?\s*(\d+)\b/i);
    let score = 0;
    if (slugSeason != null && slugEpisode != null) score = isMirrorSuffix ? 2.5 : 3;
    else if (fullLabel && Number(fullLabel[1]) === s && Number(fullLabel[2]) === e) score = 2;
    else if (!fullLabel && slugSeason != null && Number(shortLabel?.[1]) === e) score = 1;
    if (score > 0) {
      seen.add(href);
      matches.push({ href, score });
    }
  });

  return matches.sort((a, b) => b.score - a.score).map((m) => m.href);
}

/** Find the best matching episode link on a series page for season/episode. */
export function findFanPelisEpisode(html, baseUrl, season, episode) {
  return findFanPelisEpisodes(html, baseUrl, season, episode)[0] || null;
}

async function extractFanPelisEmbedStreams(embed, { baseUrl, videoappBaseUrl, timeoutMs }) {
  const rawUrl = normalizeVideoAppUrl(embed?.url || '', videoappBaseUrl);
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl) || isBlacklistedUrl(rawUrl) || UNSUPPORTED_HOST_RE.test(rawUrl)) {
    return [];
  }

  const language = normalizeFanPelisLanguage(embed?.lang || embed?.language);
  const quality = detectQuality(rawUrl, embed?.quality || '');

  let isVideoApp = false;
  try {
    isVideoApp = VIDEOAPP_HOST_RE.test(new URL(rawUrl).hostname);
  } catch {
    isVideoApp = false;
  }

  if (isVideoApp) {
    const vaStreams = await resolveVideoAppPlayer(rawUrl, {
      provider: 'FanPelis',
      referer: `${baseUrl}/`,
      videoappBaseUrl,
      timeoutMs: Math.min(timeoutMs, 7500),
    });
    return vaStreams.map((s) => ({
      ...s,
      provider: 'FanPelis',
      host: s.host || 'VideoApp',
      language: s.language && s.language !== 'No identificado' ? s.language : language,
      quality: s.quality || quality || '',
    }));
  }

  const streams = await extractStreamsFromEmbed(rawUrl, {
    language,
    referer: `${baseUrl}/`,
    timeoutMs: Math.min(timeoutMs, 8000),
  });
  return streams.map((s) => ({
    ...s,
    provider: 'FanPelis',
    language: s.language && s.language !== 'No identificado' ? s.language : language,
    quality: s.quality || quality || '',
  }));
}

async function resolveFanPelisRestApi(meta, config, baseUrl, queries, timeoutMs, observe) {
  let activeBase = baseUrl;
  let apiUrl = String(config.fanpelisApiUrl || `${activeBase}/api/rest`).replace(/\/+$/, '');
  const postType = meta.type === 'movie' ? 'movies' : 'tvshows,animes';
  const getHeaders = () => buildApiHeaders({ Referer: `${activeBase}/` });

  let apiAvailable = false;
  let matchedPost = null;

  for (const query of queries) {
    const searchUrl = `${apiUrl}/search?${new URLSearchParams({
      query,
      page: '1',
      post_type: postType,
      posts_per_page: '16',
    })}`;
    const res = await fetchJson(searchUrl, {
      headers: getHeaders(),
      timeoutMs: Math.min(timeoutMs, 6000),
      retries: 0,
    });
    const posts = Array.isArray(res.data?.data?.posts) ? res.data.data.posts : [];
    const candidate = res.ok ? pickFanPelisApiPost(posts, meta) : null;
    observe?.({ stage: 'search', format: 'json', requestedUrl: searchUrl, response: res,
      entries: posts.length, matched: Boolean(candidate) });

    // A 404/HTML at the final mirror still tells us where HTML fallback and
    // relative card links belong. An explicit API override stays separate.
    const redirectedOrigin = res.url ? getOrigin(res.url) : '';
    if (!config.fanpelisApiUrl && redirectedOrigin && redirectedOrigin !== activeBase) {
      activeBase = redirectedOrigin;
      apiUrl = `${activeBase}/api/rest`;
    }
    if (res.ok && res.data && typeof res.data === 'object') {
      apiAvailable = true;
      if (candidate) {
        matchedPost = candidate;
        break;
      }
    } else if (!apiAvailable) {
      // Endpoint `/api/rest/search` is not available on this host; fall back to HTML immediately
      return { apiAvailable: false, streams: [], baseUrl: activeBase };
    }
  }

  if (!matchedPost) return { apiAvailable, streams: [], baseUrl: activeBase };

  let targetPostIds = [matchedPost._id];
  if (meta.type === 'series') {
    if (!(Number.isInteger(meta.season) && Number.isInteger(meta.episode))) {
      return { apiAvailable, streams: [], baseUrl: activeBase };
    }
    const epUrl = `${apiUrl}/episodes?${new URLSearchParams({ post_id: String(matchedPost._id) })}`;
    const epRes = await fetchJson(epUrl, {
      headers: getHeaders(),
      timeoutMs: Math.min(timeoutMs, 6500),
      retries: 1,
    });
    const epList = Array.isArray(epRes.data?.data) ? epRes.data.data : [];
    const matchedEps = pickFanPelisApiEpisodes(epList, meta);
    observe?.({ stage: 'episode', format: 'json', requestedUrl: epUrl, response: epRes,
      entries: epList.length, matched: matchedEps.length > 0 });
    if (!matchedEps.length) return { apiAvailable, streams: [], baseUrl: activeBase };
    targetPostIds = matchedEps.slice(0, 2).map((ep) => ep._id);
  }

  const collectedEmbeds = [];
  const seenEmbedUrls = new Set();

  for (const postId of targetPostIds) {
    const playerUrl = `${apiUrl}/player?${new URLSearchParams({ post_id: String(postId), _any: '1' })}`;
    const playerRes = await fetchJson(playerUrl, {
      headers: getHeaders(),
      timeoutMs: Math.min(timeoutMs, 6500),
      retries: 1,
    });
    const embeds = Array.isArray(playerRes.data?.data?.embeds) ? playerRes.data.data.embeds : [];
    observe?.({ stage: 'player', format: 'json', requestedUrl: playerUrl, response: playerRes,
      entries: embeds.length, matched: embeds.length > 0 });
    for (const emb of embeds) {
      const url = String(emb?.url || '').trim();
      if (!url || seenEmbedUrls.has(url)) continue;
      seenEmbedUrls.add(url);
      collectedEmbeds.push(emb);
    }
  }

  if (!collectedEmbeds.length) return { apiAvailable, streams: [], baseUrl: activeBase };

  const groups = await mapLimit(collectedEmbeds.slice(0, 6), 3, (emb) =>
    extractFanPelisEmbedStreams(emb, {
      baseUrl: activeBase,
      videoappBaseUrl: config.videoappBaseUrl,
      timeoutMs,
    }),
  );

  return { apiAvailable, streams: fulfilledValues(groups), baseUrl: activeBase };
}

export async function resolveFanPelisStreams(meta, config = {}, { observe } = {}) {
  if (!meta || !['movie', 'series'].includes(meta.type)) return [];
  const baseUrl = String(config.fanpelisBaseUrl || BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  if (meta.type === 'series' && (
    !Number.isSafeInteger(meta.season) || meta.season < 0 ||
    !Number.isSafeInteger(meta.episode) || meta.episode < 1
  )) {
    return [];
  }

  const queries = buildTitleQueries(meta, 3);
  if (!queries.length) return [];

  // 1. Fast JSON API (`/api/rest/search` -> `/api/rest/episodes` -> `/api/rest/player`)
  const apiResult = await resolveFanPelisRestApi(meta, config, baseUrl, queries, timeoutMs, observe);
  if (apiResult.streams.length > 0) return apiResult.streams;

  // 2. HTML fallback (`/?s=...` -> card page -> episode page -> embedded players)
  const htmlBaseUrl = apiResult.baseUrl || baseUrl;
  const headers = buildBrowserHeaders({ Referer: `${htmlBaseUrl}/` });
  let best = null;
  let bestScore = 0;
  for (const q of queries) {
    const searchUrl = `${htmlBaseUrl}/?s=${encodeURIComponent(q)}`;
    const res = await fetchText(searchUrl, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7500),
      retries: 1,
    });
    const cards = res.ok && res.text ? parseFanPelisCards(res.text, res.url || htmlBaseUrl) : [];
    for (const card of cards) {
      const score = scoreCard(card, meta);
      if (score > bestScore) {
        bestScore = score;
        best = card;
      }
    }
    observe?.({ stage: 'search', format: 'html', requestedUrl: searchUrl, response: res,
      entries: cards.length, matched: bestScore >= 60 });
    if (bestScore >= 120) break;
  }
  if (!best || bestScore < 60) return [];

  let targetUrls = [best.url];
  if (meta.type === 'series') {
    const seriesRes = await fetchText(best.url, { headers, timeoutMs: Math.min(timeoutMs, 8000) });
    targetUrls = seriesRes.ok && seriesRes.text
      ? findFanPelisEpisodes(seriesRes.text, seriesRes.url || best.url, meta.season, meta.episode).slice(0, 2)
      : [];
    observe?.({ stage: 'episode', format: 'html', requestedUrl: best.url, response: seriesRes,
      matched: targetUrls.length > 0 });
    if (!targetUrls.length) return [];
  }

  for (const targetUrl of targetUrls) {
    const pageRes = await fetchText(targetUrl, {
      headers: buildBrowserHeaders({ Referer: best.url }),
      timeoutMs: Math.min(timeoutMs, 8500),
    });
    const streams = pageRes.ok && pageRes.text
      ? await resolvePageStreams(pageRes.text, pageRes.url || targetUrl, {
        provider: 'FanPelis',
        language: 'No identificado',
        referer: pageRes.url || targetUrl,
        timeoutMs: Math.min(timeoutMs, 8000),
        maxEmbeds: 6,
      }) : [];
    observe?.({ stage: 'detail', format: 'html', requestedUrl: targetUrl, response: pageRes,
      matched: streams.length > 0 });
    if (streams.length > 0) return streams;
  }

  return [];
}
