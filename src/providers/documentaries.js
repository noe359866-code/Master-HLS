import * as cheerio from 'cheerio';
import { buildBrowserHeaders, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { buildTitleQueries, normalizeTitle, resolvePageStreams, scoreTitle } from '../utils/embeds.js';

/* ------------------------------------------------------------------ *\
 * WordPress documentary aggregators (CiberDocumentales, Documentales
 * Online). They index standalone documentaries as root-level `/{slug}/`
 * posts, searchable via `/?s=`. The detail page carries an inline
 * JWPlayer/Video.js source or a supported third-party embed, resolved by
 * the shared `resolvePageStreams` helper. Documentaries are movie-type and
 * mostly Castellano (CAST); series requests are ignored.
 * ------------------------------------------------------------------ */

// Navigation / taxonomy / utility paths that are never a documentary post.
const SKIP_PATH_RE =
  /^\/(?:tag|tags|category|categories|categoria|categorias|page|pag|author|autor|search|buscar|contacto|contact|about|sobre|privacy|privacidad|cookies|terminos|terms|dmca|wp-content|wp-json|wp-admin|feed|comments|archivo|archive|genero|genre|calidad|year|ano|lang|idioma|go|ir|out|redir)(?:\/|$)/i;

const STATIC_SLUGS = new Set([
  'inicio', 'home', 'portada', 'documentales', 'peliculas', 'series', 'anime',
  'contacto', 'contact', 'about', 'privacy', 'cookies', 'dmca', 'sitemap',
]);

/** Strip site branding / call-to-action noise from a documentary title. */
function cleanTitle(raw) {
  return String(raw || '')
    .replace(/^Image\s+/i, '')
    .replace(/\s*[-–|]\s*(?:CiberDocumentales|Documentales\s*Online).*$/i, '')
    .replace(/\s*\((?:19|20)\d{2}\)\s*$/, '')
    .replace(/\s*(?:ver\s+)?documental(?:\s+completo)?\s*$/i, '')
    .replace(/\s*ver\s+(?:online|gratis)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse WordPress search/listing results into { url, title, year } cards.
 * Only same-origin, root-level `/{slug}/` posts are kept; taxonomy, pagination
 * and utility paths are dropped. Titles come from the heading/link text or the
 * thumbnail alt text.
 */
export function parseDocumentaryCards(html, baseUrl) {
  const $ = cheerio.load(String(html || ''));
  const origin = getOrigin(baseUrl);
  const results = [];
  const seen = new Set();

  const selectors = 'article a[href], h2 a[href], h3 a[href], .entry-title a[href], .post-title a[href], .title a[href]';
  $(selectors).each((_, el) => {
    const node = $(el);
    // Skip navigation / sidebar / footer chrome.
    if (node.closest('nav, .menu, .sidebar, .widget, footer, .pagination, .nav-links').length) return;
    const href = resolveUrl(baseUrl, node.attr('href') || '');
    if (!href || seen.has(href)) return;
    let u;
    try {
      u = new URL(href);
    } catch {
      return;
    }
    if (origin && u.origin !== origin) return;
    const path = u.pathname;
    if (!/^\/[^/]+\/?$/.test(path)) return; // root-level single segment only
    if (SKIP_PATH_RE.test(path)) return;
    const slug = path.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!slug || slug.length < 3 || STATIC_SLUGS.has(slug)) return;

    const title = cleanTitle(
      node.text().trim() ||
        node.attr('title')?.trim() ||
        node.find('img').attr('alt')?.trim() ||
        node.closest('article').find('h2, h3, .entry-title').first().text().trim(),
    );
    if (!title || title.length < 3) return;

    const card = node.closest('article, .post, li, div');
    const yearSource = `${title} ${node.attr('title') || ''} ${card.text() || ''}`;
    const yearMatch = yearSource.match(/(?:^|[^0-9])(19\d{2}|20[0-3]\d)(?![0-9])/);

    seen.add(href);
    results.push({ url: href, title, year: yearMatch ? Number(yearMatch[1]) : null });
  });

  return results;
}

function scoreCard(card, meta) {
  let score = scoreTitle(card.title, meta);
  // Documentary posts are often episodes titled "Series: Episode" or
  // "Episode (Series)". When the card contains the full requested title as a
  // substring (and that title is substantial), treat it as a strong match so a
  // series-name query still resolves one of its episode posts.
  const cand = normalizeTitle(card.title);
  for (const t of [meta?.title, meta?.originalTitle, ...(Array.isArray(meta?.titles) ? meta.titles : [])]) {
    const nt = normalizeTitle(t);
    if (nt && nt.length >= 8 && nt.split(' ').length >= 2 && cand.includes(nt)) {
      score = Math.max(score, 80);
      break;
    }
  }
  if (score < 40) return score;
  if (meta.year && card.year) {
    const diff = Math.abs(Number(meta.year) - card.year);
    if (diff === 0) score += 15;
    else if (diff >= 3) score -= 20;
  }
  return score;
}

/**
 * Build a documentary resolver for a WordPress aggregator. Search `/?s=`,
 * pick the best title match, open the post and resolve its player to HLS/MP4.
 */
function makeDocumentaryResolver({ provider, baseUrl: defaultBase, configKey }) {
  return async function resolveDocumentaryStreams(meta, config = {}, { observe } = {}) {
    // Documentaries are standalone films; never substitute a series episode.
    if (meta.type !== 'movie') return [];

    const baseUrl = String(config[configKey] || defaultBase).replace(/\/+$/, '');
    const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);
    const headers = buildBrowserHeaders({ Referer: `${baseUrl}/` });
    const queries = buildTitleQueries(meta, 3);
    if (!queries.length) return [];

    let best = null;
    let bestScore = 0;
    for (const q of queries) {
      const searchUrl = `${baseUrl}/?s=${encodeURIComponent(q)}`;
      const res = await fetchText(searchUrl, {
        headers,
        timeoutMs: Math.min(timeoutMs, 7500),
        retries: 1,
      });
      observe?.({ stage: 'search', response: res, requestedUrl: searchUrl, matched: false });
      if (!res.ok || !res.text) continue;
      for (const card of parseDocumentaryCards(res.text, baseUrl)) {
        const score = scoreCard(card, meta);
        if (score > bestScore) {
          bestScore = score;
          best = card;
        }
      }
      if (bestScore >= 110) break;
    }
    if (!best || bestScore < 60) return [];

    const pageRes = await fetchText(best.url, {
      headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
      timeoutMs: Math.min(timeoutMs, 8500),
      retries: 1,
    });
    observe?.({ stage: 'detail', response: pageRes, requestedUrl: best.url, matched: true });
    if (!pageRes.ok || !pageRes.text) return [];

    return resolvePageStreams(pageRes.text, pageRes.url || best.url, {
      provider,
      language: 'CAST',
      referer: best.url,
      timeoutMs: Math.min(timeoutMs, 8000),
      maxEmbeds: 6,
    });
  };
}

export const resolveCiberDocumentalesStreams = makeDocumentaryResolver({
  provider: 'CiberDocumentales',
  baseUrl: 'https://www.ciberdocumentales.com',
  configKey: 'ciberdocumentalesBaseUrl',
});

export const resolveDocumentalesOnlineStreams = makeDocumentaryResolver({
  provider: 'DocumentalesOnline',
  baseUrl: 'https://www.documentales-online.com',
  configKey: 'documentalesonlineBaseUrl',
});
