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

const SUBTITLE_SKIP_RE = /thumbnail\.vtt|\/thumbnails?\/|sprite\.vtt/i;
const AD_IFRAME_RE = /about:blank|google|gstatic|facebook|twitter|doubleclick|adsystem|adservice|cloudflare|recaptcha|hcaptcha|\/ads?\/|popunder|banner/i;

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

const STRUCTURED_MEDIA_KEYS = /^(?:file|src|source|url|hls|hlsurl|hls_url|hlsmanifesturl|hlsmasterplaylisturl|ondemandhls|m3u8|playlist|manifest|mp4|videourl|video_url|streamurl|stream_url)$/i;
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
        pushUrl(normalizeMediaCandidate(child), /^(?:hls|m3u8|playlist|manifest|hlsurl|hls_url|hlsmanifesturl|hlsmasterplaylisturl|ondemandhls)$/i.test(key) ? 'hls' : typeHint, label);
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

    // 1b. Generic keyed player properties: file: "...", src: "...", mp4: "..."
    const keyedRe =
      /(?:file|src|source|url|mp4|video(?:_?url)?|stream(?:_?url)?|link|download(?:_?url)?|play(?:_?url)?)\s*[:=]\s*["'`]((?:https?:)?\/\/[^"'`\s<>\\]+|\/[^"'`\s<>\\]+\.(?:m3u8|mp4)[^"'`\s<>\\]*)["'`]/gi;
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
    const quotedRe = /(["'`])((?:https?:)?\/\/[^\s"'`<>\\]+?\.(?:m3u8|mp4)(?:[?#][^\s"'`<>\\]*)?)\1/gi;
    while ((m = quotedRe.exec(corpus)) !== null) {
      pushUrl(m[2], '', '', true);
    }

    // 4. Unquoted direct .m3u8 or .mp4 URLs.
    const directRe = /(?:https?:)?\/\/[^\s"'`<>\\)\]},;]+?\.(?:m3u8|mp4)(?:\?[^\s"'`<>\\)\]},;]*)?/gi;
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

function makeResult({ url, format, host, language = '', quality = '', referer = '', origin = '', subtitles = [] }) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
  } catch {
    return null;
  }
  const fmt = classifyMediaUrl(url, format || '');
  if (!fmt || (format && format !== fmt)) return null;
  const headers = {};
  if (referer) headers.Referer = referer;
  if (origin) headers.Origin = origin;
  return {
    url,
    format: fmt,
    host,
    language,
    quality,
    headers,
    subtitles,
  };
}

/**
 * Paulinito extractor (used by Pelis182): supports plain JWPlayer & JuicyCodes.
 */
