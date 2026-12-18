import { extractMediaUrlsFromText, extractStreamsFromEmbed } from '../extractors/hosts.js';
import { buildBrowserHeaders, fetchText, getOrigin } from '../utils/http.js';
import { classifyMediaUrl, isBlacklistedUrl } from '../utils/stream.js';

/**
 * VideoAPI (videoapi.la) — public TMDB-keyed player.
 *
 * Its documented contract is one iframe per title:
 *   /e/movie/{tmdb}
 *   /e/tv/{tmdb}/{season}/{episode}   (aliases: anime, novel, wwe)
 *
 * The public embed only answers when the request carries the player's own
 * `Referer`/`Origin` — its docs require `referrerpolicy="origin"` and validate
 * both server-side — so the player page is fetched with those headers and its
 * inline (often packed/escaped) player config is handed to the shared host
 * extractors. `videoapiBaseUrl` overrides the player origin.
 */

const PROVIDER = 'VideoAPI';
const DEFAULT_BASE = 'https://videoapi.la';
const DEFAULT_LANGUAGE = 'No identificado';

function inferVideoApiLanguage(html, playerUrl) {
  try {
    const qLang = new URL(playerUrl).searchParams.get('lang');
    if (qLang && qLang.trim()) return qLang.trim();
  } catch { /* ignore */ }
  const text = String(html || '');
  const jsLang = text.match(/["']?(?:lang|language|idioma|audio)["']?\s*:\s*["']([^"']{2,30})["']/i)?.[1];
  if (jsLang && /^(?:lat|latino|castellano|esp|sub|subtitulado|eng|english|ingl[eé]s|en|es|dual)/i.test(jsLang.trim())) {
    return jsLang.trim();
  }
  return DEFAULT_LANGUAGE;
}

/** Build the player URL for a TMDB id, or null when the media is unsupported. */
export function buildVideoApiUrl(media, baseUrl = DEFAULT_BASE) {
  const id = String(media?.tmdbId ?? '');
  if (!/^[1-9]\d{0,9}$/.test(id)) return null;

  if (media?.type === 'movie') return new URL(`/e/movie/${id}`, baseUrl).href;
  if (media?.type !== 'series') return null;

  const { season, episode } = media;
  if (!Number.isSafeInteger(season) || season < 0) return null;
  if (!Number.isSafeInteger(episode) || episode < 1) return null;
  return new URL(`/e/tv/${id}/${season}/${episode}`, baseUrl).href;
}

/**
 * Resolve a VideoAPI player URL to direct HLS/MP4/MKV. The page is requested at
 * most twice: first with the player URL as referer, then with the bare origin,
 * so a strict host check still matches on the second attempt.
 */
export async function resolveVideoApiPlayer(
  playerUrl,
  { provider = PROVIDER, timeoutMs = 8000, observe } = {},
) {
  if (!playerUrl || isBlacklistedUrl(playerUrl)) return [];

  const origin = getOrigin(playerUrl);

  if (classifyMediaUrl(playerUrl)) {
    return (await extractStreamsFromEmbed(playerUrl, { referer: `${origin}/`, language: DEFAULT_LANGUAGE, timeoutMs }))
      .map((stream) => ({ ...stream, provider }));
  }

  for (const referer of [playerUrl, `${origin}/`]) {
    const response = await fetchText(playerUrl, {
      headers: buildBrowserHeaders({ Referer: referer, Origin: origin }),
      timeoutMs,
      retries: 0,
    });
    observe?.({ stage: 'player', requestedUrl: playerUrl, response });
    if (!response.ok || !response.text) continue;

    const inferredLanguage = inferVideoApiLanguage(response.text, response.url || playerUrl);
    const streams = [];

    // 1. The player inlines a JWPlayer/VideoJS/Playerjs config with the master
    //    playlist; the shared text extractor understands those (and the packed
    //    and base64 corpora around them).
    for (const media of extractMediaUrlsFromText(response.text, response.url || playerUrl)) {
      streams.push({
        ...media,
        host: PROVIDER,
        language: inferredLanguage,
        headers: { Referer: referer, Origin: origin },
        subtitles: [],
      });
    }

    // 2. Otherwise the page may wrap the actual player in an iframe or only
    //    reference it from its JS.
    if (streams.length === 0) {
      streams.push(
        ...(await extractStreamsFromEmbed(playerUrl, {
          host: PROVIDER,
          referer,
          language: inferredLanguage,
          timeoutMs,
        })),
      );
    }

    const usable = streams.filter((stream) => classifyMediaUrl(stream.url, stream.format));
    if (usable.length) {
      return usable.map((stream) => ({
        ...stream,
        provider,
        host: stream.host || PROVIDER,
        language: stream.language && stream.language !== 'No identificado' ? stream.language : inferredLanguage,
      }));
    }
  }

  return [];
}

export async function resolveVideoAPIStreams(media, config = {}, { observe } = {}) {
  const playerUrl = buildVideoApiUrl(media, config.videoapiBaseUrl || DEFAULT_BASE);
  if (!playerUrl) return [];

  return resolveVideoApiPlayer(playerUrl, {
    provider: PROVIDER,
    timeoutMs: Math.min(config.providerTimeoutMs || 15_000, 8000),
    observe,
  });
}
