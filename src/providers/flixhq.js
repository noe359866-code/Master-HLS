import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';
import { allowedHostsFor, isAllowlistedHost } from '../utils/allowlist.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, resolveUrl } from '../utils/http.js';
import { classifyMediaUrl } from '../utils/stream.js';

/**
 * FlixHQ (flixhqz.com) — movie/TV catalog with pluggable third-party servers.
 *
 * Flow (the classic FlixHQ CMS shape, still used by the current mirror):
 *   1. `?q=<query>` (legacy mirror fallback `?s=`) → detail cards `/movie/<slug>-<id>/` and `/tv/<slug>-<id>/`.
 *   2. Movie: `/ajax/movie/episodes/<id>` lists the available servers
 *      (`<a data-id="…">Server</a>`); TV: `/ajax/v2/tv/seasons/<id>` →
 *      `/ajax/v2/season/episodes/<season-id>` → `/ajax/v2/episode/servers/<episode-id>`.
 *   3. `/ajax/get_link/<server-id>` (or `/ajax/episode/sources/<id>`) answers
 *      `{ link }` with the third-party embed.
 *   4. The embed is resolved by the shared host extractors (VidCloud, UpCloud,
 *      MegaCloud, MixDrop, StreamTape, …).
 *
 * This addon never lists the site's catalog: `?q=` / `?s=` are used only to locate
 * the player of a requested title identified internally via Nuvio, Cinemeta
 * or optional TMDB metadata. Mirrors reshuffle the `/ajax/*` routes, so every
 * request goes through
 * `fetchRouted`: the route templates below are expanded against the *allowlist*
 * origins of this provider (`flixhqz.com`, `flixhq.to`, …) and the first one
 * that answers wins. Nothing outside the allowlist is ever requested, and the
 * detail page is also scanned for embeds as a last-resort fallback. Because
 * that fallback is heuristic, the provider ships disabled by default
 * (`ENABLE_FLIXHQ=1`).
 */

const PROVIDER = 'FlixHQ';
const PROVIDER_ID = 'flixhq';
const DEFAULT_BASE = 'https://flixhqz.com';
const LANGUAGE = 'ENG';

/** Route templates for the `/ajax/*` endpoints, in probe order. */
export const AJAX_ROUTES = {
  movieServers: ['/ajax/movie/episodes/{id}', '/ajax/movie/servers/{id}'],
  seasons: ['/ajax/v2/tv/seasons/{id}', '/ajax/tv/seasons/{id}'],
  episodes: ['/ajax/v2/season/episodes/{id}', '/ajax/season/episodes/{id}'],
  seriesServers: ['/ajax/v2/episode/servers/{id}', '/ajax/episode/servers/{id}'],
  link: ['/ajax/get_link/{id}', '/ajax/episode/sources/{id}', '/ajax/sources/{id}'],
};

/** Origins this provider may scrape: configured base + allowlisted mirrors. */
export function flixHQOrigins(baseUrl = DEFAULT_BASE, { includeMirrors = true } = {}) {
  const origin = String(baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const mirrors = [
    origin,
    ...(includeMirrors
      ? [DEFAULT_BASE, ...allowedHostsFor(PROVIDER_ID, ['api']).map((host) => `https://${host}`)]
      : []),
  ];
  return [...new Set(mirrors.map((value) => value.replace(/\/+$/, '')))].filter(
    (value) => isAllowlistedHost(`${value}/`, ['catalog']) || value === origin,
  );
}

/** Search routes observed in the current site form and independent clients. */
export function buildFlixHQSearchUrls(origin, query) {
  const base = String(origin || DEFAULT_BASE).replace(/\/+$/, '');
  const encoded = encodeURIComponent(query);
  const slug = encodeURIComponent(String(query).trim().replace(/\s+/g, '-'));
  return [
    `${base}/search/?q=${encoded}`,
    `${base}/search/${slug}`,
    `${base}/?s=${encoded}`,
    `${base}/?q=${encoded}`,
  ];
}

/** Parse search/detail cards into `{ id, url, title, year, type }`. */
export function parseFlixHQCards(html, baseUrl = DEFAULT_BASE) {
  const source = String(html || '');
  const origin = baseUrl.replace(/\/+$/, '');
  const cards = [];
  const seen = new Set();
  const linkRe = /href="([^"]*\/(movie|tv)\/([a-z0-9][a-z0-9-]*?)-(\d+)\/?"[^>]*)>(.*?)<\/a>/gi;

  let match;
  while ((match = linkRe.exec(source)) !== null) {
    const [, href, type, slug, id, inner] = match;
    const url = resolveUrl(origin, href.split('"')[0]);
    if (!url || seen.has(url)) continue;
    seen.add(url);

    const label = inner
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    const title = label || slug.replace(/-/g, ' ');
    const yearMatch = `${label} ${slug}`.match(/\b(19\d{2}|20\d{2})\b/);
    cards.push({
      id,
      type: type === 'tv' ? 'series' : 'movie',
      url,
      slug,
      title: title.replace(/\s*\b(?:HD|CAM|SS\s*\d+)\b\s*$/i, '').trim(),
      year: yearMatch ? Number(yearMatch[1]) : null,
    });
  }
  return cards;
}

