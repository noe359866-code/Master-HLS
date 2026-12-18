import * as cheerio from 'cheerio';
import { extractMediaUrlsFromText, extractStreamsFromEmbed, extractSubtitlesFromText } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from './async.js';
import { getOrigin, resolveUrl } from './http.js';
import { classifyMediaUrl } from './stream.js';

/* ------------------------------------------------------------------ *
 * Shared helpers for the WordPress / custom-CMS providers (FanPelis,
 * providers such as Spanish catalogs: pull player embeds out of a detail/player page and
 * resolve them to direct HLS/MP4/MKV.
 * ------------------------------------------------------------------ */

const AD_HOST_RE =
  /google|gstatic|facebook|twitter|doubleclick|adsystem|adservice|adsanalytics|ggpick|cloudflare|recaptcha|hcaptcha|\/ads?\/|popunder|banner|syndication|exoclick|juicyads|hilltopads|propeller|adsterra|trafficbass|onclick|popads/i;

const DOWNLOAD_HOST_RE =
  /mega\.nz|mediafire|1fichier|uptobox|rapidgator|turbobit|nitroflare|upstore|katfile|pixeldrain|evoload|mp4\.nu\/download|download\.php|drive\.google|dropbox|sendspace|zippyshare/i;

const KNOWN_EMBED_RE =
  /vimeos|lamovie|voe\.(?:sx|to|la|cx)|voe-?unbl|v-o-e|vidhide|morencius|mivalyo|dinisglows|thevidhub|vidonline|vidtube|ryderjet|dhtpre|peytonepre|movearnpre|streamwish|embedwish|hglink|streamhg|sfastwish|wishfast|awish|swdyu|cybervynx|dumbalag|swishsrv|earnvids|minochinos|dhcplay|filemoon|byse|moonplayer|dood|vide0\.net|ds2play|d000d|streamtape|strtape|mp4upload|mixdrop|mdy48tn97|uqload|vidmoly|luluvdo|luluvid|lulustream|lulu\.st|1am\.sv|vidguard|listeamed|bembed|vgfplay|fslinks|embedv2|videoapp|paulinito|ok\.ru|okru|odnoklassniki|fembed|femax|streamsb|sbthe|vidcloud|upstream|doodstream/i;

const ASSET_RE = /\.(?:css|js|png|jpe?g|webp|svg|ico|woff2?|gif|map)(?:[?#]|$)/i;

/**
 * Collect candidate player/embed URLs from a page: <iframe>, data-* server
 * attributes and any known third-party video host referenced in HTML/JS.
 * Ads, analytics and file-download hosts are filtered out.
 */
export function extractEmbedCandidates(html, baseUrl, { scanSameOrigin = true } = {}) {
  const out = [];
  const seen = new Set();
  const text = String(html || '');

  const push = (raw) => {
    const cleaned = String(raw || '').replace(/&amp;/g, '&').replace(/\\\//g, '/').trim();
    const u = resolveUrl(baseUrl, cleaned);
    if (!u || !/^https?:\/\//i.test(u)) return;
    if (AD_HOST_RE.test(u) || DOWNLOAD_HOST_RE.test(u) || ASSET_RE.test(u)) return;
    if (seen.has(u)) return;
    seen.add(u);
    out.push(u);
  };

  try {
    const $ = cheerio.load(text);
    $('iframe[src], iframe[data-src], iframe[data-lazy-src], iframe[data-litespeed-src]').each((_, el) => {
      const frame = $(el);
      for (const attr of ['data-src', 'data-lazy-src', 'data-litespeed-src', 'src']) push(frame.attr(attr));
    });
    const playerAttrs = ['data-embed', 'data-iframe', 'data-player', 'data-uvpi-src', 'data-video'];
    const genericAttrs = ['data-src', 'data-url', 'data-link', 'data-href'];
    const allAttrs = [...playerAttrs, ...genericAttrs];
    $(allAttrs.map((attr) => `[${attr}]`).join(', ')).each((_, el) => {
      const node = $(el);
      for (const attr of allAttrs) {
        const value = node.attr(attr)?.trim();
        if (/^(?:https?:)?\/\//i.test(value || '') || (playerAttrs.includes(attr) && /^(?:\.\.?\/|\/)/.test(value || ''))) {
          push(value);
        }
      }
    });
  } catch {
    // Malformed HTML: fall back to the raw-text host scan below.
  }

  // Known embed hosts referenced anywhere (JS configs, JSON, escaped URLs).
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>\\)\]}]+/gi)) {
    const u = m[0].replace(/\\+/g, '');
    if (!KNOWN_EMBED_RE.test(u)) continue;
    // Catalog and embed hosts can share a brand; don't fetch the site's own
    // navigation as a player. Explicit iframes and player attributes still work.
    if (!scanSameOrigin && getOrigin(u) === getOrigin(baseUrl)) continue;
    push(u);
  }

  return out;
}

