import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, readBodyCapped, resolveUrl, withHttpResponse } from '../utils/http.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl } from '../utils/stream.js';

const DEFAULT_BASE_URL = 'https://cuevanas3.pro';

export function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&#(\d{1,5});/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&(?:amp|#0*38);/gi, '&')
    .replace(/&quot;|&#0*34;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ');
}

function normalizeText(value) {
  return decodeHtmlEntities(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(' ')
    .filter((w) => w.length >= 2);
}

function extractYear(post) {
  const raw = `${post?.release_date || ''} ${post?.year || ''} ${post?.title || ''}`;
  const m = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

export function normalizeCuevanaLanguage(embed) {
  const text = String(embed?.languageLabel || embed?.language || embed?.lang || '').trim();
  const plain = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (/castellano|\bespana\b|\besp\b/.test(plain)) return 'Castellano';
  if (/latino|latam/.test(plain)) return 'Latino';
  if (/subtitulad|\bsub\b/.test(plain) && !/audio|dual|doblado/.test(plain)) return 'Subtitulado';
  return text || 'Latino';
}

export function pickCuevanaPost(posts, media) {
  if (!Array.isArray(posts)) return null;
  const allowedTypes = media.type === 'movie' ? ['movies'] : ['tvshows', 'animes', 'novelas'];
  const wantedTitles = [
    media.title,
    media.originalTitle,
    ...(Array.isArray(media.titles) ? media.titles : []),
  ]
    .filter(Boolean)
    .map(normalizeText)
    .filter(Boolean);

  let best = null;
  for (const post of posts) {
    if (!post || !post._id || !allowedTypes.includes(post.type)) continue;
    const candTitles = [post.title, post.original_title, post.name]
      .filter(Boolean)
      .map(normalizeText)
      .filter(Boolean);
    if (!candTitles.length) continue;

    let titleScore = 0;
    for (const wt of wantedTitles) {
      for (const ct of candTitles) {
        if (ct === wt) titleScore = Math.max(titleScore, 100);
        else if (ct.includes(wt) || wt.includes(ct)) titleScore = Math.max(titleScore, 60);
        else {
          const wSet = new Set(tokenize(wt));
          const cWords = tokenize(ct);
          if (wSet.size && cWords.length) {
            let overlap = 0;
            for (const w of cWords) if (wSet.has(w)) overlap++;
            const ratio = overlap / Math.max(wSet.size, cWords.length);
            if (ratio >= 0.55) titleScore = Math.max(titleScore, Math.round(ratio * 65));
          }
        }
      }
    }
    if (titleScore === 0) continue;

    const postYear = extractYear(post);
    if (media.year && postYear && Math.abs(Number(media.year) - postYear) >= 2) continue;

    const rank =
      titleScore * 10 +
      (media.year && postYear === Number(media.year) ? 25 : 0) +
      (post.type === allowedTypes[0] ? 5 : 0);

    if (!best || rank > best.rank) {
      best = { post, rank };
    }
  }

  return best?.post || null;
}

export function pickCuevanaEpisode(posts, season, episode) {
  if (!Array.isArray(posts)) return null;
  for (const post of posts) {
    if (!post || !post._id) continue;
    if (Number(post.season_number) !== Number(season)) continue;
    if (Number(post.episode_number) !== Number(episode)) continue;
    return post;
  }
  return null;
}

export function extractFrameUrlsFromHtml(html, pageUrl) {
  const out = [];
  const push = (raw) => {
    if (!raw) return;
    const resolved = resolveUrl(pageUrl, String(raw).replace(/&amp;/g, '&').trim());
    if (!resolved || !/^https?:\/\//i.test(resolved) || isBlacklistedUrl(resolved)) return;
    if (!out.includes(resolved)) out.push(resolved);
  };

  for (const m of String(html || '').matchAll(/<iframe[^<>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    push(m[1]);
  }
  if (!out.length) {
    for (const m of String(html || '').matchAll(/["'](https?:\\?\/\\?\/[^"'\\]+)["']/gi)) {
      const raw = m[1].replace(/\\\//g, '/');
      if (/\/e(mbed)?[-/]|player\.php|\/v\/|\.html$|\.m3u8(?:\?|$)|\.mp4(?:\?|$)/i.test(raw)) {
        push(raw);
      }
    }
  }
  return out;
}

function isKnownDirectOrExtractorHost(url) {
  if (classifyMediaUrl(url)) return true;
  return /vimeos\.(?:net|com|zip|xyz|site|org)|lamovie\.link|videoapp\.(?:mov|zip|lat|org|site)|videoapi\.la|voe\.(?:sx|to|la|cx)|vidhide|morencius|mivalyo|dinisglows|streamwish|embedwish|hglink|streamhg|filemoon|byse|mixdrop|mp4upload|dood|streamtape|uqload|luluvdo|lulustream|lulu\.st|vidmoly|vidguard|listeamed|bembed|yourupload|ok\.ru|paulinito/i.test(
    url,
  );
}

async function resolveJumpFrames(embedUrl, { referer = `${DEFAULT_BASE_URL}/`, timeoutMs = 7000 } = {}) {
  if (isKnownDirectOrExtractorHost(embedUrl)) return [embedUrl];

  let current = embedUrl;
  for (let hop = 0; hop < 3; hop++) {
    let res;
    try {
      res = await withHttpResponse(current, {
        headers: buildBrowserHeaders({ Referer: referer }),
        redirect: 'manual',
        timeoutMs,
        retries: 0,
      }, async (response) => ({
        ok: response.ok,
        location: response.status >= 300 && response.status < 400 ? response.headers.get('location') : null,
        text: response.ok ? await readBodyCapped(response, 2_500_000) : '',
      }));
    } catch {
      return [];
    }

    if (res.location) {
      const next = resolveUrl(current, res.location);
      if (!next) return [];
      if (isKnownDirectOrExtractorHost(next)) return [next];
      current = next;
      continue;
    }

    if (!res.ok) return [];
    const frames = extractFrameUrlsFromHtml(res.text, current);
    if (frames.length > 0) return frames;
    // Modern Cuevana3 player.php renders an inline/packed JWPlayer directly without child <iframe>s.
    if (res.text) return [current];
    break;
  }
  return [];
}

export async function resolveCuevana3Streams(media, config = {}) {
  const baseUrl = String(config.cuevana3BaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  return resolveWpApiStreams(media, {
    baseUrl,
    apiUrl: config.cuevana3ApiUrl,
    provider: 'Cuevana3',
    timeoutMs: config.providerTimeoutMs,
  });
}

// Public JSON protocol used by several separately hosted catalog frontends.
export async function resolveWpApiStreams(media, { baseUrl, apiUrl: apiBase, provider, timeoutMs = 15_000, observe }) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (media.type === 'series' && (!Number.isInteger(media.season) || media.season < 1 ||
    !Number.isInteger(media.episode) || media.episode < 1)) return [];
  const apiUrl = String(apiBase || `${baseUrl}/wp-api/v1`).replace(/\/+$/, '');
  const headers = buildApiHeaders({ Referer: `${baseUrl}/` });

  const rawTitles = [
    media.title,
    media.originalTitle,
    ...(Array.isArray(media.titles) ? media.titles : []),
  ]
    .filter(Boolean)
    .map((t) => String(t).replace(/\s+\((?:19|20)\d{2}\)\s*$/g, '').trim())
    .filter((title) => title && !/^(?:tt\d+|tmdb\s*\d+)$/i.test(title));

  if (!rawTitles.length) return [];

  const firstWord = rawTitles[0].split(/[\s:&,/\-–—]+/).find((w) => w.length >= 3) || '';
  const queries = [];
  for (const t of [
    ...rawTitles,
    ...rawTitles.map((t) => t.replace(/&/g, ' ').replace(/\s+/g, ' ').trim()),
    firstWord,
  ]) {
    if (t && !queries.includes(t)) queries.push(t);
  }

  const search = async (q, page) => {
    const url = `${apiUrl}/search?${new URLSearchParams({ q, page: String(page), postType: 'any', postsPerPage: '18' })}`;
    const response = await fetchJson(url, { headers, timeoutMs: Math.min(timeoutMs, 6000), retries: page === 1 ? 1 : 0 });
    const posts = response.ok ? response.data?.data?.posts : null;
    const post = pickCuevanaPost(posts, media);
    observe?.({ stage: 'search', format: 'json', requestedUrl: url, response, matched: Boolean(post), entries: Array.isArray(posts) ? posts.length : null });
    return post;
  };

  let matchedPost = null;
  for (const query of queries.slice(0, 4)) {
    matchedPost = await search(query, 1);
    if (matchedPost) break;
  }
  if (!matchedPost) matchedPost = await search(queries[0], 2);

  if (!matchedPost) return [];

  let targetPost = matchedPost;
  if (media.type === 'series') {
    let epPost = null;
    for (let page = 1; page <= 4 && !epPost; page++) {
      const url = `${apiUrl}/single/episodes/list?${new URLSearchParams({
        _id: String(matchedPost._id), season: String(media.season), page: String(page), postsPerPage: '50',
      })}`;
      const response = await fetchJson(url, { headers, timeoutMs: Math.min(timeoutMs, 6500), retries: 1 });
      const payload = response.ok ? response.data?.data : null;
      const posts = Array.isArray(payload) ? payload : Array.isArray(payload?.posts) ? payload.posts : [];
      epPost = pickCuevanaEpisode(posts, media.season, media.episode);
      observe?.({ stage: 'episode', format: 'json', requestedUrl: url, response, matched: Boolean(epPost), entries: posts.length });
      if (posts.length < 50) break;
    }
    if (!epPost) {
      observe?.({ stage: 'episode-missing' });
      return [];
    }
    targetPost = epPost;
  }

  const playerUrl = `${apiUrl}/player?postId=${encodeURIComponent(targetPost._id)}`;
  const playerRes = await fetchJson(playerUrl, { headers, timeoutMs: Math.min(timeoutMs, 7000), retries: 1 });

  const rawEmbeds = Array.isArray(playerRes.ok ? playerRes.data?.data?.embeds : null)
    ? playerRes.data.data.embeds
    : [];

  const embeds = rawEmbeds.filter((e) => {
    if (!e || typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url)) return false;
    if (isBlacklistedUrl(e.url)) return false;
    if (media.type === 'series') {
      // The player is already scoped to the exact episode; some entries only
      // include one of these hints. Reject a conflict, not an absent hint.
      if (e.season != null && e.season !== '' && Number(e.season) !== Number(media.season)) return false;
      if (e.episode != null && e.episode !== '' && Number(e.episode) !== Number(media.episode)) return false;
    }
    return true;
  });

  observe?.({ stage: 'player', format: 'json', requestedUrl: playerUrl, response: playerRes, entries: rawEmbeds.length });
  if (!embeds.length) return [];

  const groups = await mapLimit(embeds.slice(0, 5), 3, async (emb) => {
    const lang = normalizeCuevanaLanguage(emb);
    const quality = detectQuality(emb.url, emb.quality || '');
    const frames = await resolveJumpFrames(emb.url, { referer: `${baseUrl}/`, timeoutMs: 7000 });
    const here = [];

    for (const frameUrl of frames.slice(0, 2)) {
      const extracted = await extractStreamsFromEmbed(frameUrl, {
        referer: `${baseUrl}/`,
        language: lang,
        timeoutMs: 8000,
      });
      for (const s of extracted) {
        here.push({
          ...s,
          provider,
          language: s.language || lang,
          quality: s.quality || quality || '',
        });
      }
    }
    return here;
  });

  return fulfilledValues(groups);
}
