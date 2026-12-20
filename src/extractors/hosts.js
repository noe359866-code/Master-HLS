import * as cheerio from 'cheerio';
import {
  decodeBase64Payloads,
  decodeJuicyCodes,
  decryptBysePlayback,
  evaluateJsConcatSubstrings,
  extractVoeFromHtml,
  solveAltchaChallengeAsync,
  unpackAllDeanEdwards,
  unescapeSource,
} from '../utils/crypto.js';
import {
  buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, getOrigin, readBodyCapped, resolveUrl, withHttpResponse,
} from '../utils/http.js';
import { classifyMediaUrl } from '../utils/stream.js';
import { SIGNED_URL_SAFETY_MARGIN_MS, isSignedUrlExpired } from '../utils/signed-url.js';

const SUBTITLE_SKIP_RE = /thumbnail\.vtt|\/thumbnails?\/|sprite\.vtt/i;
const AD_IFRAME_RE = /about:blank|google|gstatic|facebook|twitter|doubleclick|adsystem|adservice|cloudflare|recaptcha|hcaptcha|\/ads?\/|popunder|banner/i;
const VIMEOS_PLAYBACK_CREDENTIAL_RE = /^[0-9a-f]{64}$/i;
const VIMEOS_HOST_RE = /(?:^|\.)vimeos\.(?:net|com|zip|xyz|site|org)$/i;

