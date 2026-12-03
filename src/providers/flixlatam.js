import * as cheerio from 'cheerio';
import { extractMediaUrlsFromText, extractStreamsFromEmbed } from '../extractors/hosts.js';
import { extractAnubisChallenge, resolveEmbed69Html, solveAnubisChallenge } from '../utils/crypto.js';
import { buildTitleQueries } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText, getOrigin, readBodyCapped, resolveUrl, withHttpResponse } from '../utils/http.js';

const CUSTOM_ID_RE = /[?&]customid=([^&#"'\\s]+)/i;

function normalizeAscii(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function cleanSlugForMatch(slug) {
  // FlixLatam appends a random 6-char hash to new slugs (e.g. "dr-strange-2-Kb044Y").
  const stripped = String(slug || '').replace(/--?[A-Za-z0-9]{6}$/, '');
  return normalizeAscii(stripped);
}

/**
 * Normalize legacy xupalace / embed.php?customid=... URLs into embed69.org/f/<id>/.
 */
export function normalizeFlixLatamPlayerUrl(rawUrl, baseUrl) {
  const abs = resolveUrl(baseUrl, rawUrl);
  if (!abs) return null;
  const customId = abs.match(CUSTOM_ID_RE)?.[1];
  if (customId) return `https://embed69.org/f/${encodeURIComponent(customId)}/`;
  return abs;
}

/**
 * Fetch a player page (FlixLatam /vidurl/... or embed69.org/f/...), automatically
 * solving the Anubis Proof-of-Work challenge if present.
 */
export async function fetchEmbed69Page(url, { referer = '', timeoutMs = 8500 } = {}) {
  const cookies = new Map();
  const absorbCookies = (res) => {
    const list = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of list) {
      const pair = String(raw || '').split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  };
  const cookieHeader = () => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

  try {
    const first = await withHttpResponse(
      url,
      {
        headers: buildBrowserHeaders(referer ? { Referer: referer } : {}),
        timeoutMs,
        retries: 1,
      },
      async (res) => {
        absorbCookies(res);
        return {
          ok: res.ok,
          status: res.status,
          url: res.url || url,
          text: await readBodyCapped(res, 2_500_000),
        };
      },
    );

    const anubis = extractAnubisChallenge(first.text);
    if (!anubis) {
      return first.ok ? first : { ok: false, status: first.status, url: first.url, text: '' };
    }

    const started = Date.now();
    const solved = solveAnubisChallenge(anubis.randomData, anubis.difficulty);
    if (!solved) return { ok: false, status: first.status, url: first.url, text: '' };

    const targetUrl = new URL(first.url || url);
    const origin = getOrigin(targetUrl.href) || 'https://embed69.org';
    const redir = `${targetUrl.pathname}${targetUrl.search}`;
    const passUrl =
      `${origin}/.within.website/x/cmd/anubis/api/pass-challenge` +
      `?id=${encodeURIComponent(anubis.id)}` +
      `&response=${encodeURIComponent(solved.hash)}` +
      `&nonce=${solved.nonce}` +
      `&redir=${encodeURIComponent(redir)}` +
      `&elapsedTime=${Math.max(1, Date.now() - started)}`;

    await withHttpResponse(
      passUrl,
      {
        headers: buildBrowserHeaders({
          ...(referer ? { Referer: referer } : {}),
          ...(cookies.size > 0 ? { Cookie: cookieHeader() } : {}),
        }),
        redirect: 'manual',
        timeoutMs: Math.min(timeoutMs, 6000),
        retries: 0,
      },
      async (res) => {
        absorbCookies(res);
      },
    );

    if (cookies.size === 0) {
      return { ok: false, status: first.status, url: first.url, text: '' };
    }

    return await withHttpResponse(
      first.url || url,
      {
        headers: buildBrowserHeaders({
          ...(referer ? { Referer: referer } : {}),
          Cookie: cookieHeader(),
        }),
        timeoutMs,
        retries: 0,
      },
      async (res) => ({
        ok: res.ok,
        status: res.status,
        url: res.url || first.url || url,
        text: res.ok ? await readBodyCapped(res, 2_500_000) : '',
      }),
    );
  } catch {
    return { ok: false, status: 0, url, text: '' };
  }
}

function buildVidurlCandidates(baseUrl, meta) {
  const urls = [];
  if (meta?.imdbId && /^tt\d{5,12}$/i.test(meta.imdbId)) {
    const imdb = meta.imdbId;
    if (meta.type === 'series') {
      const epPad = String(meta.episode).padStart(2, '0');
      urls.push({
        url: `${baseUrl}/vidurl/${imdb}-${meta.season}x${epPad}/`,
        referer: `${baseUrl}/serie/x`,
      });
      if (String(meta.episode) !== epPad) {
        urls.push({
          url: `${baseUrl}/vidurl/${imdb}-${meta.season}x${meta.episode}/`,
          referer: `${baseUrl}/serie/x`,
        });
      }
      urls.push({
        url: `https://embed69.org/f/${imdb}-${meta.season}x${epPad}/`,
        referer: `${baseUrl}/`,
      });
    } else {
      urls.push({
        url: `${baseUrl}/vidurl/${imdb}/`,
        referer: `${baseUrl}/pelicula/x`,
      });
      urls.push({
        url: `https://embed69.org/f/${imdb}/`,
        referer: `${baseUrl}/`,
      });
    }
  }
  return urls;
}

export function extractFlixLatamPlayerIframes(html, pageUrl) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('iframe[src], iframe[data-src]').each((_, el) => {
    const raw = $(el).attr('src') || $(el).attr('data-src') || '';
    if (!/\/vidurl\/|embed69\.org|xupalace\.org|embed\.php\?customid=/i.test(raw)) return;
    const normalized = normalizeFlixLatamPlayerUrl(raw, pageUrl);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  });

  return out;
}

async function resolveFromPlayerHtml(html, pageUrl, timeoutMs) {
  const servers = resolveEmbed69Html(html);

  // Check if page embeds an embed69 / xupalace / vidurl iframe
  if (servers.length === 0) {
    for (const iframeUrl of extractFlixLatamPlayerIframes(html, pageUrl).slice(0, 2)) {
      if (iframeUrl === pageUrl) continue;
      const sub = await fetchEmbed69Page(iframeUrl, {
        referer: pageUrl,
        timeoutMs: Math.min(timeoutMs, 8000),
      });
      if (sub.ok && sub.text) {
        servers.push(...resolveEmbed69Html(sub.text));
        if (servers.length > 0) break;
      }
    }
  }

  // Fallback: direct .m3u8 / .mp4 if present on player page
  if (servers.length === 0) {
    const direct = extractMediaUrlsFromText(html, pageUrl);
    if (direct.length > 0) {
      return direct.map((d) => ({
        url: d.url,
        format: d.format,
        provider: 'FlixLatam',
        host: 'FlixLatam',
        language: 'LAT',
        quality: d.quality,
        headers: { Referer: pageUrl },
        subtitles: [],
      }));
    }
    return [];
  }

  // Filter out unsupported hosts like mega.nz before making network calls
  const candidateServers = servers
    .filter((s) => !/mega\.nz|mediafire\.com|1fichier|uptobox/i.test(`${s.host} ${s.url}`))
    .slice(0, 12);

  const extracted = await Promise.allSettled(
    candidateServers.map((s) =>
      extractStreamsFromEmbed(s.url, {
        host: s.host,
        language: s.language || 'LAT',
        referer: pageUrl,
        timeoutMs: 7500,
      }),
    ),
  );

  const out = [];
  const seen = new Set();
  for (const res of extracted) {
    if (res.status !== 'fulfilled') continue;
    for (const item of res.value) {
      if (!item?.url || seen.has(item.url)) continue;
      seen.add(item.url);
      out.push({
        ...item,
        provider: 'FlixLatam',
      });
    }
  }
  return out;
}

export function parseFlixLatamSearch(html, baseUrl, type = 'movie') {
  const $ = cheerio.load(String(html || ''));
  const targetPrefixes = type === 'series' ? ['/serie/', '/anime/'] : ['/pelicula/'];
  const items = [];
  const seen = new Set();

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const resolved = resolveUrl(baseUrl, href);
    if (!resolved) return;

    let itemUrl;
    try {
      itemUrl = new URL(resolved);
    } catch {
      return;
    }

    // Strip episode hash fragments (e.g. #s1-e1) and skip direct episode paths
    itemUrl.hash = '';
    itemUrl.search = '';
    if (/\/temporada\/\d+\/capitulo\/\d+/i.test(itemUrl.pathname)) return;

    const matchedPrefix = targetPrefixes.find((p) => itemUrl.pathname.startsWith(p));
    if (!matchedPrefix) return;

    const slug = itemUrl.pathname.slice(matchedPrefix.length).replace(/\/+$/, '');
    if (!slug || slug.includes('/')) return;

    const canonical = itemUrl.href;
    const card = $(el).closest('article, .item, li');
    const scope = card.length ? card : $(el).parent();
    const heading =
      $(el).find('h2, h3').first().text().trim() ||
      scope.find('h2 a, h3 a, h2, h3').first().text().trim();
    const imgAlt = ($(el).find('img').attr('alt') || scope.find('img').attr('alt') || '')
      .replace(/^Ver\s+|\s+online$/gi, '')
      .replace(/\s+T\d+E\d+$/i, '')
      .trim();
    const rawText = $(el).text().replace(/^Ver\s+|\s+online$/gi, '').trim();
    const title = heading || imgAlt || rawText;
    if (!title) return;

    const yearSource = card.length ? card.text() : scope.parent().text();
    const yearMatch = yearSource.match(/(?:^|\D)(19\d{2}|20\d{2})(?=$|\D)/);
    const year = yearMatch ? Number(yearMatch[1]) : null;

    if (seen.has(canonical)) return;
    seen.add(canonical);
    items.push({ url: canonical, slug, title, year });
  });

  return items;
}

