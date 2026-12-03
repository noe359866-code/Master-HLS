import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { decodeCineHDVidPayload } from '../utils/crypto.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, getOrigin, readBodyCapped, resolveUrl, withHttpResponse } from '../utils/http.js';
import { detectQuality, isBlacklistedUrl, normalizeLanguage } from '../utils/stream.js';

const BASE_URL = 'https://cinehdplus.org';

function isBlockedHostUrl(url) {
  if (!url || isBlacklistedUrl(url)) return true;
  return /mega\.nz|1fichier|rapidgator|turbobit|nitroflare|upstore|mediafire|katfile/i.test(url);
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(' ')
    .filter((w) => w.length >= 2);
}

function isCineHDDomain(url, extraHosts = []) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'cinehdplus.org' || host.endsWith('.cinehdplus.org')) return true;
    if (extraHosts.includes(host) && /\/ir\/(?:player|goto)\.php/i.test(parsed.pathname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * CineHDPlus `goto.php` redirects via 302 to rotating bridge blogs (e.g.
 * `https://fotise.com/que-es-una-hipoteca/`) that hold the ROT13+base64 `vid`
 * payload or countdown form. Only stop following 3xx redirects early when the
 * target is already a recognized video embed host or direct media file.
 */
function isKnownExternalEmbedUrl(url) {
  const raw = String(url || '');
  if (!/^https?:\/\//i.test(raw)) return false;
  if (/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(raw)) return true;
  return /voe\.(?:sx|to|la|cx)|voe-?unbl|v-o-e|katherineschoolphone|audaciousdefaulthouse|richardsignfish|susanexpectcare|jilliandescribecompany|christopheruntilpoint|walterprettytheir|dianaavoidthey|lancewhosedifficult|m(?:i)?xdrop|mdy48tn97|streamtape|strtape|strp2p|stape|uqload|vimeos|lamovie\.link|videoapp|videoapi\.la|vidhide|morencius|mivalyo|dinisglows|thevidhub|ryderjet|dhtpre|peytonepre|movearnpre|streamwish|embedwish|hglink|swdyu|cybervynx|dumbalag|sfastwish|streamhg|wishfast|earnvids|filemoo+n|byse|moonplayer|mp4upload|yourupload|dood|do7go|vide0\.net|ds2play|d000d|luluvdo|luluvid|lulustream|lulu\.st|vidmoly|vidguard|listeamed|bembed|vgfplay|ok\.ru|odnoklassniki|veev\.to|goodstream|fastream|\/(?:embed|videoembed|e|v|f|d)\/[A-Za-z0-9_-]{4,}/i.test(
    raw,
  );
}

function scoreCandidate(candidate, media) {
  let score = 0;
  const candUrl = String(candidate.permalink || candidate.url || '').toLowerCase();
  const isMovieUrl = candUrl.includes('/pelicula-');
  const isSeriesUrl = candUrl.includes('/series-tv-');

  if (media.type === 'movie') {
    if (isMovieUrl) score += 45;
    else if (isSeriesUrl) score -= 45;
  } else if (media.type === 'series') {
    if (isSeriesUrl) score += 45;
    else if (isMovieUrl) score -= 45;
  }

  if (media.imdbId && candidate.imdbId) {
    if (String(candidate.imdbId).toLowerCase() === String(media.imdbId).toLowerCase()) {
      score += 220;
    } else {
      score -= 100;
    }
  }

  const candTitle = normalizeText(candidate.title || '');
  const titles = [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])]
    .filter(Boolean)
    .map(normalizeText);

  let bestTitleScore = 0;
  for (const t of titles) {
    if (!t || !candTitle) continue;
    if (candTitle === t) {
      bestTitleScore = Math.max(bestTitleScore, 110);
    } else if (candTitle.includes(t) || t.includes(candTitle)) {
      bestTitleScore = Math.max(bestTitleScore, 65);
    } else {
      const tWords = new Set(tokenize(t));
      const cWords = tokenize(candTitle);
      if (tWords.size > 0 && cWords.length > 0) {
        let overlap = 0;
        for (const w of cWords) if (tWords.has(w)) overlap++;
        const ratio = overlap / Math.max(tWords.size, cWords.length);
        bestTitleScore = Math.max(bestTitleScore, Math.round(ratio * 70));
      }
    }
  }
  score += bestTitleScore;

  if (media.year && candidate.year) {
    const diff = Math.abs(Number(media.year) - Number(candidate.year));
    if (diff === 0) score += 30;
    else if (diff === 1) score += 10;
    else if (diff >= 4) score -= 25;
  }

  return score;
}

export function parseCineHDQuickSearch(json, baseUrl = BASE_URL) {
  const items = Array.isArray(json) ? json : Array.isArray(json?.results) ? json.results : [];
  const results = [];
  for (const item of items) {
    const permalink = resolveUrl(baseUrl, item?.permalink || item?.url || '');
    const title = String(item?.title || '').trim();
    if (!permalink || !title) continue;
    const rawDate = String(item?.meta?.date || item?.date || '');
    const yearMatch = rawDate.match(/\b(19\d{2}|20\d{2})\b/);
    const imdbRaw = String(item?.meta?.imdb || item?.imdb || '').trim();
    const imdbMatch = imdbRaw.match(/tt\d{5,}/i);
    results.push({
      permalink,
      title,
      year: yearMatch ? Number(yearMatch[1]) : null,
      imdbId: imdbMatch ? imdbMatch[0].toLowerCase() : null,
      type: item?.type || '',
    });
  }
  return results;
}

export function parseCineHDHtmlSearch(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(html);
  const results = [];
  const seen = new Set();

  $('#rm-search-grid-container a[href*="/pelicula-"], #rm-search-grid-container a[href*="/series-tv-"], a[href*="/pelicula-"], a[href*="/series-tv-"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href || seen.has(href)) return;
    seen.add(href);

    const title =
      $(el).find('h2, h3, .title, .entry-title').first().text().trim() ||
      $(el).attr('title')?.trim() ||
      $(el).text().trim();
    if (!title) return;

    const cardText = $(el).closest('article, .card, .movie-card, div').text() || $(el).text();
    const yearMatch = cardText.match(/\b(19\d{2}|20\d{2})\b/);

    results.push({
      permalink: href,
      title,
      year: yearMatch ? Number(yearMatch[1]) : null,
      imdbId: null,
      type: href.includes('/series-tv-') ? 'serie' : 'pelicula',
    });
  });

  return results;
}

