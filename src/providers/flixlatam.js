import * as cheerio from 'cheerio';
import { extractMediaUrlsFromText, extractStreamsFromEmbed } from '../extractors/hosts.js';
import { extractAnubisChallenge, resolveEmbed69Html, solveAnubisChallengeAsync } from '../utils/crypto.js';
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
    const solved = await solveAnubisChallengeAsync(anubis.randomData, anubis.difficulty);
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
      // Prioritize live embed69 mirror first; /vidurl/ on flixlatam.com frequently returns 404.
      urls.push({
        url: `https://embed69.org/f/${imdb}-${meta.season}x${epPad}/`,
        referer: `${baseUrl}/`,
      });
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
    } else {
      urls.push({
        url: `https://embed69.org/f/${imdb}/`,
        referer: `${baseUrl}/`,
      });
      urls.push({
        url: `${baseUrl}/vidurl/${imdb}/`,
        referer: `${baseUrl}/pelicula/x`,
      });
    }
  }
  return urls;
}

const PLAYER_IFRAME_SKIP_RE = /^(?:about:|javascript:|data:|mailto:|#)|(?:youtube\.com|youtu\.be|vimeo\.com|google\.com\/recaptcha|googletagmanager\.com|facebook\.com|twitter\.com)/i;
const EMBED_CONTAINER_RE = /\/vidurl\/|embed69\.(?:org|moe|com|net)|xupalace\.(?:org|com)|embed\.php\?customid=/i;
const UNSUPPORTED_SERVER_RE = /mega\.nz|mediafire\.com|1fichier|uptobox|\bdownload\b/i;

function iframeSource($, el) {
  const node = $(el);
  for (const attr of ['data-src', 'data-lazy-src', 'data-litespeed-src', 'src']) {
    const value = String(node.attr(attr) || '').trim();
    if (value && !PLAYER_IFRAME_SKIP_RE.test(value)) return value;
  }
  return '';
}

function inferHostFromUrl(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').split('.')[0] || 'Direct';
  } catch {
    return 'Direct';
  }
}

function scoreFlixLatamServer(server) {
  const key = `${server?.host || ''} ${server?.url || ''}`.toLowerCase();
  if (/\b(?:voe|vox)\b/.test(key)) return 100;
  if (/vimeos|lamovie/.test(key)) return 95;
  if (/filemoon|byse/.test(key)) return 90;
  if (/streamwish|embedwish|hglink|cybervynx|dumbalag|wishfast/.test(key)) return 85;
  if (/vidhide|morencius|mivalyo|dinisglows|ryderjet|peytonepre/.test(key)) return 82;
  if (/lulustream|luluvdo|lulu\.st/.test(key)) return 75;
  if (/vidguard|listeamed|bembed/.test(key)) return 70;
  if (/dood|do7go|ds2play/.test(key)) return 65;
  if (/mixdrop/.test(key)) return 60;
  if (/streamtape|strtape/.test(key)) return 55;
  if (/uqload|yourupload|ok\.ru|okru|mp4upload/.test(key)) return 50;
  if (/waaw|netu|hqq/.test(key)) return 10;
  return 40;
}

export function extractFlixLatamPlayerIframes(html, pageUrl) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  const pushRaw = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean || PLAYER_IFRAME_SKIP_RE.test(clean)) return;
    const normalized = normalizeFlixLatamPlayerUrl(clean, pageUrl);
    if (!normalized || PLAYER_IFRAME_SKIP_RE.test(normalized) || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };

  // 1. Primary DooPlay / FlixLatam player frames (`div.pframe iframe`, e.g. Embed69 + Moe tabs)
  $(
    'div.pframe iframe[src], div.pframe iframe[data-src], div.pframe iframe[data-lazy-src], .dooplay_player iframe[src], .dooplay_player iframe[data-src], .dooplay_player iframe[data-lazy-src], #playcontainer iframe[src], #playcontainer iframe[data-src], #playcontainer iframe[data-lazy-src]',
  ).each((_, el) => {
    pushRaw(iframeSource($, el));
  });

  // 2. Any other known Embed69 / Xupalace / /vidurl/ iframe outside related-titles blocks
  $('iframe[src], iframe[data-src], iframe[data-lazy-src], iframe[data-litespeed-src]').each((_, el) => {
    if ($(el).closest('#single_relacionados, .srelacionados').length > 0) return;
    const raw = iframeSource($, el);
    if (!EMBED_CONTAINER_RE.test(raw)) return;
    pushRaw(raw);
  });

  return out;
}

