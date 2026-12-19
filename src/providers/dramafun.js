import { normalizeTitle, resolvePageStreams, scoreTitle } from '../utils/embeds.js';
import { buildMediaHostRules, isAllowlistedHost } from '../utils/allowlist.js';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';

/**
 * DramaFun (dah.dramafuntv.com) — Turkish dramas ("novelas") in Spanish.
 *
 * The site is a classic PHP video CMS:
 *   - series index `/moslslat.php` lists `view-serie.php?name=<slug>`.
 *   - the series page lists every chapter as `watch.php?vid=<id>` with the title
 *     "Serie Capítulo 71 (en Español)".
 *   - the watch page embeds the player (dailymotion/youtube previously, now a
 *     self-hosted player), which the shared embed resolver handles.
 *
 * The addon never lists this site's catalog: its index lookup only locates
 * a chapter player for a title identified internally via Nuvio/Cinemeta or TMDB.
 *
 * Its numbering is "Capítulo N" — not TMDB seasons/episodes — so the mapping is
 * heuristic: title match first, then chapter number. This historical adapter is
 * not registered and cannot be activated through environment or user config.
 */

const PROVIDER = 'DramaFun';
const DEFAULT_BASE = 'https://dah.dramafuntv.com';

function inferDramaFunLanguage(label) {
  const text = String(label || '').toLowerCase();
  if (/subtitulad|vose|\bsub\b/.test(text)) return 'SUB';
  if (/latino/.test(text)) return 'LAT';
  if (/castellano/.test(text)) return 'CAST';
  if (/espa[nñ]ol/.test(text)) return 'LAT';
  return 'No identificado';
}

/** Pull `view-serie.php?name=…` entries out of the series index. */
export function parseDramaFunSeries(html, baseUrl = DEFAULT_BASE) {
  const source = String(html || '');
  const series = [];
  const seen = new Set();
  const re = /href="([^"]*view-serie\.php\?name=([a-z0-9-]+))"[^>]*>([\s\S]{0,400}?)<\/a>/gi;

  let match;
  while ((match = re.exec(source)) !== null) {
    const slug = match[2];
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const url = resolveUrl(baseUrl, match[1].replace(/&amp;/g, '&'));
    if (!url) continue;
    // The visible text is usually empty (the card is a poster), so the poster
    // alt text — read from the raw markup — is the real title.
    const raw = match[3];
    const fromAlt = raw.match(/alt="([^"]+)"/i)?.[1] || '';
    const label = raw.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const text = (fromAlt || label || slug.replace(/-/g, ' ')).trim();
    if (text.length < 2) continue;
    series.push({ slug, url, title: text });
  }
  return series;
}

/** Pull every `watch.php?vid=…` chapter out of a series page. */
export function parseDramaFunChapters(html, baseUrl = DEFAULT_BASE) {
  const source = String(html || '');
  const chapters = [];
  const seen = new Set();
  const re = /href="([^"]*watch\.php\?vid=([A-Za-z0-9]+))"[^>]*title="([^"]*)"[^>]*>/gi;

  const pushChapter = (href, vid, label) => {
    if (!vid || seen.has(vid)) return;
    const url = resolveUrl(baseUrl, href.replace(/&amp;/g, '&'));
    if (!url) return;
    seen.add(vid);
    chapters.push({ vid, url, label: String(label || '').trim() });
  };

  let match;
  while ((match = re.exec(source)) !== null) pushChapter(match[1], match[2], match[3]);

  if (chapters.length === 0) {
    // Fragments without a `title` attribute still carry the id.
    for (const m of source.matchAll(/href="([^"]*watch\.php\?vid=([A-Za-z0-9]+))"[^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
      pushChapter(m[1], m[2], m[3].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
    }
  }
  return chapters;
}

const LANGUAGE_MARKER_RE = /^(?:en\s+|audio\s+|sub\s+|subtitulad[oa]\s+)?(?:espa[nñ]ol|latino|castellano|subtitulad[oa]|sub|ingles|ingl[eé]s)\b/i;

/**
 * "Uzak Sehir (Ciudad Lejana) - En Español" → base title plus its translation,
 * and "Uzak Sehir Capítulo 71 (en Español)" → { title: 'Uzak Sehir', chapter: 71 }.
 */
export function parseDramaFunTitle(label) {
  const text = String(label || '').replace(/\s+/g, ' ').trim();
  const chapter = Number(text.match(/cap[ií]tulo\s*(\d+)/i)?.[1] || 0) || null;

  let rest = chapter ? text.replace(/\s*-?\s*cap[ií]tulo\s*\d+.*$/i, '') : text;
  rest = rest.replace(/\s*[-–—]\s*en\s+espa[nñ]ol.*$/i, '').trim();

  const groups = [...rest.matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim());
  const alternates = groups
    .filter((group) => group && !LANGUAGE_MARKER_RE.test(group))
    .flatMap((group) => group.split(/\s*[,–—-]\s*/))
    .map((part) => part.trim())
    .filter(Boolean);

  const title = (rest.replace(/\s*\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || rest.trim());
  return { title, chapter, alternates };
}

function scoreSeries(item, media) {
  const titles = [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])]
    .filter(Boolean);
  const { title, alternates } = parseDramaFunTitle(item.title);
  const candidates = [title, ...alternates, item.title].filter(Boolean);
  let best = 0;
  for (const candidate of candidates) {
    for (const target of titles) {
      best = Math.max(best, scoreTitle(candidate, { title: target }));
    }
  }
  return best;
}