export async function searchCineHDPlus(media, { baseUrl = BASE_URL, timeoutMs = 8000 } = {}) {
  const queries = [];
  for (const q of [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])]) {
    const clean = String(q || '').replace(/[:\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean && !queries.includes(clean)) queries.push(clean);
  }
  if (!queries.length) return [];

  const allCandidates = [];
  const seenUrls = new Set();

  for (const query of queries.slice(0, 3)) {
    const apiUrl = `${baseUrl}/wp-json/api_v1/buscar/?keyword=${encodeURIComponent(query)}`;
    const apiRes = await fetchJson(apiUrl, {
      headers: buildApiHeaders({ Referer: `${baseUrl}/` }),
      timeoutMs,
      retries: 1,
    });

    if (apiRes.ok && apiRes.data) {
      for (const item of parseCineHDQuickSearch(apiRes.data, baseUrl)) {
        if (!seenUrls.has(item.permalink)) {
          seenUrls.add(item.permalink);
          allCandidates.push(item);
        }
      }
    }

    if (allCandidates.length === 0) {
      const htmlRes = await fetchText(`${baseUrl}/?s=${encodeURIComponent(query)}`, {
        headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
        timeoutMs,
        retries: 1,
      });
      if (htmlRes.ok && htmlRes.text) {
        for (const item of parseCineHDHtmlSearch(htmlRes.text, baseUrl)) {
          if (!seenUrls.has(item.permalink)) {
            seenUrls.add(item.permalink);
            allCandidates.push(item);
          }
        }
      }
    }

    if (allCandidates.some((c) => c.imdbId && media.imdbId && c.imdbId === media.imdbId.toLowerCase())) {
      break;
    }
  }

  return allCandidates
    .map((c) => ({ ...c, score: scoreCandidate(c, media) }))
    .filter((c) => c.score >= 30)
    .sort((a, b) => b.score - a.score);
}

