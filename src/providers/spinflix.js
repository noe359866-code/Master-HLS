import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { getRequestContext } from '../utils/context.js';
import { buildApiHeaders, fetchJson } from '../utils/http.js';
import { upstreamRequestGate } from '../utils/rate-limit.js';
import { classifyMediaUrl } from '../utils/stream.js';
import { providerAllowUrl } from './media-candidate.js';

const DEFAULT_API_URL = 'https://lamoviebot.tvymas.workers.dev';

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(' ')
    .filter((w) => w.length >= 2);
}

function extractYear(item) {
  const raw = String(item?.year || item?.release_date || item?.first_air_date || '');
  const m = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

export function candidateKind(item) {
  const url = String(item?.url || '');
  if (/\/pelicula\//i.test(url) || item?.type === 'movies') return 'pelicula';
  if (/\/anime\//i.test(url) || item?.type === 'animes') return 'anime';
  if (/\/serie\//i.test(url) || item?.type === 'tvshows') return 'serie';
  return null;
}

export function slugOf(item) {
  if (item?.slug) return String(item.slug);
  const m = String(item?.url || '').match(/\/(?:pelicula|serie|anime)\/([^/?#]+)/i);
  return m ? m[1] : null;
}

export function normalizeSpinFlixLang(rawLanguage) {
  const norm = normalizeText(rawLanguage);
  if (!norm) return 'No identificado';
  const hasSub = /\b(?:subtitul\w*|subs?|subbed|vose)\b/.test(norm);
  const audioPart = norm
    .replace(/\b(?:con\s+)?(?:subtitul\w*|subs?|subbed|vose)(?:\s+(?:en\s+)?(?:espanol|latino|castellano|latam|es|lat))?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (/\b(?:latino|latam|lat)\b/.test(audioPart)) {
    return /\b(?:dual|ingles|english|eng)\b/.test(audioPart) ? 'Dual Latino' : 'Latino';
  }
  if (/castellano|espanol de espana/.test(audioPart)) {
    return 'Castellano';
  }
  if (hasSub) return 'Subtitulado';
  if (/\b(?:ingles|english|eng|en)\b/.test(audioPart)) return 'Inglés';
  if (/\bespanol\b|\bspanish\b/.test(audioPart)) return 'Latino';
  return String(rawLanguage || 'No identificado').trim();
}

function scoreTitleMatch(item, titles) {
  const candidates = [item?.title, item?.original_title, item?.tmdb_title]
    .filter(Boolean)
    .map(normalizeText);
  let best = 0;

  for (const t of titles) {
    const nt = normalizeText(t);
    if (!nt) continue;
    for (const c of candidates) {
      if (!c) continue;
      if (c === nt) best = Math.max(best, 100);
      else if (c.includes(nt) || nt.includes(c)) best = Math.max(best, 60);
      else {
        const tWords = new Set(tokenize(nt));
        const cWords = tokenize(c);
        if (tWords.size && cWords.length) {
          let overlap = 0;
          for (const w of cWords) if (tWords.has(w)) overlap++;
          const ratio = overlap / Math.max(tWords.size, cWords.length);
          if (ratio >= 0.5) best = Math.max(best, Math.round(ratio * 65));
        }
      }
    }
  }
  return best;
}

export function pickSpinFlixCandidates(items, media) {
  const wantKinds = media.type === 'movie' ? ['pelicula'] : ['serie', 'anime'];
  const titles = [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])].filter(Boolean);
  const seen = new Set();
  const scored = [];

  for (const item of Array.isArray(items) ? items : []) {
    const kind = candidateKind(item);
    if (!kind || !wantKinds.includes(kind)) continue;
    const slug = slugOf(item);
    if (!slug || !/^[a-z0-9_-]+$/i.test(slug)) continue;
    const key = `/${kind}/${slug}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const sameImdb = media.imdbId && item.imdb_id && String(item.imdb_id).toLowerCase() === String(media.imdbId).toLowerCase();
    const sameTmdb = media.tmdbId && item.tmdb_id && String(item.tmdb_id) === String(media.tmdbId);
    const titleScore = scoreTitleMatch(item, titles);
    if (!sameImdb && !sameTmdb && titleScore < 40) continue;

    let score = titleScore;
    if (sameImdb) score += 200;
    if (sameTmdb) score += 150;

    const itemYear = extractYear(item);
    if (media.year && itemYear) {
      const diff = Math.abs(Number(media.year) - itemYear);
      if (diff === 0) score += 30;
      else if (diff >= 3) score -= 35;
    }

    scored.push({ key, kind, slug, score });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, 3);
}

function detailMatchesMedia(detail, kind, media) {
  if (!detail || typeof detail !== 'object') return false;
  const seenKind = candidateKind(detail);
  if (seenKind && (kind === 'pelicula') !== (seenKind === 'pelicula')) return false;

  if (media.imdbId && detail.imdb_id) {
    return String(detail.imdb_id).toLowerCase() === String(media.imdbId).toLowerCase();
  }
  if (media.tmdbId && detail.tmdb_id) {
    return String(detail.tmdb_id) === String(media.tmdbId);
  }

  const titles = [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])].filter(Boolean);
  if (scoreTitleMatch(detail, titles) < 40) return false;

  const itemYear = extractYear(detail);
  if (media.year && itemYear && Math.abs(Number(media.year) - itemYear) >= 3) return false;
  return true;
}

function blockedStreamUrls(streamData) {
  return new Set(
    (Array.isArray(streamData?.videos?.hls_status) ? streamData.videos.hls_status : [])
      .filter((e) => /bloquead|forbidden|error|expir|\b[45]\d{2}\b/i.test(e?.status || ''))
      .map((e) => e.url),
  );
}

function selectHlsCandidates(streamData, fallbackStreamUrl, blocked) {
  const freshHls = (Array.isArray(streamData?.videos?.hls) ? streamData.videos.hls : [])
    .filter((u) => classifyMediaUrl(u) && !blocked.has(u));
  if (freshHls.length > 0) return [...new Set(freshHls)];

  const qualities = Array.isArray(streamData?.qualities) ? streamData.qualities.map((q) => q?.url) : [];
  const all = [fallbackStreamUrl, ...qualities].filter((u) => classifyMediaUrl(u) && !blocked.has(u));
  return [...new Set(all)];
}

export async function resolveSpinFlixStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (media.type === 'series' && (
    !Number.isSafeInteger(media.season) || media.season < 0 ||
    !Number.isSafeInteger(media.episode) || media.episode < 1
  )) return [];
  const apiUrl = String(config.spinflixApiUrl || DEFAULT_API_URL).replace(/\/+$/, '');
  const timeoutMs = config.providerTimeoutMs || 15_000;
  const headers = buildApiHeaders({ Referer: 'https://spinoff.link/' });
  const requestedInterval = Number(config.spinFlixMinIntervalMs ?? config.spinflixMinIntervalMs ?? 500);
  const intervalMs = Number.isFinite(requestedInterval) ? Math.max(0, Math.min(5000, requestedInterval)) : 500;
  const acceptUrl = providerAllowUrl(config, apiUrl, ['api'], 'spinflix');
  const getJson = async (url, options) => {
    await upstreamRequestGate(new URL(url).origin, intervalMs, { signal: getRequestContext()?.signal });
    return fetchJson(url, { ...options, acceptUrl });
  };

  const queries = [];
  for (const q of [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])]) {
    const clean = String(q || '').replace(/\s+\((?:19|20)\d{2}\)\s*$/, '').replace(/[:\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean && !queries.includes(clean)) queries.push(clean);
  }
  if (!queries.length) return [];

  let candidates = [];
  for (const q of queries.slice(0, 3)) {
    const searchUrl = `${apiUrl}/search?q=${encodeURIComponent(q)}&page=1`;
    const res = await getJson(searchUrl, {
      headers,
      timeoutMs: Math.min(timeoutMs, 7000),
      retries: 1,
    });
    const items = Array.isArray(res.data?.results) ? res.data.results : res.data?.items;
    candidates = res.ok && res.data ? pickSpinFlixCandidates(items, media) : [];
    observe?.({ stage: 'search', format: 'json', requestedUrl: searchUrl, response: res,
      matched: candidates.length > 0, entries: Array.isArray(items) ? items.length : null });
    if (candidates.length > 0) break;
  }

  if (!candidates.length) return [];

  let targetDetail = null;
  for (const cand of candidates) {
    const detailUrl = `${apiUrl}${cand.key}`;
    const detailRes = await getJson(detailUrl, {
      headers,
      timeoutMs: 7000,
      retries: 1,
    });
    const matches = detailRes.ok && detailMatchesMedia(detailRes.data, cand.kind, media);
    observe?.({ stage: 'detail', format: 'json', requestedUrl: detailUrl, response: detailRes, matched: matches });
    if (!matches) continue;

    if (cand.kind === 'pelicula') {
      targetDetail = detailRes.data;
      break;
    }

    if (media.season >= 1 && media.episode >= 1) {
      const episodeUrl = `${apiUrl}/${cand.kind}/${cand.slug}/${media.season}/${media.episode}`;
      const epRes = await getJson(episodeUrl, { headers, timeoutMs: 7000, retries: 1 });
      observe?.({ stage: 'episode', format: 'json', requestedUrl: episodeUrl, response: epRes,
        matched: Boolean(epRes.ok && epRes.data) });
      if (epRes.ok && epRes.data) {
        targetDetail = epRes.data;
        break;
      }
      if (
        Number(media.season) === 1 &&
        Number(media.episode) === 1 &&
        Array.isArray(detailRes.data?.embeds?.video) &&
        detailRes.data.embeds.video.length > 0
      ) {
        targetDetail = detailRes.data;
        break;
      }
    }
  }

  const embeds = Array.isArray(targetDetail?.embeds?.video) ? targetDetail.embeds.video : [];
  if (!embeds.length) return [];

  const groups = await mapLimit(embeds.slice(0, 4), 3, async (emb) => {
    const lang = normalizeSpinFlixLang(emb?.language);
    const quality = String(emb?.quality || '').trim();
    const link = typeof emb?.link === 'string' && /^https?:\/\//i.test(emb.link) ? emb.link.trim() : '';
    const streamUrl = typeof emb?.stream_url === 'string' && classifyMediaUrl(emb.stream_url) ? emb.stream_url.trim() : '';

    let resolvedHere = [];
    if (link) {
      const blocked = new Set();
      let hlsList = [];
      // LaMovieBot clients use `embed_url`; some older instances accept only `url`.
      // Try both, then the live player, before the possibly expired catalog URL.
      for (const param of ['embed_url', 'url']) {
        const playerUrl = `${apiUrl}/streamurl?${new URLSearchParams({ [param]: link })}`;
        const suRes = await getJson(playerUrl, {
          headers,
          timeoutMs: Math.min(timeoutMs, 6000),
          retries: 0,
        });
        const streamData = suRes.ok ? suRes.data : null;
        for (const url of blockedStreamUrls(streamData)) blocked.add(url);
        const candidates = selectHlsCandidates(streamData, '', blocked);
        observe?.({ stage: 'player', format: 'json', requestedUrl: playerUrl, response: suRes,
          entries: candidates.length, matched: candidates.length > 0 });
        if (candidates.length > 0) {
          hlsList = candidates;
          break;
        }
      }
      if (hlsList.length === 0) {
        const extracted = await extractStreamsFromEmbed(link, {
          referer: 'https://spinoff.link/',
          language: lang,
          timeoutMs: Math.min(timeoutMs, 7000),
        });
        resolvedHere = extracted.filter((s) => !blocked.has(s.url)).map((s) => ({
          ...s,
          provider: 'SpinFlix',
          language: s.language && s.language !== 'No identificado' ? s.language : lang,
          quality: s.quality || quality,
        }));
      }

      if (resolvedHere.length === 0) {
        // The catalog stream_url is last: it may be a signed, expired playlist.
        const candidates = hlsList.length ? hlsList : selectHlsCandidates(null, streamUrl, blocked);
        for (const u of candidates.slice(0, 2)) {
          const fmt = classifyMediaUrl(u);
          if (fmt) {
            resolvedHere.push({
              url: u,
              format: fmt,
              provider: 'SpinFlix',
              host: 'Vimeos',
              language: lang,
              quality,
              headers: { Referer: 'https://vimeos.net/', Origin: 'https://vimeos.net' },
            });
          }
        }
      }
    } else if (streamUrl) {
      const fmt = classifyMediaUrl(streamUrl);
      if (fmt) {
        resolvedHere.push({
          url: streamUrl,
          format: fmt,
          provider: 'SpinFlix',
          host: 'Vimeos',
          language: lang,
          quality,
          headers: { Referer: 'https://vimeos.net/', Origin: 'https://vimeos.net' },
        });
      }
    }

    return resolvedHere;
  });

  return fulfilledValues(groups);
}
