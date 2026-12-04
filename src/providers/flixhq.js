import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { buildTitleQueries, resolvePageStreams, scoreTitle } from '../utils/embeds.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, resolveUrl } from '../utils/http.js';
import { classifyMediaUrl } from '../utils/stream.js';

/**
 * FlixHQ (flixhqz.com) — movie/TV catalog with pluggable third-party servers.
 *
 * Flow (the classic FlixHQ CMS shape, still used by the current mirror):
 *   1. `?s=<query>` → detail cards `/movie/<slug>-<id>/` and `/tv/<slug>-<id>/`.
 *   2. Movie: `/ajax/movie/episodes/<id>` lists the available servers
 *      (`<a data-id="…">Server</a>`); TV: `/ajax/v2/tv/seasons/<id>` →
 *      `/ajax/v2/season/episodes/<season-id>` → `/ajax/v2/episode/servers/<episode-id>`.
 *   3. `/ajax/get_link/<server-id>` (or the newer `/ajax/episode/sources/<id>`)
 *      answers `{ link }` with the third-party embed.
 *   4. The embed is resolved by the shared host extractors (VidCloud, UpCloud,
 *      MegaCloud, MixDrop, StreamTape, …).
 *
 * The mirror occasionally reshuffles the `/ajax/*` paths, so the detail page is
 * also scanned for direct embeds as a fallback. Because that fallback is
 * heuristic, the provider ships disabled by default (`ENABLE_FLIXHQ=1`).
 */

const PROVIDER = 'FlixHQ';
const DEFAULT_BASE = 'https://flixhqz.com';
const LANGUAGE = 'LAT';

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
  let score = scoreTitle(media.type === 'movie' ? card.title : card.title.replace(/\s*-\s*Season\s*\d+$/i, ''), {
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
export function parseFlixHQServers(html, baseUrl = DEFAULT_BASE) {
  const source = String(html || '');
  const origin = baseUrl.replace(/\/+$/, '');
  const servers = [];
  const seen = new Set();
  const anchorRe = /<a\b[^>]*\bdata-id="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;

  let match;
  while ((match = anchorRe.exec(source)) !== null) {
    const [, id, inner] = match;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    servers.push({
      id,
      name: inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
    });
  }

  // Season dropdowns (`/ajax/v2/tv/seasons/<id>`) use the same `data-id` shape
  // but on `<a>` elements inside `.dropdown-menu`; the raw-id fallback below
  // keeps the parser useful on fragments with plain `<li data-id>` markup.
  if (servers.length === 0) {
    for (const m of source.matchAll(/data-id="([^"]+)"/gi)) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      servers.push({ id: m[1], name: '' });
    }
  }

  return servers.filter((server) => /^\d+$/.test(server.id) || /^[a-z0-9]+$/i.test(server.id));
}

/** Pick the ajax link endpoint that answers with the embed URL. */
async function fetchServerLink(baseUrl, serverId, { timeoutMs }) {
  const origin = baseUrl.replace(/\/+$/, '');
  for (const path of [`/ajax/get_link/${serverId}`, `/ajax/episode/sources/${serverId}`]) {
    const response = await fetchJson(`${origin}${path}`, {
      headers: buildApiHeaders({ Referer: `${origin}/` }),
      timeoutMs,
      retries: 0,
    });
    const link = response.ok && response.data ? response.data.link || response.data.url : '';
    if (typeof link === 'string' && /^https?:\/\//i.test(link)) return link;
  }
  return '';
}

async function resolveEpisodeId(baseUrl, card, media, { timeoutMs }) {
  const origin = baseUrl.replace(/\/+$/, '');
  if (media.type === 'movie') return card.id;

  const seasons = await fetchText(`${origin}/ajax/v2/tv/seasons/${card.id}`, {
    headers: buildApiHeaders({ Referer: card.url }),
    timeoutMs,
    retries: 0,
  });
  if (!seasons.ok || !seasons.text) return '';

  // Season anchors are ordered; the target season is the (season)th one.
  const seasonIds = [...seasons.text.matchAll(/data-id="(\d+)"/g)].map((m) => m[1]);
  const seasonId = seasonIds[Math.max(0, Number(media.season) - 1)];
  if (!seasonId) return '';

  const episodes = await fetchText(`${origin}/ajax/v2/season/episodes/${seasonId}`, {
    headers: buildApiHeaders({ Referer: card.url }),
    timeoutMs,
    retries: 0,
  });
  if (!episodes.ok || !episodes.text) return '';

  const episodeIds = [...episodes.text.matchAll(/data-id="(\d+)"/g)].map((m) => m[1]);
  const candidate = episodeIds[Math.max(0, Number(media.episode) - 1)];
  if (candidate) return candidate;

  // The listing order can drift; fall back to any `data-number` hint.
  const numbered = episodes.text.match(
    new RegExp(`data-id="(\\d+)"[^>]*data-number="${Number(media.episode)}"`, 'i'),
  );
  return numbered ? numbered[1] : '';
}

export async function resolveFlixHQStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (media.type === 'series' && (!Number.isInteger(media.season) || !Number.isInteger(media.episode))) return [];

  const baseUrl = String(config.flixhqBaseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 10_000);
  const queries = buildTitleQueries(media, 2);
  if (!queries.length) return [];

  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  let best = null;
  let bestScore = 0;

  for (const query of queries) {
    const search = await fetchText(`${baseUrl}/?s=${encodeURIComponent(query)}`, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7000),
      retries: 0,
    });
    observe?.({ stage: 'search', requestedUrl: search.url, response: search });
    if (!search.ok || !search.text) continue;
    for (const card of parseFlixHQCards(search.text, baseUrl)) {
      const score = scoreCard(card, media);
      if (score > bestScore) {
        bestScore = score;
        best = card;
      }
    }
    if (bestScore >= 120) break;
  }

  if (!best || bestScore < 60) return [];

  const episodeId = await resolveEpisodeId(baseUrl, best, media, { timeoutMs });
  const origin = baseUrl;
  const streams = [];

  if (episodeId) {
    const serversPath = media.type === 'movie'
      ? `${origin}/ajax/movie/episodes/${episodeId}`
      : `${origin}/ajax/v2/episode/servers/${episodeId}`;
    const servers = await fetchText(serversPath, {
      headers: buildApiHeaders({ Referer: best.url }),
      timeoutMs,
      retries: 0,
    });
    observe?.({ stage: 'servers', requestedUrl: serversPath, response: servers });

    if (servers.ok && servers.text) {
      for (const server of parseFlixHQServers(servers.text, origin)) {
        const link = await fetchServerLink(origin, server.id, { timeoutMs });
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
            language: stream.language || LANGUAGE,
          });
        }
      }
    }
  }

  // Fallback: the detail/episode page may already inline an embed or a direct
  // playlist (newer mirrors ship a player shell without the ajax hop).
  if (streams.length === 0) {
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
