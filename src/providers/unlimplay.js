import { extractMediaUrlsFromText, extractStreamsFromEmbed } from '../extractors/hosts.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { classifyMediaUrl } from '../utils/stream.js';

function uniqueIds(meta) {
  const ids = [];
  if (meta?.tmdbId) ids.push(String(meta.tmdbId));
  if (meta?.imdbId) ids.push(String(meta.imdbId));
  return [...new Set(ids)];
}

function buildApiUrl(baseUrl, meta, id) {
  if (meta.type === 'series') {
    return `${baseUrl}/api/v1/tv/${encodeURIComponent(id)}/${meta.season}/${meta.episode}`;
  }
  return `${baseUrl}/api/v1/movie/${encodeURIComponent(id)}`;
}

function buildEmbedUrl(baseUrl, meta, id) {
  if (meta.type === 'series') {
    return `${baseUrl}/f/embed/tv/${encodeURIComponent(id)}/${meta.season}/${meta.episode}`;
  }
  return `${baseUrl}/f/embed/movie/${encodeURIComponent(id)}`;
}

function extractSubEndpointsAndIframes(html, pageUrl) {
  const apiUrls = [];
  const iframeUrls = [];
  const seen = new Set();

  const addApi = (raw) => {
    const u = resolveUrl(pageUrl, raw);
    if (!u || seen.has(u)) return;
    if (/\.(?:css|js|png|jpe?g|svg|webp|ico|woff2?)(?:\?|$)/i.test(u)) return;
    seen.add(u);
    apiUrls.push(u);
  };

  const addIframe = (raw) => {
    const u = resolveUrl(pageUrl, raw);
    if (!u || seen.has(u)) return;
    if (/about:blank|google|facebook|twitter|doubleclick|cloudflare/i.test(u)) return;
    seen.add(u);
    iframeUrls.push(u);
  };

  // Look for <iframe src=...> or data-src=...
  const iframeRe = /<iframe[^>]+(?:data-src|src)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = iframeRe.exec(html)) !== null) {
    addIframe(m[1]);
  }

  // Look for embedded third-party player host URLs in JS/JSON
  const hostUrlRe =
    /https?:\/\/[^\s"'<>\\]+(?:voe\.sx|morencius|vidhide|streamwish|embedwish|hglink|streamhg|filemoon|byse|dood|streamtape|vimeos\.net|videoapp)[^\s"'<>\\]*/gi;
  while ((m = hostUrlRe.exec(html)) !== null) {
    addIframe(m[0].replace(/\\+/g, ''));
  }

  // Look for XHR/config/JSON endpoints (cps.php, mf.php, me.php, api/v1, get_sources, etc.)
  const apiRe =
    /["'`]((?:https?:\/\/[^"'`\s<>\\]+|\/[^"'`\s<>\\]+)?(?:cps\.php|mf\.php|me\.php|get_?sources?|sources\.php|\/api\/(?:v1|sources|embed)|ajax\/sources)[^"'`\s<>\\]*)["'`]/gi;
  while ((m = apiRe.exec(html)) !== null) {
    addApi(m[1].replace(/\\+/g, ''));
  }

  return {
    apiUrls: apiUrls.slice(0, 4),
    iframeUrls: iframeUrls.slice(0, 6),
  };
}

function parseApiSources(data, baseOrigin) {
  const list = Array.isArray(data?.sources)
    ? data.sources
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data)
        ? data
        : [];

  const streams = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawUrl = item.url || item.file || item.src || '';
    const fmt = classifyMediaUrl(rawUrl, item.type || '');
    if (!fmt) continue;

    streams.push({
      url: rawUrl.trim(),
      format: fmt,
      provider: 'UnLimPlay',
      host: String(item.server || item.host || 'UnLimPlay').trim(),
      language: String(item.lang || item.language || 'LAT').trim(),
      quality: String(item.quality || item.label || '').trim(),
      headers: {
        Referer: `${baseOrigin}/`,
        Origin: baseOrigin,
      },
      subtitles: [],
    });
  }
  return streams;
}

