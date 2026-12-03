import { TtlCache } from './cache.js';
import { DEFAULT_USER_AGENT, fetchWithTimeout } from './http.js';

const BLACKLIST_PATTERNS = [
  /test-videos\.co\.uk/i,
  /big_?buck_?bunny/i,
  /sample\.mp4/i,
  /\/test\.mp4/i,
  /placeholder/i,
  /thumbnail\.vtt/i,
  /\/ads?\//i,
  /\/previews?\/.*\.mp4/i,
  /\/trailers?\/.*\.mp4/i,
];

export function isBlacklistedUrl(url) {
  if (!url || typeof url !== 'string') return true;
  return BLACKLIST_PATTERNS.some((re) => re.test(url));
}

/**
 * Strictly classify whether a URL is an HLS (.m3u8) or MP4 (.mp4) media stream.
 * Rejects HTML embed pages, Mega links, MKV/AVI, images, and subtitle files.
 */
export function classifyMediaUrl(url, declaredType = '') {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (isBlacklistedUrl(trimmed)) return null;

  let pathname = '';
  let search = '';
  try {
    const parsed = new URL(trimmed);
    pathname = parsed.pathname.toLowerCase();
    search = parsed.search.toLowerCase();
  } catch {
    return null;
  }

  // Explicitly reject non-stream extensions
  if (/\.(?:html?|php|js|css|jpe?g|png|gif|webp|svg|vtt|srt|ass|zip|rar|mkv|avi|flv|wmv|ts|m4s)$/i.test(pathname)) {
    // Exception: streamtape get_video?id=...&stream=1 is MP4 even if no extension, and php endpoints are rejected unless explicitly streamtape
    if (!/streamtape\.[^/]+\/get_video/i.test(trimmed)) {
      return null;
    }
  }

  const typeHint = String(declaredType || '').toLowerCase();

  if (
    /\.m3u8(?:$|\?)/i.test(pathname + search) ||
    /\/m3u8(?:\/|$)/i.test(pathname) ||
    /\(format=m3u8/i.test(pathname) ||
    /(?:^|[?&])(?:format|type|output|protocol)=(?:m3u8|hls)\b/i.test(search) ||
    /(?:mpegurl|hls|m3u8)/i.test(typeHint)
  ) {
    return 'hls';
  }

  if (
    /\.mp4(?:$|\?)/i.test(pathname + search) ||
    /video\/mp4/i.test(typeHint) ||
    typeHint === 'mp4' ||
    /streamtape\.[^/]+\/get_video/i.test(trimmed)
  ) {
    return 'mp4';
  }

  return null;
}

export function normalizeLanguage(rawLang = '') {
  const s = String(rawLang || '').trim().toLowerCase();
  if (!s) return { code: 'LAT', label: '🇲🇽 Latino' };
  if (/dual|multi(?:audio|lenguaje)?/.test(s)) {
    return { code: 'DUAL', label: '🌐 Dual' };
  }
  if (/lat|es-419|mx|español latino|audio latino/.test(s)) {
    return { code: 'LAT', label: '🇲🇽 Latino' };
  }
  if (/esp|cast|es-es|castellano|spain/.test(s)) {
    return { code: 'CAST', label: '🇪🇸 Castellano' };
  }
  if (/sub|vose|eng|ingl[eé]s|jap|kor|orig/.test(s)) {
    return { code: 'SUB', label: '📝 Subtitulado' };
  }
  return { code: s.toUpperCase().slice(0, 8), label: `🎧 ${rawLang.trim()}` };
}

const QUALITY_ALIASES = [
  [/\b(?:2160p?|4k|uhd)\b/i, '4K'],
  [/\b(?:1440p?|qhd)\b/i, '1440p'],
  [/\b(?:1080p?|fhd|full\s*hd)\b/i, '1080p'],
  [/\b720p?\b/i, '720p'],
  [/\b576p?\b/i, '576p'],
  [/\b480p?\b/i, '480p'],
  [/\b360p?\b/i, '360p'],
  [/\b240p?\b/i, '240p'],
];

export function detectQuality(url = '', label = '', detectedHeight = 0) {
  if (Number.isFinite(detectedHeight) && detectedHeight > 0) {
    if (detectedHeight >= 2000) return '4K';
    if (detectedHeight >= 1400) return '1440p';
    if (detectedHeight >= 1000) return '1080p';
    if (detectedHeight >= 700) return '720p';
    if (detectedHeight >= 560) return '576p';
    if (detectedHeight >= 460) return '480p';
    return `${detectedHeight}p`;
  }
  const combined = `${label} ${url}`;
  // Cam/telecine rips are flagged so they sort below any real HD source.
  if (/\b(?:cam(?:rip)?|hdcam|telesync|hdts|ts-scr|screener)\b/i.test(combined)) return 'CAM';
  for (const [re, value] of QUALITY_ALIASES) {
    if (re.test(combined)) return value;
  }
  return 'HD';
}

export function qualityScore(quality = '') {
  const q = String(quality || '').toLowerCase();
  if (q === '4k' || q === '2160p') return 2160;
  if (q === '1440p') return 1440;
  if (q === '1080p') return 1080;
  if (q === '720p') return 720;
  if (q === '576p') return 576;
  if (q === '480p') return 480;
  if (q === '360p') return 360;
  if (q === '240p') return 240;
  if (q === 'cam') return 120;
  const numeric = q.match(/^(\d{3,4})p$/);
  if (numeric) return Number(numeric[1]);
  return 500; // HD / Auto adaptive
}

function parseMaxHeightFromM3u8(text) {
  let maxH = 0;
  const re = /RESOLUTION=\d+x(\d+)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const h = Number.parseInt(m[1], 10);
    if (Number.isFinite(h) && h > maxH) maxH = h;
  }
  return maxH;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/* Verification results are shared across requests: many providers resolve
 * the same CDN URL, and re-probing it on every Stremio call wastes seconds. */
const verifyCache = new TtlCache({ maxEntries: 1000, defaultTtlMs: 5 * 60 * 1000 });
const VERIFY_OK_TTL = 5 * 60 * 1000;
const VERIFY_DEAD_TTL = 45 * 1000;

export function clearVerifyCache() {
  verifyCache.clear();
}

function verifyCacheKey(candidate) {
  const h = candidate.headers || {};
  return `${candidate.url}|${h.Referer || h.referer || ''}|${h.Origin || h.origin || ''}`;
}

function looksLikeHtml(snippet) {
  const head = snippet.slice(0, 512).toLowerCase();
  return head.includes('<!doctype html') || head.includes('<html') || head.includes('<head') || head.includes('<script');
}

/**
 * Verify that an extracted HLS or MP4 URL actually responds with media content.
 * Returns the candidate enriched with finalUrl / detectedHeight / videoSize.
 */
export async function verifyCandidateStream(candidate, timeoutMs = 5500, { bypassCache = false } = {}) {
  // Torrent candidates are played by Stremio's own engine: there is no URL to
  // probe. Their validity is the infoHash itself (already hard-filtered 1080p+).
  if (candidate?.format === 'torrent' && candidate.infoHash) {
    return { ...candidate, verified: true };
  }
  if (!candidate || !candidate.url) return null;
  const kind = candidate.format || classifyMediaUrl(candidate.url, candidate.declaredType);
  if (!kind) return null;

  const cacheKey = verifyCacheKey(candidate);
  if (!bypassCache) {
    const cached = verifyCache.get(cacheKey);
    if (cached) {
      if (cached.dead) return null;
      return { ...candidate, ...cached.facts, format: kind, verified: true };
    }
  }

  const markDead = () => {
    verifyCache.set(cacheKey, { dead: true }, VERIFY_DEAD_TTL);
    return null;
  };

  const headers = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...(candidate.headers || {}),
  };

  try {
    if (kind === 'hls') {
      const res = await fetchWithTimeout(candidate.url, {
        method: 'GET',
        headers,
        timeoutMs,
        retries: 0,
      });
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        return markDead();
      }
      const reader = res.body?.getReader?.();
      let snippet = '';
      if (reader) {
        const decoder = new TextDecoder();
        while (snippet.length < 8192) {
          const { done, value } = await reader.read();
          if (done) break;
          snippet += decoder.decode(value, { stream: true });
          if (snippet.includes('#EXTM3U') && snippet.length >= 1024) break;
        }
        await reader.cancel().catch(() => {});
      } else {
        snippet = (await res.text()).slice(0, 8192);
      }

      if (!snippet.includes('#EXTM3U')) return markDead();

      const maxH = parseMaxHeightFromM3u8(snippet);
      const facts = {
        finalUrl: res.url || candidate.url,
        detectedHeight: maxH || candidate.detectedHeight || 0,
      };
      verifyCache.set(cacheKey, { dead: false, facts }, VERIFY_OK_TTL);
      return { ...candidate, ...facts, format: 'hls', verified: true };
    }

    // MP4 verification: HEAD first, fallback to Range GET
    let res = await fetchWithTimeout(candidate.url, {
      method: 'HEAD',
      headers,
      timeoutMs,
      retries: 0,
    });

    let usedGet = false;
    if (res.status === 403 || res.status === 405 || res.status === 501) {
      await res.body?.cancel?.().catch(() => {});
      usedGet = true;
      res = await fetchWithTimeout(candidate.url, {
        method: 'GET',
        headers: { ...headers, Range: 'bytes=0-1023' },
        timeoutMs,
        retries: 0,
      });
    }

    const okStatus = res.status === 200 || res.status === 206;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const clRaw = res.headers.get('content-length');
    const contentLength = clRaw ? Number.parseInt(clRaw, 10) : null;
    const rangeTotal = (res.headers.get('content-range') || '').match(/\/(\d+)\s*$/)?.[1];
    let videoSize = rangeTotal ? Number.parseInt(rangeTotal, 10) : null;
    if (!videoSize && res.status === 200 && contentLength > 0) videoSize = contentLength;

    // Some hosts serve an HTML error/paywall page with a 200: inspect the body.
    if (usedGet && okStatus) {
      const reader = res.body?.getReader?.();
      if (reader) {
        const { value } = await reader.read().catch(() => ({ value: null }));
        await reader.cancel().catch(() => {});
        if (value) {
          const snippet = new TextDecoder().decode(value.subarray(0, 512));
          if (looksLikeHtml(snippet)) return markDead();
        }
      }
    } else {
      await res.body?.cancel?.().catch(() => {});
    }

    if (!okStatus) return markDead();
    if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
      return markDead();
    }
    if (res.status === 200 && contentLength !== null && contentLength > 0 && contentLength < 10_000) {
      return markDead();
    }

    const facts = {
      finalUrl: res.url || candidate.url,
      ...(videoSize > 0 ? { videoSize } : {}),
    };
    verifyCache.set(cacheKey, { dead: false, facts }, VERIFY_OK_TTL);
    return { ...candidate, ...facts, format: 'mp4', verified: true };
  } catch {
    return markDead();
  }
}