export async function extractPaulinito(embedUrl, { referer = 'https://pelis182.net/', language = '', timeoutMs = 10_000 } = {}) {
  const cleanUrl = String(embedUrl || '').split('#')[0].trim();
  const res = await fetchText(cleanUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

  const playerOrigin = getOrigin(res.url || cleanUrl, 'https://paulinito.com');
  const streamReferer = `${playerOrigin}/`;
  const corpuses = buildCorpuses(res.text);
  const subtitles = extractSubtitlesFromText(res.text, res.url || cleanUrl);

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

  return out.filter(Boolean);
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

export async function extractVidHide(embedUrl, { referer = '', language = '', timeoutMs = 10_000, depth = 0 } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  const origin = getOrigin(finalUrl);
  const candidates = extractLinksCandidates(res.text, finalUrl);

  for (const item of extractMediaUrlsFromText(res.text, finalUrl)) {
    if (!candidates.some((c) => c.url === item.url)) candidates.push(item);
  }

  if (candidates.length === 0 && depth < 1) {
    const nextUrl = extractRedirectTarget(res.text, finalUrl);
    if (nextUrl) {
      return extractStreamsFromEmbed(nextUrl, { host: 'VidHide', referer: finalUrl, language, timeoutMs, depth: depth + 1 });
    }
  }

  const subtitles = extractSubtitlesFromText(res.text, finalUrl);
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

export async function extractStreamWish(embedUrl, { referer = '', language = '', timeoutMs = 10_000, depth = 0 } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  const origin = getOrigin(finalUrl);
  const candidates = extractLinksCandidates(res.text, finalUrl);
  for (const item of extractMediaUrlsFromText(res.text, finalUrl)) {
    if (!candidates.some((c) => c.url === item.url)) candidates.push(item);
  }

  if (candidates.length === 0 && depth < 1) {
    const nextUrl = extractRedirectTarget(res.text, finalUrl);
    if (nextUrl) {
      return extractStreamsFromEmbed(nextUrl, { host: 'StreamWish', referer: finalUrl, language, timeoutMs, depth: depth + 1 });
    }
  }

  const subtitles = extractSubtitlesFromText(res.text, finalUrl);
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

export async function extractVoe(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
  let currentUrl = embedUrl;
  let html = '';
  const visited = new Set();

  for (let hop = 0; hop < 3; hop++) {
    if (!currentUrl || visited.has(currentUrl)) break;
    visited.add(currentUrl);
    const res = await fetchText(currentUrl, {
      headers: buildBrowserHeaders({ Referer: hop === 0 ? referer : currentUrl }),
      timeoutMs,
    });
    if (!res.ok || !res.text) return [];
    html = res.text;
    currentUrl = res.url || currentUrl;

    const altchaMatch = html.match(/<altcha-widget[^>]+challengeurl=["']([^"']+)["']/i);
    if (altchaMatch) {
      const challengeUrl = resolveUrl(currentUrl, altchaMatch[1]);
      if (challengeUrl) {
        const chRes = await fetchJson(challengeUrl, {
          headers: buildApiHeaders({ Referer: currentUrl }),
          timeoutMs: Math.min(timeoutMs, 6000),
          retries: 0,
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
    if (nextUrl && nextUrl !== currentUrl && !visited.has(nextUrl)) {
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

  return out.filter(Boolean);
}

export async function extractFilemoonByse(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
  const origin = getOrigin(embedUrl);
  const codeMatch = String(embedUrl).match(/\/(?:e|d|embed|v)\/([A-Za-z0-9_-]+)/);
  const code = codeMatch ? codeMatch[1] : null;

  // 1. Try ByseSX API + AES-GCM playback decryption
  if (code) {
    const details = await fetchJson(`${origin}/api/videos/${code}/embed/details`, {
      headers: buildApiHeaders({ Referer: embedUrl }),
      timeoutMs: Math.min(timeoutMs, 7000),
      retries: 0,
    });
    const frameUrl = details.ok ? details.data?.embed_frame_url : null;
    if (frameUrl && /^https?:\/\//i.test(frameUrl)) {
      const frameOrigin = getOrigin(frameUrl, origin);
      const frameCode = frameUrl.match(/\/(?:e|d|embed|v)\/([A-Za-z0-9_-]+)/)?.[1] || code;
      const playback = await fetchJson(`${frameOrigin}/api/videos/${frameCode}/embed/playback`, {
        headers: buildApiHeaders({
          Referer: frameUrl,
          'x-embed-parent': embedUrl,
        }),
        timeoutMs: Math.min(timeoutMs, 7000),
        retries: 0,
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
          ].filter(Boolean);
        }
      }
    }
  }

  // 2. Fallback to HTML + Dean Edwards unpacker + wrapper iframe
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  const media = extractMediaUrlsFromText(res.text, finalUrl);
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
    if (resolvedFrame && resolvedFrame !== finalUrl && !AD_IFRAME_RE.test(resolvedFrame)) {
      return extractStreamsFromEmbed(resolvedFrame, { host: 'Filemoon', referer: finalUrl, language, timeoutMs, depth: 1 });
    }
  } catch {
    // Ignore HTML errors
  }

  return [];
}

export async function extractMixDrop(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

  const origin = getOrigin(res.url || embedUrl);
  for (const corpus of buildCorpuses(res.text)) {
    const wurl = corpus.match(/(?:MDCore\.)?wurl\s*=\s*["']([^"']+)["']/);
    if (wurl) {
      const u = resolveUrl(res.url || embedUrl, wurl[1]);
      const fmt = classifyMediaUrl(u, 'video/mp4');
      if (fmt) {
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

export async function extractMp4Upload(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

  const origin = getOrigin(res.url || embedUrl);
  const srcMatch = res.text.match(/player\.src\s*\(\s*["']([^"']+\.mp4[^"']*)["']/i);
  if (srcMatch) {
    const u = resolveUrl(res.url || embedUrl, srcMatch[1]);
    if (classifyMediaUrl(u)) {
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
    .filter((c) => !/videojs|skins/i.test(c.url))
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

export async function extractDoodstream(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  const origin = getOrigin(finalUrl);
  const passMatch = res.text.match(/['"](\/pass_md5\/[^'"]+)['"]/);
  if (passMatch) {
    const tokenRes = await fetchText(`${origin}${passMatch[1]}`, {
      headers: buildBrowserHeaders({ Referer: finalUrl }),
      timeoutMs,
    });
    if (tokenRes.ok && tokenRes.text && /^https?:\/\//i.test(tokenRes.text.trim())) {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
      let rnd = '';
      for (let i = 0; i < 10; i++) rnd += chars[Math.floor(Math.random() * chars.length)];
      const tokenId = passMatch[1].split('/').pop() || '';
      const mp4Url = `${tokenRes.text.trim()}${rnd}?token=${tokenId}&expiry=${Date.now()}`;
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

export async function extractStreamtape(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer }),
    timeoutMs,
  });
  if (!res.ok || !res.text) return [];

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
      if (mp4Url) {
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
    if (invalid || !['op', 'file_code', 'pg_challenge', 'pg_credential'].every((name) => fields.get(name))) {
      continue;
    }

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

export async function extractVimeos(embedUrl, { referer = 'https://spinoff.link/', language = '', timeoutMs = 10_000 } = {}) {
  let page;
  try {
    page = await withHttpResponse(embedUrl, {
      headers: buildBrowserHeaders({ Referer: referer }),
      timeoutMs,
      retries: 1,
    }, async (res) => ({
      ok: res.ok,
      url: res.url || embedUrl,
      html: res.ok ? await readBodyCapped(res, 2_500_000) : '',
      cookie: vimeosSessionCookies(res.headers),
    }));
  } catch {
    return [];
  }
  if (!page.ok || !page.html) return [];

  const origin = getOrigin(page.url);
  let html = page.html;
  let finalUrl = page.url;
  let media = extractMediaUrlsFromText(html, finalUrl);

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
        acceptUrl: (url) => getOrigin(url) === origin,
      });
      if (posted.ok && posted.text) {
        html = posted.text;
        finalUrl = posted.url || finalUrl;
        media = extractMediaUrlsFromText(html, finalUrl);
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
    });
  }

  const subtitles = extractSubtitlesFromText(html, finalUrl);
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
  { host = 'Embed', referer = '', language = '', timeoutMs = 10_000, depth = 0, retries = 1 } = {},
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
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || embedUrl;
  const origin = getOrigin(finalUrl);
  const subtitles = extractSubtitlesFromText(res.text, finalUrl);

  const found = extractMediaUrlsFromText(res.text, finalUrl);
  const seen = new Set(found.map((f) => f.url));

  // Plain HTML5 players with relative URLs (not caught by the text regexes).
  try {
    const $ = cheerio.load(res.text);
    $('video[src], video[data-src], video source[src], video source[data-src], source[src], source[data-src]').each((_, el) => {
      const src = resolveUrl(finalUrl, $(el).attr('src') || $(el).attr('data-src') || '');
      if (!src || seen.has(src)) return;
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
      if (redirectUrl && !AD_IFRAME_RE.test(redirectUrl)) {
        visited.add(redirectUrl);
        nested.push(...await extractStreamsFromEmbed(redirectUrl, {
          host,
          referer: finalUrl,
          language,
          timeoutMs,
          depth: depth + 1,
        }));
      }

      const frames = [];
      $('iframe[src], iframe[data-src], iframe[data-lazy-src]').each((_, el) => {
        const src = resolveUrl(
          finalUrl,
          $(el).attr('data-src') || $(el).attr('data-lazy-src') || $(el).attr('src') || '',
        );
        if (!src || src === finalUrl || AD_IFRAME_RE.test(src) || frames.includes(src) || visited.has(src)) return;
        frames.push(src);
      });
      for (const frame of frames.slice(0, 2)) {
        nested.push(...await extractStreamsFromEmbed(frame, {
          host,
          referer: finalUrl,
          language,
          timeoutMs,
          depth: depth + 1,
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
export async function extractOkru(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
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
  });
  if (!res.ok || !res.text) return [];

  const finalUrl = res.url || normalizedUrl;
  const origin = getOrigin(finalUrl, 'https://ok.ru');
  const out = [];
  const seen = new Set();

  const addVideo = (rawUrl, name, fmt = 'mp4') => {
    const url = String(rawUrl || '').replace(/\\u0026/gi, '&').replace(/\\\//g, '/').trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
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

export async function extractYourUpload(embedUrl, { referer = '', language = '', timeoutMs = 10_000 } = {}) {
  const res = await fetchText(embedUrl, {
    headers: buildBrowserHeaders({ Referer: referer || 'https://www.yourupload.com/' }),
    timeoutMs,
    retries: 0,
  });
  if (!res.ok || !res.text) return [];

  const $ = cheerio.load(res.text);
  const raw = String($('meta[property="og:video"]').attr('content') || '').trim();
  if (!raw || /novideo\.mp4/i.test(raw)) return [];
  const url = resolveUrl(res.url || embedUrl, raw);
  const fmt = url ? classifyMediaUrl(url) : null;
  if (!fmt) return [];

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
 * Always returns only verified-format HLS (.m3u8) or MP4 (.mp4) streams.
 */
export async function extractStreamsFromEmbed(
  embedUrl,
  { host = '', language = '', referer = '', timeoutMs = 10_000, depth = 0 } = {},
) {
  const url = String(embedUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return [];

  // Already a direct HLS/MP4 URL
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
  const targetMatch = `${host} ${url}`;
  for (const rule of HOST_RULES) {
    if (rule.re.test(targetMatch)) {
      try {
        return await rule.fn(url, { referer, language, timeoutMs, depth });
      } catch {
        // A brittle third-party player must not fail the whole provider pass.
        // A generic fallback is safe here because the custom handler threw.
        if (depth > 0) return [];
        try {
          return await extractGenericEmbed(url, {
            host: rule.name,
            referer,
            language,
            timeoutMs: Math.min(timeoutMs, 3000),
            depth,
            retries: 0,
          });
        } catch {
          return [];
        }
      }
    }
  }

  try {
    return await extractGenericEmbed(url, { host: host || 'Embed', referer, language, timeoutMs, depth });
  } catch {
    return [];
  }
}