export function extractCineHDEpisodeUrl(html, season, episode, baseUrl = BASE_URL) {
  const $ = cheerio.load(html);
  const s = Number(season);
  const e = Number(episode);
  const ePad = String(e).padStart(2, '0');
  const exactRegex = new RegExp(`-${s}x0?${e}(?:[/?#-]|$)`, 'i');
  const paddedRegex = new RegExp(`-${s}x${ePad}(?:[/?#-]|$)`, 'i');

  const links = [];
  $('div.season-pane[id^="season-content-"] a[href*="/episodio-"], a[href*="/episodio-"]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (href) links.push({ href, text: $(el).text().trim() });
  });

  for (const item of links) {
    if (paddedRegex.test(item.href) || exactRegex.test(item.href)) {
      return item.href;
    }
  }

  const labelRegex = new RegExp(`\\b(?:t|s)?0?${s}\\s*[xX·\\-]?\\s*(?:e|cap|ep)?\\s*0?${e}\\b`, 'i');
  for (const item of links) {
    if (labelRegex.test(item.text)) {
      return item.href;
    }
  }

  return null;
}

export function parseCineHDServers(html, baseUrl = BASE_URL) {
  const $ = cheerio.load(html);
  const servers = [];
  const seen = new Set();

  $('button.player-tab[data-type="server"], [data-type="server"][data-url], button[data-url]').each((_, el) => {
    const $el = $(el);
    let rawUrl = String($el.attr('data-url') || '').trim();
    if (!rawUrl) return;
    if (rawUrl.startsWith('//')) rawUrl = `https:${rawUrl}`;
    const url = resolveUrl(baseUrl, rawUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);

    const domain = String($el.attr('data-domain') || '').trim();
    const langRaw = String($el.attr('data-lang') || '').trim();
    const qualityRaw = String($el.attr('data-quality') || '').trim();
    const label = $el.text().trim();

    if (isBlockedHostUrl(url) || (domain && /mega|1fichier|rapidgator|turbobit|nitroflare|upstore/i.test(domain))) {
      return;
    }

    servers.push({
      url,
      domain,
      language: normalizeLanguage(langRaw || label),
      quality: detectQuality(url, qualityRaw || label),
      label,
    });
  });

  return servers;
}

function pageMatchesImdbOrTmdb(html, media) {
  if (!media.imdbId) return true;
  const imdbMatches = [...String(html || '').matchAll(/imdb\.com\/title\/(tt\d{5,})/gi)].map((m) =>
    m[1].toLowerCase(),
  );
  if (imdbMatches.length === 0) return true;
  return imdbMatches.includes(String(media.imdbId).toLowerCase());
}

function updateCookieMap(cookieMap, headers) {
  if (!headers) return;
  const setCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : headers.get('set-cookie')
      ? [headers.get('set-cookie')]
      : [];

  for (const entry of setCookies) {
    const pair = String(entry || '').split(';')[0].trim();
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      const key = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      cookieMap.set(key, val);
    }
  }
}

