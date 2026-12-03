import { DEFAULT_USER_AGENT, fetchWithTimeout } from './http.js';

const BLACKLIST_PATTERNS = [
  /test-videos\.co\.uk/i,
  /big_?buck_?bunny/i,
  /sample\.mp4/i,
  /\/test\.mp4/i,
  /placeholder/i,
  /thumbnail\.vtt/i,
  /\/ads?\//i,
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
  if (/lat|es-419|mx|español latino|audio latino/.test(s)) {
    return { code: 'LAT', label: '🇲🇽 Latino' };
  }
  if (/esp|cast|es-es|castellano|spain/.test(s)) {
    return { code: 'CAST', label: '🇪🇸 Castellano' };
  }
  if (/dual/.test(s)) {
    return { code: 'DUAL', label: '🌐 Dual' };
  }
  if (/sub|vose|eng|ingl[eé]s|jap|kor|orig/.test(s)) {
    return { code: 'SUB', label: '📝 Subtitulado' };
  }
  return { code: s.toUpperCase().slice(0, 8), label: `🎧 ${rawLang.trim()}` };
}

export function detectQuality(url = '', label = '', detectedHeight = 0) {
  if (Number.isFinite(detectedHeight) && detectedHeight > 0) {
    if (detectedHeight >= 2000) return '4K';
    if (detectedHeight >= 1000) return '1080p';
    if (detectedHeight >= 700) return '720p';
    if (detectedHeight >= 460) return '480p';
    return `${detectedHeight}p`;
  }
  const combined = `${label} ${url}`;
  const m = combined.match(/\b(2160p|4k|1080p|720p|480p|360p|240p)\b/i);
  if (m) return m[1].toUpperCase() === '4K' ? '4K' : m[1].toLowerCase();
  if (/fhd/i.test(combined)) return '1080p';
  if (/full\s*hd/i.test(combined)) return '1080p';
  return 'HD';
}

export function qualityScore(quality = '') {
  const q = String(quality || '').toLowerCase();
  if (q === '4k' || q === '2160p') return 2160;
  if (q === '1080p') return 1080;
  if (q === '720p') return 720;
  if (q === '480p') return 480;
  if (q === '360p') return 360;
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

/**
 * Verify that an extracted HLS or MP4 URL actually responds with media content.
 */
export async function verifyCandidateStream(candidate, timeoutMs = 5500) {
  if (!candidate || !candidate.url) return null;
  const kind = candidate.format || classifyMediaUrl(candidate.url, candidate.declaredType);
  if (!kind) return null;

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
        return null;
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

      if (!snippet.includes('#EXTM3U')) return null;

      const maxH = parseMaxHeightFromM3u8(snippet);
      return {
        ...candidate,
        format: 'hls',
        finalUrl: res.url || candidate.url,
        detectedHeight: maxH || candidate.detectedHeight || 0,
        verified: true,
      };
    }

    // MP4 verification: HEAD first, fallback to Range GET
    let res = await fetchWithTimeout(candidate.url, {
      method: 'HEAD',
      headers,
      timeoutMs,
      retries: 0,
    });

    if (res.status === 403 || res.status === 405 || res.status === 501) {
      await res.body?.cancel?.().catch(() => {});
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
    await res.body?.cancel?.().catch(() => {});

    if (!okStatus) return null;
    if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
      return null;
    }
    if (res.status === 200 && contentLength !== null && contentLength > 0 && contentLength < 10_000) {
      return null;
    }

    return {
      ...candidate,
      format: 'mp4',
      finalUrl: res.url || candidate.url,
      verified: true,
    };
  } catch {
    return null;
  }
}

export async function verifyCandidatesParallel(candidates, { timeoutMs = 5500, concurrency = 8 } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const results = new Array(candidates.length).fill(null);
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const idx = cursor++;
      results[idx] = await verifyCandidateStream(candidates[idx], timeoutMs);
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
export function toStremioStream(candidate, { titleLabel = '' } = {}) {
  const format = candidate.format === 'mp4' ? 'mp4' : 'hls';
  const formatTag = format.toUpperCase();
  const quality = detectQuality(candidate.url, candidate.quality, candidate.detectedHeight);
  const lang = normalizeLanguage(candidate.language);
  const targetUrl = candidate.finalUrl || candidate.url;

  const referer = candidate.headers?.Referer || candidate.headers?.referer || '';
  const origin = candidate.headers?.Origin || candidate.headers?.origin || '';

  const providerName = candidate.provider || 'Master-HLS';
  const hostName = candidate.host || 'Direct';
  const headerLine = `${providerName} · ${hostName} · ${lang.label}`;
  const detailLine = titleLabel ? `\n${titleLabel}` : '';

  const streamObj = {
    name: `Master HLS\n${quality} · ${formatTag}`,
    title: `${headerLine}${detailLine}`,
    url: targetUrl,
    behaviorHints: {
      bingeGroup: `master-hls-${providerName.toLowerCase()}-${lang.code.toLowerCase()}-${format}`,
      notWebReady: Boolean(referer || origin),
    },
  };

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
