// Live MovieBox probe meant to run from a GitHub Actions runner (unrestricted egress).
// MovieBox (moviebox.ph / aoneroom) exposes mobile-app JSON APIs — no browser WAF —
// and is known for 4K (2160p) MP4 streams with original audio + multi-language subs.
// This probe answers: can a datacenter host search, resolve play/download streams, and see 2160p?
//
// Flow (mirrors CineStream invokeMoviebox / Streamline moviebox source):
//   1. GET  app/get-latest-app-pkgs   -> x-user header -> Bearer token
//   2. POST subject/search            -> subjectId (needs subjectType + Authorization)
//   3. GET  web/post/list/subject     -> detailPath
//   4. GET  subject/download + play   -> streams[]/downloads[] with resolution(s)/format/url
//
// Reports bounded diagnostics only (status, resolutions, formats, counts, hosts) —
// never full stream URLs, cookies, or tokens.
import { appendFile } from 'node:fs/promises';
import { clearMovieboxCache, mapMovieboxStreams, pickMovieboxSubject, resolveMovieboxStreams } from '../src/providers/moviebox.js';

const H5_API = process.env.MOVIEBOX_H5_API || 'https://h5-api.aoneroom.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CLIENT_INFO = '{"timezone":"America/Managua"}';

// Production-realistic metadata: the addon resolves TMDB es-MX titles (Spanish) plus
// the original (English) title. MovieBox lists English titles, so the provider must
// search originalTitle first — these samples exercise that path.
const samples = [
  { type: 'movie', title: 'Origen', originalTitle: 'Inception', year: 2010 },
  { type: 'movie', title: 'John Wick 4', originalTitle: 'John Wick: Chapter 4', year: 2023 },
  { type: 'movie', title: 'Oppenheimer', originalTitle: 'Oppenheimer', year: 2023 },
  { type: 'series', title: 'Breaking Bad', originalTitle: 'Breaking Bad', year: 2008, season: 1, episode: 2 },
];

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '?';
  }
}

function label(media) {
  return media.type === 'series' ? `${media.title} S${media.season}E${media.episode}` : `${media.title} (${media.year})`;
}

function unwrap(obj) {
  if (!obj || typeof obj !== 'object') return {};
  if (obj.data && obj.data.data) return obj.data.data;
  if (obj.data) return obj.data;
  return obj;
}

async function request(url, { method = 'GET', payload, headers = {} } = {}) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'User-Agent': UA, accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    return { ok: false, verdict: 'sin-conexion', detail: err?.message || String(err), ms: Date.now() - started };
  }
  const ms = Date.now() - started;
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const isHtml = /<html/i.test(text.slice(0, 300));
    return { ok: false, status: res.status, ms, verdict: isHtml ? 'waf-bloqueo' : 'http-error', snippet: text.slice(0, 120).replace(/\s+/g, ' '), headers: res.headers };
  }
  try {
    return { ok: true, status: res.status, ms, body: JSON.parse(text), headers: res.headers };
  } catch {
    return { ok: false, status: res.status, ms, verdict: 'no-json', snippet: text.slice(0, 120).replace(/\s+/g, ' '), headers: res.headers };
  }
}

async function fetchToken() {
  const r = await request(`${H5_API}/wefeed-h5api-bff/app/get-latest-app-pkgs?app_name=moviebox`);
  if (!r.ok) return { token: '', error: r };
  try {
    const xUser = r.headers.get('x-user') || r.headers.get('X-User') || '';
    const token = (JSON.parse(xUser) || {}).token || '';
    return { token };
  } catch {
    return { token: '' };
  }
}

async function discoverDomain() {
  const r = await request(`${H5_API}/wefeed-h5api-bff/media-player/get-domain`, { headers: { 'X-Client-Type': 'h5' } });
  if (r.ok && typeof r.body?.data === 'string') return r.body.data.replace(/\/+$/, '');
  return 'https://netfilm.world';
}