function formatCookieHeader(cookieMap) {
  if (!cookieMap.size) return undefined;
  return [...cookieMap.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

export async function resolveCineHDIntermediary(
  rawUrl,
  { referer = `${BASE_URL}/`, timeoutMs = 8000, fetchImpl } = {},
) {
  const initialUrl = String(rawUrl || '').trim();
  if (!initialUrl) return null;

  const fetchPage = (url, options) => {
    const readPage = async (res) => ({
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      text: res.ok ? await readBodyCapped(res, 2_500_000) : '',
    });
    if (!fetchImpl) return withHttpResponse(url, options, readPage);
    // Preserve the injectable fetch for custom/mock implementations.
    return Promise.resolve(fetchImpl(url, options)).then(async (res) => ({
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      text: res.ok ? await res.text() : '',
    }));
  };
  const extraHosts = [];
  try {
    extraHosts.push(new URL(initialUrl).hostname.toLowerCase());
  } catch {
    // ignore
  }
  if (!isCineHDDomain(initialUrl, extraHosts)) return initialUrl;

  const candidates = [];
  if (/\/ir\/player\.php/i.test(initialUrl)) {
    candidates.push(initialUrl.replace(/\/ir\/player\.php/i, '/ir/goto.php'));
  }
  candidates.push(initialUrl);

  for (const startUrl of candidates) {
    let currentUrl = startUrl;
    let currentReferer = referer;
    const cookies = new Map();

    for (let hop = 0; hop < 8; hop++) {
      let res;
      try {
        res = await fetchPage(currentUrl, {
          method: 'GET',
          headers: buildBrowserHeaders({
            Referer: currentReferer,
            ...(cookies.size ? { Cookie: formatCookieHeader(cookies) } : {}),
          }),
          redirect: 'manual',
          timeoutMs,
          retries: 0,
        });
      } catch {
        break;
      }

      updateCookieMap(cookies, res.headers);

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        if (!location) break;
        const nextUrl = resolveUrl(currentUrl, location);
        if (!nextUrl) break;
        if (!isCineHDDomain(nextUrl, extraHosts) && isKnownExternalEmbedUrl(nextUrl)) return nextUrl;
        currentReferer = currentUrl;
        currentUrl = nextUrl;
        continue;
      }

      if (!res.ok) break;
      const html = res.text;
      if (!html) break;

      const $ = cheerio.load(html);
      const vidInput = $('input[name="vid"]').attr('value') || $('input#vid').attr('value');
      if (vidInput) {
        const decoded = decodeCineHDVidPayload(vidInput);
        if (decoded && !isCineHDDomain(decoded, extraHosts)) return decoded;
      }

      // Direct external iframe / meta refresh / JS redirect
      const metaMatch = html.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"';\s>]+)["']/i);
      if (metaMatch?.[1]) {
        const nextUrl = resolveUrl(currentUrl, metaMatch[1]);
        if (nextUrl && !isCineHDDomain(nextUrl, extraHosts)) return nextUrl;
      }

      const jsRedirect =
        html.match(/window\.location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/i) ||
        html.match(/window\.location\.replace\s*\(\s*['"]([^'"]+)['"]\s*\)/i);
      if (jsRedirect?.[1]) {
        const nextUrl = resolveUrl(currentUrl, jsRedirect[1]);
        if (nextUrl && !isCineHDDomain(nextUrl, extraHosts)) return nextUrl;
        if (nextUrl && nextUrl !== currentUrl) {
          currentReferer = currentUrl;
          currentUrl = nextUrl;
          continue;
        }
      }

      const extIframe = $('iframe[src]').attr('src') || $('iframe[data-src]').attr('data-src');
      if (extIframe) {
        const iframeUrl = resolveUrl(currentUrl, extIframe);
        if (iframeUrl && !isCineHDDomain(iframeUrl, extraHosts)) return iframeUrl;
      }

      // Form auto-submit fallback
      const form = $('form').first();
      if (form.length) {
        const actionUrl = resolveUrl(currentUrl, form.attr('action') || currentUrl) || currentUrl;
        const formData = new URLSearchParams();
        form.find('input[name]').each((_, inp) => {
          const name = $(inp).attr('name');
          const value = $(inp).attr('value') || '';
          if (name) formData.set(name, value);
        });

        try {
          const postRes = await fetchPage(actionUrl, {
            method: (form.attr('method') || 'POST').toUpperCase(),
            headers: buildBrowserHeaders({
              Referer: currentUrl,
              Origin: getOrigin(currentUrl),
              'Content-Type': 'application/x-www-form-urlencoded',
              ...(cookies.size ? { Cookie: formatCookieHeader(cookies) } : {}),
            }),
            body: formData.toString(),
            redirect: 'manual',
            timeoutMs,
            retries: 0,
          });
          updateCookieMap(cookies, postRes.headers);

          if (postRes.status >= 300 && postRes.status < 400) {
            const loc = postRes.headers?.get?.('location');
            const nextUrl = resolveUrl(actionUrl, loc || '');
            if (nextUrl && !isCineHDDomain(nextUrl, extraHosts) && isKnownExternalEmbedUrl(nextUrl)) {
              return nextUrl;
            }
            if (nextUrl) {
              currentReferer = actionUrl;
              currentUrl = nextUrl;
              continue;
            }
          }

          if (postRes.ok) {
            const postHtml = postRes.text;
            const $post = cheerio.load(postHtml);
            const postVid = $post('input[name="vid"]').attr('value');
            if (postVid) {
              const decoded = decodeCineHDVidPayload(postVid);
              if (decoded && !isCineHDDomain(decoded, extraHosts)) return decoded;
            }
            const postExt =
              $post('iframe[src]').attr('src') ||
              postHtml.match(/window\.location(?:\.href)?\s*=\s*['"](https?:\/\/[^'"]+)['"]/i)?.[1];
            if (postExt && !isCineHDDomain(postExt, extraHosts)) return postExt;
          }
        } catch {
          break;
        }
      }

      break;
    }
  }

  return null;
}

export async function resolveCineHDPlusStreams(media, config = {}) {
  const baseUrl = String(config.cinehdBaseUrl || BASE_URL).replace(/\/+$/, '');
  const timeoutMs = config.providerTimeoutMs || 15_000;

  const candidates = await searchCineHDPlus(media, { baseUrl, timeoutMs: Math.min(timeoutMs, 8000) });
  if (!candidates.length) return [];

  let targetPageUrl = null;
  let targetHtml = null;

  for (const candidate of candidates.slice(0, 3)) {
    const res = await fetchText(candidate.permalink, {
      headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
      timeoutMs: 8000,
    });
    if (!res.ok || !res.text) continue;

    if (!pageMatchesImdbOrTmdb(res.text, media)) {
      continue;
    }

    if (media.type === 'series') {
      const epUrl = extractCineHDEpisodeUrl(res.text, media.season, media.episode, baseUrl);
      if (!epUrl) continue;
      const epRes = await fetchText(epUrl, {
        headers: buildBrowserHeaders({ Referer: candidate.permalink }),
        timeoutMs: 8000,
      });
      if (!epRes.ok || !epRes.text) continue;
      targetPageUrl = epUrl;
      targetHtml = epRes.text;
      break;
    }

    targetPageUrl = candidate.permalink;
    targetHtml = res.text;
    break;
  }

  if (!targetHtml || !targetPageUrl) return [];

  const servers = parseCineHDServers(targetHtml, baseUrl).slice(0, 10);
  if (!servers.length) return [];

  const extractedGroups = await mapLimit(servers, 4, async (server) => {
    const externalUrl = await resolveCineHDIntermediary(server.url, {
      referer: targetPageUrl,
      timeoutMs: 7000,
    });
    if (!externalUrl || isBlockedHostUrl(externalUrl)) return [];

    const serverLang = server.language?.code || server.language || '';
    const streams = await extractStreamsFromEmbed(externalUrl, {
      referer: `${baseUrl}/`,
      language: serverLang,
      timeoutMs: 8000,
    });

    return streams.map((s) => ({
      ...s,
      provider: 'CineHDPlus',
      language: s.language || serverLang || 'Latino',
      quality: s.quality || server.quality || '',
    }));
  });

  return fulfilledValues(extractedGroups);
}
