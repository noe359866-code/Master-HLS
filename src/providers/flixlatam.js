import * as cheerio from 'cheerio';
import { extractMediaUrlsFromText, extractStreamsFromEmbed } from '../extractors/hosts.js';
import { resolveEmbed69Html } from '../utils/crypto.js';
import { buildBrowserHeaders, fetchText, resolveUrl } from '../utils/http.js';

function normalizeAscii(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildVidurlCandidates(baseUrl, meta) {
  const urls = [];
  if (meta?.imdbId) {
    const imdb = meta.imdbId;
    if (meta.type === 'series') {
      const epPad = String(meta.episode).padStart(2, '0');
      urls.push({
        url: `${baseUrl}/vidurl/${imdb}-${meta.season}x${epPad}/`,
        referer: `${baseUrl}/serie/x`,
      });
      if (String(meta.episode) !== epPad) {
        urls.push({
          url: `${baseUrl}/vidurl/${imdb}-${meta.season}x${meta.episode}/`,
          referer: `${baseUrl}/serie/x`,
        });
      }
      urls.push({
        url: `https://embed69.org/f/${imdb}-${meta.season}x${epPad}/`,
        referer: `${baseUrl}/`,
      });
    } else {
      urls.push({
        url: `${baseUrl}/vidurl/${imdb}/`,
        referer: `${baseUrl}/pelicula/x`,
      });
      urls.push({
        url: `https://embed69.org/f/${imdb}/`,
        referer: `${baseUrl}/`,
      });
    }
  }
  return urls;
}

async function resolveFromPlayerHtml(html, pageUrl, timeoutMs) {
  const servers = resolveEmbed69Html(html);

  // Also check if page embeds an embed69 iframe or direct vidurl link
  if (servers.length === 0) {
    const iframeMatch = html.match(/<iframe[^>]+(?:data-src|src)\s*=\s*["']([^"']*embed69[^"']*)["']/i);
    if (iframeMatch) {
      const iframeUrl = resolveUrl(pageUrl, iframeMatch[1]);
      if (iframeUrl) {
        const sub = await fetchText(iframeUrl, {
          headers: buildBrowserHeaders({ Referer: pageUrl }),
          timeoutMs: Math.min(timeoutMs, 8000),
        });
        if (sub.ok && sub.text) {
          servers.push(...resolveEmbed69Html(sub.text));
        }
      }
    }
  }

  // Fallback: direct .m3u8 / .mp4 if present on player page
  if (servers.length === 0) {
    const direct = extractMediaUrlsFromText(html, pageUrl);
    if (direct.length > 0) {
      return direct.map((d) => ({
        url: d.url,
        format: d.format,
        provider: 'FlixLatam',
        host: 'FlixLatam',
        language: 'LAT',
        quality: d.quality,
        headers: { Referer: pageUrl },
        subtitles: [],
      }));
    }
    return [];
  }

  // Filter out unsupported hosts like mega.nz before making network calls
  const candidateServers = servers
    .filter((s) => !/mega\.nz|mediafire\.com|1fichier|uptobox/i.test(`${s.host} ${s.url}`))
    .slice(0, 12);

  const extracted = await Promise.allSettled(
    candidateServers.map((s) =>
      extractStreamsFromEmbed(s.url, {
        host: s.host,
        language: s.language || 'LAT',
        referer: pageUrl,
        timeoutMs: 7500,
      }),
    ),
  );

  const out = [];
  const seen = new Set();
  for (const res of extracted) {
    if (res.status !== 'fulfilled') continue;
    for (const item of res.value) {
      if (!item?.url || seen.has(item.url)) continue;
      seen.add(item.url);
      out.push({
        ...item,
        provider: 'FlixLatam',
      });
    }
  }
  return out;
}

async function searchFlixLatamSlugUrl(baseUrl, meta, timeoutMs) {
  const titles = Array.isArray(meta?.titles) ? meta.titles : [];
  if (titles.length === 0) return null;

  const targetPath = meta.type === 'series' ? '/serie/' : '/pelicula/';
  const queries = titles.slice(0, 2);

  for (const q of queries) {
    const searchUrls = [
      `${baseUrl}/?s=${encodeURIComponent(q)}`,
      `${baseUrl}/${meta.type === 'series' ? 'series' : 'peliculas'}?q=${encodeURIComponent(q)}`,
    ];

    for (const searchUrl of searchUrls) {
      const res = await fetchText(searchUrl, {
        headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
        timeoutMs: Math.min(timeoutMs, 7000),
        retries: 0,
      });
      if (!res.ok || !res.text) continue;

      const $ = cheerio.load(res.text);
      const normQuery = normalizeAscii(q);
      let bestUrl = null;
      let bestScore = 0;

      $(`a[href*="${targetPath}"]`).each((_, el) => {
        const href = $(el).attr('href');
        const resolved = resolveUrl(baseUrl, href);
        if (!resolved || /\/temporada\/|\/capitulo\//i.test(resolved)) return;

        const imgAlt = $(el).find('img').attr('alt') || '';
        const rawTitle = ($(el).text() || imgAlt).replace(/^Ver\s+|\s+online$/gi, '').trim();
        const normItem = normalizeAscii(rawTitle);
        if (!normItem) return;

        let score = 0;
        if (normItem === normQuery) score += 100;
        else if (normItem.includes(normQuery) || normQuery.includes(normItem)) score += 60;
        if (meta.year && $(el).parent().text().includes(String(meta.year))) score += 20;

        if (score > bestScore) {
          bestScore = score;
          bestUrl = resolved;
        }
      });

      if (bestUrl && bestScore >= 60) {
        return bestUrl;
      }
    }
  }
  return null;
}

export async function resolveFlixLatamStreams(meta, config) {
  const baseUrl = config.flixlatamBaseUrl || 'https://flixlatam.com';
  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);

  // 1. Direct /vidurl/{imdbId}/ and embed69 fallback
  for (const candidate of buildVidurlCandidates(baseUrl, meta)) {
    const res = await fetchText(candidate.url, {
      headers: buildBrowserHeaders({ Referer: candidate.referer }),
      timeoutMs: Math.min(timeoutMs, 8500),
    });
    if (!res.ok || !res.text) continue;

    const streams = await resolveFromPlayerHtml(res.text, res.url || candidate.url, timeoutMs);
    if (streams.length > 0) return streams;
  }

  // 2. Fallback: search FlixLatam by title and open movie/episode page
  const pageUrl = await searchFlixLatamSlugUrl(baseUrl, meta, timeoutMs);
  if (!pageUrl) return [];

  let targetPageUrl = pageUrl;
  if (meta.type === 'series' && Number.isInteger(meta.season) && Number.isInteger(meta.episode)) {
    const slugMatch = pageUrl.match(/\/serie\/([^/?#]+)/);
    if (slugMatch) {
      targetPageUrl = `${baseUrl}/serie/${slugMatch[1]}/temporada/${meta.season}/capitulo/${meta.episode}`;
    }
  }

  const pageRes = await fetchText(targetPageUrl, {
    headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
    timeoutMs: Math.min(timeoutMs, 8000),
  });
  if (!pageRes.ok || !pageRes.text) return [];

  // Look for /vidurl/... inside detail page
  const vidMatch = pageRes.text.match(/\/vidurl\/(tt\d{6,10}(?:-\d+x\d+)?)\/?/i);
  if (vidMatch) {
    const vidUrl = `${baseUrl}/vidurl/${vidMatch[1]}/`;
    const vidRes = await fetchText(vidUrl, {
      headers: buildBrowserHeaders({ Referer: targetPageUrl }),
      timeoutMs: Math.min(timeoutMs, 8000),
    });
    if (vidRes.ok && vidRes.text) {
      const streams = await resolveFromPlayerHtml(vidRes.text, vidUrl, timeoutMs);
      if (streams.length > 0) return streams;
    }
  }

  return resolveFromPlayerHtml(pageRes.text, targetPageUrl, timeoutMs);
}