function baseHeaders(token) {
  return {
    'X-Client-Info': CLIENT_INFO,
    'Accept-Language': 'en-US,en;q=0.5',
    Accept: 'application/json',
    Referer: H5_API,
    Authorization: `Bearer ${token}`,
  };
}

async function searchSubject(media, token) {
  // Mirror the provider: try the original (English) title first, then the localized one.
  const keywords = [...new Set([media.originalTitle, media.title].filter(Boolean))];
  let last = null;
  for (const keyword of keywords) {
    const r = await request(`${H5_API}/wefeed-h5api-bff/subject/search`, {
      method: 'POST',
      payload: { keyword, page: 1, perPage: 24, subjectType: media.type === 'series' ? 2 : 1 },
      headers: baseHeaders(token),
    });
    if (!r.ok) {
      last = { error: r };
      continue;
    }
    const items = unwrap(r.body).items || [];
    // Use the SAME matcher as the integrated provider so the raw probe cannot report a
    // false positive (e.g. matching "Rebel Moon Part Two" for a "Dune Part Two" query).
    const match = pickMovieboxSubject(items, media);
    if (match) {
      return { status: r.status, ms: r.ms, subjectId: match.subjectId, matchedTitle: match.title, lang: match.lang, resultCount: items.length };
    }
    last = { error: { verdict: items.length ? 'sin-coincidencia-titulo' : 'sin-resultados', status: r.status, ms: r.ms } };
  }
  return last || { error: { verdict: 'sin-resultados' } };
}

async function fetchDetailPath(subjectId, token) {
  const r = await request(`https://h5.aoneroom.com/wefeed-h5-bff/web/post/list/subject?id=${subjectId}`, { headers: baseHeaders(token) });
  if (!r.ok) return '';
  const items = unwrap(r.body).items || [];
  return items[0]?.subject?.detailPath || '';
}

async function collectStreams(endpoint, subjectId, detailPath, media, token, domain) {
  const params =
    `subjectId=${subjectId}` +
    (media.type === 'series' ? `&se=${media.season}&ep=${media.episode}` : '') +
    (detailPath ? `&detailPath=${encodeURIComponent(detailPath)}` : '');
  // The play/download endpoints live on the discovered play domain (get-domain),
  // not on h5-api — h5-api returns 403 for them. Referer/Origin must match the domain.
  const referer = `${domain}/spa/videoPlayPage/movies/${detailPath}?id=${subjectId}&type=/movie/detail`;
  const r = await request(`${domain}/wefeed-h5api-bff/subject/${endpoint}?${params}`, {
    headers: { ...baseHeaders(token), Referer: referer, Origin: domain, cookie: 'uuid=7f1c2a94-5b3e-4d6f-9a21-0c8e5f4b7d12' },
  });
  if (!r.ok) return { error: r };
  const data = unwrap(r.body);
  const list = data.downloads || data.streams || [];
  const captions = data.captions || [];
  return { status: r.status, ms: r.ms, list, captions, hasResource: data.hasResource, maxResolutionConfig: data.playConfig?.maxResolution };
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  } else {
    console.log(message);
  }
}