async function searchFlixLatamSlugUrl(baseUrl, meta, timeoutMs) {
  const queries = buildTitleQueries(meta, 3);

  for (const q of queries) {
    const normQuery = normalizeAscii(q);
    if (!normQuery) continue;
    // Current FlixLatam search is /search?s=<query>; keep /?s=<query> as legacy fallback.
    const searchUrls = [
      `${baseUrl}/search?s=${encodeURIComponent(q)}`,
      `${baseUrl}/?s=${encodeURIComponent(q)}`,
    ];

    for (const searchUrl of searchUrls) {
      const res = await fetchText(searchUrl, {
        headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
        timeoutMs: Math.min(timeoutMs, 7000),
        retries: 0,
      });
      if (!res.ok || !res.text) continue;

      const searchOrigin = getOrigin(res.url || searchUrl) || baseUrl;
      const items = parseFlixLatamSearch(res.text, res.url || searchUrl, meta.type).filter(
        (it) => getOrigin(it.url) === searchOrigin,
      );

      let bestUrl = null;
      let bestScore = 0;

      for (const item of items) {
        const normItem = normalizeAscii(item.title);
        const normSlug = cleanSlugForMatch(item.slug);
        let score = 0;

        if (normItem === normQuery || normSlug === normQuery) score += 100;
        else if (
          (normItem && (normItem.includes(normQuery) || normQuery.includes(normItem))) ||
          (normSlug && (normSlug.includes(normQuery) || normQuery.includes(normSlug)))
        ) {
          score += 60;
        }
        if (score === 0) continue;

        if (meta.year && item.year) {
          if (item.year === Number(meta.year)) score += 25;
          else if (Math.abs(item.year - Number(meta.year)) >= 3) score -= 20;
        }

        if (score > bestScore) {
          bestScore = score;
          bestUrl = item.url;
        }
      }

      if (bestUrl && bestScore >= 60) {
        return bestUrl;
      }
    }
  }
  return null;
}

