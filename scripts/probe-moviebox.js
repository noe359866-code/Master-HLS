// Live MovieBox probe meant to run from a GitHub Actions runner (unrestricted egress).
// MovieBox (moviebox.ph / aoneroom) exposes mobile-app JSON APIs — no browser WAF —
// and is known for 4K (2160p) MP4 streams with original audio + multi-language subs.
// This probe answers: can a datacenter host search, resolve play streams, and see 2160p?
//
// Flow (mirrors steveyout/MovieBox-API worker):
//   1. POST subject/search            -> detailPath (+ subjectId if present)
//   2. GET  detail?detailPath=...     -> subjectId, seasons
//   3. GET  media-player/get-domain   -> play domain
//   4. GET  {domain}/subject/play     -> streams[] with resolutions/format/url
//   5. GET  subject/caption           -> subtitles[]
//
// Reports bounded diagnostics only (status, resolutions, formats, counts, hosts) —
// never full stream URLs, cookies, or tokens.
import { appendFile } from 'node:fs/promises';

const H5_API = process.env.MOVIEBOX_H5_API || 'https://h5-api.aoneroom.com';
const DEFAULT_DOMAIN = 'https://netfilm.world';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// A stable anonymous uuid is all the play/caption endpoints expect (per the worker).
const CLIENT_COOKIE = 'uuid=7f1c2a94-5b3e-4d6f-9a21-0c8e5f4b7d12';
const CLIENT_INFO = '{"timezone":"America/Managua"}';

const samples = [
  { type: 'movie', title: 'Inception', year: 2010 },
  { type: 'movie', title: 'Dune Part Two', year: 2024 },
  { type: 'movie', title: 'Oppenheimer', year: 2023 },
  { type: 'series', title: 'Breaking Bad', year: 2008, season: 1, episode: 2 },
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

async function getJson(url, extraHeaders = {}) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': UA, accept: 'application/json', ...extraHeaders },
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    return { ok: false, verdict: 'sin-conexion', detail: err?.message || String(err), ms: Date.now() - started };
  }
  const ms = Date.now() - started;
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const isHtml = /<html/i.test(text.slice(0, 300));
    return { ok: false, status: res.status, ms, verdict: isHtml ? 'waf-bloqueo' : 'http-error', snippet: text.slice(0, 100).replace(/\s+/g, ' ') };
  }
  try {
    return { ok: true, status: res.status, ms, body: JSON.parse(text) };
  } catch {
    return { ok: false, status: res.status, ms, verdict: 'no-json', snippet: text.slice(0, 100).replace(/\s+/g, ' ') };
  }
}

async function postJson(url, payload) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    return { ok: false, verdict: 'sin-conexion', detail: err?.message || String(err), ms: Date.now() - started };
  }
  const ms = Date.now() - started;
  const text = await res.text().catch(() => '');
  if (!res.ok) return { ok: false, status: res.status, ms, verdict: 'http-error', snippet: text.slice(0, 100).replace(/\s+/g, ' ') };
  try {
    return { ok: true, status: res.status, ms, body: JSON.parse(text) };
  } catch {
    return { ok: false, status: res.status, ms, verdict: 'no-json' };
  }
}

async function discoverDomain() {
  const r = await getJson(`${H5_API}/wefeed-h5api-bff/media-player/get-domain`, { 'X-Client-Type': 'h5' });
  if (r.ok && typeof r.body?.data === 'string') return r.body.data.replace(/\/+$/, '');
  return DEFAULT_DOMAIN;
}