export async function resolveUnLimPlayStreams(meta, config) {
  const baseUrl = config.unlimplayBaseUrl || 'https://unlimplay.com';
  const ids = uniqueIds(meta);
  if (ids.length === 0) return [];

  const timeoutMs = Math.min(config.providerTimeoutMs || 15_000, 12_000);

  // 1. Official UnLimPlay API v1 if API key is configured
  if (config.unlimplayApiKey) {
    for (const id of ids) {
      const apiUrl = buildApiUrl(baseUrl, meta, id);
      const res = await fetchJson(apiUrl, {
        headers: buildApiHeaders({
          'X-API-Key': config.unlimplayApiKey,
          Referer: `${baseUrl}/`,
        }),
        timeoutMs,
      });
      if (res.ok && res.data) {
        const parsed = parseApiSources(res.data, getOrigin(baseUrl));
        if (parsed.length > 0) return parsed;
      }
    }
  }

  // 2. Public /f/embed/ extraction
  for (const id of ids) {
    const embedUrl = buildEmbedUrl(baseUrl, meta, id);
    const res = await fetchText(embedUrl, {
      headers: buildBrowserHeaders({
        Referer: `${baseUrl}/`,
        Origin: baseUrl,
      }),
      timeoutMs,
    });
    if (!res.ok || !res.text) continue;

    const finalUrl = res.url || embedUrl;
    const embedOrigin = getOrigin(finalUrl, baseUrl);
    const collected = [];
    const seenUrls = new Set();

    const addStream = (s) => {
      if (!s || !s.url || seenUrls.has(s.url)) return;
      seenUrls.add(s.url);
      collected.push({ ...s, provider: 'UnLimPlay' });
    };

    // 2a. Direct HLS/MP4 URLs in embed HTML/JS
    for (const m of extractMediaUrlsFromText(res.text, finalUrl)) {
      addStream({
        url: m.url,
        format: m.format,
        host: 'UnLimPlay',
        language: 'LAT',
        quality: m.quality,
        headers: { Referer: `${embedOrigin}/`, Origin: embedOrigin },
        subtitles: [],
      });
    }

    // 2b. Deep scan sub-endpoints & iframes if needed
    const { apiUrls, iframeUrls } = extractSubEndpointsAndIframes(res.text, finalUrl);

    if (apiUrls.length > 0) {
      const apiResults = await Promise.allSettled(
        apiUrls.map(async (u) => {
          const sub = await fetchText(u, {
            headers: buildApiHeaders({ Referer: finalUrl, Origin: embedOrigin }),
            timeoutMs: 6500,
            retries: 0,
          });
          if (!sub.ok || !sub.text) return [];
          try {
            const json = JSON.parse(sub.text);
            const fromJson = parseApiSources(json, embedOrigin);
            if (fromJson.length > 0) return fromJson;
          } catch {
            // Not JSON, scan as text
          }
          return extractMediaUrlsFromText(sub.text, sub.url || u).map((m) => ({
            url: m.url,
            format: m.format,
            provider: 'UnLimPlay',
            host: 'UnLimPlay',
            language: 'LAT',
            quality: m.quality,
            headers: { Referer: `${embedOrigin}/`, Origin: embedOrigin },
            subtitles: [],
          }));
        }),
      );
      for (const r of apiResults) {
        if (r.status === 'fulfilled') r.value.forEach(addStream);
      }
    }

    if (collected.length === 0 && iframeUrls.length > 0) {
      const embedResults = await Promise.allSettled(
        iframeUrls.map((u) =>
          extractStreamsFromEmbed(u, {
            referer: finalUrl,
            language: 'LAT',
            timeoutMs: 7500,
          }),
        ),
      );
      for (const r of embedResults) {
        if (r.status === 'fulfilled') r.value.forEach(addStream);
      }
    }

    if (collected.length > 0) {
      return collected;
    }
  }

  return [];
}