function findMatchingVidPath(html, media) {
  // 1. Check dedicated player iframes first (including xupalace / embed69 / vidurl)
  const $ = cheerio.load(String(html || ''));
  for (const el of $('iframe[src], iframe[data-src]').toArray()) {
    const src = $(el).attr('src') || $(el).attr('data-src') || '';
    const vidMatch = src.match(/(\/vidurl\/(tt\d{5,12})(?:-(\d+)x(\d+))?)(?=[/?#\s"'<>]|$)/i);
    if (vidMatch) {
      const [, path, imdbId, season, episode] = vidMatch;
      if (media.imdbId && imdbId.toLowerCase() !== media.imdbId.toLowerCase()) continue;
      if (media.type === 'series') {
        if (Number(season) !== media.season || Number(episode) !== media.episode) continue;
      } else if (season !== undefined) {
        continue;
      }
      return `${path}/`;
    }
    if (/embed69\.org\/f\/|xupalace\.org|embed\.php\?customid=/i.test(src)) {
      return src;
    }
  }

  // 2. Scan raw HTML for matching /vidurl/tt... paths
  for (const match of String(html || '').matchAll(/(\/vidurl\/(tt\d{5,12})(?:-(\d+)x(\d+))?)(?=[/?#\s"'<>]|$)/gi)) {
    const [, path, imdbId, season, episode] = match;
    if (media.imdbId && imdbId.toLowerCase() !== media.imdbId.toLowerCase()) continue;
    if (media.type === 'series') {
      if (Number(season) !== media.season || Number(episode) !== media.episode) continue;
    } else if (season !== undefined) {
      continue;
    }
    return `${path}/`;
  }
  return null;
}

export async function resolveFlixLatamStreams(meta, config = {}) {
  const baseUrl = String(config.flixlatamBaseUrl || 'https://flixlatam.com').replace(/\/+$/, '');
  if (
    meta.type === 'series' &&
    (!Number.isInteger(meta.season) || meta.season < 0 || !Number.isInteger(meta.episode) || meta.episode < 1)
  ) {
    return [];
  }
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);

  // 1. Direct /vidurl/{imdbId}/ and embed69.org/f/{imdbId}/ (with Anubis + LINK_CHALLENGE support)
  for (const candidate of buildVidurlCandidates(baseUrl, meta)) {
    const res = await fetchEmbed69Page(candidate.url, {
      referer: candidate.referer,
      timeoutMs: Math.min(timeoutMs, 8500),
    });
    if (!res.ok || !res.text) continue;

    const streams = await resolveFromPlayerHtml(res.text, res.url || candidate.url, timeoutMs);
    if (streams.length > 0) return streams;
  }

  // 2. Fallback: search FlixLatam (/search?s=...) and open movie/episode page
  const pageUrl = await searchFlixLatamSlugUrl(baseUrl, meta, timeoutMs);
  if (!pageUrl) return [];

  const targetPage = new URL(pageUrl);
  if (meta.type === 'series') {
    targetPage.pathname = `${targetPage.pathname.replace(/\/+$/, '')}/temporada/${meta.season}/capitulo/${meta.episode}`;
    targetPage.search = '';
    targetPage.hash = '';
  }
  const targetPageUrl = targetPage.href;

  const pageRes = await fetchText(targetPageUrl, {
    headers: buildBrowserHeaders({ Referer: pageUrl }),
    timeoutMs: Math.min(timeoutMs, 8000),
  });
  if (!pageRes.ok || !pageRes.text) return [];

  const finalPage = pageRes.url || targetPageUrl;
  // A detail page can contain links to other episodes or related titles.
  const vidPath = findMatchingVidPath(pageRes.text, meta);
  if (vidPath) {
    const vidUrl = normalizeFlixLatamPlayerUrl(vidPath, finalPage);
    if (vidUrl) {
      const vidRes = await fetchEmbed69Page(vidUrl, {
        referer: finalPage,
        timeoutMs: Math.min(timeoutMs, 8000),
      });
      if (vidRes.ok && vidRes.text) {
        const streams = await resolveFromPlayerHtml(vidRes.text, vidRes.url || vidUrl, timeoutMs);
        if (streams.length > 0) return streams;
      }
    }
  }

  return resolveFromPlayerHtml(pageRes.text, finalPage, timeoutMs);
}