async function probeSample(media, token, domain) {
  const search = await searchSubject(media, token);
  if (search.error) return { verdict: search.error.verdict || 'busqueda-fallida', status: search.error.status, ms: search.error.ms, snippet: search.error.snippet };
  if (!search.subjectId) return { verdict: 'sin-subjectid', status: search.status, matchedTitle: search.matchedTitle };

  const detailPath = await fetchDetailPath(search.subjectId, token);
  // Try download first (original/4K quality), then play (adaptive/lower).
  let combined = [];
  let captions = [];
  let lastStatus = search.status;
  let lastMs = search.ms;
  let verdict = 'api-sin-streams';
  let snippet = null;
  for (const endpoint of ['download', 'play']) {
    const r = await collectStreams(endpoint, search.subjectId, detailPath, media, token, domain);
    if (r.error) {
      snippet = r.error.snippet;
      lastStatus = r.error.status;
      if (r.error.verdict === 'waf-bloqueo') verdict = 'waf-bloqueo';
      continue;
    }
    lastStatus = r.status;
    lastMs = r.ms;
    for (const d of r.list) {
      if (!d || !d.url || d.vipLocked) continue;
      combined.push({ ...d, _endpoint: endpoint });
    }
    captions = captions.concat(r.captions || []);
    if (r.list.length) verdict = 'api-ok';
  }

  const resolutions = [...new Set(combined.map((d) => d.resolution || d.resolutions).filter(Boolean))];
  const numericRes = resolutions.map((r) => parseInt(String(r).replace(/[^0-9]/g, ''), 10) || 0);
  const maxRes = Math.max(0, ...numericRes);
  const has4K = maxRes >= 2160 || resolutions.some((r) => /4k|org|original/i.test(String(r)));
  const formats = [...new Set(combined.map((d) => d.format).filter(Boolean))];
  const subtitleLangs = [...new Set(captions.map((c) => c.lan || c.lanName).filter(Boolean))].slice(0, 12);
  if (verdict === 'api-ok' && has4K) verdict = 'api-ok-4k';

  return {
    verdict,
    status: lastStatus,
    ms: lastMs,
    matchedTitle: search.matchedTitle,
    lang: search.lang,
    streamCount: combined.length,
    resolutions,
    formats,
    maxRes,
    has4K,
    streamHost: combined[0]?.url ? hostOf(combined[0].url) : null,
    subtitleLangs,
    snippet,
  };
}

// Verbose replication of the provider flow to diagnose why a sample that the raw
// API resolves (e.g. Dune 4K) might surface 0 streams through the integrated provider.
async function debugProviderFlow(media, token, domain) {
  const log = (msg) => annotate('notice', `DEBUG ${label(media)}: ${msg}`);
  const search = await request(`${H5_API}/wefeed-h5api-bff/subject/search`, {
    method: 'POST',
    payload: { keyword: media.originalTitle || media.title, page: 1, perPage: 24, subjectType: media.type === 'series' ? 2 : 1 },
    headers: { ...baseHeaders(token), 'Content-Type': 'application/json' },
  });
  if (!search.ok) return log(`search failed HTTP ${search.status} ${search.snippet || ''}`);
  const items = unwrap(search.body).items || [];
  log(`search ${items.length} items: ${items.slice(0, 6).map((it) => `[${it.subjectId || it.id}] "${it.title}" (${String(it.releaseDate || '').slice(0, 4)})`).join(' | ')}`);
  const pick = pickMovieboxSubject(items, media);
  if (!pick) return log('pickMovieboxSubject -> null (no title match)');
  log(`provider picked subjectId=${pick.subjectId} title="${pick.title}" lang=${pick.lang}`);

  const detail = await request(`https://h5.aoneroom.com/wefeed-h5-bff/web/post/list/subject?id=${pick.subjectId}`, { headers: baseHeaders(token) });
  const detailPath = detail.ok ? unwrap(detail.body).items?.[0]?.subject?.detailPath || '' : '';
  log(`detailPath="${detailPath}" (HTTP ${detail.status})`);

  const params = `subjectId=${pick.subjectId}` + (media.type === 'series' ? `&se=${media.season}&ep=${media.episode}` : '') + (detailPath ? `&detailPath=${encodeURIComponent(detailPath)}` : '');
  const playHeaders = { ...baseHeaders(token), Referer: `${domain}/spa/videoPlayPage/movies/${detailPath}?id=${pick.subjectId}&type=/movie/detail`, Origin: domain, cookie: 'uuid=7f1c2a94-5b3e-4d6f-9a21-0c8e5f4b7d12' };
  for (const endpoint of ['download', 'play']) {
    const r = await request(`${domain}/wefeed-h5api-bff/subject/${endpoint}?${params}`, { headers: playHeaders });
    if (!r.ok) {
      log(`${endpoint} HTTP ${r.status} ${r.snippet || ''}`);
      continue;
    }
    const data = unwrap(r.body);
    const list = data.downloads || data.streams || [];
    log(`${endpoint} HTTP ${r.status}: ${list.length} entries, resolutions=${list.map((d) => d.resolution || d.resolutions).join('/')}, hasResource=${data.hasResource}, vipLocked=${list.filter((d) => d.vipLocked).length}`);
  }
  log(`using domain=${domain}`);
}