/**
 * Choose the chapter to play. Season 1 maps to "Capítulo N"; for later seasons
 * the chapter is treated as a running number across the series, which is how
 * these sites (and their TMDB entries) usually count.
 */
export function pickDramaFunChapter(chapters, media) {
  if (!Array.isArray(chapters) || chapters.length === 0) return null;
  // The catalog numbers episodes sequentially and cannot disambiguate seasons.
  // Accept absent/S1 metadata only; season 0 and malformed/fractional values
  // must not be silently treated as season one.
  if (media.season != null && (!Number.isSafeInteger(media.season) || media.season !== 1)) return null;
  const wanted = Number(media.episode);
  if (!Number.isFinite(wanted) || wanted < 1) return null;

  const parsed = chapters.map((chapter) => {
    const parsedTitle = parseDramaFunTitle(chapter.label);
    return { ...chapter, chapter: parsedTitle.chapter, title: parsedTitle.title };
  });

  return parsed.find((chapter) => chapter.chapter === wanted) || null;
}

/** Find the series page when the search route is unavailable. */
async function findSeriesBySlug(baseUrl, media, { headers, timeoutMs }) {
  const titles = [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])]
    .filter(Boolean)
    .map((title) => normalizeTitle(title))
    .filter(Boolean);
  if (!titles.length) return null;

  const index = await fetchText(`${baseUrl}/moslslat.php`, { headers, timeoutMs, retries: 0 });
  if (!index.ok || !index.text) return null;

  let best = null;
  let bestScore = 0;
  for (const item of parseDramaFunSeries(index.text, baseUrl)) {
    const score = scoreSeries(item, media);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore >= 60 ? best : null;
}

export async function resolveDramaFunStreams(media, config = {}, { observe } = {}) {
  if (!media || !['movie', 'series'].includes(media.type)) return [];
  if (media.type === 'movie') return []; // DramaFun only carries series/novelas.
  if (!Number.isSafeInteger(media.episode) || media.episode < 1) return [];
  if (media.season != null && (!Number.isSafeInteger(media.season) || media.season !== 1)) return [];

  const baseUrl = String(config.dramafunBaseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 10_000);
  const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });

  // Only the allowlisted catalog origin is scraped (mirrors opt in through
  // DRAMAFUN_BASE_URL + MEDIA_HOST_ALLOWLIST).
  if (!isAllowlistedHost(`${baseUrl}/`, ['catalog'], { rules: buildMediaHostRules(config) })) return [];

  const series = await findSeriesBySlug(baseUrl, media, { headers, timeoutMs });
  observe?.({ stage: 'series', matched: Boolean(series), slug: series?.slug || null });
  if (!series) return [];

  const page = await fetchText(series.url, { headers, timeoutMs, retries: 0 });
  observe?.({ stage: 'chapters', requestedUrl: series.url, response: page });
  if (!page.ok || !page.text) return [];

  const chapter = pickDramaFunChapter(parseDramaFunChapters(page.text, series.url), media);
  observe?.({ stage: 'chapter', vid: chapter?.vid || null, label: chapter?.label || null });
  if (!chapter) return [];

  const watch = await fetchText(chapter.url, {
    headers: buildBrowserHeaders({ Referer: series.url }),
    timeoutMs,
    retries: 0,
  });
  observe?.({ stage: 'watch', requestedUrl: chapter.url, response: watch });
  if (!watch.ok || !watch.text) return [];

  return resolvePageStreams(watch.text, watch.url || chapter.url, {
    provider: PROVIDER,
    language: inferDramaFunLanguage(`${chapter.label || ''} ${series.title || ''}`),
    referer: chapter.url,
    timeoutMs: Math.min(timeoutMs, 8000),
    maxEmbeds: 6,
  });
}