async function searchSubject(media) {
  const r = await postJson(`${H5_API}/wefeed-h5api-bff/subject/search`, { keyword: media.title, perPage: 10, page: 1 });
  if (!r.ok) return { error: r };
  const items = r.body?.data?.items || [];
  if (!items.length) return { error: { verdict: 'sin-resultados', status: r.status, ms: r.ms } };
  // Prefer an item whose title matches and (for movies) whose subjectType is movie.
  const wantType = media.type === 'series' ? 2 : 1;
  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const scored = items
    .map((it) => {
      let score = 0;
      if (norm(it.title) === norm(media.title)) score += 4;
      else if (norm(it.title).includes(norm(media.title))) score += 2;
      if (it.subjectType === wantType || it.type === wantType) score += 2;
      if (media.year && String(it.releaseDate || '').startsWith(String(media.year))) score += 2;
      return { it, score };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored[0].it;
  return {
    status: r.status,
    ms: r.ms,
    detailPath: best.detailPath || null,
    subjectId: best.subjectId || best.id || null,
    matchedTitle: best.title || null,
    resultCount: items.length,
  };
}

async function fetchSubjectId(detailPath, fallback) {
  if (fallback) return String(fallback);
  const r = await getJson(`${H5_API}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`);
  if (!r.ok) return null;
  const d = r.body?.data || {};
  return String(d.subjectId || d.subject?.subjectId || d.resource?.id || '') || null;
}

async function fetchPlay(domain, subjectId, detailPath, se, ep) {
  const url = `${domain}/wefeed-h5api-bff/subject/play?subjectId=${subjectId}&se=${se}&ep=${ep}&detailPath=${encodeURIComponent(detailPath)}`;
  return getJson(url, {
    referer: `${domain}/spa/videoPlayPage/movies/${detailPath}`,
    'x-client-info': CLIENT_INFO,
    cookie: CLIENT_COOKIE,
  });
}

async function fetchCaptions(subjectId, streamId, detailPath) {
  const url = `${H5_API}/wefeed-h5api-bff/subject/caption?subjectId=${subjectId}&id=${streamId}&detailPath=${encodeURIComponent(detailPath)}`;
  const r = await getJson(url, { 'x-client-info': CLIENT_INFO, cookie: CLIENT_COOKIE });
  if (!r.ok) return [];
  return r.body?.data?.subtitles || [];
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  } else {
    console.log(message);
  }
}

async function probeSample(media, domain) {
  const search = await searchSubject(media);
  if (search.error) return { verdict: search.error.verdict || 'busqueda-fallida', status: search.error.status, ms: search.error.ms };
  if (!search.detailPath) return { verdict: 'sin-detailpath', status: search.status, ms: search.ms, matchedTitle: search.matchedTitle };

  const subjectId = await fetchSubjectId(search.detailPath, search.subjectId);
  if (!subjectId) return { verdict: 'sin-subjectid', status: search.status, matchedTitle: search.matchedTitle };

  const se = media.type === 'series' ? media.season : 0;
  const ep = media.type === 'series' ? media.episode : 0;
  const play = await fetchPlay(domain, subjectId, search.detailPath, se, ep);
  if (!play.ok) return { verdict: play.verdict, status: play.status, ms: play.ms, matchedTitle: search.matchedTitle };

  const data = play.body?.data || {};
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const resolutions = [...new Set(streams.map((s) => s.resolutions).filter(Boolean))].sort((a, b) => b - a);
  const formats = [...new Set(streams.map((s) => s.format).filter(Boolean))];
  const maxRes = Math.max(0, ...resolutions.map((r) => parseInt(r, 10) || 0));
  const has4K = maxRes >= 2160;

  let subtitleLangs = [];
  if (streams[0]?.id) {
    const subs = await fetchCaptions(subjectId, streams[0].id, search.detailPath);
    subtitleLangs = [...new Set(subs.map((s) => s.lan || s.lanName).filter(Boolean))].slice(0, 12);
  }

  return {
    verdict: streams.length ? (has4K ? 'api-ok-4k' : 'api-ok') : 'api-sin-streams',
    status: play.status,
    ms: play.ms,
    matchedTitle: search.matchedTitle,
    streamCount: streams.length,
    resolutions,
    formats,
    maxRes,
    has4K,
    hasResource: data.hasResource,
    maxResolutionConfig: data.playConfig?.maxResolution,
    streamHost: streams[0]?.url ? hostOf(streams[0].url) : null,
    subtitleLangs,
  };
}

async function main() {
  const domain = await discoverDomain();
  const lines = [
    '### MovieBox — sondeo en vivo (GitHub Actions)',
    '',
    `H5 API: \`${H5_API}\` · Play domain: \`${domain}\``,
    '',
    '| Muestra | HTTP | Veredicto | Streams | Resoluciones | Formatos | 4K | Subs | ms |',
    '| --- | ---: | --- | ---: | --- | --- | --- | --- | ---: |',
  ];
  let reachable = false;
  let any4K = false;

  for (const media of samples) {
    const r = await probeSample(media, domain);
    if (r.status === 200 && ['api-ok', 'api-ok-4k', 'api-sin-streams'].includes(r.verdict)) reachable = true;
    if (r.has4K) any4K = true;

    lines.push(
      `| ${label(media)}${r.matchedTitle ? ` → ${r.matchedTitle}` : ''} | ${r.status ?? '-'} | ${r.verdict} | ${r.streamCount ?? 0} | ${(r.resolutions || []).join(', ') || '-'} | ${(r.formats || []).join(', ') || '-'} | ${r.has4K ? '✅' : '—'} | ${(r.subtitleLangs || []).join(', ') || '-'} | ${r.ms ?? '-'} |`,
    );
    annotate(
      r.has4K ? 'notice' : 'warning',
      `MovieBox / ${label(media)}: ${r.verdict}, HTTP ${r.status ?? '-'}, ${r.streamCount ?? 0} streams, maxRes=${r.maxRes || 0}, 4K=${r.has4K ? 'yes' : 'no'}`,
    );
  }

  lines.push('');
  if (any4K) lines.push('✅ MovieBox entregó 2160p (4K) desde el runner: viable como fuente 4K + audio original desde datacenter.');
  else if (reachable) lines.push('🟡 MovieBox es alcanzable y devolvió streams, pero sin 2160p en estas muestras (puede depender del título/región).');
  else lines.push('⛔ MovieBox no es alcanzable desde el runner (bloqueo datacenter o timeout).');

  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);

  process.exitCode = reachable ? 0 : 1;
}

await main();
