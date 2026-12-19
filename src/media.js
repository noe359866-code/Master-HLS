import { FORMAT_LABELS } from './config.js';

const EXTENSION_FORMAT = new Map([
  ['.m3u8', 'hls'],
  ['.mp4', 'mp4'],
  ['.m4v', 'mp4'],
  ['.mkv', 'mkv'],
  ['.mpd', 'dash'],
  ['.webm', 'webm'],
]);

const CONTENT_TYPE_FORMAT = [
  [/mpegurl|m3u8/i, 'hls'],
  [/dash[+/]xml|application\/dash/i, 'dash'],
  [/video\/mp4/i, 'mp4'],
  [/matroska|x-mkv/i, 'mkv'],
  [/video\/webm/i, 'webm'],
];

/** Detecta el formato por extensión de la URL o, si no hay, por Content-Type. */
export function detectFormat(url, contentType = '') {
  if (url) {
    let pathname = '';
    try {
      pathname = decodeURIComponent(new URL(url).pathname).toLowerCase();
    } catch {
      // Nombre de archivo suelto (p. ej. "movie.mp4" de Internet Archive)
      pathname = String(url).split(/[?#]/)[0].toLowerCase();
      try {
        pathname = decodeURIComponent(pathname);
      } catch {}
    }
    const dot = pathname.lastIndexOf('.');
    if (dot >= 0) {
      const format = EXTENSION_FORMAT.get(pathname.slice(dot));
      if (format) return format;
    }
    // sigue por content-type si la extensión no es conocida
  }
  const ct = String(contentType || '');
  for (const [pattern, format] of CONTENT_TYPE_FORMAT) {
    if (pattern.test(ct)) return format;
  }
  return null;
}

export function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local')) return true;
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    a >= 224
  );
}

/**
 * Una URL solo vale si es un archivo directo http(s) con formato conocido.
 * Se rechazan magnets, torrents, páginas embed (.html) y hosts privados
 * (salvo ALLOW_PRIVATE_NETWORK=1 en local).
 */
export function isAllowedStreamUrl(url, { allowPrivate = false } = {}) {
  if (!url || typeof url !== 'string') return false;
  if (/^(magnet|ed2k|thunder|rtmp):/i.test(url)) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  if (parsed.username || parsed.password) return false;
  if (/\.torrent$/i.test(parsed.pathname)) return false;
  if (!allowPrivate && isPrivateHost(parsed.hostname)) return false;
  return true;
}

const QUALITY_PATTERNS = [
  [/\b(2160p|4k|uhd)\b/i, '2160p · 4K'],
  [/\b(1080p|fhd|full\s*hd)\b/i, '1080p · FHD'],
  [/\b(720p|hd)\b/i, '720p · HD'],
  [/\b(480p|sd)\b/i, '480p · SD'],
  [/\b(360p)\b/i, '360p'],
];

/** "1080p" / "FHD" / "4K" declarados en el título o nombre del archivo. */
export function qualityFromText(text) {
  const value = String(text || '');
  for (const [pattern, label] of QUALITY_PATTERNS) {
    if (pattern.test(value)) return label;
  }
  return '';
}

/** Convierte un candidato de proveedor en un stream de Stremio. */
export function buildStream(candidate, format) {
  const fmt = FORMAT_LABELS[format] || String(format).toUpperCase();
  const quality = candidate.quality || qualityFromText(`${candidate.title || ''} ${candidate.url || ''}`);
  const name = quality ? `${quality} · ${fmt}` : fmt;
  const source = candidate.source ? ` · ${candidate.source}` : '';
  const lang = candidate.language ? ` · ${candidate.language}` : '';
  const title = [candidate.title || 'Stream directo', lang, source]
    .filter(Boolean)
    .join('')
    .replace(/ · · /g, ' · ');
  return {
    name,
    title: title === 'Stream directo' ? `▶ Directo ${fmt}${source}` : title,
    url: candidate.url,
    behaviorHints: {
      bingeGroup: `fanpelis-${format}`,
      notWebReady: format === 'mkv',
    },
  };
}

async function readHeadText(response, maxBytes = 4096) {
  try {
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const { value } = await reader.read();
      try {
        await reader.cancel();
      } catch {}
      return value ? new TextDecoder().decode(value.slice(0, maxBytes)) : '';
    }
    const text = await response.text();
    return String(text).slice(0, maxBytes);
  } catch {
    return '';
  }
}

/**
 * Verifica que la URL realmente sirve un archivo directo del formato
 * esperado. HLS/DASH: se leen los primeros bytes (#EXTM3U / <MPD).
 * MP4/MKV/WebM: 200/206 con Content-Type de vídeo (o binario), nunca HTML.
 */
export async function verifyStream(url, {
  timeoutMs = 5500,
  fetchImpl = fetch,
  allowPrivate = false,
  expectedFormat = null,
} = {}) {
  if (!isAllowedStreamUrl(url, { allowPrivate })) return { ok: false };
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Range: 'bytes=0-2047',
        Accept: 'application/vnd.apple.mpegurl, application/dash+xml, video/*, */*',
      },
    });
  } catch {
    return { ok: false };
  }

  try {
    if (![200, 206].includes(response.status)) return { ok: false };
    const contentType = response.headers?.get?.('content-type') || '';
    if (/text\/html|application\/xhtml/i.test(contentType)) return { ok: false };

    const finalUrl = response.url || url;
    const format = detectFormat(finalUrl, contentType) || detectFormat(url, contentType) || expectedFormat;
    if (!format) return { ok: false };
    if (expectedFormat && format !== expectedFormat) return { ok: false };

    if (format === 'hls' || format === 'dash') {
      const head = (await readHeadText(response)).replace(/^\uFEFF/, '').trimStart();
      if (format === 'hls' && !head.startsWith('#EXTM3U')) return { ok: false };
      if (format === 'dash' && !/^<\?xml|^<MPD[\s>]/i.test(head)) return { ok: false };
    } else {
      try {
        await response.body?.cancel?.();
      } catch {}
    }
    return { ok: true, format, url: finalUrl, contentType };
  } catch {
    return { ok: false };
  } finally {
    try {
      await response.body?.cancel?.();
    } catch {}
  }
}