function scoreCard(card, media) {
  const cardTitle = media.type === 'movie' ? card.title : card.title.replace(/\s*-\s*Season\s*\d+$/i, '');
  let score = scoreTitle(cardTitle, {
    title: media.title,
    originalTitle: media.originalTitle,
    titles: media.titles,
  });
  if (score < 40) return score;
  if (media.type !== card.type) return 0;
  if (media.year && card.year) {
    const diff = Math.abs(Number(media.year) - card.year);
    if (diff === 0) score += 25;
    else if (diff >= 3) score -= 30;
  }
  return score;
}

/** Pull server ids/names out of an `/ajax/*` HTML fragment. */
export function parseFlixHQServers(html) {
  const source = String(html || '');
  const servers = [];
  const seen = new Set();
  const anchorRe = /<a\b[^>]*\bdata-id="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;

  let match;
  while ((match = anchorRe.exec(source)) !== null) {
    const [, id, inner] = match;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    servers.push({ id, name: inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() });
  }

  if (servers.length === 0) {
    for (const m of source.matchAll(/data-id="([^"]+)"/gi)) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      servers.push({ id: m[1], name: '' });
    }
  }

  return servers.filter((server) => /^\d+$/.test(server.id) || /^[a-z0-9]+$/i.test(server.id));
}

/**
 * Request the allowlisted mirrors with each route template until one answers.
 * Returns `{ response, url, origin }` (response is `{ ok:false }` on failure).
 */
export async function fetchRouted(routes, id, { baseUrl = DEFAULT_BASE, headers, timeoutMs = 8000 } = {}) {
  for (const origin of flixHQOrigins(baseUrl)) {
    for (const route of routes) {
      const url = `${origin}${route.replace('{id}', encodeURIComponent(String(id)))}`;
      const response = await fetchText(url, {
        headers: typeof headers === 'function' ? headers(origin) : headers,
        timeoutMs,
        retries: 0,
      });
      if (response.ok && response.text && response.text.trim()) return { response, url, origin };
    }
  }
  return { response: { ok: false, status: 0, text: '', url: '' }, url: '', origin: '' };
}

