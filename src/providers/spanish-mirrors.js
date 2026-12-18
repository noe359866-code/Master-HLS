import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { normalizeTitle, scoreTitle } from '../utils/embeds.js';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';
import { isBlacklistedUrl } from '../utils/stream.js';
import { UNKNOWN_LANGUAGE, dedupeMediaCandidates, providerAllowUrl } from './media-candidate.js';

const CINEHDPLUS_BASE = 'https://cinehdplus.gratis';
const VERHDLINK_BASE = 'https://verhdlink.cam';

function baseOrigin(value) {
  try { return new URL(value).origin; } catch { return ''; }
}

function externalHttpUrl(raw, pageUrl) {
  const url = resolveUrl(pageUrl, String(raw || '').replace(/&amp;/gi, '&').trim());
  if (!url || isBlacklistedUrl(url) || baseOrigin(url) === baseOrigin(pageUrl)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
  } catch {
    return null;
  }
  return url;
}

export function parseCineHDPlusCards(html, baseUrl = CINEHDPLUS_BASE) {
  const $ = cheerio.load(String(html || ''));
  const origin = baseOrigin(baseUrl);
  const cards = [];
  const seen = new Set();
  $('.card__title a[href]').each((_, element) => {
    const anchor = $(element);
    const url = resolveUrl(baseUrl, anchor.attr('href'));
    if (!url || baseOrigin(url) !== origin || seen.has(url)) return;
    const containerText = `${anchor.text()} ${anchor.closest('.card, article, .item').text()}`;
    const title = anchor.text().replace(/\s+/g, ' ').trim() || anchor.attr('title') || '';
    if (!title) return;
    const year = `${containerText} ${url}`.match(/\b(19\d{2}|20\d{2})\b/)?.[1];
    seen.add(url);
    cards.push({ url, title, year: year ? Number(year) : null });
  });
  return cards;
}

export function pickCineHDPlusCard(cards, media) {
  let best = null;
  for (const card of Array.isArray(cards) ? cards : []) {
    if (media?.type !== 'series') continue;
    if (media.year && card.year && Math.abs(Number(media.year) - Number(card.year)) >= 2) continue;
    const score = scoreTitle(card.title, media);
    if (score >= 60 && (!best || score > best.score)) best = { card, score };
  }
  return best?.card || null;
}

function cineHdPlusLanguage(html) {
  const text = String(html || '').toLowerCase();
  const latino = /latino|lat\.svg/.test(text);
  const castellano = /castellano|cast\.svg|cas\.svg/.test(text);
  if (latino && !castellano) return 'Latino';
  if (castellano && !latino) return 'Castellano';
  return UNKNOWN_LANGUAGE;
}

export function parseCineHDPlusDetail(html, media, baseUrl = CINEHDPLUS_BASE) {
  const source = String(html || '');
  const $ = cheerio.load(source);
  const title = String($('meta[property="og:title"]').attr('content') || '').trim();
  const wantedSeason = Number(media?.season);
  const wantedEpisode = Number(media?.episode);
  const embeds = [];
  const seen = new Set();

  $('[data-num]').each((_, element) => {
    const match = String($(element).attr('data-num') || '').match(/^(\d+)x(\d+)$/i);
    if (!match || Number(match[1]) !== wantedSeason || Number(match[2]) !== wantedEpisode) return;
    const links = $(element).add($(element).next('.mirrors').children('[data-link]'));
    links.each((__, link) => {
      const url = externalHttpUrl($(link).attr('data-link'), baseUrl);
      if (!url || seen.has(url)) return;
      seen.add(url);
      embeds.push({ url, language: cineHdPlusLanguage($('.details__langs').html() || source) });
    });
  });

  return {
    title,
    titleMatches: Boolean(title && normalizeTitle(title) && scoreTitle(title, media) >= 60),
    language: cineHdPlusLanguage($('.details__langs').html() || source),
    embeds,
  };
}

export function parseVerHdLinkMirrors(html, baseUrl = VERHDLINK_BASE) {
  const $ = cheerio.load(String(html || ''));
  const embeds = [];
  const seen = new Set();
  $('._player-mirrors').each((_, element) => {
    const mirror = $(element);
    const classes = String(mirror.attr('class') || '').toLowerCase();
    const language = /\blatino\b/.test(classes)
      ? 'Latino'
      : (/\bcastellano\b/.test(classes)
        ? 'Castellano'
        : (/\bsubtitulado\b/.test(classes) ? 'Subtitulado' : ''));
    if (!language) return;
    mirror.find('[data-link]').each((__, link) => {
      const url = externalHttpUrl($(link).attr('data-link'), baseUrl);
      const key = `${language}\n${url || ''}`;
      if (!url || seen.has(key)) return;
      seen.add(key);
      embeds.push({ url, language });
    });
  });
  return embeds;
}

