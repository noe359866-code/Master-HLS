import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { getRequestContext, remainingBudgetMs } from '../utils/context.js';
import {
  buildApiHeaders,
  buildBrowserHeaders,
  fetchJson,
  fetchText,
  getOrigin,
  readBodyCapped,
  resolveUrl,
  withHttpResponse,
} from '../utils/http.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl } from '../utils/stream.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';
import { resolveVideoAppPlayer } from './videoapp.js';

const DEFAULT_BASE_URL = 'https://cuevanas3.pro';
const VIDEOAPP_HOST_RE = /^(?:www\.)?(?:videoapp\.(?:mov|zip|lat|org|site)|videoapi\.la)$/i;
const GENERIC_SERVER_LABEL_RE = /^(?:online|server|servidor|embed|reproductor|player|ver|hd|full\s*hd)$/i;

const CANONICAL_SERVER_NAMES = {
  vimeos: 'Vimeos',
  videoapp: 'VideoApp',
  videoapi: 'VideoApp',
  voe: 'VOE',
  vox: 'VOE',
  streamwish: 'StreamWish',
  vidhide: 'VidHide',
  filemoon: 'Filemoon',
  dood: 'Doodstream',
  doodstream: 'Doodstream',
  mixdrop: 'MixDrop',
  streamtape: 'Streamtape',
  uqload: 'Uqload',
  lulustream: 'LuluStream',
  luluvdo: 'LuluStream',
  vidguard: 'Vidguard',
  vidmoly: 'Vidmoly',
  okru: 'Okru',
  yourupload: 'YourUpload',
};

export function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&#(\d{1,5});/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&(?:amp|#0*38);/gi, '&')
    .replace(/&quot;|&#0*34;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ');
}