/** Season ids of a series: `[{ id, number }]`. */
export async function fetchFlixHQSeasonIds(baseUrl, seriesId, { headers, timeoutMs } = {}) {
  const { response } = await fetchRouted(AJAX_ROUTES.seasons, seriesId, { baseUrl, headers, timeoutMs });
  if (!response.ok || !response.text) return [];
  return [...response.text.matchAll(/data-id="(\d+)"[^>]*>([\s\S]{0,120}?)<\/a>/gi)].map((m, index) => {
    const label = m[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return { id: m[1], number: Number(label.match(/\d+/)?.[0]) || index + 1 };
  });
}

/** Episode ids of a season: `[{ id, number }]` (uses `data-number` when present). */
export async function fetchFlixHQEpisodeIds(baseUrl, seasonId, { headers, timeoutMs } = {}) {
  const { response } = await fetchRouted(AJAX_ROUTES.episodes, seasonId, { baseUrl, headers, timeoutMs });
  if (!response.ok || !response.text) return [];
  const episodes = [];
  const re = /data-id="(\d+)"([^>]*)>/gi;
  let match;
  let index = 0;
  while ((match = re.exec(response.text)) !== null) {
    index += 1;
    const number = Number(match[2].match(/data-number="(\d+)"/i)?.[1]) || index;
    episodes.push({ id: match[1], number });
  }
  return episodes;
}

/** Ask each allowlisted mirror's link routes for the third-party embed URL. */
export async function fetchFlixHQServerLink(baseUrl, serverId, { timeoutMs = 8000 } = {}) {
  for (const origin of flixHQOrigins(baseUrl)) {
    for (const route of AJAX_ROUTES.link) {
      const url = `${origin}${route.replace('{id}', encodeURIComponent(String(serverId)))}`;
      const response = await fetchJson(url, {
        headers: buildApiHeaders({ Referer: `${origin}/` }),
        timeoutMs,
        retries: 0,
      });
      const link = response.ok && response.data ? response.data.link || response.data.url : '';
      if (typeof link === 'string' && /^https?:\/\//i.test(link)) return link;
    }
  }
  return '';
}

async function resolveServerFragment(baseUrl, card, media, { timeoutMs }) {
  if (media.type === 'movie') {
    return fetchRouted(AJAX_ROUTES.movieServers, card.id, {
      baseUrl,
      headers: (origin) => buildApiHeaders({ Referer: card.url || `${origin}/` }),
      timeoutMs,
    });
  }

  const headers = (origin) => buildApiHeaders({ Referer: card.url || `${origin}/` });
  const seasons = await fetchFlixHQSeasonIds(baseUrl, card.id, { headers, timeoutMs });
  const season = seasons.find((entry) => entry.number === Number(media.season));
  if (!season) return { response: { ok: false, status: 0, text: '' }, url: '' };

  const episodes = await fetchFlixHQEpisodeIds(baseUrl, season.id, { headers, timeoutMs });
  const episode = episodes.find((entry) => entry.number === Number(media.episode));
  if (!episode) return { response: { ok: false, status: 0, text: '' }, url: '' };

  return fetchRouted(AJAX_ROUTES.seriesServers, episode.id, { baseUrl, headers, timeoutMs });
}

export async function resolveFlixHQStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (media.type === 'series' && (
    !Number.isSafeInteger(media.season) || media.season < 0 ||
    !Number.isSafeInteger(media.episode) || media.episode < 1
  )) return [];

  const baseUrl = String(config.flixhqBaseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 10_000);
  const origins = flixHQOrigins(baseUrl, { includeMirrors: config.flixhqIncludeMirrors !== false });
  const queries = buildTitleQueries(media, 2);
  if (!queries.length) return [];

  let best = null;
  let bestScore = 0;

  for (const origin of origins) {
    for (const query of queries) {
      // The current flixhqz.com form is GET /search/ with a `q` field.
      // Independent FlixHQ clients also use /search/{slug}; older mirrors use
      // the root query contracts, so keep those as compatibility fallbacks.
      for (const searchUrl of buildFlixHQSearchUrls(origin, query)) {
        const search = await fetchText(searchUrl, {
          headers: buildBrowserHeaders({ Referer: `${origin}/` }),
          timeoutMs: Math.min(timeoutMs, 7000),
          retries: 0,
        });
        observe?.({ stage: 'search', requestedUrl: search.url, response: search });
        if (!search.ok || !search.text) continue;
        for (const card of parseFlixHQCards(search.text, origin)) {
          const score = scoreCard(card, media);
          if (score > bestScore) {
            bestScore = score;
            best = card;
          }
        }
        if (bestScore >= 120) break;
      }
      if (bestScore >= 120) break;
    }
    if (bestScore >= 120) break;
  }

  if (!best || bestScore < 60) return [];

  const streams = [];
  const { response: servers, url: serversUrl } = await resolveServerFragment(baseUrl, best, media, { timeoutMs });
  observe?.({ stage: 'servers', requestedUrl: serversUrl, response: servers });

  if (servers.ok && servers.text) {
    for (const server of parseFlixHQServers(servers.text)) {
      const link = await fetchFlixHQServerLink(baseUrl, server.id, { timeoutMs });
      if (!link) continue;
      const extracted = await extractStreamsFromEmbed(link, {
        host: server.name || PROVIDER,
        referer: best.url,
        language: LANGUAGE,
        timeoutMs,
      });
      for (const stream of extracted) {
        if (!classifyMediaUrl(stream.url, stream.format)) continue;
        streams.push({
          ...stream,
          provider: PROVIDER,
          language: stream.language && stream.language !== 'No identificado' ? stream.language : LANGUAGE,
        });
      }
    }
  }

  // Fallback: the detail page may already inline an embed or a direct playlist.
  if (streams.length === 0) {
    const headers = buildBrowserHeaders({ Referer: `${new URL(best.url).origin}/` });
    const detail = await fetchText(best.url, { headers, timeoutMs, retries: 0 });
    observe?.({ stage: 'detail', requestedUrl: best.url, response: detail });
    if (detail.ok && detail.text) {
      streams.push(
        ...(await resolvePageStreams(detail.text, detail.url || best.url, {
          provider: PROVIDER,
          language: LANGUAGE,
          referer: best.url,
          timeoutMs,
        })),
      );
    }
  }

  const seen = new Set();
  return streams.filter((stream) => {
    if (!stream?.url || seen.has(stream.url)) return false;
    seen.add(stream.url);
    return true;
  });
}