export async function verifyCandidatesParallel(
  candidates,
  { timeoutMs = 5500, concurrency = 8, bypassCache = false } = {},
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const results = new Array(candidates.length).fill(null);
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const idx = cursor++;
      results[idx] = await verifyCandidateStream(candidates[idx], timeoutMs, { bypassCache });
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker());
  await Promise.all(workers);
  return results.filter(Boolean);
}

/**
 * Convert an internal candidate stream into a direct Stremio Addon Stream object
 * (no server-side proxy or retransmission).
 */
/** A small, consistent quality-tier dot so the list reads cleanly at a glance. */
export function qualityBadge(quality = '') {
  const q = String(quality || '').toUpperCase();
  if (q === '4K' || q === '1440P') return '🟣';
  if (q === '1080P') return '🔵';
  if (q === '720P') return '🟢';
  if (q === '576P' || q === '480P') return '🟡';
  if (q === '360P' || q === '240P') return '🟠';
  if (q === 'CAM') return '🔴';
  return '⚪';
}

export function toStremioStream(candidate, { titleLabel = '' } = {}) {
  // P2P (torrent) candidates: infoHash + trackers, played by Stremio's engine.
  // Same designed, provider-free labels as direct streams.
  if (candidate.format === 'torrent' && candidate.infoHash) {
    const quality = detectQuality('', candidate.quality);
    const lang = normalizeLanguage(candidate.language);
    const sizeLabel = formatBytes(candidate.videoSize);
    const infoParts = [lang.label];
    if (sizeLabel) infoParts.push(`💾 ${sizeLabel}`);
    if (Number.isFinite(candidate.seeders) && candidate.seeders > 0) {
      infoParts.push(`👤 ${candidate.seeders}`);
    }
    // Release chips (REMUX · DV · HDR10+ · x265…) so the source is obvious.
    if (Array.isArray(candidate.releaseTags)) {
      infoParts.push(...candidate.releaseTags.slice(0, 4));
    }
    const name = `${qualityBadge(quality)} ${quality} · P2P`;
    const title = `${infoParts.join('  ·  ')}\n${candidate.releaseTitle || titleLabel || 'P2P'}`;
    const streamObj = {
      name,
      title,
      infoHash: candidate.infoHash,
      sources: Array.isArray(candidate.sources) ? candidate.sources : [],
      behaviorHints: {
        bingeGroup: `fanpelis-p2p-${lang.code.toLowerCase()}-${quality.toLowerCase()}`,
      },
    };
    if (Number.isInteger(candidate.fileIdx)) streamObj.fileIdx = candidate.fileIdx;
    if (candidate.filename) streamObj.behaviorHints.filename = candidate.filename;
    if (Number.isFinite(candidate.videoSize) && candidate.videoSize > 0) {
      streamObj.behaviorHints.videoSize = candidate.videoSize;
    }
    return streamObj;
  }

  const format = candidate.format === 'mp4' ? 'mp4' : 'hls';
  const formatTag = format.toUpperCase();
  const quality = detectQuality(candidate.url, candidate.quality, candidate.detectedHeight);
  const lang = normalizeLanguage(candidate.language);
  const targetUrl = candidate.finalUrl || candidate.url;

  const referer = candidate.headers?.Referer || candidate.headers?.referer || '';
  const origin = candidate.headers?.Origin || candidate.headers?.origin || '';

  // Clean, provider-free labels: a quality dot + resolution + container on the
  // name line; language, size and the title on the description line.
  const sizeLabel = formatBytes(candidate.videoSize);
  const name = `${qualityBadge(quality)} ${quality} · ${formatTag}`;
  const infoParts = [lang.label];
  if (sizeLabel) infoParts.push(`💾 ${sizeLabel}`);
  const title = `${infoParts.join('  ·  ')}${titleLabel ? `\n${titleLabel}` : ''}`;

  const streamObj = {
    name,
    title,
    url: targetUrl,
    behaviorHints: {
      bingeGroup: `fanpelis-${lang.code.toLowerCase()}-${format}`,
      notWebReady: Boolean(referer || origin),
    },
  };

  if (Number.isFinite(candidate.videoSize) && candidate.videoSize > 0) {
    streamObj.behaviorHints.videoSize = candidate.videoSize;
  }

  if (referer || origin) {
    streamObj.behaviorHints.proxyHeaders = {
      request: {
        'User-Agent': DEFAULT_USER_AGENT,
        ...(referer ? { Referer: referer } : {}),
        ...(origin ? { Origin: origin } : {}),
      },
    };
  }

  if (Array.isArray(candidate.subtitles) && candidate.subtitles.length > 0) {
    streamObj.subtitles = candidate.subtitles
      .filter((s) => s?.url && !isBlacklistedUrl(s.url))
      .map((s, idx) => ({
        id: `sub-${idx + 1}`,
        url: s.url,
        lang: s.lang || 'spa',
      }));
  }

  return streamObj;
}
