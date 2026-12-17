import { fetchJson } from '../utils/http.js';

const DEFAULT_BASE_URL = 'https://anine-latam.vercel.app';
const MAX_STREAMS = 8;

/**
 * Query the public AnimeLatam Stremio addon. It filters its source results to
 * Latin-American Spanish dubs; this adapter forwards only direct HTTP media
 * URLs, leaving format and playback verification to the normal pipeline.
 */
export async function resolveAnimeLatamStreams(media, config = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  const imdbId = String(media.imdbId || '').trim().toLowerCase();
  if (!/^tt\d{5,12}$/.test(imdbId) || !String(media.title || '').trim()) return [];
  if (media.type === 'series' && (!Number.isSafeInteger(media.season) || media.season < 0
      || !Number.isSafeInteger(media.episode) || media.episode < 1)) return [];

  const base = String(config.animeLatamBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const videoId = media.type === 'movie'
    ? imdbId
    : `${imdbId}:${media.season}:${media.episode}`;
  const url = `${base}/stream/${media.type}/${encodeURIComponent(videoId)}.json`;
  const result = await fetchJson(url, {
    timeoutMs: Math.min(config.animeLatamTimeoutMs || 6500, 9000),
    retries: 0,
  });
  if (!result.ok || !Array.isArray(result.data?.streams)) return [];

  return result.data.streams
    .filter((stream) => stream && typeof stream.url === 'string' && /^https?:\/\//i.test(stream.url))
    .slice(0, MAX_STREAMS)
    .map((stream) => ({
      url: stream.url,
      provider: 'AnimeLatam',
      language: 'LAT',
      title: String(stream.name || stream.description || 'Anime en español latino').slice(0, 120),
      headers: stream.behaviorHints?.proxyHeaders?.request || {},
      subtitles: Array.isArray(stream.subtitles) ? stream.subtitles : [],
    }));
}