function buildCorpuses(html) {
  const raw = String(html || '');
  const list = [raw, unescapeSource(raw)];
  for (const m of raw.matchAll(/https?(?:%3A%2F%2F|%253A%252F%252F)[^\s"'`<>\\)]+/gi)) {
    try {
      let dec = decodeURIComponent(m[0]);
      if (/^https?%3A%2F%2F/i.test(dec)) dec = decodeURIComponent(dec);
      list.push(dec, unescapeSource(dec));
    } catch {
      // Ignore malformed percent-encoding
    }
  }
  for (const jc of decodeJuicyCodes(raw)) {
    list.push(jc, unescapeSource(jc));
  }
  for (const unpacked of unpackAllDeanEdwards(raw)) {
    list.push(unpacked, unescapeSource(unpacked));
  }
  for (const b64 of decodeBase64Payloads(raw)) {
    list.push(b64, unescapeSource(b64));
  }
  return list;
}

function subtitleLangFrom(raw) {
  const s = String(raw || '').toLowerCase();
  if (/eng|english|ingl/.test(s)) return 'eng';
  if (/por|portugu/.test(s)) return 'por';
  return 'spa';
}

/**
 * Extract caption/subtitle tracks (.srt/.vtt) from JWPlayer `tracks:[...]`,
 * Playerjs `subtitle:"..."` configs and HTML <track> tags. Works on packed,
 * base64-encoded and JuicyCodes corpora too. Thumbnails/sprites are skipped.
 */
export function extractSubtitlesFromText(text, baseUrl = '') {
  const out = [];
  const seen = new Set();

  const push = (raw, langRaw = '') => {
    const resolved = baseUrl ? resolveUrl(baseUrl, raw) : String(raw || '').trim();
    if (!resolved) return;
    const cleaned = resolved.replace(/\\/g, '');
    if (SUBTITLE_SKIP_RE.test(cleaned)) return;
    if (!/\.(?:srt|vtt)(?:\?|$)/i.test(cleaned)) return;
    if (seen.has(cleaned)) return;
    seen.add(cleaned);
    out.push({ url: cleaned, lang: subtitleLangFrom(langRaw) });
  };

  for (const corpus of buildCorpuses(text)) {
    // JWPlayer tracks: [{ file: "...", label: "Español", kind: "captions" }]
    const tracksMatch = corpus.match(/tracks\s*:\s*\[([\s\S]*?)\]/);
    if (tracksMatch) {
      const objRe = /\{([^{}]+)\}/g;
      let om;
      while ((om = objRe.exec(tracksMatch[1])) !== null) {
        const inner = om[1];
        if (/kind["']?\s*:\s*["']?(?:thumbnails|chapters|metadata)/i.test(inner)) continue;
        const file = inner.match(/["']?file["']?\s*:\s*["']([^"']+)["']/i)?.[1];
        const label = inner.match(/["']?(?:label|srclang|language)["']?\s*:\s*["']([^"']+)["']/i)?.[1] || '';
        if (file) push(file, label);
      }
    }

    // Playerjs / generic: subtitle: "[Español]https://...srt,[English]https://...srt"
    const subMatch = corpus.match(/["']?(?:subtitle|subtitles|captions)["']?\s*[:=]\s*["']([^"']+\.(?:srt|vtt)[^"']*)["']/i);
    if (subMatch) {
      for (const part of subMatch[1].split(',')) {
        const label = part.match(/^\[([^\]]+)\]/)?.[1] || '';
        const url = part.replace(/^\[[^\]]+\]/, '').trim();
        if (url) push(url, label);
      }
    }

    // HTML <track kind="captions" src="..." srclang="es">
    const trackRe = /<track\b[^>]*>/gi;
    let tm;
    while ((tm = trackRe.exec(corpus)) !== null) {
      const tag = tm[0];
      if (/kind\s*=\s*["']?(?:thumbnails|chapters|metadata)/i.test(tag)) continue;
      const src = tag.match(/src\s*=\s*["']([^"']+)["']/i)?.[1];
      const srclang = tag.match(/srclang\s*=\s*["']([^"']+)["']/i)?.[1] || tag.match(/label\s*=\s*["']([^"']+)["']/i)?.[1] || '';
      if (src) push(src, srclang);
    }
  }

  return out;
}

function normalizeMediaCandidate(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  value = value
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/gi, '&')
    .replace(/&#x0*26;/gi, '&')
    .replace(/\\u0026/gi, '&')
    .replace(/\\x26/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/\\u003a/gi, ':')
    .replace(/\\u002f/gi, '/')
    .replace(/\\x3a/gi, ':')
    .replace(/\\x2f/gi, '/');
  // Some players URL-encode only the scheme/separators while leaving signed
  // query parameters untouched. Decode those forms without rewriting tokens.
  if (/^https?%3a%2f%2f/i.test(value)) {
    try { value = decodeURIComponent(value); } catch { /* keep the original */ }
  }
  return value.replace(/[\\"'`<>\\s]+$/, '');
}

const STRUCTURED_MEDIA_KEYS = /^(?:file|src|source|url|hls|hlsurl|hls_url|hlsmanifesturl|hlsmasterplaylisturl|ondemandhls|m3u8|playlist|manifest|mp4|mkv|matroska|videourl|video_url|streamurl|stream_url)$/i;
const STRUCTURED_TYPE_KEYS = /^(?:type|mime|mimetype|contenttype|content_type|format|protocol)$/i;

function extractStructuredMedia(text, baseUrl, pushUrl) {
  const source = String(text || '');
  const scripts = [];
  try {
    const $ = cheerio.load(source);
    $('script').each((_, el) => {
      const body = $(el).html() || '';
      const type = String($(el).attr('type') || '').toLowerCase();
      if (body && (/(?:json|ld\+json)/.test(type) || /^[\s\[{]/.test(body))) scripts.push(body);
    });
  } catch { /* Scan the raw text if malformed HTML. */ }
  // Also accept raw JSON payloads and JSON nested in escaped script tags.
  if (/^\s*[\[{]/.test(source)) scripts.push(source);

  const parseJsonCandidates = (value, baseType = '', inheritedLabel = '', depth = 0, budget = { nodes: 0 }) => {
    if (depth > 14 || budget.nodes++ > 5000 || value == null) return;
    if (Array.isArray(value)) {
      for (const child of value) parseJsonCandidates(child, baseType, inheritedLabel, depth + 1, budget);
      return;
    }
    if (typeof value !== 'object') return;
    const ownType = Object.entries(value).find(([key]) => STRUCTURED_TYPE_KEYS.test(key))?.[1];
    const typeHint = typeof ownType === 'string' ? ownType : baseType;
    const ownLabel = Object.entries(value).find(([key]) => /^(?:label|quality|resolution|res)$/i.test(key))?.[1];
    const label = typeof ownLabel === 'string' || typeof ownLabel === 'number' ? String(ownLabel) : inheritedLabel;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string' && STRUCTURED_MEDIA_KEYS.test(key)) {
        const keyType = /^(?:hls|m3u8|playlist|manifest|hlsurl|hls_url|hlsmanifesturl|hlsmasterplaylisturl|ondemandhls)$/i.test(key)
          ? 'hls' : /^(?:mkv|matroska)$/i.test(key) ? 'mkv' : typeHint;
        pushUrl(normalizeMediaCandidate(child), keyType, label);
      } else if (child && typeof child === 'object') {
        parseJsonCandidates(child, typeHint, label, depth + 1, budget);
      }
    }
  };

  for (const script of scripts.slice(0, 100)) {
    let candidate = script.trim();
    candidate = candidate.replace(/^<!--|-->$/g, '').trim();
    for (const attempt of [candidate, unescapeSource(candidate)]) {
      try { parseJsonCandidates(JSON.parse(attempt)); } catch { /* Not standalone JSON. */ }
    }
  }

  // HTML5 and lazy-player attributes, including extensionless HLS sources with
  // an explicit MIME type. This also catches relative URLs reliably.
  try {
    const $ = cheerio.load(source);
    $('video, source, track, [data-src], [data-file], [data-hls], [data-m3u8]').each((_, el) => {
      const node = $(el);
      const type = node.attr('type') || (node.attr('data-hls') != null || node.attr('data-m3u8') != null ? 'hls' : '');
      const raw = node.attr('src') || node.attr('data-src') || node.attr('data-file') || node.attr('data-hls') || node.attr('data-m3u8');
      if (raw && !/^(?:track)$/i.test(el.tagName || '')) pushUrl(normalizeMediaCandidate(raw), type, node.attr('label') || node.attr('data-quality') || node.attr('size') || '');
    });
  } catch { /* Keep the regex-based fallback below. */ }
}

export function extractMediaUrlsFromText(text, baseUrl = '') {
  const found = [];
  const seen = new Set();

  const pushUrl = (rawUrl, declaredType = '', label = '', quoted = false) => {
    const candidate = normalizeMediaCandidate(rawUrl);
    const resolved = baseUrl ? resolveUrl(baseUrl, candidate) : candidate;
    if (!resolved) return;
    let parsed;
    try { parsed = new URL(resolved); } catch { return; }
    if (parsed.username || parsed.password) return;
    const cleaned = quoted ? parsed.href : parsed.href.replace(/[),;]+$/, '');
    const fmt = classifyMediaUrl(cleaned, declaredType);
    if (!fmt) return;
    if (seen.has(cleaned)) return;
    seen.add(cleaned);
    found.push({ url: cleaned, format: fmt, quality: String(label || '').trim() });
  };

  extractStructuredMedia(text, baseUrl, pushUrl);

  for (const corpus of buildCorpuses(text)) {
    // 0. `links = {"hls4": "...", "hls2": "...", "hls": "..."}` used by VidHide/StreamWish/EarnVids
    for (const linksMatch of corpus.matchAll(/\blinks\s*[:=]\s*\{([^}]+)\}/gi)) {
      for (const key of ['hls4', 'hls3', 'hls2', 'hls']) {
        const km = linksMatch[1].match(new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`, 'i'));
        if (km) pushUrl(km[1], 'hls');
      }
    }

    // 1a. Explicit HLS-keyed properties (may be extensionless or .txt on modern CDNs)
    const hlsKeyedRe =
      /["']?(?:hls\d?(?:_?url)?|hlsManifestUrl|hlsMasterPlaylistUrl|ondemandHls|m3u8(?:_?url)?|playlist|manifest)["']?\s*[:=]\s*["'`]((?:https?:)?\/\/[^"'`\s<>\\]+|\/[^"'`\s<>\\]+)["'`]/gi;
    let m;
    while ((m = hlsKeyedRe.exec(corpus)) !== null) {
      pushUrl(m[1], 'hls');
    }

    // 1b. Generic keyed player properties: file: "...", src: "...", mp4/mkv: "..."
    const keyedRe =
      /(?:file|src|source|url|mp4|mkv|video(?:_?url)?|stream(?:_?url)?|link|download(?:_?url)?|play(?:_?url)?)\s*[:=]\s*["'`]((?:https?:)?\/\/[^"'`\s<>\\]+|\/[^"'`\s<>\\]+\.(?:m3u8|mp4|mkv)[^"'`\s<>\\]*)["'`]/gi;
    while ((m = keyedRe.exec(corpus)) !== null) {
      pushUrl(m[1]);
    }

    // 2a. Typed sources: { file/src/url: "...", type: "application/x-mpegURL" | "video/mp4" }
    const typedRe =
      /["']?(?:file|src|url)["']?\s*[:=]\s*["'`]((?:https?:)?\/\/[^"'`\s<>\\]+|\/[^"'`\s<>\\]+)["'`][^{}]{0,200}?\b["']?type["']?\s*[:=]\s*["'`]([^"'`]+)["'`]/gi;
    while ((m = typedRe.exec(corpus)) !== null) {
      pushUrl(m[1], m[2]);
    }

    // 2b. Reverse order typed sources: { type: "hls" | "application/x-mpegURL", file/src/url: "..." }
    const reverseTypedRe =
      /["']?type["']?\s*[:=]\s*["'`]([^"'`]+)["'`][^{}]{0,200}?\b["']?(?:file|src|url)["']?\s*[:=]\s*["'`]((?:https?:)?\/\/[^"'`\s<>\\]+|\/[^"'`\s<>\\]+)["'`]/gi;
    while ((m = reverseTypedRe.exec(corpus)) !== null) {
      pushUrl(m[2], m[1]);
    }

    // A quoted URL is delimited by its matching quote, not by commas or
    // semicolons. Vimeos publishes HLS variant paths such as ,n,h,.urlset.
    const quotedRe = /(["'`])((?:https?:)?\/\/[^\s"'`<>\\]+?\.(?:m3u8|mp4|mkv)(?:[?#][^\s"'`<>\\]*)?)\1/gi;
    while ((m = quotedRe.exec(corpus)) !== null) {
      pushUrl(m[2], '', '', true);
    }

    // 4. Unquoted direct .m3u8, .mp4 or .mkv URLs.
    const directRe = /(?:https?:)?\/\/[^\s"'`<>\\)\]},;]+?\.(?:m3u8|mp4|mkv)(?:\?[^\s"'`<>\\)\]},;]*)?/gi;
    while ((m = directRe.exec(corpus)) !== null) {
      pushUrl(m[0]);
    }
  }

  // Prefer HLS master playlists first, then higher quality / longer URLs
  return found.sort((a, b) => {
    if (a.format !== b.format) return a.format === 'hls' ? -1 : 1;
    const aMaster = /master|index|playlist|video\.m3u8/i.test(a.url) ? 1 : 0;
    const bMaster = /master|index|playlist|video\.m3u8/i.test(b.url) ? 1 : 0;
    if (aMaster !== bMaster) return bMaster - aMaster;
    return b.url.length - a.url.length;
  });
}

function makeResult({
  url, format, host, language = '', quality = '', referer = '', origin = '', subtitles = [], playbackCredential = '',
}) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)
    || isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS)) return null;
  let playbackCredentialOrigin = '';
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
    if (String(host || '').toLowerCase() === 'vimeos'
      && VIMEOS_PLAYBACK_CREDENTIAL_RE.test(String(playbackCredential))) {
      playbackCredentialOrigin = parsed.origin;
    }
  } catch {
    return null;
  }
  const fmt = classifyMediaUrl(url, format || '');
  if (!fmt || (format && format !== fmt)) return null;
  const headers = {};
  if (referer) headers.Referer = referer;
  if (origin) headers.Origin = origin;
  if (playbackCredentialOrigin) {
    headers['X-XVS-Playback'] = String(playbackCredential);
  }
  return {
    url,
    format: fmt,
    host,
    language,
    quality,
    headers,
    subtitles,
    ...(playbackCredentialOrigin ? { playbackCredentialOrigin } : {}),
  };
}

function isUrlAllowed(allowUrl, url, candidate) {
  if (!allowUrl) return true;
  try { return Boolean(allowUrl(url, candidate)); } catch { return false; }
}

function filterStreamPolicy(streams, allowUrl, allowSubtitleUrl = allowUrl) {
  if (!Array.isArray(streams)) return [];
  const valid = streams.filter((stream) => Boolean(stream?.url));
  if (!allowUrl && !allowSubtitleUrl) return valid;
  return valid.filter((stream) => isUrlAllowed(allowUrl, stream.url, stream)
    && (!stream.finalUrl || isUrlAllowed(allowUrl, stream.finalUrl, stream)))
    .map((stream) => {
      if (!Array.isArray(stream.subtitles)) return stream;
      const subtitles = stream.subtitles.filter((subtitle) => isUrlAllowed(allowSubtitleUrl, subtitle?.url, stream));
      return subtitles.length === stream.subtitles.length ? stream : { ...stream, subtitles };
    });
}

/**
 * Paulinito extractor (used by Pelis182): supports plain JWPlayer & JuicyCodes.
 */
export async function extractPaulinito(embedUrl, { referer = 'https://pelis182.net/', language = '', timeoutMs = 10_000, allowUrl, allowSubtitleUrl = allowUrl } = {}) {
  const cleanUrl = String(embedUrl || '').split('#')[0].trim();
  const res = await fetchText(cleanUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text || !isUrlAllowed(allowUrl, res.url || cleanUrl)) return [];

  const playerOrigin = getOrigin(res.url || cleanUrl, 'https://paulinito.com');
  const streamReferer = `${playerOrigin}/`;
  const corpuses = buildCorpuses(res.text);
  const subtitles = extractSubtitlesFromText(res.text, res.url || cleanUrl)
    .filter((subtitle) => isUrlAllowed(allowSubtitleUrl, subtitle.url));

  const out = [];
  const seenUrls = new Set();

  // Try structured JWPlayer sources:[...] first to preserve labels/types
  for (const corpus of corpuses) {
    const sourcesBlock = corpus.match(/sources\s*:\s*\[([\s\S]*?)\]/);
    if (sourcesBlock) {
      const objRe = /\{([^{}]+)\}/g;
      let om;
      while ((om = objRe.exec(sourcesBlock[1])) !== null) {
        const inner = om[1];
        const f = inner.match(/["']?file["']?\s*:\s*["'](https?:\/\/[^"']+)["']/i)?.[1];
        if (!f || seenUrls.has(f)) continue;
        const label = inner.match(/["']?label["']?\s*:\s*["']([^"']+)["']/i)?.[1] || '';
        const type = inner.match(/["']?type["']?\s*:\s*["']([^"']+)["']/i)?.[1] || '';
        const fmt = classifyMediaUrl(f, type);
        if (!fmt) continue;
        seenUrls.add(f);
        out.push(
          makeResult({
            url: f,
            format: fmt,
            host: 'Paulinito',
            language,
            quality: label,
            referer: streamReferer,
            origin: playerOrigin,
            subtitles,
          }),
        );
      }
    }
  }

  if (out.length === 0) {
    for (const item of extractMediaUrlsFromText(res.text, res.url || cleanUrl)) {
      if (seenUrls.has(item.url)) continue;
      seenUrls.add(item.url);
      out.push(
        makeResult({
          url: item.url,
          format: item.format,
          host: 'Paulinito',
          language,
          quality: item.quality,
          referer: streamReferer,
          origin: playerOrigin,
          subtitles,
        }),
      );
    }
  }

  return filterStreamPolicy(out.filter(Boolean), allowUrl, allowSubtitleUrl);
}

function extractLinksCandidates(html, baseUrl) {
  const candidates = [];
  for (const corpus of buildCorpuses(html)) {
    for (const linksMatch of corpus.matchAll(/\blinks\s*[:=]\s*\{([^}]+)\}/gi)) {
      for (const key of ['hls4', 'hls3', 'hls2', 'hls']) {
        const km = linksMatch[1].match(new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`, 'i'));
        if (km) {
          const u = resolveUrl(baseUrl, km[1]);
          const fmt = u ? classifyMediaUrl(u, 'hls') : null;
          if (fmt && !candidates.some((c) => c.url === u)) {
            candidates.push({ url: u, format: fmt, quality: '' });
          }
        }
      }
    }
  }
  return candidates;
}

function extractRedirectTarget(html, baseUrl) {
  const text = String(html || '');
  const m =
    text.match(/(?:window|top|self|document)?\.?location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/i) ||
    text.match(/(?:window|top|self|document)?\.?location\.(?:replace|assign)\s*\(\s*['"]([^'"]+)['"]\s*\)/i) ||
    text.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"';\s>]+)["']/i);
  if (!m) return null;
  const resolved = resolveUrl(baseUrl, m[1].trim());
  return resolved && resolved !== baseUrl && /^https?:\/\//i.test(resolved) ? resolved : null;
}

export async function extractVidHide(embedUrl, { referer = '', language = '', timeoutMs = 10_000, depth = 0, allowUrl, allowSubtitleUrl = allowUrl } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  if (!isUrlAllowed(allowUrl, finalUrl)) return [];
  const origin = getOrigin(finalUrl);
  const candidates = extractLinksCandidates(res.text, finalUrl)
    .filter((item) => isUrlAllowed(allowUrl, item.url));

  for (const item of extractMediaUrlsFromText(res.text, finalUrl)) {
    if (isUrlAllowed(allowUrl, item.url) && !candidates.some((c) => c.url === item.url)) candidates.push(item);
  }

  if (candidates.length === 0 && depth < 1) {
    const nextUrl = extractRedirectTarget(res.text, finalUrl);
    if (nextUrl && isUrlAllowed(allowUrl, nextUrl)) {
      return extractStreamsFromEmbed(nextUrl, { host: 'VidHide', referer: finalUrl, language, timeoutMs, depth: depth + 1, allowUrl, allowSubtitleUrl });
    }
  }

  const subtitles = extractSubtitlesFromText(res.text, finalUrl)
    .filter((subtitle) => isUrlAllowed(allowSubtitleUrl, subtitle.url));
  return candidates
    .slice(0, 3)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host: 'VidHide',
        language,
        quality: c.quality,
        referer: `${origin}/`,
        origin,
        subtitles,
      }),
    )
    .filter(Boolean);
}

export async function extractStreamWish(embedUrl, { referer = '', language = '', timeoutMs = 10_000, depth = 0, allowUrl, allowSubtitleUrl = allowUrl } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  if (!isUrlAllowed(allowUrl, finalUrl)) return [];
  const origin = getOrigin(finalUrl);
  const candidates = extractLinksCandidates(res.text, finalUrl)
    .filter((item) => isUrlAllowed(allowUrl, item.url));
  for (const item of extractMediaUrlsFromText(res.text, finalUrl)) {
    if (isUrlAllowed(allowUrl, item.url) && !candidates.some((c) => c.url === item.url)) candidates.push(item);
  }

  if (candidates.length === 0 && depth < 1) {
    const nextUrl = extractRedirectTarget(res.text, finalUrl);
    if (nextUrl && isUrlAllowed(allowUrl, nextUrl)) {
      return extractStreamsFromEmbed(nextUrl, { host: 'StreamWish', referer: finalUrl, language, timeoutMs, depth: depth + 1, allowUrl, allowSubtitleUrl });
    }
  }

  const subtitles = extractSubtitlesFromText(res.text, finalUrl)
    .filter((subtitle) => isUrlAllowed(allowSubtitleUrl, subtitle.url));
  return candidates
    .slice(0, 3)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host: 'StreamWish',
        language,
        quality: c.quality,
        referer: `${origin}/`,
        origin,
        subtitles,
      }),
    )
    .filter(Boolean);
}

export async function extractVoe(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl } = {}) {
  let currentUrl = embedUrl;
  let html = '';
  const visited = new Set();

  for (let hop = 0; hop < 3; hop++) {
    if (!currentUrl || visited.has(currentUrl)) break;
    visited.add(currentUrl);
    const res = await fetchText(currentUrl, {
      headers: buildBrowserHeaders({ Referer: hop === 0 ? referer : currentUrl }),
      timeoutMs,
      acceptUrl: allowUrl,
    });
    if (!res.ok || !res.text) return [];
    html = res.text;
    currentUrl = res.url || currentUrl;
    if (!isUrlAllowed(allowUrl, currentUrl)) return [];

    const altchaMatch = html.match(/<altcha-widget[^>]+challengeurl=["']([^"']+)["']/i);
    if (altchaMatch) {
      const challengeUrl = resolveUrl(currentUrl, altchaMatch[1]);
      if (challengeUrl) {
        const chRes = await fetchJson(challengeUrl, {
          headers: buildApiHeaders({ Referer: currentUrl }),
          timeoutMs: Math.min(timeoutMs, 6000),
          retries: 0,
          acceptUrl: allowUrl,
        });
        const solved = chRes.ok && chRes.data ? await solveAltchaChallengeAsync(chRes.data) : null;
        if (solved) {
          try {
            const postRes = await fetchText(currentUrl, {
              method: 'POST',
              headers: buildBrowserHeaders({
                Referer: currentUrl,
                'Content-Type': 'application/x-www-form-urlencoded',
              }),
              body: new URLSearchParams({ altcha: solved }).toString(),
              timeoutMs: Math.min(timeoutMs, 8000),
              retries: 0,
              acceptUrl: allowUrl,
            });
            if (postRes.ok) {
              html = postRes.text;
            }
          } catch {
            // Keep existing html
          }
        }
      }
    }

    const nextUrl = extractRedirectTarget(html, currentUrl);
    if (nextUrl && nextUrl !== currentUrl && !visited.has(nextUrl) && isUrlAllowed(allowUrl, nextUrl)) {
      currentUrl = nextUrl;
      continue;
    }
    break;
  }

  const origin = getOrigin(currentUrl);
  const out = [];

  // 1. Modern VOE F7 JSON payload
  const f7 = extractVoeFromHtml(html);
  if (f7) {
    for (const candidateUrl of [f7.source, f7.hls, f7.direct_access_url, f7.mp4]) {
      const fmt = classifyMediaUrl(candidateUrl);
      if (fmt) {
        out.push(
          makeResult({
            url: candidateUrl,
            format: fmt,
            host: 'VOE',
            language,
            referer: `${origin}/`,
            origin,
          }),
        );
      }
    }
  }

  // 2. Classic VOE patterns / packed JS / base64
  if (out.length === 0) {
    const extraRe = [
      /\['hls'\]\s*=\s*'([^']+)'/i,
      /\['mp4'\]\s*=\s*'([^']+)'/i,
      /"hls"\s*:\s*"([^"]+)"/i,
      /"mp4"\s*:\s*"([^"]+)"/i,
    ];
    for (const rx of extraRe) {
      const m = html.match(rx);
      if (m) {
        let u = m[1];
        if (!/^https?:\/\//i.test(u)) {
          try {
            u = Buffer.from(u, 'base64').toString('utf8');
          } catch {
            u = '';
          }
        }
        const fmt = classifyMediaUrl(u);
        if (fmt) {
          out.push(
            makeResult({
              url: u,
              format: fmt,
              host: 'VOE',
              language,
              referer: `${origin}/`,
              origin,
            }),
          );
        }
      }
    }
  }

  if (out.length === 0) {
    for (const c of extractMediaUrlsFromText(html, currentUrl).slice(0, 2)) {
      out.push(
        makeResult({
          url: c.url,
          format: c.format,
          host: 'VOE',
          language,
          quality: c.quality,
          referer: `${origin}/`,
          origin,
        }),
      );
    }
  }

  return filterStreamPolicy(out.filter(Boolean), allowUrl);
}

export async function extractFilemoonByse(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl, allowSubtitleUrl = allowUrl } = {}) {
  const origin = getOrigin(embedUrl);
  const codeMatch = String(embedUrl).match(/\/(?:e|d|embed|v)\/([A-Za-z0-9_-]+)/);
  const code = codeMatch ? codeMatch[1] : null;

  // 1. Try ByseSX API + AES-GCM playback decryption
  if (code) {
    const details = await fetchJson(`${origin}/api/videos/${code}/embed/details`, {
      headers: buildApiHeaders({ Referer: embedUrl }),
      timeoutMs: Math.min(timeoutMs, 7000),
      retries: 0,
      acceptUrl: allowUrl,
    });
    const frameUrl = details.ok ? details.data?.embed_frame_url : null;
    if (frameUrl && /^https?:\/\//i.test(frameUrl) && isUrlAllowed(allowUrl, frameUrl)) {
      const frameOrigin = getOrigin(frameUrl, origin);
      const frameCode = frameUrl.match(/\/(?:e|d|embed|v)\/([A-Za-z0-9_-]+)/)?.[1] || code;
      const playback = await fetchJson(`${frameOrigin}/api/videos/${frameCode}/embed/playback`, {
        headers: buildApiHeaders({
          Referer: frameUrl,
          'x-embed-parent': embedUrl,
        }),
        timeoutMs: Math.min(timeoutMs, 7000),
        retries: 0,
        acceptUrl: allowUrl,
      });
      const pb = playback.ok ? playback.data?.playback : null;
      if (pb?.iv && pb?.payload && Array.isArray(pb?.key_parts)) {
        const streamUrl = decryptBysePlayback(pb.iv, pb.payload, pb.key_parts);
        const fmt = classifyMediaUrl(streamUrl);
        if (fmt) {
          return [
            makeResult({
              url: streamUrl,
              format: fmt,
              host: 'Filemoon',
              language,
              referer: `${frameOrigin}/`,
              origin: frameOrigin,
            }),
          ].filter(Boolean).filter((stream) => isUrlAllowed(allowUrl, stream.url));
        }
      }
    }
  }

  // 2. Fallback to HTML + Dean Edwards unpacker + wrapper iframe
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  if (!isUrlAllowed(allowUrl, finalUrl)) return [];
  const media = extractMediaUrlsFromText(res.text, finalUrl)
    .filter((item) => isUrlAllowed(allowUrl, item.url));
  if (media.length > 0) {
    return media
      .slice(0, 2)
      .map((c) =>
        makeResult({
          url: c.url,
          format: c.format,
          host: 'Filemoon',
          language,
          quality: c.quality,
          referer: `${origin}/`,
          origin,
        }),
      )
      .filter(Boolean);
  }

  try {
    const $ = cheerio.load(res.text);
    const frameSrc = $('iframe[src], iframe[data-src]').first().attr('data-src') || $('iframe[src]').first().attr('src');
    const resolvedFrame = frameSrc ? resolveUrl(finalUrl, frameSrc) : null;
    if (resolvedFrame && resolvedFrame !== finalUrl && !AD_IFRAME_RE.test(resolvedFrame)
      && isUrlAllowed(allowUrl, resolvedFrame)) {
      return extractStreamsFromEmbed(resolvedFrame, { host: 'Filemoon', referer: finalUrl, language, timeoutMs, depth: 1, allowUrl, allowSubtitleUrl });
    }
  } catch {
    // Ignore HTML errors
  }

  return [];
}

export async function extractMixDrop(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text || !isUrlAllowed(allowUrl, res.url || embedUrl)) return [];

  const origin = getOrigin(res.url || embedUrl);
  for (const corpus of buildCorpuses(res.text)) {
    const wurl = corpus.match(/(?:MDCore\.)?wurl\s*=\s*["']([^"']+)["']/);
    if (wurl) {
      const u = resolveUrl(res.url || embedUrl, wurl[1]);
      const fmt = classifyMediaUrl(u, 'video/mp4');
      if (fmt && isUrlAllowed(allowUrl, u)) {
        return [
          makeResult({
            url: u,
            format: fmt,
            host: 'MixDrop',
            language,
            referer: `${origin}/`,
            origin,
          }),
        ].filter(Boolean);
      }
    }
  }

  return extractMediaUrlsFromText(res.text, res.url || embedUrl)
    .filter((c) => isUrlAllowed(allowUrl, c.url))
    .slice(0, 2)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host: 'MixDrop',
        language,
        quality: c.quality,
        referer: `${origin}/`,
        origin,
      }),
    )
    .filter(Boolean);
}

export async function extractMp4Upload(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text || !isUrlAllowed(allowUrl, res.url || embedUrl)) return [];

  const origin = getOrigin(res.url || embedUrl);
  const srcMatch = res.text.match(/player\.src\s*\(\s*["']([^"']+\.mp4[^"']*)["']/i);
  if (srcMatch) {
    const u = resolveUrl(res.url || embedUrl, srcMatch[1]);
    if (classifyMediaUrl(u) && isUrlAllowed(allowUrl, u)) {
      return [
        makeResult({
          url: u,
          format: 'mp4',
          host: 'MP4Upload',
          language,
          referer: `${origin}/`,
          origin,
        }),
      ].filter(Boolean);
    }
  }

  return extractMediaUrlsFromText(res.text, res.url || embedUrl)
    .filter((c) => !/videojs|skins/i.test(c.url) && isUrlAllowed(allowUrl, c.url))
    .slice(0, 2)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host: 'MP4Upload',
        language,
        quality: c.quality,
        referer: `${origin}/`,
        origin,
      }),
    )
    .filter(Boolean);
}

export async function extractDoodstream(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  if (!isUrlAllowed(allowUrl, finalUrl)) return [];
  const origin = getOrigin(finalUrl);
  const passMatch = res.text.match(/['"](\/pass_md5\/[^'"]+)['"]/);
  if (passMatch) {
    const tokenRes = await fetchText(`${origin}${passMatch[1]}`, {
      headers: buildBrowserHeaders({ Referer: finalUrl }),
      timeoutMs,
      acceptUrl: allowUrl,
    });
    if (tokenRes.ok && tokenRes.text && /^https?:\/\//i.test(tokenRes.text.trim())) {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
      let rnd = '';
      for (let i = 0; i < 10; i++) rnd += chars[Math.floor(Math.random() * chars.length)];
      const tokenId = passMatch[1].split('/').pop() || '';
      const mp4Url = `${tokenRes.text.trim()}${rnd}?token=${tokenId}&expiry=${Date.now()}`;
      if (!isUrlAllowed(allowUrl, mp4Url)) return [];
      return [
        makeResult({
          url: mp4Url,
          format: 'mp4',
          host: 'Doodstream',
          language,
          referer: `${origin}/`,
          origin,
        }),
      ].filter(Boolean);
    }
  }

  return extractMediaUrlsFromText(res.text, finalUrl)
    .filter((c) => isUrlAllowed(allowUrl, c.url))
    .slice(0, 2)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host: 'Doodstream',
        language,
        referer: `${origin}/`,
        origin,
      }),
    )
    .filter(Boolean);
}

export async function extractStreamtape(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text || !isUrlAllowed(allowUrl, res.url || embedUrl)) return [];

  const origin = getOrigin(res.url || embedUrl);
  const assignRe = /getElementById\(\s*['"](?:ro)?(?:bot|video)link['"]\s*\)\.innerHTML\s*=\s*([^;\n]+)/gi;
  let m;
  while ((m = assignRe.exec(res.text)) !== null) {
    const evaluated = evaluateJsConcatSubstrings(m[1]);
    if (evaluated) {
      const normalized = evaluated.startsWith('//')
        ? `https:${evaluated}`
        : evaluated.startsWith('/')
          ? `${origin}${evaluated}`
          : evaluated;
      let mp4Url = '';
      try {
        const playback = new URL(normalized);
        if (playback.protocol === 'http:' || playback.protocol === 'https:') {
          playback.searchParams.set('stream', '1');
          mp4Url = playback.href;
        }
      } catch {
        // Ignore malformed player output.
      }
      if (mp4Url && isUrlAllowed(allowUrl, mp4Url)) {
        return [
          makeResult({
            url: mp4Url,
            format: 'mp4',
            host: 'Streamtape',
            language,
            referer: `${origin}/`,
            origin,
          }),
        ].filter(Boolean);
      }
    }
  }

  return extractMediaUrlsFromText(res.text, res.url || embedUrl)
    .filter((c) => isUrlAllowed(allowUrl, c.url))
    .slice(0, 2)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host: 'Streamtape',
        language,
        referer: `${origin}/`,
        origin,
      }),
    )
    .filter(Boolean);
}

function vimeosGrantObjectEnd(text, open) {
  let depth = 0;
  let quote = '';
  let escaped = false;
  const limit = Math.min(text.length, open + 16_384);
  for (let i = open; i < limit; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function decodeVimeosGrantJson(raw) {
  return String(raw || '')
    .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
    .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function isVimeosGrantTarget(url, pageUrl) {
  try {
    const media = new URL(url);
    const page = new URL(pageUrl);
    if (media.origin === page.origin) return true;
    const mediaHost = media.hostname.toLowerCase().replace(/^www\./, '');
    const pageHost = page.hostname.toLowerCase().replace(/^www\./, '');
    if (VIMEOS_HOST_RE.test(mediaHost) && (VIMEOS_HOST_RE.test(pageHost) || pageHost === 'lamovie.link')) {
      return true;
    }
    const samePort = media.protocol === page.protocol && media.port === page.port;
    return Boolean(samePort && pageHost && (mediaHost === pageHost || mediaHost.endsWith(`.${pageHost}`)));
  } catch {
    return false;
  }
}

/** Read the JSON grant without evaluating JavaScript from the remote player. */
function extractVimeosPlaybackGrants(html, pageUrl) {
  const text = String(html || '');
  const grants = [];
  const ranges = [];
  const marker = /\bXVSPlaybackGuard\s*\.\s*create\s*\(\s*/gi;
  let match;
  let examined = 0;
  while ((match = marker.exec(text))) {
    if (examined >= 16) {
      ranges.push([match.index, text.length]);
      break;
    }
    examined += 1;
    const open = marker.lastIndex;
    if (text[open] !== '{') continue;
    const end = vimeosGrantObjectEnd(text, open);
    if (end < 0) {
      ranges.push([match.index, text.length]);
      break;
    }
    marker.lastIndex = end + 1;
    ranges.push([match.index, end + 1]);

    let grant;
    try {
      grant = JSON.parse(decodeVimeosGrantJson(text.slice(open, end + 1)));
    } catch {
      continue;
    }
    const url = resolveUrl(pageUrl, grant?.url);
    if (!url || !isVimeosGrantTarget(url, pageUrl)) continue;
    try {
      const parsed = new URL(url);
      if (parsed.username || parsed.password) continue;
    } catch {
      continue;
    }
    const format = classifyMediaUrl(url, grant?.mime || grant?.type || '');
    if (!format) continue;
    const rawCredential = typeof grant?.credential === 'string' ? grant.credential.trim() : '';
    grants.push({
      url,
      format,
      quality: String(grant?.quality || grant?.label || ''),
      credential: VIMEOS_PLAYBACK_CREDENTIAL_RE.test(rawCredential) ? rawCredential : '',
    });
  }
  return { grants, ranges };
}

function extractVimeosMedia(html, pageUrl) {
  const { grants, ranges } = extractVimeosPlaybackGrants(html, pageUrl);
  let genericHtml = String(html || '');
  for (const [start, end] of ranges.reverse()) {
    genericHtml = genericHtml.slice(0, start) + ' '.repeat(end - start) + genericHtml.slice(end);
  }
  const otherMedia = extractMediaUrlsFromText(genericHtml, pageUrl);
  const grantedMedia = grants
    .filter((grant) => grant.credential)
    .map(({ url, format, quality, credential }) => ({
      url, format, quality, playbackCredential: credential,
    }));
  // The same master playlist is often also printed by a generic player
  // script in the same page. Keep only the credentialed copy: offering the
  // uncredentialed twin alongside it produces duplicate entries in Stremio
  // that fail playback wherever the XVS grant is actually required.
  const grantedPaths = new Set(grantedMedia.map((grant) => {
    try {
      const parsed = new URL(grant.url);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return grant.url;
    }
  }));
  const dedupedOther = otherMedia.filter((item) => {
    try {
      const parsed = new URL(item.url);
      return !grantedPaths.has(`${parsed.origin}${parsed.pathname}`);
    } catch {
      return true;
    }
  });
  // A malformed grant must not degrade into an uncredentialed copy found by
  // the generic URL scanner. Other, unrelated player sources remain usable.
  return [...grantedMedia, ...dedupedOther];
}

function parseVimeosPlaybackForm(html, pageUrl) {
  const $ = cheerio.load(String(html || ''));
  const origin = getOrigin(pageUrl);
  for (const form of $('form#playback').toArray()) {
    const node = $(form);
    if (!/^post$/i.test(node.attr('method') || '')) continue;
    const inputs = node.find('input[name]');
    if (inputs.length > 20) continue;

    const fields = new URLSearchParams();
    let invalid = false;
    inputs.each((_, input) => {
      const field = $(input);
      const name = field.attr('name') || '';
      const value = field.attr('value') || '';
      if (/^(?:submit|button|image|file|password)$/i.test(field.attr('type') || '')) return;
      if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(name) || value.length > 4096) {
        invalid = true;
        return false;
      }
      fields.append(name, value);
    });
    // Legacy forms also carry op/file_code; the newer MovieZone challenge is
    // identified by pg_challenge and may add pg_credential/pg_retry_ticket.
    if (invalid || !fields.get('pg_challenge')) continue;

    const action = resolveUrl(pageUrl, node.attr('action') || pageUrl);
    if (!action || getOrigin(action) !== origin) continue;
    const parsed = new URL(action);
    if (parsed.username || parsed.password) continue;
    const body = fields.toString();
    if (body.length > 16_384) continue;
    return { action, body };
  }
  return null;
}

function vimeosSessionCookies(headers) {
  const raw = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie() : [headers.get('set-cookie')].filter(Boolean);
  const cookies = [];
  for (const item of raw.slice(0, 12)) {
    const pair = String(item).match(/^([!#$%&'*+.^_`|~a-z0-9-]{1,128})=([^\r\n;,]{0,4096})/i);
    if (pair) cookies.push(`${pair[1]}=${pair[2]}`);
  }
  return cookies.join('; ');
}

export async function extractVimeos(embedUrl, { referer = 'https://spinoff.link/', language = '', timeoutMs = 10_000, allowUrl, allowSubtitleUrl = allowUrl } = {}) {
  let page;
  try {
    page = await withHttpResponse(embedUrl, {
      headers: buildBrowserHeaders({ Referer: referer }),
      timeoutMs,
      retries: 1,
      acceptUrl: allowUrl,
    }, async (res) => ({
      ok: res.ok,
      url: res.url || embedUrl,
      html: res.ok ? await readBodyCapped(res, 2_500_000) : '',
      cookie: vimeosSessionCookies(res.headers),
    }));
  } catch {
    return [];
  }
  if (!page.ok || !page.html || !isUrlAllowed(allowUrl, page.url)) return [];

  const origin = getOrigin(page.url);
  let html = page.html;
  let finalUrl = page.url;
  let media = extractVimeosMedia(html, finalUrl)
    .filter((item) => isUrlAllowed(allowUrl, item.url));

  // The current Vimeos player can return a "Loading video" form instead of
  // the master playlist. The fields/challenge are minted by this GET; submit
  // them once, and only to the exact same origin (never to an iframe-supplied host).
  if (media.length === 0) {
    const form = parseVimeosPlaybackForm(html, finalUrl);
    if (form) {
      const posted = await fetchText(form.action, {
        method: 'POST',
        body: form.body,
        headers: buildBrowserHeaders({
          Referer: referer || finalUrl,
          Origin: origin,
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(page.cookie ? { Cookie: page.cookie } : {}),
        }),
        timeoutMs,
        retries: 0,
        dedupe: false,
        // A 307/308 would replay the single-use challenge; fail all redirects.
        redirect: 'error',
        acceptUrl: (url) => getOrigin(url) === origin && isUrlAllowed(allowUrl, url),
      });
      if (posted.ok && posted.text) {
        html = posted.text;
        finalUrl = posted.url || finalUrl;
        media = isUrlAllowed(allowUrl, finalUrl)
          ? extractVimeosMedia(html, finalUrl).filter((item) => isUrlAllowed(allowUrl, item.url))
          : [];
      }
    }
  }

  // If Vimeos changes its playback shell to a wrapper page, reuse the generic
  // iframe/redirect walker only when that structure is present. Do not repeat
  // GETs for an empty form or a plain loading page with no player target.
  if (media.length === 0 && /<iframe\b|(?:window|top|self|document)?\.?location(?:\.|\s*=)|http-equiv\s*=\s*["']refresh/i.test(html)) {
    return extractGenericEmbed(embedUrl, {
      host: 'Vimeos',
      referer: referer || finalUrl,
      language,
      timeoutMs: Math.min(timeoutMs, 3000),
      retries: 0,
      allowUrl,
      allowSubtitleUrl,
    });
  }

  const subtitles = extractSubtitlesFromText(html, finalUrl)
    .filter((subtitle) => isUrlAllowed(allowSubtitleUrl, subtitle.url));
  return media.slice(0, 3)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host: 'Vimeos',
        language,
        quality: c.quality,
        referer: `${origin}/`,
        origin,
        subtitles,
        playbackCredential: c.playbackCredential,
      }),
    )
    .filter(Boolean);
}

/**
 * Generic embed extractor: handles packed/obfuscated players (Uqload, Vidmoly,
 * LuluStream, Vidguard, ...), plain <video>/<source> tags, caption tracks and
 * one level of iframe indirection for "jump" pages.
 */
export async function extractGenericEmbed(
  embedUrl,
  { host = 'Embed', referer = '', language = '', timeoutMs = 10_000, depth = 0, retries = 1, allowUrl, allowSubtitleUrl = allowUrl } = {},
) {
  const reqReferer = referer || `${getOrigin(embedUrl)}/`;
  const reqOrigin = getOrigin(reqReferer);
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({
      Referer: reqReferer,
      ...(reqOrigin ? { Origin: reqOrigin } : {}),
    }),
    timeoutMs,
    retries,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  if (!isUrlAllowed(allowUrl, finalUrl)) return [];
  const origin = getOrigin(finalUrl);
  const subtitles = extractSubtitlesFromText(res.text, finalUrl)
    .filter((subtitle) => isUrlAllowed(allowSubtitleUrl, subtitle.url));

  const found = extractMediaUrlsFromText(res.text, finalUrl)
    .filter((item) => isUrlAllowed(allowUrl, item.url));
  const seen = new Set(found.map((f) => f.url));

  // Plain HTML5 players with relative URLs (not caught by the text regexes).
  try {
    const $ = cheerio.load(res.text);
    $('video[src], video[data-src], video source[src], video source[data-src], source[src], source[data-src]').each((_, el) => {
      const src = resolveUrl(finalUrl, $(el).attr('src') || $(el).attr('data-src') || '');
      if (!src || seen.has(src) || !isUrlAllowed(allowUrl, src)) return;
      const fmt = classifyMediaUrl(src, $(el).attr('type') || '');
      if (!fmt) return;
      seen.add(src);
      found.push({ url: src, format: fmt, quality: $(el).attr('label') || $(el).attr('size') || '' });
    });

    // No direct media: follow JS/meta redirects and a small number of player
    // iframes. Keep distinct mirrors instead of silently returning only the
    // first working frame; recurse with a hard depth limit to avoid frame loops.
    if (found.length === 0 && depth < 2) {
      const nested = [];
      const visited = new Set();
      const redirectUrl = extractRedirectTarget(res.text, finalUrl);
      if (redirectUrl && !AD_IFRAME_RE.test(redirectUrl) && isUrlAllowed(allowUrl, redirectUrl)) {
        visited.add(redirectUrl);
        nested.push(...await extractStreamsFromEmbed(redirectUrl, {
          host,
          referer: finalUrl,
          language,
          timeoutMs,
          depth: depth + 1,
          allowUrl,
          allowSubtitleUrl,
        }));
      }

      const frames = [];
      $('iframe[src], iframe[data-src], iframe[data-lazy-src]').each((_, el) => {
        const src = resolveUrl(
          finalUrl,
          $(el).attr('data-src') || $(el).attr('data-lazy-src') || $(el).attr('src') || '',
        );
        if (!src || src === finalUrl || AD_IFRAME_RE.test(src) || frames.includes(src) || visited.has(src)
          || !isUrlAllowed(allowUrl, src)) return;
        frames.push(src);
      });
      for (const frame of frames.slice(0, 2)) {
        nested.push(...await extractStreamsFromEmbed(frame, {
          host,
          referer: finalUrl,
          language,
          timeoutMs,
          depth: depth + 1,
          allowUrl,
          allowSubtitleUrl,
        }));
      }
      const uniqueNested = [...new Map(nested.filter(Boolean).map((stream) => [`${stream.url}|${JSON.stringify(stream.headers || {})}`, stream])).values()];
      if (uniqueNested.length > 0) return uniqueNested.slice(0, 3);
    }
  } catch {
    // Malformed HTML: keep whatever the text scan found.
  }

  return found
    .slice(0, 3)
    .map((c) =>
      makeResult({
        url: c.url,
        format: c.format,
        host,
        language,
        quality: c.quality,
        referer: `${origin}/`,
        origin,
        subtitles,
      }),
    )
    .filter(Boolean);
}

const OKRU_QUALITY = {
  mobile: '144p',
  lowest: '240p',
  low: '360p',
  sd: '480p',
  hd: '720p',
  full: '1080p',
  quad: '1440p',
  ultra: '4K',
};

/**
 * Ok.ru extractor: the embed page carries a HTML-escaped `data-options` JSON
 * whose flashvars.metadata holds direct MP4 URLs (no .mp4 extension).
 */
export async function extractOkru(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl } = {}) {
  let normalizedUrl = embedUrl;
  try {
    const parsed = new URL(embedUrl);
    if (/(?:^|\.)(?:ok\.ru|odnoklassniki\.ru)$/i.test(parsed.hostname)) {
      parsed.pathname = parsed.pathname.replace(/^\/video\/(\d+)\/?$/i, '/videoembed/$1');
      normalizedUrl = parsed.href;
    }
  } catch {
    // Keep original URL
  }

  const res = await fetchText(normalizedUrl, {
    headers: buildBrowserHeaders({ Referer: referer || 'https://ok.ru/' }),
    timeoutMs,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || normalizedUrl;
  if (!isUrlAllowed(allowUrl, finalUrl)) return [];
  const origin = getOrigin(finalUrl, 'https://ok.ru');
  const out = [];
  const seen = new Set();

  const addVideo = (rawUrl, name, fmt = 'mp4') => {
    const url = String(rawUrl || '').replace(/\\u0026/gi, '&').replace(/\\\//g, '/').trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url) || !isUrlAllowed(allowUrl, url)) return;
    seen.add(url);
    out.push(
      makeResult({
        url,
        format: fmt,
        host: 'Okru',
        language,
        quality: OKRU_QUALITY[String(name || '').toLowerCase()] || '',
        referer: `${origin}/`,
        origin,
      }),
    );
  };

  try {
    const $ = cheerio.load(res.text);
    const rawOptions =
      $('[data-module="OKVideo"]').attr('data-options') ||
      $('[data-options]').first().attr('data-options') ||
      '';
    if (rawOptions) {
      let options;
      try {
        options = JSON.parse(rawOptions);
      } catch {
        options = JSON.parse(unescapeSource(rawOptions));
      }
      const metadataRaw = options?.flashvars?.metadata;
      const metadata = typeof metadataRaw === 'string' ? JSON.parse(metadataRaw) : metadataRaw;
      const videos = Array.isArray(metadata?.videos) ? metadata.videos : [];
      // Highest quality first.
      const order = ['ultra', 'quad', 'full', 'hd', 'sd', 'low', 'lowest', 'mobile'];
      const sorted = [...videos].sort(
        (a, b) => order.indexOf(String(a?.name).toLowerCase()) - order.indexOf(String(b?.name).toLowerCase()),
      );
      for (const v of sorted) addVideo(v?.url, v?.name, 'mp4');

      if (out.length === 0) {
        for (const hlsField of [metadata?.hlsManifestUrl, metadata?.ondemandHls, metadata?.hlsMasterPlaylistUrl]) {
          if (hlsField) addVideo(hlsField, '', 'hls');
        }
      }
    }
  } catch {
    // Fall through to text scan below.
  }

  if (out.length === 0) {
    for (const m of String(res.text).matchAll(/"url"\s*:\s*"(https?:[^"]+mycdn\.me[^"]+)"/gi)) {
      addVideo(m[1], '');
    }
  }

  return out.filter(Boolean).slice(0, 3);
}

export async function extractYourUpload(embedUrl, { referer = '', language = '', timeoutMs = 10_000, allowUrl } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer || 'https://www.yourupload.com/' }),
    timeoutMs,
    retries: 0,
    acceptUrl: allowUrl,
  });
  if (!res.ok || !res.text || !isUrlAllowed(allowUrl, res.url || embedUrl)) return [];

  const $ = cheerio.load(res.text);
  const raw = String($('meta[property="og:video"]').attr('content') || '').trim();
  if (!raw || /novideo\.mp4/i.test(raw)) return [];
  const url = resolveUrl(res.url || embedUrl, raw);
  const fmt = url ? classifyMediaUrl(url) : null;
  if (!fmt || !isUrlAllowed(allowUrl, url)) return [];

  const rawUrl = res.url || embedUrl;
  const origin = /yourupload\.com/i.test(rawUrl)
    ? getOrigin(rawUrl, 'https://yourupload.com').replace(/^https?:\/\/www\./i, 'https://')
    : 'https://yourupload.com';
  return [
    makeResult({
      url,
      format: fmt,
      host: 'YourUpload',
      language,
      referer: `${origin}/`,
    }),
  ].filter(Boolean);
}

function normalizeEmbedPath(embedUrl, replacements) {
  const url = new URL(embedUrl);
  for (const [pattern, replacement] of replacements) url.pathname = url.pathname.replace(pattern, replacement);
  return url.href;
}

function declaredHeightQuality(html) {
  const height = String(html || '').match(/\d{3,}x(\d{3,4})\b/i)?.[1];
  return height ? `${Number(height)}p` : '';
}

/** Parse every labelled Fsst MP4 instead of keeping only the last quality. */
export function parseFsstMedia(html, baseUrl) {
  const found = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/file\s*:\s*(["'])(.*?)\1/gi)) {
    for (const part of match[2].split(',')) {
      const labelled = part.trim().match(/^\[(\d{3,4})p\](.+)$/i);
      if (!labelled) continue;
      const url = resolveUrl(baseUrl, labelled[2].trim());
      const format = url ? classifyMediaUrl(url, 'mp4') : null;
      if (!url || format !== 'mp4' || seen.has(url)) continue;
      seen.add(url);
      found.push({ url, format, quality: `${Number(labelled[1])}p` });
    }
  }
  return found.length ? found : extractMediaUrlsFromText(html, baseUrl);
}

/** Resolve GXPlayer's data object as JSON; never evaluate its player script. */
export function parseStreamEmbedMedia(html, baseUrl) {
  const match = String(html || '').match(/\bvar\s+video\s*=\s*(\{[^\r\n]*?\})\s*;/i);
  if (!match || match[1].includes('${')) return [];
  let video;
  try { video = JSON.parse(match[1]); } catch { return []; }
  const scalar = (value) => (typeof value === 'string' || typeof value === 'number') ? String(value) : '';
  const uid = scalar(video?.uid);
  const id = scalar(video?.id);
  const status = scalar(video?.status);
  const md5 = scalar(video?.md5);
  if (!/^[a-z0-9_-]{1,64}$/i.test(uid) || !/^[a-z0-9_-]{1,64}$/i.test(id) ||
      !/^(?:1|ready|complete|completed)$/i.test(status) || !/^[a-f0-9]{32}$/i.test(md5)) return [];
  if (video?.type && !/^(?:hls|m3u8|application\/x-mpegurl)$/i.test(String(video.type))) return [];
  const url = new URL(`/m3u8/${encodeURIComponent(uid)}/${md5.toLowerCase()}/master.txt`, baseUrl);
  url.searchParams.set('s', '1');
  url.searchParams.set('id', id);
  url.searchParams.set('cache', status);
  let quality = '';
  try {
    const qualities = typeof video.quality === 'string' ? JSON.parse(video.quality) : video.quality;
    const first = Array.isArray(qualities) ? qualities[0] : qualities;
    quality = String(first || '').match(/\d{3,4}/)?.[0] || '';
    if (quality) quality = `${Number(quality)}p`;
  } catch { /* Quality is optional; the HLS route is still valid. */ }
  return [{ url: url.href, format: 'hls', quality }];
}

async function extractDirectHostEmbed(embedUrl, options, config) {
  const { host, referer = '', language = '', timeoutMs = 10_000, allowUrl, allowSubtitleUrl = allowUrl } = options;
  let currentUrl = config.normalize ? config.normalize(embedUrl) : embedUrl;
  if (allowUrl && !allowUrl(currentUrl)) return [];
  const attempts = config.embedOnly ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const requestReferer = referer || `${getOrigin(currentUrl)}/`;
    const response = await fetchText(currentUrl, {
      headers: buildBrowserHeaders({ Referer: requestReferer }),
      timeoutMs,
      retries: 0,
      acceptUrl: allowUrl,
    });
    if (!response.ok || !response.text) return [];
    if (attempt === 0 && config.embedOnly?.test(response.text)) {
      const parsed = new URL(currentUrl);
      currentUrl = new URL(`/e${parsed.pathname}`, parsed.origin).href;
      if (allowUrl && !allowUrl(currentUrl)) return [];
      continue;
    }
    if (config.unavailable?.test(response.text)) return [];
    const finalUrl = response.url || currentUrl;
    if (allowUrl && !allowUrl(finalUrl)) return [];
    const media = config.parse
      ? config.parse(response.text, finalUrl)
      : extractMediaUrlsFromText(response.text, finalUrl);
    const subtitles = extractSubtitlesFromText(response.text, finalUrl)
      .filter((subtitle) => isUrlAllowed(allowSubtitleUrl, subtitle.url, null));
    const headers = config.mediaHeaders ? config.mediaHeaders(finalUrl) : {};
    return media.filter((item) => !allowUrl || allowUrl(item.url)).slice(0, 8).map((item) => makeResult({
      url: item.url,
      format: item.format,
      host,
      language,
      quality: item.quality || config.quality?.(response.text, item) || '',
      referer: headers.referer || '',
      origin: headers.origin || '',
      subtitles,
    })).filter(Boolean);
  }
  return [];
}

const extractDropload = (url, options) => extractDirectHostEmbed(url, { ...options, host: 'Dropload' }, {
  normalize: (value) => normalizeEmbedPath(value, [[/^\/d\//, '/'], [/^\/e\//, '/'], [/^\/embed-/, '/']]),
  unavailable: /File Not Found|Pending in queue|Video is processing|The file (?:was deleted|expired)|file was locked/i,
  quality: declaredHeightQuality,
  mediaHeaders: () => ({ referer: 'https://dr0pstream.com/' }),
});

const extractSuperVideo = (url, options) => extractDirectHostEmbed(url, { ...options, host: 'SuperVideo' }, {
  normalize: (value) => normalizeEmbedPath(value, [[/^\/e\//, '/'], [/^\/k\//, '/'], [/^\/embed-/, '/']]),
  embedOnly: /This video can be watched as embed only/i,
  unavailable: /Video is processing|The file (?:was deleted|expired)|file was locked/i,
  quality: declaredHeightQuality,
  mediaHeaders: () => ({ referer: 'https://supervideo.cc/' }),
});

const extractSaveFiles = (url, options) => extractDirectHostEmbed(url, { ...options, host: 'SaveFiles' }, {
  normalize: (value) => normalizeEmbedPath(value, [[/^\/e\//, '/'], [/^\/d\//, '/']]),
  unavailable: /file was locked|file was deleted|Video is processing|The file expired/i,
  quality: declaredHeightQuality,
  mediaHeaders: () => ({}),
});

const extractVidora = (url, options) => extractDirectHostEmbed(url, { ...options, host: 'Vidora' }, {
  normalize: (value) => normalizeEmbedPath(value, [[/^\/embed\//, '/']]),
  unavailable: /Video is not ready|Video is processing|file was locked|file was deleted|The file expired/i,
  quality: declaredHeightQuality,
  mediaHeaders: (finalUrl) => ({ origin: getOrigin(finalUrl) }),
});

const extractFsst = (url, options) => extractDirectHostEmbed(url, { ...options, host: 'Fsst' }, {
  parse: parseFsstMedia,
  unavailable: /Video is not ready|Video is processing|file was locked|file was deleted|The file expired/i,
  mediaHeaders: () => ({}),
});

const extractStreamEmbed = (url, options) => extractDirectHostEmbed(url, { ...options, host: 'StreamEmbed' }, {
  parse: parseStreamEmbedMedia,
  unavailable: /Video is not ready|Video is processing|file was locked|file was deleted|The file expired/i,
  mediaHeaders: () => ({}),
});

// New extractors use hostname equality (or an explicit host alias), never a
// brand substring searched through the whole URL. This prevents a query string
// such as ?next=dropload.io from selecting an extractor for an unrelated host.
const EXACT_HOST_RULES = [
  { name: 'Dropload', hosts: ['dropload.io', 'dropload.tv', 'dr0pstream.com', 'www.dropload.io', 'www.dropload.tv'], fn: extractDropload },
  { name: 'SuperVideo', hosts: ['supervideo.cc', 'supervideo.tv', 'www.supervideo.cc', 'www.supervideo.tv'], fn: extractSuperVideo },
  { name: 'SaveFiles', hosts: ['savefiles.com', 'streamhls.to', 'www.savefiles.com', 'www.streamhls.to'], fn: extractSaveFiles },
  { name: 'Vidora', hosts: ['vidora.stream', 'www.vidora.stream'], fn: extractVidora },
  { name: 'Fsst', hosts: ['fsst.online', 'www.fsst.online'], fn: extractFsst },
  { name: 'StreamEmbed', hosts: ['watch.gxplayer.xyz', 'bullstream', 'mp4player'], labels: ['bullstream', 'mp4player'], fn: extractStreamEmbed },
];

export function exactHostRule(embedUrl, hostAlias = '') {
  let hostname = '';
  try { hostname = new URL(embedUrl).hostname.toLowerCase().replace(/\.$/, ''); } catch { return null; }
  const alias = String(hostAlias || '').trim().toLowerCase();
  const localAlias = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
    || hostname === 'fixture.test' || hostname.endsWith('.test');
  return EXACT_HOST_RULES.find((rule) => {
    if (alias && localAlias && alias === rule.name.toLowerCase()) return true;
    if (rule.hosts.includes(hostname)) return true;
    const labels = hostname.split('.');
    return Boolean(rule.labels?.some((label) => labels.includes(label)));
  }) || null;
}

const HOST_RULES = [
  { name: 'YourUpload', re: /yourupload/i, fn: extractYourUpload },
  { name: 'Paulinito', re: /paulinito/i, fn: extractPaulinito },
  { name: 'Vimeos', re: /vimeos\.(?:net|com|zip|xyz|site|org)|lamovie\.link/i, fn: extractVimeos },
  {
    name: 'VidHide',
    re: /vidhide|morencius\.com|mivalyo|dinisglows|thevidhub|vidonline\.site|vidtube\.com|ryderjet|dhtpre|peytonepre|movearnpre/i,
    fn: extractVidHide,
  },
  {
    name: 'StreamWish',
    re: /streamwish|embedwish|hglink\.to|swdyu|cybervynx|dumbalag|sfastwish|streamhg|wishfast|awish|swishsrv|earnvids|minochinos|dhcplay/i,
    fn: extractStreamWish,
  },
  {
    name: 'VOE',
    re: /voe\.(?:sx|to|la|cx)|\bvox\b|voe-?unbl|v-o-e|katherineschoolphone|audaciousdefaulthouse|richardsignfish|susanexpectcare|jilliandescribecompany|christopheruntilpoint|walterprettytheir|dianaavoidthey|lancewhosedifficult/i,
    fn: extractVoe,
  },
  {
    name: 'Filemoon',
    re: /filemoo+n|byse\.sx|bysekoze|byseluba|bysesukior|moonplayer/i,
    fn: extractFilemoonByse,
  },
  { name: 'MixDrop', re: /m(?:i)?xdrop|mdy48tn97/i, fn: extractMixDrop },
  { name: 'MP4Upload', re: /mp4upload/i, fn: extractMp4Upload },
  { name: 'Doodstream', re: /dood|do7go|vide0\.net|ds2play|d000d/i, fn: extractDoodstream },
  { name: 'Streamtape', re: /streamtape|strtape|strp2p|stape/i, fn: extractStreamtape },
  { name: 'Uqload', re: /uqload|uqloads/i, fn: (url, opts) => extractGenericEmbed(url, { ...opts, host: 'Uqload' }) },
  { name: 'Vidmoly', re: /vidmoly/i, fn: (url, opts) => extractGenericEmbed(url, { ...opts, host: 'Vidmoly' }) },
  {
    name: 'LuluStream',
    re: /luluvdo|luluvid|lulustream|lulu\.st|1am\.sv/i,
    fn: (url, opts) => extractGenericEmbed(url, { ...opts, host: 'LuluStream' }),
  },
  {
    name: 'Vidguard',
    re: /vidguard|listeamed|bembed|vgfplay|fslinks|embedv2/i,
    fn: (url, opts) => extractGenericEmbed(url, { ...opts, host: 'Vidguard' }),
  },
  { name: 'Okru', re: /ok\.ru|okru|odnoklassniki/i, fn: extractOkru },
];

/**
 * Dispatch an embed URL (or already-direct media URL) to the appropriate extractor.
 * Always returns only classified direct HLS, MP4, MKV or DASH streams.
 */
export async function extractStreamsFromEmbed(
  embedUrl,
  { host = '', language = '', referer = '', timeoutMs = 10_000, depth = 0, allowUrl, allowSubtitleUrl = allowUrl } = {},
) {
  const url = String(embedUrl || '').trim();
  if (!/^https?:\/\//i.test(url) || !isUrlAllowed(allowUrl, url)) return [];

  // Already a direct HLS/MP4/MKV/DASH URL
  const directFmt = classifyMediaUrl(url);
  if (directFmt) {
    const origin = referer ? getOrigin(referer) : getOrigin(url);
    return [
      makeResult({
        url,
        format: directFmt,
        host: host || 'Direct',
        language,
        referer: referer || `${origin}/`,
        origin,
      }),
    ].filter(Boolean);
  }

  // Never attempt Mega or known non-HTTP/unsupported hosts
  if (/mega\.nz|mediafire\.com|1fichier|uptobox|drive\.google/i.test(url)) {
    return [];
  }

  if (depth > 2) return [];
  const exactRule = exactHostRule(url, host);
  if (exactRule) {
    try {
      return filterStreamPolicy(
        await exactRule.fn(url, { referer, language, timeoutMs, depth, allowUrl, allowSubtitleUrl }),
        allowUrl,
        allowSubtitleUrl,
      );
    } catch {
      return [];
    }
  }
  const targetMatch = `${host} ${url}`;
  for (const rule of HOST_RULES) {
    if (rule.re.test(targetMatch)) {
      try {
        return filterStreamPolicy(
          await rule.fn(url, { referer, language, timeoutMs, depth, allowUrl, allowSubtitleUrl }),
          allowUrl,
          allowSubtitleUrl,
        );
      } catch {
        // A brittle third-party player must not fail the whole provider pass.
        // The generic fallback receives exactly the same outbound policy.
        if (depth > 0) return [];
        try {
          return filterStreamPolicy(await extractGenericEmbed(url, {
            host: rule.name,
            referer,
            language,
            timeoutMs: Math.min(timeoutMs, 3000),
            depth,
            retries: 0,
            allowUrl,
            allowSubtitleUrl,
          }), allowUrl, allowSubtitleUrl);
        } catch {
          return [];
        }
      }
    }
  }

  try {
    return filterStreamPolicy(await extractGenericEmbed(url, {
      host: host || 'Embed', referer, language, timeoutMs, depth, allowUrl, allowSubtitleUrl,
    }), allowUrl, allowSubtitleUrl);
  } catch {
    return [];
  }
}
