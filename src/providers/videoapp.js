import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { resolvePageStreams } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText, getOrigin } from '../utils/http.js';
import { classifyMediaUrl, isBlacklistedUrl } from '../utils/stream.js';

const DEFAULT_BASE = 'https://videoapp.mov';
const AUTHORIZED_EMBED_REFERER = 'https://pelisjuanita.org/';
const OFFICIAL_VIDEOAPP_HOST_RE = /^(?:www\.)?(?:videoapp\.(?:mov|zip|lat|org|site)|videoapi\.la)$/i;
const language = 'No identificado';

/**
 * Rewrite retired `videoapp.zip` embed URLs (still returned by FanPelis/catalogs)
 * onto the active `videoapp.mov` (or configured `videoappBaseUrl`) origin.
 */
export function normalizeVideoAppUrl(rawUrl, videoappBaseUrl = DEFAULT_BASE) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return clean;
  try {
    const parsed = new URL(clean);
    if (/^(?:www\.)?videoapp\.zip$/i.test(parsed.hostname)) {
      const targetBase = new URL(videoappBaseUrl || DEFAULT_BASE);
      parsed.protocol = targetBase.protocol;
      parsed.host = targetBase.host;
      return parsed.href;
    }
    return parsed.href;
  } catch {
    return clean;
  }
}

// VideoApp returns an HTML player (often wrapping Vimeos), not a Stremio URL.
// PelisJuanita publishes player URLs using the same format on its own host.
export async function resolveVideoAppPlayer(
  rawUrl,
  { provider, referer, timeoutMs, videoappBaseUrl = DEFAULT_BASE, observe } = {},
) {
  const url = normalizeVideoAppUrl(rawUrl, videoappBaseUrl);
  if (isBlacklistedUrl(url)) return [];
  if (classifyMediaUrl(url)) {
    return (await extractStreamsFromEmbed(url, { referer, language, timeoutMs }))
      .map((stream) => ({ ...stream, provider }));
  }

  const fetchWithReferer = async (ref) => {
    const origin = ref ? getOrigin(ref) : '';
    const headers = buildBrowserHeaders({
      ...(ref ? { Referer: ref } : {}),
      ...(origin ? { Origin: origin } : {}),
    });
    const response = await fetchText(url, { headers, timeoutMs, retries: 0 });
    observe?.({ stage: 'player', requestedUrl: url, response });
    if (!response.ok || !response.text) return [];
    return resolvePageStreams(response.text, response.url || url, {
      provider,
      language,
      timeoutMs,
      maxEmbeds: 5,
      scanSameOrigin: false,
    });
  };

  let streams = await fetchWithReferer(referer);
  if (streams.length === 0 && referer !== AUTHORIZED_EMBED_REFERER) {
    let isOfficial = false;
    try {
      isOfficial = OFFICIAL_VIDEOAPP_HOST_RE.test(new URL(url).hostname);
    } catch {
      isOfficial = false;
    }
    if (isOfficial) {
      streams = await fetchWithReferer(AUTHORIZED_EMBED_REFERER);
    }
  }
  return streams;
}

export async function resolveVideoAppStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  const id = String(media.tmdbId ?? '');
  if (!/^[1-9]\d{0,9}$/.test(id)) return [];
  let path;
  if (media.type === 'movie') {
    path = `/e/movie/${id}`;
  } else if (media.type === 'series' && Number.isSafeInteger(media.season) && media.season >= 0 &&
    Number.isSafeInteger(media.episode) && media.episode >= 1) {
    path = `/e/tv/${id}/${media.season}/${media.episode}`;
  } else {
    return [];
  }
  const base = new URL(config.videoappBaseUrl || DEFAULT_BASE);
  const isOfficialVideoApp = OFFICIAL_VIDEOAPP_HOST_RE.test(base.hostname);
  return resolveVideoAppPlayer(new URL(path, base).href, {
    provider: 'VideoApp',
    referer: isOfficialVideoApp ? AUTHORIZED_EMBED_REFERER : new URL('/', base).href,
    timeoutMs: Math.min(config.providerTimeoutMs || 15_000, 6000),
    videoappBaseUrl: base.href,
    observe,
  });
}
