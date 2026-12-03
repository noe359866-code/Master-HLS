import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { decodeBase64Payloads, unpackAllDeanEdwards, unescapeSource } from '../utils/crypto.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl, normalizeLanguage } from '../utils/stream.js';

const DEMO_BASE_URL = 'https://demo.moviemaster.lat';
const API_BASE_URL = 'https://api.moviemaster.lat';

function isBlockedHostUrl(url) {
  if (!url || isBlacklistedUrl(url)) return true;
  return /mega\.nz|1fichier|rapidgator|turbobit|nitroflare|upstore|mediafire|katfile/i.test(url);
}

function langString(raw) {
  if (!raw) return '';
  return normalizeLanguage(raw).code;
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

function buildIframeHeaders(referer = `${DEMO_BASE_URL}/`) {
  return buildBrowserHeaders({
    Referer: referer,
    Origin: getOrigin(referer),
    'Sec-Fetch-Dest': 'iframe',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'cross-site',
  });
}

export function isMovieMasterDomain(url, extraOrigin = '') {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'moviemaster.lat' || host.endsWith('.moviemaster.lat')) return true;
    if (extraOrigin) {
      const extraHost = new URL(extraOrigin).hostname.toLowerCase();
      if (host === extraHost && /^\/e\/(?:movie|tv)\//i.test(parsed.pathname)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function parseMovieMasterSearch(html, baseUrl = DEMO_BASE_URL) {
  const $ = cheerio.load(html);
  const results = [];
  const seen = new Set();

  $('a[href*="/movie/"], a[href*="/series/"]').each((_, el) => {
    const rawHref = $(el).attr('href') || '';
    if (/\/season\/\d+\/episode\/\d+/i.test(rawHref)) return;
    const url = resolveUrl(baseUrl, rawHref);
    if (!url || seen.has(url)) return;
    seen.add(url);

    const card = $(el).closest('article, .card, .group, li, div');
    const title =
      $(el).find('h2, h3, h4, .title').first().text().trim() ||
      $(el).attr('title')?.trim() ||
      $(el).attr('aria-label')?.trim() ||
      $(el).text().trim();
    if (!title) return;

    const yearMatch = `${title} ${url} ${card.text()}`.match(/\b(19\d{2}|20\d{2})\b/);
    results.push({
      url,
      title: title.replace(/\s*\(\d{4}\)\s*$/, '').trim(),
      year: yearMatch ? Number(yearMatch[1]) : null,
      type: url.includes('/series/') ? 'series' : 'movie',
    });
  });

  return results;
}

function scoreSearchCandidate(candidate, media) {
  let score = 0;
  if (candidate.type === media.type) score += 45;
  else score -= 45;

  const candTitle = normalizeText(candidate.title);
  const titles = [media.title, media.originalTitle, media.englishTitle].filter(Boolean).map(normalizeText);

  let bestTitle = 0;
  for (const t of titles) {
    if (!t || !candTitle) continue;
    if (candTitle === t) {
      bestTitle = Math.max(bestTitle, 110);
    } else if (candTitle.includes(t) || t.includes(candTitle)) {
      bestTitle = Math.max(bestTitle, 65);
    } else {
      const tSet = new Set(tokenize(t));
      const cWords = tokenize(candTitle);
      if (tSet.size && cWords.length) {
        let overlap = 0;
        for (const w of cWords) if (tSet.has(w)) overlap++;
        bestTitle = Math.max(bestTitle, Math.round((overlap / Math.max(tSet.size, cWords.length)) * 70));
      }
    }
  }
  score += bestTitle;

  if (media.year && candidate.year) {
    const diff = Math.abs(Number(media.year) - Number(candidate.year));
    if (diff === 0) score += 30;
    else if (diff === 1) score += 10;
    else if (diff >= 4) score -= 25;
  }

  return score;
}

function inferLangFromContext(text, fallback = 'Latino') {
  const s = String(text || '').toLowerCase();
  if (/\b(esp|castellano|es-es|espa[nñ]ol)\b/i.test(s)) return 'Castellano';
  if (/\b(sub|subtitulado|vose|eng|english)\b/i.test(s)) return 'Subtitulado';
  if (/\b(lat|latino)\b/i.test(s)) return 'Latino';
  return fallback;
}

export function extractMovieMasterPageEmbeds(html, pageUrl) {
  const $ = cheerio.load(html);
  const embeds = [];
  const seen = new Set();

  function addEmbed(rawUrl, langHint = '', qualityHint = '') {
    const url = resolveUrl(pageUrl, String(rawUrl || '').trim());
    if (!url || seen.has(url) || isBlockedHostUrl(url)) return;
    seen.add(url);
    embeds.push({
      url,
      language: langString(langHint) || inferLangFromContext(langHint, ''),
      quality: detectQuality(url, qualityHint),
    });
  }

  $('iframe[src], iframe[data-src]').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    const ctx = `${$(el).attr('title') || ''} ${$(el).parent().text() || ''}`;
    addEmbed(src, ctx);
  });

  $('[data-embed], [data-url], [data-src], [data-iframe], [data-player]').each((_, el) => {
    const $el = $(el);
    const val =
      $el.attr('data-embed') ||
      $el.attr('data-url') ||
      $el.attr('data-src') ||
      $el.attr('data-iframe') ||
      $el.attr('data-player');
    if (val && /^(?:https?:)?\/\//i.test(val)) {
      const lang = $el.attr('data-lang') || $el.text();
      const quality = $el.attr('data-quality') || $el.text();
      addEmbed(val, lang, quality);
    }
  });

  for (const m of String(html || '').matchAll(/https?:\/\/api\.moviemaster\.lat\/e\/(?:movie|tv)\/[^"'\s<>\\]+/gi)) {
    addEmbed(m[0], '');
  }

  return embeds;
}

function collectStreamsFromObject(node, context, out, seen, baseUrl) {
  if (!node) return;
  if (typeof node === 'string') {
    const resolved = resolveUrl(baseUrl, node.replace(/\\\//g, '/').trim());
    if (!resolved) return;
    const format = classifyMediaUrl(resolved);
    if (format && !seen.has(resolved)) {
      seen.add(resolved);
      const origin = getOrigin(baseUrl);
      out.directStreams.push({
        url: resolved,
        format,
        host: 'MovieMaster',
        provider: 'MovieMaster',
        language: langString(context.language) || 'Latino',
        quality: detectQuality(resolved, context.quality),
        headers: origin ? { Referer: `${origin}/`, Origin: origin } : {},
      });
    } else if (/^https?:\/\//i.test(resolved) && !isMovieMasterDomain(resolved) && !isBlockedHostUrl(resolved)) {
      if (/\.(?:png|jpe?g|webp|gif|svg|css|js|ico|woff2?|ttf)(?:$|\?)/i.test(resolved)) return;
      if (/\/(?:e|embed|v|f|play|player|watch)\b/i.test(resolved)) {
        if (!seen.has(`embed:${resolved}`)) {
          seen.add(`embed:${resolved}`);
          out.embedUrls.push({
            url: resolved,
            language: langString(context.language) || '',
            quality: detectQuality(resolved, context.quality),
          });
        }
      }
    }
    return;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      collectStreamsFromObject(item, context, out, seen, baseUrl);
    }
    return;
  }

  if (typeof node === 'object') {
    const nextCtx = {
      language:
        node.lang ||
        node.language ||
        node.audio ||
        node.idioma ||
        context.language ||
        '',
      quality: node.quality || node.label || node.res || node.resolution || context.quality || '',
    };
    for (const [k, v] of Object.entries(node)) {
      const keyCtx = /^(LAT|ESP|SUB|latino|castellano|subtitulado)$/i.test(k)
        ? { ...nextCtx, language: k }
        : nextCtx;
      collectStreamsFromObject(v, keyCtx, out, seen, baseUrl);
    }
  }
}

export function extractFromMovieMasterPlayerText(text, playerUrl) {
  const out = { directStreams: [], embedUrls: [], apiUrls: [] };
  const seen = new Set();
  const origin = getOrigin(playerUrl) || API_BASE_URL;

  const variants = [
    String(text || ''),
    unescapeSource(String(text || '')),
    ...unpackAllDeanEdwards(String(text || '')),
    ...decodeBase64Payloads(String(text || '')),
  ];

  const langHint = (() => {
    try {
      const u = new URL(playerUrl);
      return u.searchParams.get('lang') || '';
    } catch {
      return '';
    }
  })();

  for (const chunk of variants) {
    if (!chunk) continue;
    const normalized = chunk.replace(/\\\//g, '/').replace(/\\u002F/gi, '/');

    // Direct .m3u8 / .mp4 URLs
    const mediaRegex = /https?:\/\/[^\s"'`<>\\]+\.(?:m3u8|mp4)(?:[^\s"'`<>\\]*)/gi;
    for (const m of normalized.matchAll(mediaRegex)) {
      const url = m[0].replace(/[),.;]+$/, '');
      const format = classifyMediaUrl(url);
      if (format && !seen.has(url)) {
        seen.add(url);
        const start = Math.max(0, m.index - 120);
        const ctx = normalized.slice(start, m.index + m[0].length + 60);
        out.directStreams.push({
          url,
          format,
          host: 'MovieMaster',
          provider: 'MovieMaster',
          language: inferLangFromContext(ctx, langString(langHint) || 'Latino'),
          quality: detectQuality(url, ctx),
          headers: { Referer: `${origin}/`, Origin: origin },
        });
      }
    }

    // Embedded JSON blocks inside <script> tags
    for (const jsonMatch of normalized.matchAll(/(?:sources|servers|streams|options|playlist)\s*[:=]\s*(\[[\s\S]{5,8000}?\]|\{[\s\S]{5,8000}?\})\s*[;<\n]/gi)) {
      try {
        const parsed = JSON.parse(jsonMatch[1]);
        collectStreamsFromObject(parsed, { language: langHint, quality: '' }, out, seen, playerUrl);
      } catch {
        // Ignore non-JSON JS literals
      }
    }

    // Script JSON-like objects: {"url":"...","lang":"LAT"}
    for (const objMatch of normalized.matchAll(/\{[^{}]{10,500}"(?:url|file|src|stream|hls|mp4)"\s*:\s*"[^"]+"[^{}]{0,300}\}/gi)) {
      try {
        const parsed = JSON.parse(objMatch[0]);
        collectStreamsFromObject(parsed, { language: langHint, quality: '' }, out, seen, playerUrl);
      } catch {
        // Ignore
      }
    }

    // Player API fetch paths (e.g. /api/sources/..., /api/stream/..., /api/e/...)
    for (const apiMatch of normalized.matchAll(/["']((?:https?:\/\/api\.moviemaster\.lat)?\/api\/[^"'\s<>]{3,160})["']/gi)) {
      const apiUrl = resolveUrl(playerUrl, apiMatch[1]);
      if (apiUrl && !seen.has(`api:${apiUrl}`)) {
        seen.add(`api:${apiUrl}`);
        out.apiUrls.push(apiUrl);
      }
    }
  }

  // Also parse HTML <video>/<source>/<iframe> tags if HTML
  if (/<[a-z][\s\S]*>/i.test(String(text || ''))) {
    const $ = cheerio.load(String(text));
    $('video source[src], video[src], source[src]').each((_, el) => {
      const src = resolveUrl(playerUrl, $(el).attr('src') || '');
      const format = classifyMediaUrl(src);
      if (src && format && !seen.has(src)) {
        seen.add(src);
        out.directStreams.push({
          url: src,
          format,
          host: 'MovieMaster',
          provider: 'MovieMaster',
          language: langString($(el).attr('label') || langHint) || 'Latino',
          quality: detectQuality(src, $(el).attr('size') || $(el).attr('label') || ''),
          headers: { Referer: `${origin}/`, Origin: origin },
        });
      }
    });

    $('iframe[src], iframe[data-src]').each((_, el) => {
      const src = resolveUrl(playerUrl, $(el).attr('src') || $(el).attr('data-src') || '');
      if (src && !isMovieMasterDomain(src) && !isBlockedHostUrl(src) && !seen.has(`embed:${src}`)) {
        seen.add(`embed:${src}`);
        out.embedUrls.push({
          url: src,
          language: langString(langHint) || '',
          quality: '',
        });
      }
    });
  }

  return out;
}

function sameHostname(a, b) {
  try {
    return new URL(a).hostname.toLowerCase() === new URL(b).hostname.toLowerCase();
  } catch {
    return false;
  }
}

export async function resolvePlayerUrl(
  playerUrl,
  { referer = `${DEMO_BASE_URL}/`, langHint = '', timeoutMs = 9000, cookie = '', providerName = 'MovieMaster' } = {},
) {
  const headers = buildIframeHeaders(referer);
  if (cookie && sameHostname(playerUrl, referer)) {
    headers.Cookie = cookie;
  }
  const res = await fetchText(playerUrl, {
    headers,
    timeoutMs,
    retries: 1,
  });
  if (!res.ok || !res.text) return [];

  const extracted = extractFromMovieMasterPlayerText(res.text, res.url || playerUrl);
  const streams = extracted.directStreams.map((s) => ({ ...s, provider: providerName }));

  // Follow any discovered internal JSON/API endpoints
  for (const apiUrl of extracted.apiUrls.slice(0, 4)) {
    const apiHeaders = buildApiHeaders({ Referer: res.url || playerUrl, Origin: getOrigin(res.url || playerUrl) });
    if (cookie && sameHostname(apiUrl, referer)) {
      apiHeaders.Cookie = cookie;
    }
    const apiRes = await fetchJson(apiUrl, {
      headers: apiHeaders,
      timeoutMs: 6000,
      retries: 0,
    });
    if (apiRes.ok && apiRes.data) {
      const tmp = { directStreams: [], embedUrls: [], apiUrls: [] };
      collectStreamsFromObject(apiRes.data, { language: langHint, quality: '' }, tmp, new Set(), res.url || playerUrl);
      streams.push(...tmp.directStreams.map((s) => ({ ...s, provider: providerName })));
      extracted.embedUrls.push(...tmp.embedUrls);
    }
  }

  // Extract from any external host embeds returned by the player
  const uniqueEmbeds = [];
  const seenEmbeds = new Set();
  for (const e of extracted.embedUrls) {
    if (e?.url && !seenEmbeds.has(e.url)) {
      seenEmbeds.add(e.url);
      uniqueEmbeds.push(e);
    }
  }

  if (uniqueEmbeds.length > 0) {
    const hostResults = await Promise.all(
      uniqueEmbeds.slice(0, 6).map(async (embed) => {
        const resStreams = await extractStreamsFromEmbed(embed.url, {
          referer: res.url || playerUrl,
          language: embed.language || langHint,
          timeoutMs: 8000,
        });
        return resStreams.map((s) => ({
          ...s,
          provider: providerName,
          language: s.language || embed.language || langString(langHint) || 'Latino',
          quality: s.quality || embed.quality || '',
        }));
      }),
    );
    streams.push(...hostResults.flat());
  }

  return streams;
}

export async function searchDemoCatalog(media, { demoBaseUrl = DEMO_BASE_URL, timeoutMs = 8000, cookie = '' } = {}) {
  const queries = [];
  for (const q of [media.title, media.originalTitle, media.englishTitle]) {
    const clean = String(q || '').replace(/[:\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean && !queries.includes(clean)) queries.push(clean);
  }
  if (!queries.length) return [];

  const candidates = [];
  const seen = new Set();

  for (const query of queries.slice(0, 2)) {
    const headers = buildBrowserHeaders({ Referer: `${demoBaseUrl}/` });
    if (cookie) headers.Cookie = cookie;
    const res = await fetchText(`${demoBaseUrl}/search?q=${encodeURIComponent(query)}`, {
      headers,
      timeoutMs,
      retries: 1,
    });
    if (!res.ok || !res.text) continue;

    for (const item of parseMovieMasterSearch(res.text, demoBaseUrl)) {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        candidates.push(item);
      }
    }
    if (candidates.length > 0) break;
  }

  return candidates
    .map((c) => ({ ...c, score: scoreSearchCandidate(c, media) }))
    .filter((c) => c.score >= 35)
    .sort((a, b) => b.score - a.score);
}

export async function resolveMovieMasterStreams(media, config = {}) {
  const demoBaseUrl = String(config.moviemasterDemoUrl || DEMO_BASE_URL).replace(/\/+$/, '');
  const apiBaseUrl = String(config.moviemasterApiUrl || API_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = config.providerTimeoutMs || 15_000;

  const collected = [];

  // 1. Direct official MovieMaster player via TMDB ID (with iframe headers)
  if (media.tmdbId) {
    const playerUrl =
      media.type === 'series'
        ? `${apiBaseUrl}/e/tv/${media.tmdbId}/${media.season}/${media.episode}`
        : `${apiBaseUrl}/e/movie/${media.tmdbId}`;

    const directPlayerStreams = await resolvePlayerUrl(playerUrl, {
      referer: `${demoBaseUrl}/`,
      timeoutMs: Math.min(timeoutMs, 10_000),
    });
    collected.push(...directPlayerStreams);
  }

  // 2. Fallback / supplement via demo.moviemaster.lat catalog pages
  if (collected.length === 0) {
    const candidates = await searchDemoCatalog(media, { demoBaseUrl, timeoutMs: 7000 });
    const best = candidates[0];
    if (best) {
      let targetUrl = best.url;
      if (media.type === 'series') {
        targetUrl = `${best.url.replace(/\/+$/, '')}/season/${media.season}/episode/${media.episode}`;
      }

      const pageRes = await fetchText(targetUrl, {
        headers: buildBrowserHeaders({ Referer: `${demoBaseUrl}/` }),
        timeoutMs: 8000,
      });

      if (pageRes.ok && pageRes.text) {
        const inline = extractFromMovieMasterPlayerText(pageRes.text, pageRes.url || targetUrl);
        collected.push(...inline.directStreams);

        const pageEmbeds = extractMovieMasterPageEmbeds(pageRes.text, pageRes.url || targetUrl);
        for (const emb of inline.embedUrls) {
          if (!pageEmbeds.some((p) => p.url === emb.url)) pageEmbeds.push(emb);
        }

        const embedResults = await Promise.all(
          pageEmbeds.slice(0, 6).map(async (emb) => {
            if (isMovieMasterDomain(emb.url, apiBaseUrl)) {
              return resolvePlayerUrl(emb.url, {
                referer: pageRes.url || targetUrl,
                langHint: emb.language,
                timeoutMs: 8000,
              });
            }
            const res = await extractStreamsFromEmbed(emb.url, {
              referer: pageRes.url || targetUrl,
              language: emb.language,
              timeoutMs: 8000,
            });
            return res.map((s) => ({
              ...s,
              provider: 'MovieMaster',
              language: s.language || emb.language || 'Latino',
              quality: s.quality || emb.quality || '',
            }));
          }),
        );
        collected.push(...embedResults.flat());
      }
    }
  }

  return collected;
}
