import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { resolvePageStreams } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText, getOrigin } from '../utils/http.js';
import { classifyMediaUrl, isBlacklistedUrl } from '../utils/stream.js';

const DEFAULT_BASE = 'https://videoapp.mov';
const AUTHORIZED_EMBED_REFERER = 'https://pelisjuanita.org/';
const language = 'No identificado';

// VideoApp returns an HTML player (often wrapping Vimeos), not a Stremio URL.
// PelisJuanita publishes player URLs using the same format on its own host.
export async function resolveVideoAppPlayer(url, { provider, referer, timeoutMs, observe } = {}) {
  if (isBlacklistedUrl(url)) return [];
  if (classifyMediaUrl(url)) {
    return (await extractStreamsFromEmbed(url, { referer, language, timeoutMs }))
      .map((stream) => ({ ...stream, provider }));
  }
  const origin = referer ? getOrigin(referer) : '';
  const headers = buildBrowserHeaders({
    Referer: referer,
    ...(origin ? { Origin: origin } : {}),
  });
  const response = await fetchText(url, { headers, timeoutMs, retries: 0 });
  observe?.({ stage: 'player', requestedUrl: url, response });
  if (!response.ok || !response.text) return [];
  return resolvePageStreams(response.text, response.url || url, {
    provider, language, timeoutMs, maxEmbeds: 5, scanSameOrigin: false,
  });
}

export async function resolveVideoAppStreams(media, config = {}, { observe } = {}) {
  const id = String(media?.tmdbId ?? '');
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
  const isOfficialVideoApp = /^(?:www\.)?(?:videoapp\.(?:mov|zip|lat|org|site)|videoapi\.la)$/i.test(base.hostname);
  return resolveVideoAppPlayer(new URL(path, base).href, {
    provider: 'VideoApp',
    referer: isOfficialVideoApp ? AUTHORIZED_EMBED_REFERER : new URL('/', base).href,
    timeoutMs: Math.min(config.providerTimeoutMs || 15_000, 6000),
    observe,
  });
}