export function normalizeTitle(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Title similarity score (0-100) against every localized title in meta. */
export function scoreTitle(candidateTitle, meta) {
  const cand = normalizeTitle(candidateTitle);
  if (!cand) return 0;
  const titles = [meta?.title, meta?.originalTitle, ...(Array.isArray(meta?.titles) ? meta.titles : [])]
    .filter(Boolean)
    .map(normalizeTitle);

  let best = 0;
  for (const t of titles) {
    if (!t) continue;
    if (cand === t) {
      best = Math.max(best, 100);
    } else if (cand.includes(t) || t.includes(cand)) {
      const ratio = Math.min(cand.length, t.length) / Math.max(cand.length, t.length);
      best = Math.max(best, Math.round(70 * ratio));
    } else {
      const tSet = new Set(t.split(' ').filter((w) => w.length >= 2));
      const cWords = cand.split(' ').filter((w) => w.length >= 2);
      if (tSet.size && cWords.length) {
        let overlap = 0;
        for (const w of cWords) if (tSet.has(w)) overlap++;
        best = Math.max(best, Math.round((overlap / Math.max(tSet.size, cWords.length)) * 60));
      }
    }
  }
  return best;
}

/** Build a deduped list of search queries from meta titles (year stripped). */
export function buildTitleQueries(meta, max = 3) {
  const queries = [];
  for (const t of [meta?.title, meta?.originalTitle, ...(Array.isArray(meta?.titles) ? meta.titles : [])]) {
    const clean = String(t || '')
      .replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '')
      .replace(/[:\-–—]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean && !queries.some((q) => normalizeTitle(q) === normalizeTitle(clean))) queries.push(clean);
    if (queries.length >= max) break;
  }
  return queries;
}

/**
 * Resolve a detail/player page to direct streams: grab any inline HLS/MP4/MKV
 * plus every embedded player, and run them through the host extractors.
 */
export async function resolvePageStreams(
  html,
  pageUrl,
  { provider, language = 'No identificado', referer = '', timeoutMs = 8000, maxEmbeds = 6, scanSameOrigin = true, allowUrl, allowSubtitleUrl = allowUrl } = {},
) {
  const origin = getOrigin(pageUrl);
  const streamReferer = referer || pageUrl;
  const out = [];
  const seen = new Set();
  const allowed = (url, candidate) => {
    if (!allowUrl) return true;
    try { return Boolean(allowUrl(url, candidate)); } catch { return false; }
  };
  const allowedSubtitle = (url, candidate) => {
    if (!allowSubtitleUrl) return true;
    try { return Boolean(allowSubtitleUrl(url, candidate)); } catch { return false; }
  };

  const add = (s) => {
    if (!s?.url || seen.has(s.url) || !allowed(s.url, s)
      || (s.finalUrl && !allowed(s.finalUrl, s))) return;
    const fmt = classifyMediaUrl(s.finalUrl || s.url, s.format);
    if (!fmt) return;
    const subtitles = Array.isArray(s.subtitles)
      ? s.subtitles.filter((subtitle) => allowedSubtitle(subtitle?.url, s))
      : s.subtitles;
    seen.add(s.url);
    out.push({
      ...s,
      format: fmt,
      provider,
      language: s.language || language,
      ...(Array.isArray(s.subtitles) ? { subtitles } : {}),
    });
  };

  // 1. Inline direct media (JWPlayer / Playerjs / <video> / packed JS).
  const inlineSubtitles = extractSubtitlesFromText(html, pageUrl)
    .filter((subtitle) => allowedSubtitle(subtitle.url));
  for (const m of extractMediaUrlsFromText(html, pageUrl)) {
    add({
      url: m.url,
      format: m.format,
      host: provider,
      language,
      quality: m.quality,
      headers: { Referer: streamReferer, Origin: origin },
      subtitles: inlineSubtitles,
    });
  }

  // 2. Embedded third-party players (iframes / data attrs / known hosts).
  const embeds = extractEmbedCandidates(html, pageUrl, { scanSameOrigin })
    .filter((url) => allowed(url))
    .slice(0, maxEmbeds);
  if (embeds.length > 0) {
    const groups = await mapLimit(embeds, 4, (embedUrl) =>
      extractStreamsFromEmbed(embedUrl, {
        referer: streamReferer,
        language,
        timeoutMs,
        allowUrl,
        allowSubtitleUrl,
      }),
    );
    for (const s of fulfilledValues(groups)) add(s);
  }

  return out;
}
