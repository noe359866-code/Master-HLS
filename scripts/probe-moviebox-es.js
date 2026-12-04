// Live MovieBox Spanish-dub probe (GitHub Actions runner egress).
// MovieBox carries per-language audio dubs, each its own subject (subjectId/detailPath)
// listed in detail.subject.dubs (type 0 = audio dub, type 1 = subtitle variant).
// This probe answers: does MovieBox offer Español Latino / Castellano dubs, and do
// their streams resolve from a datacenter host (with the dub's OWN detailPath referer)?
//
// Reports bounded diagnostics only (languages, resolutions, counts, hosts) — no URLs/tokens.
import { appendFile } from 'node:fs/promises';
import { clearMovieboxCache, pickMovieboxSubject, resolveMovieboxStreams } from '../src/providers/moviebox.js';

const H5_API = process.env.MOVIEBOX_H5_API || 'https://h5-api.aoneroom.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CLIENT_INFO = '{"timezone":"America/Managua"}';
const COOKIE = 'uuid=7f1c2a94-5b3e-4d6f-9a21-0c8e5f4b7d12';

const samples = [
  { type: 'movie', title: 'Origen', originalTitle: 'Inception', year: 2010 },
  { type: 'movie', title: 'John Wick 4', originalTitle: 'John Wick: Chapter 4', year: 2023 },
  { type: 'movie', title: 'Oppenheimer', originalTitle: 'Oppenheimer', year: 2023 },
  { type: 'movie', title: 'Intensamente 2', originalTitle: 'Inside Out 2', year: 2024 },
  { type: 'series', title: 'Breaking Bad', originalTitle: 'Breaking Bad', year: 2008, season: 1, episode: 2 },
];

function label(m) {
  return m.type === 'series' ? `${m.originalTitle} S${m.season}E${m.episode}` : `${m.originalTitle} (${m.year})`;
}
function unwrap(obj) {
  if (!obj || typeof obj !== 'object') return {};
  if (obj.data && obj.data.data) return obj.data.data;
  if (obj.data) return obj.data;
  return obj;
}
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '?';
  }
}
// Spanish audio dub? Latino (es-419 / es-MX) vs Castellano (es / es-ES).
function spanishKind(dub) {
  const code = String(dub.lanCode || '').toLowerCase();
  const name = String(dub.lanName || '').toLowerCase();
  // "esla" = Español LatinoAmericano (MovieBox's LAT dub label).
  if (/latino|latam|esla|es-419|es-mx|hispanoam[eé]rica/.test(name) || /^es-419|^es-mx|^es-us|^esla/.test(code)) return 'LAT';
  if (/spanish|espa[ñn]ol|castellano|castilian/.test(name) || /^es($|-)/.test(code)) return 'CAST';
  return null;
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
  if (!res.ok) return { ok: false, status: res.status, ms, verdict: 'http-error', snippet: text.slice(0, 100).replace(/\s+/g, ' ') };
  try {
    return { ok: true, status: res.status, ms, body: JSON.parse(text), headers: res.headers };
  } catch {
    return { ok: false, status: res.status, ms, verdict: 'no-json' };
  }
}