function normalizeText(value) {
  return decodeHtmlEntities(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(' ')
    .filter((w) => w.length >= 2);
}

function extractYear(post) {
  const yearsArr = Array.isArray(post?.years) ? post.years.join(' ') : '';
  const raw = `${post?.release_date || ''} ${post?.year || ''} ${yearsArr} ${post?.title || ''}`;
  const m = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

export function normalizeCuevanaLanguage(embed) {
  const text = String(
    embed?.languageLabel || embed?.language || embed?.lang || embed?.legacyLanguageLabel || '',
  ).trim();
  if (!text) return 'No identificado';
  const plain = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (/castellano|\bespana\b|\besp\b/.test(plain)) return 'Castellano';
  if (/latino|latam/.test(plain)) return 'Latino';
  if (/subtitulad|\bsub\b|vose/.test(plain) && !/audio|dual|doblado/.test(plain)) return 'Subtitulado';
  if (/\b(?:ingles|english|eng|en|original)\b/.test(plain)) return 'Inglés';
  return text;
}

function canonicalizeServerSlug(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const key = clean.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (CANONICAL_SERVER_NAMES[key]) return CANONICAL_SERVER_NAMES[key];
  for (const [slug, label] of Object.entries(CANONICAL_SERVER_NAMES)) {
    if (key.includes(slug)) return label;
  }
  return clean;
}

/**
 * Extract the real server name from a Cuevana FastAPI embed entry.
 * Live Cuevana sets `entry.server = "Online"` while putting `?server=vimeos`
 * or `?server=videoapp` on `entry.url`.
 */
export function extractCuevanaServerName(embed, baseUrl = '') {
  const rawUrl = String(embed?.url || '').trim();
  let parsedUrl = null;
  try {
    parsedUrl = rawUrl ? new URL(rawUrl) : null;
  } catch {
    parsedUrl = null;
  }

  const queryServer = parsedUrl?.searchParams.get('server')?.trim() || '';
  if (queryServer && !GENERIC_SERVER_LABEL_RE.test(queryServer)) {
    return canonicalizeServerSlug(queryServer);
  }

  const explicitServer = String(embed?.server || '').trim();
  if (explicitServer && !GENERIC_SERVER_LABEL_RE.test(explicitServer)) {
    return canonicalizeServerSlug(explicitServer);
  }

  if (parsedUrl) {
    const baseHost = baseUrl ? (() => { try { return new URL(baseUrl).hostname.replace(/^www\./i, ''); } catch { return ''; } })() : '';
    const embedHost = parsedUrl.hostname.replace(/^www\./i, '');
    if (embedHost && embedHost !== baseHost && !/mysync\.mov$/i.test(embedHost)) {
      return canonicalizeServerSlug(embedHost.split('.')[0]);
    }
  }

  return '';
}

function scoreCuevanaEmbed(embed, baseUrl = '') {
  const s = `${extractCuevanaServerName(embed, baseUrl)} ${embed?.url || ''}`.toLowerCase();
  if (/vimeos|lamovie/.test(s)) return 100;
  if (/\b(?:voe|vox)\b/.test(s)) return 95;
  if (/filemoon|byse/.test(s)) return 90;
  if (/streamwish|embedwish|hglink/.test(s)) return 85;
  if (/vidhide|morencius|mivalyo/.test(s)) return 82;
  if (/videoapp|videoapi/.test(s)) return 78;
  if (/lulustream|luluvdo|vidguard|dood|mixdrop|streamtape|okru/.test(s)) return 70;
  return 50;
}

/**
 * Pick which ranked embeds are worth resolving under the embed cap.
 * Ranking is by host reliability only (Vimeos > VOE > VideoApp...), so a
 * plain slice could spend the whole budget on English embeds and never even
 * try the Latino one. Round-robin across languages (best-ranked embed of
 * each language first) keeps every offered language in play.
 */
export function selectCuevanaEmbeds(embeds, max) {
  const cap = Math.max(0, Math.floor(Number(max)) || 0);
  if (!Array.isArray(embeds) || cap === 0) return [];
  if (embeds.length <= cap) return [...embeds];
  const buckets = new Map();
  for (const embed of embeds) {
    const lang = normalizeCuevanaLanguage(embed);
    if (!buckets.has(lang)) buckets.set(lang, []);
    buckets.get(lang).push(embed);
  }
  const queues = [...buckets.values()];
  const out = [];
  while (out.length < cap && queues.some((q) => q.length > 0)) {
    for (const queue of queues) {
      if (out.length >= cap) break;
      const next = queue.shift();
      if (next) out.push(next);
    }
  }
  return out;
}

export function pickCuevanaPost(posts, media) {
  if (!Array.isArray(posts)) return null;
  const allowedTypes = media.type === 'movie' ? ['movies'] : ['tvshows', 'animes', 'novelas'];
  const wantedTitles = [
    media.title,
    media.originalTitle,
    ...(Array.isArray(media.titles) ? media.titles : []),
  ]
    .filter(Boolean)
    .map(normalizeText)
    .filter(Boolean);

  let best = null;
  for (const post of posts) {
    if (!post || !post._id || !allowedTypes.includes(post.type)) continue;
    const candTitles = [post.title, post.original_title, post.name]
      .filter(Boolean)
      .map(normalizeText)
      .filter(Boolean);
    if (!candTitles.length) continue;

    let titleScore = 0;
    for (const wt of wantedTitles) {
      for (const ct of candTitles) {
        if (ct === wt) titleScore = Math.max(titleScore, 100);
        else if (ct.includes(wt) || wt.includes(ct)) titleScore = Math.max(titleScore, 60);
        else {
          const wSet = new Set(tokenize(wt));
          const cWords = tokenize(ct);
          if (wSet.size && cWords.length) {
            let overlap = 0;
            for (const w of cWords) if (wSet.has(w)) overlap++;
            const ratio = overlap / Math.max(wSet.size, cWords.length);
            if (ratio >= 0.55) titleScore = Math.max(titleScore, Math.round(ratio * 65));
          }
        }
      }
    }
    // Require a real title match unless a weaker token overlap is backed by
    // an exact year. Previously any score > 0 (a 0.55 token overlap scores
    // ~36) was accepted, so a search with no true result could silently
    // deliver a look-alike title's embeds as if they were the requested one.
    const postYear = extractYear(post);
    const yearMatches = Boolean(media.year && postYear && Number(media.year) === postYear);
    if (titleScore < 60 && !(titleScore >= 45 && yearMatches)) continue;
    if (media.year && postYear && Math.abs(Number(media.year) - postYear) >= 2) continue;

    const rank =
      titleScore * 10 +
      (media.year && postYear === Number(media.year) ? 25 : 0) +
      (post.type === allowedTypes[0] ? 5 : 0);

    if (!best || rank > best.rank) {
      best = { post, rank };
    }
  }

  return best?.post || null;
}

export function pickCuevanaEpisode(posts, season, episode) {
  if (!Array.isArray(posts)) return null;
  for (const post of posts) {
    if (!post || !post._id) continue;
    if (Number(post.season_number) !== Number(season)) continue;
    if (Number(post.episode_number) !== Number(episode)) continue;
    return post;
  }
  return null;
}

export function extractFrameUrlsFromHtml(html, pageUrl) {
  const out = [];
  const push = (raw) => {
    if (!raw) return;
    const resolved = resolveUrl(pageUrl, String(raw).replace(/&amp;/g, '&').trim());
    if (!resolved || !/^https?:\/\//i.test(resolved) || isBlacklistedUrl(resolved)) return;
    if (!out.includes(resolved)) out.push(resolved);
  };

  for (const m of String(html || '').matchAll(/<iframe[^<>]*\b(?:data-(?:lazy-|litespeed-)?)?src\s*=\s*["']([^"']+)["']/gi)) {
    push(m[1]);
  }
  if (!out.length) {
    for (const m of String(html || '').matchAll(/["'](https?:\\?\/\\?\/[^"'\\]+)["']/gi)) {
      const raw = m[1].replace(/\\\//g, '/');
      if (/\/e(mbed)?[-/]|player\.php|\/v\/|mysync\.mov\/stream\/|\.html$|\.m3u8(?:\?|$)|\.mp4(?:\?|$)|\.mkv(?:\?|$)/i.test(raw)) {
        push(raw);
      }
    }
  }
  return out;
}

export function extractJsRedirectFromHtml(html, pageUrl) {
  const text = String(html || '');
  const patterns = [
    /window\.location\.replace\s*\(\s*["']([^"']+)["']\s*\)/i,
    /(?:window\.)?location\.assign\s*\(\s*["']([^"']+)["']\s*\)/i,
    /(?:window\.)?location\.href\s*=\s*["']([^"']+)["']/i,
    /<meta[^>]+http-equiv\s*=\s*["']refresh["'][^>]+content\s*=\s*["'][^"']*url\s*=\s*([^"';\s>]+)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m?.[1]) continue;
    const raw = m[1].replace(/\\\//g, '/').replace(/&amp;/g, '&').trim();
    const resolved = resolveUrl(pageUrl, raw);
    if (resolved && /^https?:\/\//i.test(resolved) && !isBlacklistedUrl(resolved)) {
      return resolved;
    }
  }
  return null;
}

function isKnownDirectOrExtractorHost(url) {
  if (classifyMediaUrl(url)) return true;
  return /vimeos\.(?:net|com|zip|xyz|site|org)|lamovie\.link|videoapp\.(?:mov|zip|lat|org|site)|videoapi\.la|voe\.(?:sx|to|la|cx)|voe-?unbl|v-o-e|vidhide|morencius|mivalyo|dinisglows|thevidhub|vidonline|vidtube|ryderjet|dhtpre|peytonepre|movearnpre|streamwish|embedwish|hglink|streamhg|sfastwish|wishfast|awish|swdyu|cybervynx|dumbalag|swishsrv|earnvids|minochinos|dhcplay|filemoon|byse|moonplayer|mixdrop|mdy48tn97|mp4upload|dood|streamtape|uqload|luluvdo|luluvid|lulustream|lulu\.st|1am\.sv|vidmoly|vidguard|listeamed|bembed|vgfplay|fslinks|embedv2|yourupload|ok\.ru|okru|odnoklassniki|paulinito/i.test(
    url,
  );
}

async function resolveJumpFrames(embedUrl, { referer = `${DEFAULT_BASE_URL}/`, timeoutMs = 7000 } = {}) {
  if (isKnownDirectOrExtractorHost(embedUrl)) return [embedUrl];

  let current = embedUrl;
  let currentReferer = referer;
  for (let hop = 0; hop < 4; hop++) {
    let res;
    try {
      res = await withHttpResponse(
        current,
        {
          headers: buildBrowserHeaders({ Referer: currentReferer }),
          redirect: 'manual',
          timeoutMs,
          retries: 0,
        },
        async (response) => ({
          ok: response.ok,
          location: response.status >= 300 && response.status < 400 ? response.headers.get('location') : null,
          text: response.ok ? await readBodyCapped(response, 2_500_000) : '',
        }),
      );
    } catch {
      return [];
    }

    if (res.location) {
      const next = resolveUrl(current, res.location);
      if (!next) return [];
      if (isKnownDirectOrExtractorHost(next)) return [next];
      currentReferer = current;
      current = next;
      continue;
    }

    if (!res.ok) return [];

    // Follow client-side JS/meta redirects first (e.g. `app.mysync.mov/stream/...` -> `window.location.replace(...)`)
    const jsRedirect = extractJsRedirectFromHtml(res.text, current);
    if (jsRedirect && jsRedirect !== current) {
      if (isKnownDirectOrExtractorHost(jsRedirect)) return [jsRedirect];
      currentReferer = current;
      current = jsRedirect;
      continue;
    }

    const frames = extractFrameUrlsFromHtml(res.text, current);
    if (frames.length > 0) {
      // Unwrap any nested `app.mysync.mov/stream/` iframe one step further
      const unwrapped = [];
      for (const frame of frames) {
        if (/app\.mysync\.mov\/stream\//i.test(frame)) {
          const sub = await resolveJumpFrames(frame, { referer: current, timeoutMs: Math.min(timeoutMs, 5000) });
          unwrapped.push(...sub);
        } else {
          unwrapped.push(frame);
        }
      }
      return unwrapped.length > 0 ? unwrapped : frames;
    }

    // Modern Cuevana3 player.php renders an inline/packed JWPlayer directly without child <iframe>s.
    if (res.text) return [current];
    break;
  }
  return [];
}

async function extractCuevanaFrameStreams(frameUrl, { provider, hostHint, lang, quality, referer, timeoutMs = 8000 }) {
  let isVideoApp = false;
  try {
    isVideoApp = VIDEOAPP_HOST_RE.test(new URL(frameUrl).hostname);
  } catch {
    isVideoApp = false;
  }

  if (isVideoApp) {
    let streams = await resolveVideoAppPlayer(frameUrl, {
      provider,
      referer,
      timeoutMs: Math.min(timeoutMs, 7000),
    });
    if (streams.length === 0 && referer !== 'https://pelisjuanita.org/') {
      streams = await resolveVideoAppPlayer(frameUrl, {
        provider,
        referer: 'https://pelisjuanita.org/',
        timeoutMs: Math.min(timeoutMs, 7000),
      });
    }
    return streams.map((s) => ({
      ...s,
      provider,
      host: s.host || hostHint || 'VideoApp',
      language: s.language && s.language !== 'No identificado' ? s.language : lang,
      quality: s.quality || quality || '',
    }));
  }

  const extracted = await extractStreamsFromEmbed(frameUrl, {
    host: hostHint || '',
    referer,
    language: lang,
    timeoutMs,
  });
  return extracted.map((s) => ({
    ...s,
    provider,
    language: s.language && s.language !== 'No identificado' ? s.language : lang,
    quality: s.quality || quality || '',
  }));
}

function buildCuevanaQueries(media) {
  const rawTitles = [
    media.title,
    media.originalTitle,
    ...(Array.isArray(media.titles) ? media.titles : []),
  ]
    .filter(Boolean)
    .map((t) => String(t).replace(/\s+\((?:19|20)\d{2}\)\s*$/g, '').trim())
    .filter((title) => title && !/^(?:tt\d+|tmdb\s*\d+)$/i.test(title));

  if (!rawTitles.length) return [];

  const firstWord = rawTitles[0].split(/[\s:&,/\-–—]+/).find((w) => w.length >= 3) || '';
  const queries = [];
  for (const t of [
    ...rawTitles,
    ...rawTitles.map((t) => t.replace(/&/g, ' ').replace(/\s+/g, ' ').trim()),
    firstWord,
  ]) {
    if (t && !queries.includes(t)) queries.push(t);
  }
  return queries;
}

export function parseCuevanaHtmlSearch(html, baseUrl) {
  const $ = cheerio.load(String(html || ''));
  const out = [];
  const seen = new Set();

  $('article.tooltip-content, article').each((_, el) => {
    const $art = $(el);
    const $a = $art.find('h2 a[href], h3 a[href], a[href]').first();
    const rawHref = $a.attr('href') || '';
    const absUrl = resolveUrl(baseUrl, rawHref);
    if (!absUrl || seen.has(absUrl)) return;

    let pathname = '';
    try {
      pathname = new URL(absUrl).pathname;
    } catch {
      return;
    }

    let type = null;
    if (/\/peliculas?\//i.test(pathname)) type = 'movies';
    else if (/\/(?:series?|animes?|novelas?)\//i.test(pathname)) {
      type = /\/animes?\//i.test(pathname) ? 'animes' : 'tvshows';
    }
    if (!type) return;

    const title = (
      $a.text().trim() ||
      $art.find('h2, h3').first().text().trim() ||
      $art.find('img[alt]').first().attr('alt') ||
      ''
    ).trim();
    if (!title) return;

    const yearMatch = $art.text().match(/\b(19\d{2}|20\d{2})\b/);
    seen.add(absUrl);
    out.push({
      _id: absUrl,
      url: absUrl,
      title,
      type,
      release_date: yearMatch ? yearMatch[1] : '',
    });
  });

  return out;
}

export function parseCuevanaHtmlEpisodes(html, baseUrl, seasonNumber = null) {
  const $ = cheerio.load(String(html || ''));
  let $scope = null;

  if (seasonNumber != null) {
    $('div.se-c').each((_, secEl) => {
      if ($scope) return;
      const secDigits = $(secEl).find('.se-q .se-t, .se-q').first().text().replace(/\D+/g, '');
      if (secDigits && Number(secDigits) === Number(seasonNumber)) {
        $scope = $(secEl).find('ul.episodios li, .episodios li, li.episodio, ul li, article');
      }
    });
  }

  const $elements =
    $scope && $scope.length > 0
      ? $scope
      : $('#season-episodes article, ul.episodios li, .episodios li, li.episodio, article.episodio');

  const out = [];
  const seen = new Set();

  $elements.each((_, el) => {
    const $el = $(el);
    const $a = $el.find('h2 a[href], .episodiotitle a[href], a[href]').first();
    const rawHref = $a.attr('href') || '';
    if (!rawHref || (!/\/episodios?\//i.test(rawHref) && !/-temporada-/i.test(rawHref))) return;

    const absUrl = resolveUrl(baseUrl, rawHref);
    if (!absUrl || seen.has(absUrl)) return;

    const numerando = $el.find('span.bg-main, .numerando, .ep-num').first().text().trim();
    let sNum = seasonNumber != null ? Number(seasonNumber) : null;
    let eNum = null;

    const sxMatch =
      numerando.match(/(\d+)\s*[-x×]\s*(\d+)/i) ||
      rawHref.match(/temporada-(\d+)-episodio-(\d+)/i) ||
      rawHref.match(/(\d+)x0*(\d+)(?:\/|$)/i) ||
      $el.text().match(/(\d+)x0*(\d+)/i);

    if (sxMatch) {
      sNum = Number(sxMatch[1]);
      eNum = Number(sxMatch[2]);
    } else {
      const epDigits = numerando.replace(/\D+/g, '');
      if (epDigits) eNum = Number(epDigits);
    }

    if (seasonNumber != null && sNum != null && sNum !== Number(seasonNumber)) return;
    if (!eNum) return;

    seen.add(absUrl);
    out.push({
      url: absUrl,
      season: sNum ?? Number(seasonNumber ?? 1),
      episode: eNum,
      title: $a.text().trim(),
    });
  });

  return out;
}

async function resolveCuevanaHtmlFallback(media, { baseUrl, provider = 'Cuevana3', timeoutMs = 12_000 }) {
  const queries = buildCuevanaQueries(media);
  if (!queries.length) return [];

  let matched = null;
  let activeBase = baseUrl;

  for (const q of queries.slice(0, 3)) {
    const searchUrl = `${activeBase}/?s=${encodeURIComponent(q)}`;
    const res = await fetchText(searchUrl, {
      headers: buildBrowserHeaders({ Referer: `${activeBase}/` }),
      timeoutMs: Math.min(timeoutMs, 6500),
      retries: 0,
    });
    if (!res.ok || !res.text) continue;
    activeBase = getOrigin(res.url || searchUrl) || activeBase;
    const posts = parseCuevanaHtmlSearch(res.text, res.url || searchUrl);
    matched = pickCuevanaPost(posts, media);
    if (matched) break;
  }

  if (!matched?.url) return [];

  let targetPageUrl = matched.url;
  let targetHtml = '';

  const showRes = await fetchText(matched.url, {
    headers: buildBrowserHeaders({ Referer: `${activeBase}/` }),
    timeoutMs: Math.min(timeoutMs, 7000),
  });
  if (!showRes.ok || !showRes.text) return [];
  const showFinalUrl = showRes.url || matched.url;
  activeBase = getOrigin(showFinalUrl) || activeBase;

  if (media.type === 'movie') {
    targetPageUrl = showFinalUrl;
    targetHtml = showRes.text;
  } else {
    const $show = cheerio.load(showRes.text);
    const postId =
      $show('#season-wrapper').attr('data-post-id') ||
      $show('#player-wrapper').attr('data-post_id') ||
      '';
    const nonce = showRes.text.match(/wpApiSettings\s*=\s*\{[^}]*?"nonce"\s*:\s*"([^"]+)"/)?.[1] || '';

    let episodeUrl = null;

    // 1) WordPress REST `wp-json/cuevana/v1/get-season-episodes` (CuevanaEuProvider)
    if (postId && nonce) {
      const epApiUrl = `${activeBase}/wp-json/cuevana/v1/get-season-episodes?${new URLSearchParams({
        id: String(postId),
        season: String(media.season),
      })}`;
      const epApiRes = await fetchJson(epApiUrl, {
        headers: buildApiHeaders({ Referer: showFinalUrl, 'X-WP-Nonce': nonce }),
        timeoutMs: Math.min(timeoutMs, 6000),
        retries: 0,
      });
      const epList = Array.isArray(epApiRes.data?.episodes) ? epApiRes.data.episodes : [];
      const foundEp = epList.find(
        (ep) => Number(ep?.snum ?? media.season) === Number(media.season) && Number(ep?.enum) === Number(media.episode),
      );
      if (foundEp) {
        const seriesPath = new URL(showFinalUrl).pathname.replace(/^\/+|\/+$/g, '');
        episodeUrl = `${activeBase}/${seriesPath}/temporada-${media.season}/episodio-${media.episode}/`;
      }
    }

    // 2) HTML episode list (`div.se-c`, `#season-episodes`, or `"todos los episodios"` link)
    if (!episodeUrl) {
      let parsedEps = parseCuevanaHtmlEpisodes(showRes.text, showFinalUrl, media.season);
      if (parsedEps.length === 0) {
        const allLink = $show('a[href]')
          .toArray()
          .map((a) => ({ text: $show(a).text(), href: $show(a).attr('href') || '' }))
          .find((a) => /todos los episodi/i.test(a.text) || /\/episodios\//i.test(a.href));
        if (allLink?.href) {
          const allUrl = resolveUrl(showFinalUrl, allLink.href);
          if (allUrl && allUrl !== showFinalUrl) {
            const allRes = await fetchText(allUrl, {
              headers: buildBrowserHeaders({ Referer: showFinalUrl }),
              timeoutMs: Math.min(timeoutMs, 6500),
            });
            if (allRes.ok && allRes.text) {
              parsedEps = parseCuevanaHtmlEpisodes(allRes.text, allRes.url || allUrl, media.season);
            }
          }
        }
      }
      episodeUrl = parsedEps.find((ep) => ep.episode === Number(media.episode))?.url || null;
    }

    if (!episodeUrl) return [];

    const epPageRes = await fetchText(episodeUrl, {
      headers: buildBrowserHeaders({ Referer: showFinalUrl }),
      timeoutMs: Math.min(timeoutMs, 7000),
    });
    if (!epPageRes.ok || !epPageRes.text) return [];
    targetPageUrl = epPageRes.url || episodeUrl;
    targetHtml = epPageRes.text;
  }

  // Extract embeds from HTML page: Ryusaki Sync (`wp-json/ryusaki-sync/v1/request-stream`) + iframes/data-video
  const candidateEntries = [];
  const $page = cheerio.load(targetHtml);
  const pageTmdbId =
    $page('#player-wrapper').attr('data-id') ||
    $page('div[data-id]').first().attr('data-id') ||
    (media.tmdbId ? String(media.tmdbId) : '');
  const pageNonce = targetHtml.match(/wpApiSettings\s*=\s*\{[^}]*?"nonce"\s*:\s*"([^"]+)"/)?.[1] || '';

  if (pageTmdbId && pageNonce) {
    const ryusakiButtons = [];
    $page('[data-server-id]').each((_, btn) => {
      const serverId = String($page(btn).attr('data-server-id') || '').trim();
      if (!serverId) return;
      const lang = $page(btn).attr('data-lang') || $page(btn).attr('data-language') || $page(btn).text() || 'No identificado';
      const serverName = $page(btn).attr('data-server-name') || $page(btn).text() || '';
      ryusakiButtons.push({ serverId, lang, serverName });
    });

    for (const btn of ryusakiButtons.slice(0, 4)) {
      try {
        const bodyParams = new URLSearchParams({
          tmdbId: String(pageTmdbId),
          contentType: media.type === 'series' ? 'tv' : 'movie',
          serverId: btn.serverId,
        });
        if (media.type === 'series') {
          bodyParams.set('season', String(media.season));
          bodyParams.set('episode', String(media.episode));
        }
        const ryuRes = await fetchJson(`${activeBase}/wp-json/ryusaki-sync/v1/request-stream`, {
          method: 'POST',
          headers: buildApiHeaders({
            Referer: targetPageUrl,
            'X-WP-Nonce': pageNonce,
            'Content-Type': 'application/x-www-form-urlencoded',
          }),
          body: bodyParams.toString(),
          timeoutMs: Math.min(timeoutMs, 6000),
          retries: 0,
        });
        if (ryuRes.ok) {
          const data = ryuRes.data;
          if (data?.streamUrl && /^https?:\/\//i.test(data.streamUrl)) {
            candidateEntries.push({
              url: data.streamUrl,
              server: btn.serverName,
              language: btn.lang,
              quality: '',
            });
          }
        }
      } catch {
        // Ignore individual Ryusaki button errors
      }
    }
  }

  $page('[data-video], [data-player], [data-embed]').each((_, el) => {
    const raw =
      $page(el).attr('data-video') || $page(el).attr('data-player') || $page(el).attr('data-embed') || '';
    const resolved = resolveUrl(targetPageUrl, raw);
    if (resolved && /^https?:\/\//i.test(resolved) && !isBlacklistedUrl(resolved)) {
      candidateEntries.push({
        url: resolved,
        server: $page(el).text() || '',
        language: $page(el).attr('data-lang') || 'No identificado',
        quality: $page(el).attr('data-quality') || '',
      });
    }
  });

  for (const frame of extractFrameUrlsFromHtml(targetHtml, targetPageUrl)) {
    if (!candidateEntries.some((c) => c.url === frame)) {
      candidateEntries.push({ url: frame, server: '', language: 'No identificado', quality: '' });
    }
  }

  if (!candidateEntries.length) return [];

  const groups = await mapLimit(candidateEntries.slice(0, 5), 3, async (emb) => {
    const lang = normalizeCuevanaLanguage(emb);
    const hostHint = extractCuevanaServerName(emb, activeBase);
    const quality = detectQuality(emb.url, emb.quality || '');
    const frames = await resolveJumpFrames(emb.url, { referer: targetPageUrl, timeoutMs: 7000 });
    const here = [];
    for (const frameUrl of frames.slice(0, 2)) {
      const streams = await extractCuevanaFrameStreams(frameUrl, {
        provider,
        hostHint,
        lang,
        quality,
        referer: targetPageUrl,
        timeoutMs: 8000,
      });
      here.push(...streams);
    }
    return here;
  });

  return fulfilledValues(groups);
}

export async function resolveCuevana3Streams(media, config = {}, { observe } = {}) {
  const baseUrl = String(config.cuevana3BaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const defaultApiUrl = 'https://cuevanas3.pro/wp-api/v1';
  const configuredApiUrl = String(config.cuevana3ApiUrl || '').trim();
  // When a mirror overrides cuevana3BaseUrl while cuevana3ApiUrl is still the default,
  // target the mirror's own /wp-api/v1 and always allow HTML/WP-JSON fallback if the API fails.
  const apiUrl =
    configuredApiUrl === defaultApiUrl && baseUrl !== DEFAULT_BASE_URL
      ? `${baseUrl}/wp-api/v1`
      : configuredApiUrl || `${baseUrl}/wp-api/v1`;
  return resolveWpApiStreams(media, {
    baseUrl,
    apiUrl,
    provider: 'Cuevana3',
    timeoutMs: config.providerTimeoutMs,
    observe,
    allowHtmlFallback: true,
  });
}

// Public JSON protocol used by several separately hosted catalog frontends.
export async function resolveWpApiStreams(
  media,
  {
    baseUrl, apiUrl: apiBase, provider, timeoutMs = 15_000, observe, allowHtmlFallback = false,
    maxSearchQueries = 4, maxSearchPages = 2, maxEpisodePages = 4,
    searchPageSize = 24, episodePageSize = 100, retries = 1,
    minRequestIntervalMs = 0, acceptUrl, maxEmbeds = 6, embedConcurrency = 3,
  },
) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (
    media.type === 'series' &&
    // Season 0 (specials) is valid here, matching PelisJuanita/MovieMaster;
    // this resolver was the outlier rejecting it before any API call.
    (!Number.isSafeInteger(media.season) || media.season < 0 || !Number.isSafeInteger(media.episode) || media.episode < 1)
  ) {
    return [];
  }

  let activeBaseUrl = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  let apiUrl = String(apiBase || `${activeBaseUrl}/wp-api/v1`).replace(/\/+$/, '');
  const getHeaders = () => buildApiHeaders({ Referer: `${activeBaseUrl}/` });

  const queries = buildCuevanaQueries(media);
  if (!queries.length) return [];

  let anyApiRespondedOk = false;
  let apiBlocked = false;
  const interval = Number.isFinite(Number(minRequestIntervalMs))
    ? Math.max(0, Math.min(5000, Number(minRequestIntervalMs))) : 0;
  const getJson = async (url, requestTimeout, requestRetries = retries) => {
    await upstreamRequestGate(new URL(url).origin, interval, { signal: getRequestContext()?.signal });
    return fetchJson(url, {
      headers: getHeaders(), timeoutMs: requestTimeout, retries: requestRetries,
      acceptUrl, maxBytes: 1024 * 1024,
    });
  };

  const search = async (q, page) => {
    const url = `${apiUrl}/search?${new URLSearchParams({ q, page: String(page), postType: 'any', postsPerPage: String(searchPageSize) })}`;
    const response = await getJson(url, Math.min(timeoutMs, 6000), page === 1 ? retries : 0);
    if ([401, 403, 429].includes(response.status)) apiBlocked = true;
    if (response.ok && response.data && typeof response.data === 'object') {
      anyApiRespondedOk = true;
      // Adapt automatically if the Cuevana domain redirected to a new mirror host
      const redirectedOrigin = response.url ? getOrigin(response.url) : '';
      if (!apiBase && redirectedOrigin && redirectedOrigin !== activeBaseUrl) {
        activeBaseUrl = redirectedOrigin;
        apiUrl = `${activeBaseUrl}/wp-api/v1`;
      }
    }
    const posts = response.ok ? response.data?.data?.posts : null;
    const post = pickCuevanaPost(posts, media);
    observe?.({
      stage: 'search',
      format: 'json',
      requestedUrl: url,
      response,
      matched: Boolean(post),
      entries: Array.isArray(posts) ? posts.length : null,
    });
    return post;
  };

  let matchedPost = null;
  for (const query of queries.slice(0, Math.max(1, Math.min(6, maxSearchQueries)))) {
    matchedPost = await search(query, 1);
    if (matchedPost || apiBlocked) break;
    // If the API endpoint itself failed, stop burning the provider budget.
    if (!anyApiRespondedOk) {
      if (allowHtmlFallback && !apiBlocked) {
        return resolveCuevanaHtmlFallback(media, { baseUrl: activeBaseUrl, provider, timeoutMs });
      }
      return [];
    }
  }
  if (!matchedPost && anyApiRespondedOk && !apiBlocked && maxSearchPages > 1) {
    matchedPost = await search(queries[0], 2);
  }

  if (!matchedPost || apiBlocked) {
    if (allowHtmlFallback && !apiBlocked && remainingBudgetMs() >= 2500) {
      return resolveCuevanaHtmlFallback(media, { baseUrl: activeBaseUrl, provider, timeoutMs });
    }
    return [];
  }

  let targetPost = matchedPost;
  if (media.type === 'series') {
    let epPost = null;
    for (let page = 1; page <= Math.max(1, Math.min(4, maxEpisodePages)) && !epPost && !apiBlocked; page++) {
      const url = `${apiUrl}/single/episodes/list?${new URLSearchParams({
        _id: String(matchedPost._id),
        season: String(media.season),
        page: String(page),
        postsPerPage: String(episodePageSize),
      })}`;
      const response = await getJson(url, Math.min(timeoutMs, 6500), retries);
      if ([401, 403, 429].includes(response.status)) apiBlocked = true;
      const payload = response.ok ? response.data?.data : null;
      const posts = Array.isArray(payload) ? payload : Array.isArray(payload?.posts) ? payload.posts : [];
      epPost = pickCuevanaEpisode(posts, media.season, media.episode);
      observe?.({
        stage: 'episode',
        format: 'json',
        requestedUrl: url,
        response,
        matched: Boolean(epPost),
        entries: posts.length,
      });
      // Do not stop at a short page: the server may cap its page size below
      // what we requested (LaMovie asks for 80) and the episode can still be
      // on page 2. Only an empty page or an explicit pagination hint ends
      // the scan; the loop bound still caps the extra requests.
      if (!posts.length) break;
      const pag = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
      const totalPages = Number(pag.totalPages ?? pag.total_pages ?? pag.pages ?? NaN);
      const hasNext = pag.has_next ?? pag.hasNext ?? null;
      if (hasNext === false || (Number.isFinite(totalPages) && totalPages > 0 && page >= totalPages)) break;
    }
    if (!epPost) {
      observe?.({ stage: 'episode-missing' });
      return [];
    }
    targetPost = epPost;
  }

  if (apiBlocked) return [];
  const playerUrl = `${apiUrl}/player?postId=${encodeURIComponent(targetPost._id)}`;
  const playerRes = await getJson(playerUrl, Math.min(timeoutMs, 7000), retries);
  if ([401, 403, 429].includes(playerRes.status)) apiBlocked = true;

  const rawEmbeds = Array.isArray(playerRes.ok ? playerRes.data?.data?.embeds : null)
    ? playerRes.data.data.embeds
    : [];

  const embeds = rawEmbeds
    .filter((e) => {
      if (!e || typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url)) return false;
      if (isBlacklistedUrl(e.url)) return false;
      if (media.type === 'series') {
        // The player is already scoped to the exact episode; FastAPI also uses `0`
        // as an unset placeholder. Reject only explicit positive conflicts.
        if (e.season != null && e.season !== '' && Number(e.season) > 0 && Number(e.season) !== Number(media.season)) {
          return false;
        }
        if (
          e.episode != null &&
          e.episode !== '' &&
          Number(e.episode) > 0 &&
          Number(e.episode) !== Number(media.episode)
        ) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => scoreCuevanaEmbed(b, activeBaseUrl) - scoreCuevanaEmbed(a, activeBaseUrl));

  observe?.({ stage: 'player', format: 'json', requestedUrl: playerUrl, response: playerRes, entries: rawEmbeds.length });
  if (!embeds.length || apiBlocked) {
    if (allowHtmlFallback && !apiBlocked && remainingBudgetMs() >= 2500) {
      return resolveCuevanaHtmlFallback(media, { baseUrl: activeBaseUrl, provider, timeoutMs });
    }
    return [];
  }

  const groups = await mapLimit(
    selectCuevanaEmbeds(embeds, Math.max(1, Math.min(8, maxEmbeds))),
    Math.max(1, Math.min(4, embedConcurrency)),
    async (emb) => {
    const lang = normalizeCuevanaLanguage(emb);
    const hostHint = extractCuevanaServerName(emb, activeBaseUrl);
    const qualityLabel = [emb.quality, emb.qualityLabel, emb.resolution].filter(Boolean).join(' ');
    const quality = detectQuality(emb.url, qualityLabel);
    const frames = await resolveJumpFrames(emb.url, { referer: `${activeBaseUrl}/`, timeoutMs: 7000 });
    const here = [];

    for (const frameUrl of frames.slice(0, 2)) {
      const extracted = await extractCuevanaFrameStreams(frameUrl, {
        provider,
        hostHint,
        lang,
        quality,
        referer: `${activeBaseUrl}/`,
        timeoutMs: 8000,
      });
      here.push(...extracted);
    }
    return here;
  });

  const streams = fulfilledValues(groups);
  if (streams.length === 0 && allowHtmlFallback && remainingBudgetMs() >= 2500) {
    return resolveCuevanaHtmlFallback(media, { baseUrl: activeBaseUrl, provider, timeoutMs });
  }
  return streams;
}