async function main() {
  const { token, error: tokenError } = await fetchToken();
  const domain = await discoverDomain();
  const lines = [
    '### MovieBox — sondeo en vivo (GitHub Actions)',
    '',
    `H5 API: \`${H5_API}\` · Play domain: \`${domain}\` · Token: ${token ? 'obtenido' : `no (${tokenError?.verdict || 'vacío'})`}`,
    '',
    '| Muestra | HTTP | Veredicto | Streams | Resoluciones | Formatos | 4K | Subs | ms |',
    '| --- | ---: | --- | ---: | --- | --- | --- | --- | ---: |',
  ];
  let reachable = false;
  let any4K = false;

  for (const media of samples) {
    const r = await probeSample(media, token, domain);
    if (r.status === 200 && ['api-ok', 'api-ok-4k', 'api-sin-streams'].includes(r.verdict)) reachable = true;
    if (r.has4K) any4K = true;

    // End-to-end check: run the actual integrated provider (not just the raw API) to
    // confirm it surfaces the same 4K/SUB streams the addon would emit.
    let resolved = [];
    if (r.streamCount > 0) {
      try {
        clearMovieboxCache();
        resolved = await resolveMovieboxStreams(
          { type: media.type, title: media.title, originalTitle: media.originalTitle, year: media.year, season: media.season, episode: media.episode },
          { movieboxH5ApiUrl: H5_API, providerTimeoutMs: 25_000 },
        );
      } catch {
        resolved = [];
      }
    }
    const resolved4K = resolved.filter((s) => s.quality === '4K').length;

    // Diagnose any sample where the raw API found streams but the provider surfaced none.
    if (r.streamCount > 0 && resolved.length === 0) {
      await debugProviderFlow(media, token, domain);
    }

    lines.push(
      `| ${label(media)}${r.matchedTitle ? ` → ${r.matchedTitle}` : ''} | ${r.status ?? '-'} | ${r.verdict}${r.snippet ? ` (${r.snippet})` : ''} | ${r.streamCount ?? 0} | ${(r.resolutions || []).join(', ') || '-'} | ${(r.formats || []).join(', ') || '-'} | ${r.has4K ? '✅' : '—'} | ${(r.subtitleLangs || []).join(', ') || '-'} | ${r.ms ?? '-'} |`,
    );
    if (resolved.length) {
      lines.push(`| ↳ provider real | | ${resolved.length} streams | | ${resolved.map((s) => s.quality).join(', ')} | | ${resolved4K ? '✅' : '—'} | | |`);
    }
    annotate(
      r.has4K ? 'notice' : 'warning',
      `MovieBox / ${label(media)}: ${r.verdict}, HTTP ${r.status ?? '-'}, ${r.streamCount ?? 0} streams, maxRes=${r.maxRes || 0}, 4K=${r.has4K ? 'yes' : 'no'}, provider=${resolved.length} streams (4K=${resolved4K})${r.snippet ? ` | ${r.snippet}` : ''}`,
    );
  }

  lines.push('');
  if (any4K) lines.push('✅ MovieBox entregó 2160p (4K) desde el runner: viable como fuente 4K + audio original desde datacenter.');
  else if (reachable) lines.push('🟡 MovieBox es alcanzable y devolvió streams, pero sin 2160p en estas muestras (puede depender del título/región).');
  else lines.push('⛔ MovieBox no devolvió streams desde el runner (revisar contrato/token o bloqueo).');

  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);

  process.exitCode = reachable ? 0 : 1;
}

await main();