function extractDirectChildIframes(html, iframePageUrl) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('iframe[src], iframe[data-src], iframe[data-lazy-src], iframe[data-litespeed-src]').each((_, el) => {
    const raw = iframeSource($, el);
    if (!raw || PLAYER_IFRAME_SKIP_RE.test(raw)) return;
    const normalized = normalizeFlixLatamPlayerUrl(raw, iframePageUrl);
    if (!normalized || normalized === iframePageUrl || PLAYER_IFRAME_SKIP_RE.test(normalized) || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    out.push(normalized);
  });

  return out;
}

async function resolveFromPlayerHtml(html, pageUrl, timeoutMs, { skipUrls = new Set() } = {}) {
  const servers = [];
  const seenServers = new Set();
  const pushServers = (list) => {
    for (const s of list) {
      if (!s?.url || seenServers.has(s.url)) continue;
      seenServers.add(s.url);
      servers.push(s);
    }
  };

  pushServers(await resolveEmbed69Html(html, pageUrl));

  // Check player iframes (`div.pframe iframe`, Embed69, Moe, Xupalace, /vidurl/)
  if (servers.length === 0) {
    const iframeUrls = extractFlixLatamPlayerIframes(html, pageUrl)
      .filter((u) => u !== pageUrl && !skipUrls.has(u))
      .slice(0, 3);

    const iframeResults = await Promise.allSettled(
      iframeUrls.map(async (iframeUrl) => {
        const sub = await fetchEmbed69Page(iframeUrl, {
          referer: pageUrl,
          timeoutMs: Math.min(timeoutMs, 8000),
        });
        if (!sub.ok || !sub.text) return [];

        const subUrl = sub.url || iframeUrl;
        const parsed = await resolveEmbed69Html(sub.text, subUrl);
        if (parsed.length > 0) return parsed;

        // Case 3 (StreamFlix FlixLatamProvider): Direct child <iframe> inside intermediate player
        const childIframes = extractDirectChildIframes(sub.text, subUrl).slice(0, 3);
        const childServers = [];
        for (const childUrl of childIframes) {
          if (EMBED_CONTAINER_RE.test(childUrl) && childUrl !== subUrl && !skipUrls.has(childUrl)) {
            const nested = await fetchEmbed69Page(childUrl, {
              referer: subUrl,
              timeoutMs: Math.min(timeoutMs, 6500),
            });
            if (nested.ok && nested.text) {
              childServers.push(...await resolveEmbed69Html(nested.text, nested.url || childUrl));
              continue;
            }
          }
          childServers.push({
            url: childUrl,
            host: inferHostFromUrl(childUrl),
            language: 'No identificado',
          });
        }
        return childServers;
      }),
    );

    for (const res of iframeResults) {
      if (res.status === 'fulfilled') pushServers(res.value);
    }
  }

  // Fallback: direct .m3u8 / .mp4 / .mkv if present on player page
  if (servers.length === 0) {
    const direct = extractMediaUrlsFromText(html, pageUrl);
    if (direct.length > 0) {
      return direct.map((d) => ({
        url: d.url,
        format: d.format,
        provider: 'FlixLatam',
        host: 'FlixLatam',
        language: 'No identificado',
        quality: d.quality,
        headers: { Referer: pageUrl },
        subtitles: [],
      }));
    }
    return [];
  }

  // Filter out unsupported download hosts and prioritize fast HLS-capable servers
  const candidateServers = servers
    .filter((s) => !UNSUPPORTED_SERVER_RE.test(`${s.host} ${s.url}`))
    .sort((a, b) => scoreFlixLatamServer(b) - scoreFlixLatamServer(a))
    .slice(0, 12);

  const extracted = await Promise.allSettled(
    candidateServers.map((s) =>
      extractStreamsFromEmbed(s.url, {
        host: s.host,
        language: s.language || 'No identificado',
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
  const targetPrefixes = type === 'series' ? ['/serie/', '/series/', '/anime/'] : ['/pelicula/', '/peliculas/'];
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
      $(el).find('h2, h3, .title').first().text().trim() ||
      scope.find('h2 a, h3 a, .title a, h2, h3, .title').first().text().trim();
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

/**
 * Extract dedicated episode URL from DooPlay `#seasons .se-c ul.episodios li`
 * when the link points to a distinct episode page (ignoring `#s1-e1` self-anchors).
 */
export function extractFlixLatamEpisodeUrl(html, seriesUrl, season, episode) {
  const $ = cheerio.load(String(html || ''));
  let seriesPath = '';
  try {
    seriesPath = new URL(seriesUrl).pathname.replace(/\/+$/, '');
  } catch {
    seriesPath = '';
  }

  let matchedHref = null;

  const checkEpisodeItem = (liEl, fallbackSeason = null) => {
    const $li = $(liEl);
    const numerando = $li.find('.numerando').first().text().trim();
    let sNum = fallbackSeason;
    let eNum = null;

    const numMatch = numerando.match(/(\d+)\s*[-x×]\s*(\d+)/i);
    if (numMatch) {
      sNum = Number(numMatch[1]);
      eNum = Number(numMatch[2]);
    } else if (numerando) {
      const epOnly = numerando.match(/(\d+)/);
      if (epOnly) eNum = Number(epOnly[1]);
    }

    const rawHref =
      $li.find('.episodiotitle a[href]').first().attr('href') ||
      $li.find('a[href]').first().attr('href') ||
      '';
    if (!rawHref || rawHref.startsWith('#')) return null;

    if (sNum === null || eNum === null) {
      const hrefNums = rawHref.match(/(?:temporada\/(\d+)\/capitulo\/(\d+)|-(\d+)x0*(\d+)(?:\/|$))/i);
      if (hrefNums) {
        sNum = Number(hrefNums[1] ?? hrefNums[3]);
        eNum = Number(hrefNums[2] ?? hrefNums[4]);
      }
    }

    if (sNum !== Number(season) || eNum !== Number(episode)) return null;

    const abs = resolveUrl(seriesUrl, rawHref);
    if (!abs) return null;
    try {
      const parsed = new URL(abs);
      parsed.hash = '';
      if (seriesPath && parsed.pathname.replace(/\/+$/, '') === seriesPath) return null;
      return parsed.href;
    } catch {
      return null;
    }
  };

  $('#seasons .se-c').each((_, secEl) => {
    if (matchedHref) return;
    const seasonText = $(secEl).find('.se-q span.se-t, .se-q .se-t').first().text().trim();
    const fallbackSeason = /^\d+$/.test(seasonText) ? Number(seasonText) : null;
    $(secEl)
      .find('.se-a ul.episodios li, ul.episodios li')
      .each((__, liEl) => {
        if (matchedHref) return;
        matchedHref = checkEpisodeItem(liEl, fallbackSeason);
      });
  });

  if (!matchedHref) {
    $('ul.episodios li').each((_, liEl) => {
      if (matchedHref) return;
      matchedHref = checkEpisodeItem(liEl, null);
    });
  }

  return matchedHref;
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
  for (const el of $('iframe[src], iframe[data-src], iframe[data-lazy-src], iframe[data-litespeed-src]').toArray()) {
    const src = iframeSource($, el);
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
    if (/embed69\.(?:org|moe|com|net)\/f\/|xupalace\.(?:org|com)|embed\.php\?customid=/i.test(src)) {
      const sxMatch = src.match(/(?:tt\d{5,12}|customid=tt\d{5,12})-(\d+)x(\d+)/i);
      if (sxMatch) {
        if (media.type !== 'series') continue;
        if (Number(sxMatch[1]) !== media.season || Number(sxMatch[2]) !== media.episode) continue;
      }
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

async function resolveDetailPageStreams(html, finalPage, meta, timeoutMs) {
  const skipUrls = new Set();
  // A detail page can contain links to other episodes or related titles.
  const vidPath = findMatchingVidPath(html, meta);
  if (vidPath) {
    const vidUrl = normalizeFlixLatamPlayerUrl(vidPath, finalPage);
    if (vidUrl) {
      skipUrls.add(vidUrl);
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

  return resolveFromPlayerHtml(html, finalPage, timeoutMs, { skipUrls });
}

export async function resolveFlixLatamStreams(meta, config = {}, { observe } = {}) {
  if (!meta || !['movie', 'series'].includes(meta.type)) return [];
  const baseUrl = String(config.flixlatamBaseUrl || 'https://flixlatam.com').replace(/\/+$/, '');
  if (
    meta.type === 'series' &&
    (!Number.isSafeInteger(meta.season) || meta.season < 0 || !Number.isSafeInteger(meta.episode) || meta.episode < 1)
  ) {
    return [];
  }
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);

  // 1. Direct embed69.org/f/{imdbId}/ and /vidurl/{imdbId}/ (with Anubis + LINK_CHALLENGE support)
  for (const candidate of buildVidurlCandidates(baseUrl, meta)) {
    const res = await fetchEmbed69Page(candidate.url, {
      referer: candidate.referer,
      timeoutMs: Math.min(timeoutMs, 8500),
    });
    const streams = res.ok && res.text ? await resolveFromPlayerHtml(res.text, res.url || candidate.url, timeoutMs) : [];
    observe?.({
      stage: 'direct',
      format: 'html',
      requestedUrl: candidate.url,
      response: res,
      entries: streams.length,
      matched: streams.length > 0,
    });
    if (streams.length > 0) return streams;
  }

  // 2. Fallback: search FlixLatam (/search?s=...) and open movie/episode page
  const pageUrl = await searchFlixLatamSlugUrl(baseUrl, meta, timeoutMs);
  observe?.({ stage: 'search', format: 'html', requestedUrl: `${baseUrl}/search`, matched: Boolean(pageUrl) });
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
  if (pageRes.ok && pageRes.text) {
    const finalPage = pageRes.url || targetPageUrl;
    const streams = await resolveDetailPageStreams(pageRes.text, finalPage, meta, timeoutMs);
    observe?.({
      stage: 'detail',
      format: 'html',
      requestedUrl: targetPageUrl,
      response: pageRes,
      entries: streams.length,
      matched: streams.length > 0,
    });
    if (streams.length > 0) return streams;
  }

  // 3. DooPlay series fallback: inspect `#seasons .se-c ul.episodios li` on series page
  // when episodes live under a custom slug (e.g. /episodio/...) instead of /temporada/S/capitulo/E
  if (meta.type === 'series') {
    const seriesRes = await fetchText(pageUrl, {
      headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
      timeoutMs: Math.min(timeoutMs, 7500),
    });
    if (!seriesRes.ok || !seriesRes.text) return [];

    const seriesFinalUrl = seriesRes.url || pageUrl;
    const customEpUrl = extractFlixLatamEpisodeUrl(seriesRes.text, seriesFinalUrl, meta.season, meta.episode);
    if (customEpUrl && customEpUrl !== targetPageUrl && customEpUrl !== seriesFinalUrl) {
      const epRes = await fetchText(customEpUrl, {
        headers: buildBrowserHeaders({ Referer: seriesFinalUrl }),
        timeoutMs: Math.min(timeoutMs, 8000),
      });
      if (epRes.ok && epRes.text) {
        const streams = await resolveDetailPageStreams(epRes.text, epRes.url || customEpUrl, meta, timeoutMs);
        if (streams.length > 0) return streams;
      }
    }

    // Last resort: check if the series page itself embeds an exact `/vidurl/tt...-SxE/` link
    const inlineVidPath = findMatchingVidPath(seriesRes.text, meta);
    if (inlineVidPath && /-(\d+)x(\d+)/i.test(inlineVidPath)) {
      const inlineVidUrl = normalizeFlixLatamPlayerUrl(inlineVidPath, seriesFinalUrl);
      if (inlineVidUrl) {
        const vidRes = await fetchEmbed69Page(inlineVidUrl, {
          referer: seriesFinalUrl,
          timeoutMs: Math.min(timeoutMs, 8000),
        });
        if (vidRes.ok && vidRes.text) {
          return resolveFromPlayerHtml(vidRes.text, vidRes.url || inlineVidUrl, timeoutMs);
        }
      }
    }
  }

  return [];
}