async function resolveMirrors(embeds, provider, referer, config, observe) {
  const embedAllow = providerAllowUrl(config, referer, ['player', 'video'], provider);
  const mediaAllow = providerAllowUrl(config, referer, ['video'], provider);
  const subtitleAllow = providerAllowUrl(config, referer, ['player', 'video', 'subtitle'], provider);
  const allowed = embeds.filter((embed) => embedAllow(embed.url)).slice(0, 6);
  const timeoutMs = Math.min(config.providerTimeoutMs || 12_000, 5000);
  const settled = await mapLimit(allowed, 3, async (embed) => {
    const streams = await extractStreamsFromEmbed(embed.url, {
      host: provider,
      referer,
      language: embed.language,
      timeoutMs,
      allowUrl: embedAllow,
      allowSubtitleUrl: subtitleAllow,
    });
    return streams.filter((stream) => mediaAllow(stream.finalUrl || stream.url)).map((stream) => ({
      ...stream,
      provider,
      language: stream.language && stream.language !== UNKNOWN_LANGUAGE ? stream.language : embed.language,
      unsignedCacheTtlMs: stream.unsignedCacheTtlMs || 5 * 60 * 1000,
    }));
  });
  const streams = dedupeMediaCandidates(fulfilledValues(settled));
  observe?.({ stage: 'player', matched: streams.length > 0, entries: allowed.length });
  return streams;
}

function catalogAllowed(baseUrl, config) {
  return providerAllowUrl(config, baseUrl, ['catalog'], 'spanish-catalog')(baseUrl);
}

export async function resolveCineHDPlusStreams(media, config = {}, { observe } = {}) {
  if (media?.type !== 'series' || !/^[1-9]\d{0,11}$/.test(String(media?.tmdbId || '')) ||
    !Number.isSafeInteger(media.season) || media.season < 0 ||
    !Number.isSafeInteger(media.episode) || media.episode < 1) return [];
  const baseUrl = String(config.cinehdplusBaseUrl || CINEHDPLUS_BASE).replace(/\/+$/, '');
  if (!catalogAllowed(baseUrl, config)) return [];
  const fetchAllow = providerAllowUrl(config, baseUrl, ['catalog'], 'cinehdplus');
  const timeoutMs = Math.min(config.providerTimeoutMs || 12_000, 7000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
  const searchUrl = new URL(`${baseUrl}/series/`);
  searchUrl.searchParams.set('story', String(media.tmdbId));
  searchUrl.searchParams.set('do', 'search');
  searchUrl.searchParams.set('subaction', 'search');
  const search = await fetchText(searchUrl.href, { headers, timeoutMs, retries: 0, acceptUrl: fetchAllow });
  const card = search.ok ? pickCineHDPlusCard(parseCineHDPlusCards(search.text, search.url || searchUrl.href), media) : null;
  observe?.({ stage: 'search', matched: Boolean(card) });
  if (!card) return [];

  if (!fetchAllow(card.url)) return [];
  const detail = await fetchText(card.url, { headers, timeoutMs, retries: 0, acceptUrl: fetchAllow });
  if (!detail.ok || !detail.text) return [];
  const pageUrl = detail.url || card.url;
  const parsed = parseCineHDPlusDetail(detail.text, media, pageUrl);
  if (!parsed.titleMatches) {
    observe?.({ stage: 'title-mismatch', matched: false });
    return [];
  }
  if (!parsed.embeds.length) {
    observe?.({ stage: 'episode-missing', matched: false });
    return [];
  }
  return resolveMirrors(parsed.embeds.slice(0, 4), 'CineHDPlus', pageUrl, config, observe);
}

export async function resolveVerHdLinkStreams(media, config = {}, { observe } = {}) {
  if (media?.type !== 'movie' || !/^tt\d{5,12}$/i.test(String(media?.imdbId || ''))) return [];
  const baseUrl = String(config.verhdlinkBaseUrl || VERHDLINK_BASE).replace(/\/+$/, '');
  if (!catalogAllowed(baseUrl, config)) return [];
  const fetchAllow = providerAllowUrl(config, baseUrl, ['catalog'], 'verhdlink');
  const pageUrl = `${baseUrl}/movie/${String(media.imdbId).toLowerCase()}`;
  const page = await fetchText(pageUrl, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs: Math.min(config.providerTimeoutMs || 12_000, 7000),
    retries: 0,
    acceptUrl: fetchAllow,
  });
  if (!page.ok || !page.text) return [];
  const embeds = parseVerHdLinkMirrors(page.text, page.url || pageUrl);
  const perLanguage = new Map();
  const balanced = embeds.filter((embed) => {
    const count = perLanguage.get(embed.language) || 0;
    if (count >= 2) return false;
    perLanguage.set(embed.language, count + 1);
    return true;
  });
  observe?.({ stage: 'detail', matched: balanced.length > 0, entries: balanced.length });
  if (!balanced.length) return [];
  return resolveMirrors(balanced, 'VerHdLink', page.url || pageUrl, config, observe);
}