function baseHeaders(token) {
  return {
    'X-Client-Info': CLIENT_INFO,
    'Accept-Language': 'en-US,en;q=0.5',
    Accept: 'application/json',
    Referer: H5_API,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function fetchToken() {
  const r = await request(`${H5_API}/wefeed-h5api-bff/app/get-latest-app-pkgs?app_name=moviebox`);
  if (!r.ok) return '';
  try {
    return (JSON.parse(r.headers.get('x-user') || '{}') || {}).token || '';
  } catch {
    return '';
  }
}
async function discoverDomain() {
  const r = await request(`${H5_API}/wefeed-h5api-bff/media-player/get-domain`, { headers: { 'X-Client-Type': 'h5' } });
  return r.ok && typeof r.body?.data === 'string' ? r.body.data.replace(/\/+$/, '') : 'https://netfilm.world';
}

async function variantStreams(domain, subjectId, detailPath, media, token) {
  const params =
    `subjectId=${subjectId}` +
    (media.type === 'series' ? `&se=${media.season}&ep=${media.episode}` : '&se=0&ep=0') +
    `&detailPath=${encodeURIComponent(detailPath)}`;
  // The BFF validates the referer's detailPath against the requested variant — use the dub's OWN.
  const headers = {
    ...baseHeaders(token),
    Referer: `${domain}/spa/videoPlayPage/movies/${detailPath}?id=${subjectId}&type=/movie/detail`,
    Origin: domain,
    cookie: COOKIE,
  };
  const out = [];
  for (const endpoint of ['download', 'play']) {
    const r = await request(`${domain}/wefeed-h5api-bff/subject/${endpoint}?${params}`, { headers });
    if (!r.ok) continue;
    const data = unwrap(r.body);
    for (const d of data.downloads || data.streams || []) {
      if (d?.url && !d.vipLocked) out.push({ res: parseInt(d.resolution || d.resolutions, 10) || 0, url: d.url, endpoint });
    }
  }
  return out;
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  } else {
    console.log(message);
  }
}

async function probeSample(media, token, domain) {
  // search -> subjectId
  const keywords = [...new Set([media.originalTitle, media.title].filter(Boolean))];
  let match = null;
  for (const keyword of keywords) {
    const r = await request(`${H5_API}/wefeed-h5api-bff/subject/search`, {
      method: 'POST',
      payload: { keyword, page: 1, perPage: 24, subjectType: media.type === 'series' ? 2 : 1 },
      headers: { ...baseHeaders(token), 'Content-Type': 'application/json' },
    });
    if (r.ok) {
      match = pickMovieboxSubject(unwrap(r.body).items, media);
      if (match) break;
    }
  }
  if (!match) return { verdict: 'sin-coincidencia-titulo' };

  // detailPath of the original subject
  const dp = await request(`https://h5.aoneroom.com/wefeed-h5-bff/web/post/list/subject?id=${match.subjectId}`, { headers: baseHeaders(token) });
  const detailPath = dp.ok ? unwrap(dp.body).items?.[0]?.subject?.detailPath || '' : '';
  if (!detailPath) return { verdict: 'sin-detailpath', matchedTitle: match.title };

  // detail -> dubs
  const det = await request(`${H5_API}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`, { headers: baseHeaders(token) });
  if (!det.ok) return { verdict: 'detail-fallido', status: det.status, matchedTitle: match.title };
  const subject = unwrap(det.body).subject || {};
  const dubs = (subject.dubs || []).filter((d) => d.type === 0 && d.detailPath);
  const allLangs = dubs.map((d) => `${d.lanName || d.lanCode}${d.original ? ' (orig)' : ''}`);
  const spanish = dubs.map((d) => ({ d, kind: spanishKind(d) })).filter((x) => x.kind);

  // Resolve each Spanish dub's streams (with its OWN detailPath referer).
  const resolved = [];
  for (const { d, kind } of spanish) {
    const streams = await variantStreams(domain, String(d.subjectId || match.subjectId), d.detailPath, media, token);
    const resolutions = [...new Set(streams.map((s) => s.res).filter(Boolean))].sort((a, b) => b - a);
    const maxRes = Math.max(0, ...resolutions);
    resolved.push({ kind, lanName: d.lanName, lanCode: d.lanCode, count: streams.length, resolutions, maxRes, has4K: maxRes >= 2160, host: streams[0] ? hostOf(streams[0].url) : null });
  }
  return { verdict: 'ok', matchedTitle: match.title, dubCount: dubs.length, allLangs, spanish: resolved };
}

async function main() {
  const token = await fetchToken();
  const domain = await discoverDomain();
  const lines = [
    '### MovieBox — doblajes al español (GitHub Actions)',
    '',
    `H5 API: \`${H5_API}\` · Play domain: \`${domain}\` · Token: ${token ? 'ok' : 'no'}`,
    '',
    '| Muestra | Dubs | Idiomas | Español (streams / resoluciones / 4K) | Proveedor |',
    '| --- | ---: | --- | --- | --- |',
  ];
  let anySpanish = false;
  let anySpanish4K = false;

  for (const media of samples) {
    const r = await probeSample(media, token, domain);
    if (r.verdict !== 'ok') {
      lines.push(`| ${label(media)} | - | ${r.verdict} | - |`);
      annotate('warning', `MovieBox-ES / ${label(media)}: ${r.verdict}`);
      continue;
    }
    const esSummary = r.spanish.length
      ? r.spanish.map((s) => `${s.kind} [${s.lanName}/${s.lanCode}]: ${s.count} streams (${s.resolutions.join('/') || '-'})${s.has4K ? ' ✅4K' : ''}`).join('; ')
      : 'sin doblaje español';
    if (r.spanish.some((s) => s.count > 0)) anySpanish = true;
    if (r.spanish.some((s) => s.has4K && s.count > 0)) anySpanish4K = true;

    // End-to-end: run the integrated provider and count the languages it surfaces.
    let providerLangs = {};
    try {
      clearMovieboxCache();
      const streams = await resolveMovieboxStreams(
        { type: media.type, title: media.title, originalTitle: media.originalTitle, year: media.year, season: media.season, episode: media.episode },
        { movieboxH5ApiUrl: H5_API, providerTimeoutMs: 25_000 },
      );
      for (const s of streams) providerLangs[s.language] = (providerLangs[s.language] || 0) + 1;
    } catch {
      providerLangs = {};
    }
    const langSummary = Object.entries(providerLangs).map(([k, v]) => `${k}=${v}`).join(', ') || '0';

    lines.push(`| ${label(media)} → ${r.matchedTitle} | ${r.dubCount} | ${r.allLangs.join(', ') || '-'} | ${esSummary} | provider: ${langSummary} |`);
    annotate(
      r.spanish.some((s) => s.count > 0) ? 'notice' : 'warning',
      `MovieBox-ES / ${label(media)}: ${r.dubCount} dubs | español: ${esSummary} | provider: ${langSummary}`,
    );
  }

  lines.push('');
  if (anySpanish4K) lines.push('✅ MovieBox tiene doblajes al español CON 4K desde el runner: fuente español latino/castellano + 4K viable.');
  else if (anySpanish) lines.push('🟡 MovieBox tiene doblajes al español que resuelven desde el runner (sin 4K en estas muestras).');
  else lines.push('⛔ No se encontraron doblajes al español resolvibles en estas muestras.');

  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = anySpanish ? 0 : 1;
}

await main();
