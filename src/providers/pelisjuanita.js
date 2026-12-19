import { buildTitleQueries, scoreTitle } from '../utils/embeds.js';
import { getRequestContext } from '../utils/context.js';
import { buildApiHeaders, fetchJson, resolveUrl } from '../utils/http.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';
import { providerAllowUrl } from './media-candidate.js';
import { resolveVideoAppPlayer } from './videoapp.js';

const PROVIDER = 'PelisJuanita';
const API = '/api/rest/v1';
const isNumber = (value, expected) => /^\d+$/.test(String(value ?? '')) && Number(value) === expected;

function publicUrl(base, value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const resolved = resolveUrl(base, value);
  if (!resolved) return null;
  const url = new URL(resolved);
  return url.username || url.password ? null : url;
}

function matchScore(item, media) {
  const kind = String(item?.kind || '').toLowerCase();
  if (media.type === 'movie' ? kind !== 'movie' : !['serie', 'series', 'tv'].includes(kind)) return 0;
  let sameId = false;
  for (const [actual, wanted] of [[item.imdb_id || item.external_ids?.imdb_id, media.imdbId], [item.tmdb_id, media.tmdbId]]) {
    if (!actual || !wanted) continue;
    if (String(actual).toLowerCase() !== String(wanted).toLowerCase()) return 0;
    sameId = true;
  }
  const year = Number(item.year || String(item.release_date || item.first_air_date || '').slice(0, 4));
  if (!sameId && year && media.year && Math.abs(year - media.year) > 1) return 0;
  const titleScore = Math.max(scoreTitle(item.title, media), scoreTitle(item.original_title, media));
  if (!sameId && titleScore < 95) return 0;
  return (sameId ? 200 : titleScore) + (year && year === Number(media.year) ? 20 : 0);
}

export async function resolvePelisJuanitaStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (media.type === 'series' && (!Number.isSafeInteger(media.season) || media.season < 0 ||
    !Number.isSafeInteger(media.episode) || media.episode < 1)) return [];
  const queries = buildTitleQueries(media, 2).filter((q) => !/^(?:tt\d+|tmdb\s*\d+)$/i.test(q));
  if (!queries.length) return [];

  const base = new URL(config.pelisjuanitaBaseUrl || 'https://pelisjuanita.org');
  const homepage = new URL('/', base);
  const timeout = Math.min(config.providerTimeoutMs || 15_000, 5000);
  const configuredInterval = Number(config.pelisjuanitaMinIntervalMs ?? 1000);
  const minIntervalMs = Number.isFinite(configuredInterval) ? Math.max(1000, Math.min(5000, configuredInterval)) : 1000;
  const apiAllow = providerAllowUrl(config, base.href, ['catalog', 'player', 'api'], 'pelisjuanita');
  const playerAllow = providerAllowUrl(config, base.href, ['catalog', 'player', 'api'], 'pelisjuanita');
  const get = async (url, referer = homepage) => {
    await upstreamRequestGate(url.origin, minIntervalMs, { signal: getRequestContext()?.signal });
    return fetchJson(url.href, {
      headers: buildApiHeaders({ Referer: referer.href }), timeoutMs: timeout, retries: 0,
      maxBytes: 1024 * 1024, acceptUrl: apiAllow,
    });
  };
  const note = (stage, url, response, other) => observe?.({ stage, format: 'json', requestedUrl: url.href, response, ...other });
  const pageKind = media.type === 'movie' ? 'pelicula' : 'serie';
  let candidate = null;
  let upstreamBlocked = false;
  for (const q of queries) {
    const url = new URL(`${API}/search`, base);
    url.search = new URLSearchParams({ q, limit: '12' });
    const response = await get(url);
    const rows = response.ok && Array.isArray(response.data?.items) ? response.data.items : null;
    let matched = false;
    for (const item of rows || []) {
      const score = matchScore(item, media);
      if (!score || typeof item.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,179}$/i.test(item.slug)) continue;
      matched = true;
      if (!candidate || score > candidate.score) candidate = { slug: item.slug, score };
    }
    note('search', url, response, { entries: rows?.length, matched });
    if ([401, 403, 429].includes(response.status)) {
      upstreamBlocked = true;
      break;
    }
    if (candidate?.score >= (media.year ? 120 : 100)) break;
  }
  if (!candidate || upstreamBlocked) return [];

  const watch = new URL(`/${pageKind}/${candidate.slug}`, base);
  const pathKind = media.type === 'movie' ? 'movie' : 'serie';
  const detailUrl = new URL(`${API}/content/${pathKind}/${candidate.slug}`, base);
  const detail = await get(detailUrl, watch);
  const item = detail.ok ? detail.data?.item : null;
  note('detail', detailUrl, detail, { matched: Boolean(item && matchScore(item, media)), entries: item ? 1 : 0 });
  if ([401, 403, 429].includes(detail.status) || !item || !matchScore(item, media)
      || (item.slug && item.slug !== candidate.slug) || detail.data.features?.player === false) return [];

  let target = item;
  if (media.type === 'series') {
    const findEpisode = (rows) => rows.find((row) => isNumber(row?.season, media.season) && isNumber(row?.episode, media.episode));
    target = findEpisode(Array.isArray(detail.data.episodes) ? detail.data.episodes : []);
    const url = publicUrl(watch, detail.data.episode_loader?.episodes_url);
    if (!target && url?.origin === base.origin && url.pathname === `${API}/episodes` &&
      item.catalog_item_id && url.searchParams.get('item_id') === String(item.catalog_item_id)) {
      // One 80-row page normally covers a season; allow a single continuation
      // only when the API explicitly advertises more rows, avoiding broad sweeps.
      for (let page = 1; page <= 2 && !target; page++) {
        url.searchParams.set('season', String(media.season));
        url.searchParams.set('limit', '80');
        url.searchParams.set('page', String(page));
        const result = await get(url, watch);
        const data = result.ok ? result.data : null;
        const rows = Array.isArray(data?.episodes) && String(data.item_id) === String(item.catalog_item_id) &&
          isNumber(data.season, media.season) ? data.episodes : [];
        target = findEpisode(rows);
        note('episode', url, result, { entries: rows.length, matched: Boolean(target) });
        if (!rows.length || !data?.pagination?.has_next) break;
      }
    }
    if (!target || target.playable === false) {
      observe?.({ stage: 'episode-missing' });
      return [];
    }
  }

  const player = publicUrl(watch, target.player_url);
  // Player URLs come from API data, so only request the provider site itself
  // or a known shared player origin; never use the API as an arbitrary fetch proxy.
  if (!player || !playerAllow(player.href)) return [];
  return resolveVideoAppPlayer(player.href, {
    provider: PROVIDER, referer: watch.href, timeoutMs: timeout, observe,
    maxEmbeds: 3, minIntervalMs, acceptUrl: playerAllow, maxBytes: 2_000_000,
  });
}
