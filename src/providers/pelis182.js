import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { getRequestContext } from '../utils/context.js';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';
import { providerAllowUrl } from './media-candidate.js';

const BAD_EMBED_RE = /(?:saved_resource\.html|^about:|untimely-hello\.com|srv224\.com)/i;

export function normalizeAscii(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function stripSeasonSuffix(title) {
  return String(title || '')
    .trim()
    .replace(/\s*\(\s*(?:19|20)\d{2}\s*\)\s*$/, '')
    .replace(
      /\s*[–—\-:|]+\s*(?:temporadas?\s+\d+.*|todas\s+las\s+temporadas.*|temporadas?\s+completas?.*|serie\s+completa.*|season\s+\d+.*)$/i,
      '',
    )
    .replace(/\s+\b(?:todas\s+las\s+temporadas|temporadas?\s+completas?|serie\s+completa)\s*$/i, '')
    .trim();
}

export function extractSeasonNumber(text, url = '') {
  const m1 = String(text || '').match(/\btemporada\s+(\d+)\b/i);
  if (m1) return Number.parseInt(m1[1], 10);
  const m2 = String(url || '').replace(/\/+$/, '').match(/-temporada-(\d+)$/i);
  if (m2) return Number.parseInt(m2[1], 10);
  return null;
}

export function parseCatalogCards(html, baseUrl = 'https://pelis182.net') {
  const $ = cheerio.load(html);
  const cards = [];
  const seen = new Set();

  const containerCards = $('section.catalog-shell article.p182-card, .card-grid article.p182-card');
  const targets =
    containerCards.length > 0
      ? containerCards
      : $('article.p182-card').filter((_, el) => $(el).closest('section.related').length === 0);

  targets.each((_, el) => {
    const card = $(el);
    const anchor = card.find('a[href]').first();
    const url = resolveUrl(baseUrl, anchor.attr('href'));
    if (!url) return;
    const key = url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const title = (card.find('h3').first().text() || anchor.attr('aria-label') || '').trim();
    if (!title) return;

    const badgeText = card.find('.p182-card__badge').text().trim();
    const seasonNum = extractSeasonNumber(title, url);
    const isCompleteSeries = /todas[- ]las[- ]temporadas|temporadas[- ]completas|serie[- ]completa/i.test(
      `${title} ${url}`,
    );
    const isSeries = /serie/i.test(badgeText) || seasonNum !== null || isCompleteSeries;

    let year = null;
    card.find('.p182-card__meta span').each((__, span) => {
      const txt = $(span).text().trim();
      if (/^(?:19|20)\d{2}$/.test(txt) && year === null) {
        year = Number.parseInt(txt, 10);
      }
    });

    cards.push({ title, url, isSeries, seasonNum, year });
  });

  return cards;
}

function parseIframeFromAttr(rawAttr, baseUrl) {
  const raw = String(rawAttr || '').trim();
  if (!raw) return null;
  if (/^(?:https?:)?\/\//i.test(raw)) {
    const u = resolveUrl(baseUrl, raw);
    return u && !BAD_EMBED_RE.test(u) ? u : null;
  }
  const $ = cheerio.load(raw);
  const iframe = $('iframe').first();
  if (!iframe.length) return null;
  const src = iframe.attr('data-uvpi-src') || iframe.attr('src') || '';
  const u = resolveUrl(baseUrl, src);
  return u && !BAD_EMBED_RE.test(u) ? u : null;
}

function parseEpisodeNumbers(label, defaultSeason, fallbackEpisode) {
  const tx = String(label || '').match(/\b[TS]?(\d+)\s*[xXeE]\s*(\d+)\b/i);
  if (tx) {
    return {
      season: Number.parseInt(tx[1], 10),
      episode: Number.parseInt(tx[2], 10),
    };
  }
  const single = String(label || '').match(/(?:episodio|cap(?:itulo|ítulo)?|ep|e)\s*#?\s*(\d+)/i);
  if (single) {
    return { season: defaultSeason, episode: Number.parseInt(single[1], 10) };
  }
  const numOnly = String(label || '').trim().match(/^(\d+)$/);
  if (numOnly) {
    return { season: defaultSeason, episode: Number.parseInt(numOnly[1], 10) };
  }
  return { season: defaultSeason, episode: fallbackEpisode };
}

export function parseDetailPage(html, pageUrl, baseUrl = 'https://pelis182.net') {
  const $ = cheerio.load(html);
  const article = $('article.watch-page').first();
  const root = article.length ? article : $('main#main-content').first();
  if (!root.length) return null;

  const kicker = root.find('.watch-kicker').text().trim();
  const seasonText = root.find('.watch-season').text().trim();
  const h1Text = root.find('h1.watch-title').text().trim() || root.find('h1').first().text().trim();
  const cleanTitle = stripSeasonSuffix(h1Text);
  const seasonNumber = extractSeasonNumber(seasonText, pageUrl) || extractSeasonNumber(h1Text, pageUrl);

  const episodeButtons = root.find(
    '.server-row.episode-row button.server-button[data-iframe], button[data-episode-label][data-iframe]',
  );
  const isSeries =
    /serie/i.test(kicker) ||
    seasonNumber !== null ||
    episodeButtons.length > 0 ||
    root.find('.breadcrumbs a[href*="/category/series/"]').length > 0;

  let theaterIframe = null;
  root.find('#p182-theater iframe').each((_, el) => {
    if (theaterIframe) return;
    const raw = $(el).attr('data-uvpi-src') || $(el).attr('src') || '';
    const u = resolveUrl(baseUrl, raw);
    if (u && !BAD_EMBED_RE.test(u)) theaterIframe = u;
  });

  const movieEmbeds = [];
  const episodes = [];

  if (isSeries) {
    const effSeason = seasonNumber || 1;
    const seenPairs = new Set();
    if (episodeButtons.length > 0) {
      episodeButtons.each((idx, btn) => {
        if ($(btn).attr('data-pending')?.toLowerCase() === 'true') return;
        // Mirror button text can be "Opción 1"; the episode ID lives in the attribute.
        const label = $(btn).attr('data-episode-label')?.trim() || $(btn).text().trim();
        const iframeUrl = parseIframeFromAttr($(btn).attr('data-iframe'), baseUrl);
        if (!iframeUrl) return;
        let { season, episode } = parseEpisodeNumbers(label, effSeason, idx + 1);
        const key = `${season}:${episode}:${iframeUrl}`;
        if (!seenPairs.has(key)) {
          seenPairs.add(key);
          episodes.push({ season, episode, label, url: iframeUrl });
        }
      });
    } else if (theaterIframe) {
      episodes.push({ season: effSeason, episode: 1, label: 'Episodio 1', url: theaterIframe });
    }
  } else {
    const seenUrls = new Set();
    root.find('#p182-theater .server-row:not(.episode-row) button.server-button[data-iframe]').each((_, btn) => {
      const iframeUrl = parseIframeFromAttr($(btn).attr('data-iframe'), baseUrl);
      if (!iframeUrl || seenUrls.has(iframeUrl)) return;
      seenUrls.add(iframeUrl);
      movieEmbeds.push({
        label: $(btn).text().trim() || 'Pelis182',
        url: iframeUrl,
      });
    });
    if (theaterIframe && !seenUrls.has(theaterIframe)) {
      movieEmbeds.push({ label: 'Pelis182', url: theaterIframe });
    }
  }

  const relatedSeasonCards = [];
  root.find('.related article.p182-card').each((_, el) => {
    const card = $(el);
    const a = card.find('a[href]').first();
    const u = resolveUrl(baseUrl, a.attr('href'));
    const t = (card.find('h3').first().text() || a.attr('aria-label') || '').trim();
    if (!u || !t) return;
    const s = extractSeasonNumber(t, u);
    if (s !== null) {
      relatedSeasonCards.push({ title: t, url: u, seasonNum: s });
    }
  });

  return {
    title: cleanTitle,
    isSeries,
    seasonNumber,
    movieEmbeds,
    episodes,
    relatedSeasonCards,
  };
}

function scoreCardMatch(card, meta) {
  const normCard = normalizeAscii(stripSeasonSuffix(card.title));
  if (!normCard) return 0;

  let bestTitleScore = 0;
  for (const t of meta.titles || []) {
    const normTarget = normalizeAscii(stripSeasonSuffix(t));
    if (!normTarget) continue;
    if (normCard === normTarget) {
      bestTitleScore = Math.max(bestTitleScore, 100);
    } else if (
      normCard.length >= 4 &&
      normTarget.length >= 4 &&
      (normCard.includes(normTarget) || normTarget.includes(normCard))
    ) {
      const lenRatio = Math.min(normCard.length, normTarget.length) / Math.max(normCard.length, normTarget.length);
      bestTitleScore = Math.max(bestTitleScore, Math.round(70 * lenRatio));
    }
  }

  if (bestTitleScore < 45) return 0;

  let score = bestTitleScore;
  const wantSeries = meta.type === 'series';
  if (card.isSeries === wantSeries) {
    score += 25;
  } else {
    score -= 40;
  }

  if (!wantSeries && meta.year && card.year) {
    const diff = Math.abs(card.year - meta.year);
    if (diff === 0) score += 25;
    else if (diff === 1) score += 10;
    else if (diff > 2) score -= 25;
  }

  if (wantSeries && Number.isInteger(meta.season) && card.seasonNum !== null) {
    if (card.seasonNum === meta.season) score += 45;
    else score -= 5; // Still allow landing on another season to follow related season links
  }

  return score;
}

export async function resolvePelis182Streams(meta, config = {}) {
  if (!meta || !['movie', 'series'].includes(meta.type)) return [];
  if (meta.type === 'series' && (
    !Number.isSafeInteger(meta.season) || meta.season < 0 ||
    !Number.isSafeInteger(meta.episode) || meta.episode < 1
  )) return [];
  const baseUrl = config.pelis182BaseUrl || 'https://pelis182.net';
  const titles = Array.isArray(meta?.titles) ? meta.titles : [];
  if (titles.length === 0) return [];

  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  const requestedInterval = Number(config.pelis182MinIntervalMs ?? 1000);
  const intervalMs = Number.isFinite(requestedInterval) ? Math.max(0, Math.min(5000, requestedInterval)) : 1000;
  const acceptUrl = providerAllowUrl(config, baseUrl, ['catalog', 'player', 'api'], 'pelis182');
  const fetchSameOrigin = async (url, maxMs) => {
    await upstreamRequestGate(new URL(url).origin, intervalMs, { signal: getRequestContext()?.signal });
    return fetchText(url, { headers, timeoutMs: Math.min(timeoutMs, maxMs), retries: 0, acceptUrl });
  };

  // Build up to 2 search queries (plus season-specific query for series season > 1)
  const searchQueries = [];
  if (meta.type === 'series' && Number.isInteger(meta.season) && meta.season > 1) {
    searchQueries.push(`${titles[0]} temporada ${meta.season}`);
  }
  for (const t of titles) {
    if (!searchQueries.some((q) => normalizeAscii(q) === normalizeAscii(t))) {
      searchQueries.push(t);
    }
    if (searchQueries.length >= 2) break;
  }

  let bestCard = null;
  let bestScore = 0;

  for (const query of searchQueries) {
    const searchUrl = `${baseUrl}/?s=${encodeURIComponent(query)}`;
    const res = await fetchSameOrigin(searchUrl, 7500);
    if (!res.ok || !res.text) continue;

    const cards = parseCatalogCards(res.text, baseUrl);
    for (const card of cards) {
      const score = scoreCardMatch(card, meta);
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }
    if (bestScore >= 140) break;
  }

  if (!bestCard || bestScore < 70) return [];

  let detailUrl = bestCard.url;
  let detailRes = await fetchSameOrigin(detailUrl, 8000);
  if (!detailRes.ok || !detailRes.text) return [];

  let detail = parseDetailPage(detailRes.text, detailUrl, baseUrl);
  if (!detail) return [];

  // For multi-season series, jump to the matching sibling season post if needed
  if (meta.type === 'series' && Number.isInteger(meta.season)) {
    const hasRequestedEpisode = detail.episodes.some(
      (ep) => ep.season === meta.season && ep.episode === meta.episode,
    );
    if (!hasRequestedEpisode) {
      const normTitle = normalizeAscii(detail.title);
      const sibling = detail.relatedSeasonCards.find(
        (c) =>
          c.seasonNum === meta.season &&
          normalizeAscii(stripSeasonSuffix(c.title)) === normTitle,
      );
      if (sibling) {
        detailUrl = sibling.url;
        detailRes = await fetchSameOrigin(detailUrl, 8000);
        if (detailRes.ok && detailRes.text) {
          detail = parseDetailPage(detailRes.text, detailUrl, baseUrl) || detail;
        }
      }
    }
  }

  let embeds = [];
  if (meta.type === 'series') {
    embeds = detail.episodes
      .filter((item) => item.season === meta.season && item.episode === meta.episode)
      .map((ep) => ({ label: ep.label || 'Pelis182', url: ep.url }));
  } else {
    embeds = detail.movieEmbeds;
  }

  if (embeds.length === 0) return [];

  const extracted = await Promise.allSettled(
    embeds.slice(0, 6).map((embed) => {
      const hint = `${embed.label || ''} ${detail.title || ''}`;
      let embedLang = 'No identificado';
      if (/\b(?:dual|multi)\b/i.test(hint)) embedLang = 'DUAL';
      else if (/\b(?:castellano|español\s*españa|esp)\b/i.test(hint)) embedLang = 'CAST';
      else if (/\b(?:subtitulad[oa]?|sub|vose)\b/i.test(hint)) embedLang = 'SUB';
      else if (/\b(?:ingl[eé]s|english|eng)\b/i.test(hint)) embedLang = 'ENG';
      else if (/\b(?:latino|latam|lat)\b/i.test(hint)) embedLang = 'LAT';
      return extractStreamsFromEmbed(embed.url, {
        host: /paulinito/i.test(embed.url) ? 'Paulinito' : embed.label,
        language: embedLang,
        referer: detailUrl,
        timeoutMs: 8000,
      });
    }),
  );

  const out = [];
  const seen = new Set();
  for (const res of extracted) {
    if (res.status !== 'fulfilled') continue;
    for (const s of res.value) {
      if (!s?.url || seen.has(s.url)) continue;
      seen.add(s.url);
      out.push({
        ...s,
        provider: 'Pelis182',
      });
    }
  }

  return out;
}
