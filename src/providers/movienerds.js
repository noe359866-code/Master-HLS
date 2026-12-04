import { buildBrowserHeaders, fetchText } from '../utils/http.js';
import { resolvePageStreams } from '../utils/embeds.js';

const BASE_URL = 'https://movienerds.site';

/**
 * MovieNerds is a TMDB-keyed catalog with original-audio (English) streams and
 * subtitles. Watch URLs:
 *   - Movie:  /watch/movie/{tmdbId}
 *   - Series: /watch/tv/{tmdbId}?season={s}&episode={e}
 * It exposes no title search we can scrape server-side, so we resolve by TMDB ID
 * (provided by the orchestrator's metadata lookup), like MovieMaster's player.
 *
 * NOTE (live review): movienerds.site is now a client-side React SPA (Vite). The
 * served HTML for every route is just `<div id="root"></div>` + the JS bundle —
 * the multi-server player and its stream URLs are fetched at runtime from a
 * separate backend scraper API and injected by JS. `fetchText` does not execute
 * JS, so `resolvePageStreams` finds nothing here and this resolver returns [] for
 * the default site. It is therefore disabled by default (see config.js). A real
 * fix requires calling that backend scraper API directly (TMDB-keyed) instead of
 * scraping the watch page; this resolver is kept for SSR mirrors that still embed
 * the player in the served HTML.
 */
export function movienerdsWatchUrl(media, baseUrl = BASE_URL) {
  const id = String(media?.tmdbId || '').trim();
  if (!id || !/^\d+$/.test(id)) return null;
  const base = String(baseUrl || BASE_URL).replace(/\/+$/, '');
  if (media.type === 'series') {
    if (!Number.isInteger(media.season) || !Number.isInteger(media.episode)) return null;
    return `${base}/watch/tv/${id}?season=${media.season}&episode=${media.episode}`;
  }
  return `${base}/watch/movie/${id}`;
}

export async function resolveMovienerdsStreams(media, config = {}) {
  const baseUrl = String(config.movienerdsBaseUrl || BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  const watchUrl = movienerdsWatchUrl(media, baseUrl);
  if (!watchUrl) return [];

  const res = await fetchText(watchUrl, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs: Math.min(timeoutMs, 9000),
    retries: 1,
  });
  if (!res.ok || !res.text) return [];

  // The watch page bootstraps a multi-server player. Pull any inline HLS/MP4,
  // embedded iframe players and known video hosts out of the served HTML/JS.
  const streams = await resolvePageStreams(res.text, res.url || watchUrl, {
    provider: 'Movienerds',
    language: 'SUB',
    referer: `${baseUrl}/`,
    timeoutMs: Math.min(timeoutMs, 8000),
    maxEmbeds: 6,
  });

  // MovieNerds carries original audio with subtitles -> tag as SUB.
  return streams.map((s) => ({ ...s, provider: 'Movienerds', language: 'SUB' }));
}
