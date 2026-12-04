// Live PoseidonHD2 probe (GitHub Actions runner egress).
// PoseidonHD2.co is a Next.js site (same engine family as Cuevana3) whose
// movie/episode pages embed __NEXT_DATA__ with pageProps.thisMovie.videos /
// episode.videos grouped by language; each video has {cyberlocker, result, quality}.
// `result` is a player URL that exposes `var url = '<real embed>'`. Movie URLs carry
// the TMDB id (/pelicula/{tmdbId}/{slug}); search is /search?q={title}. This probe
// confirms the chain AND runs the real addon extractor to prove playable streams.
//
// Reports bounded diagnostics only — slugs, languages, hosts, qualities, counts.
import { appendFile } from 'node:fs/promises';
import { extractStreamsFromEmbed } from '../src/extractors/hosts.js';

const BASE = process.env.POSEIDON_BASE || 'https://www.poseidonhd2.co';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8' };

const movies = [
  { tmdbId: 27205, title: 'Inception', es: 'Origen' },
  { tmdbId: 603, title: 'The Matrix', es: 'Matrix' },
  { tmdbId: 157336, title: 'Interstellar', es: 'Interstellar' },
];
const series = [{ tmdbId: 1396, title: 'Breaking Bad', season: 1, episode: 1 }];

const hostOf = (u) => { try { return new URL(u).host; } catch { return '?'; } };
const isChallenge = (s, b) => s === 403 || s === 503 || /just a moment|checking your browser|challenge-platform|cf-chl/i.test(b.slice(0, 3000));

async function get(url, opts = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(20_000), ...opts });
    const body = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, ms: Date.now() - started, body, finalUrl: res.url, challenge: isChallenge(res.status, body) };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - started, body: '', error: (err?.message || String(err)).slice(0, 80) };
  }
}

function nextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
  if (m) { try { return JSON.parse(m[1]); } catch {} }
  return null;
}

function videosOf(data, type) {
  const pp = data?.props?.pageProps || {};
  const node = type === 'movie' ? pp.thisMovie : pp.episode;
  return { videos: node?.videos || null, pp, node };
}

async function resolvePlayer(resultUrl) {
  const r = await get(resultUrl);
  if (!r.ok || r.challenge) return { verdict: r.challenge ? 'player-cloudflare' : `player-http-${r.status}`, realUrl: null };
  const m = r.body.match(/var url = '([^']+)'/) || r.body.match(/var url = "([^"]+)"/);
  if (m) return { verdict: 'player-ok', realUrl: m[1] };
  if (/streamwish|vidhide|voe|filemoon|streamtape/.test(resultUrl)) return { verdict: 'direct-embed', realUrl: resultUrl };
  return { verdict: 'player-sin-url', realUrl: null };
}

async function probeMovie(m) {
  // Try direct TMDB-id URL first (no slug), then search.
  let url = `${BASE}/pelicula/${m.tmdbId}`;
  let r = await get(url);
  let via = 'tmdb-id';
  if (!r.ok || r.challenge || !nextData(r.body)) {
    const s = await get(`${BASE}/search?q=${encodeURIComponent(m.es || m.title)}`);
    const link = (s.body.match(/\/pelicula\/\d+\/[a-z0-9-]+/i) || [])[0];
    if (link) { url = `${BASE}${link}`; r = await get(url); via = 'search'; }
    else return { title: m.title, verdict: s.challenge ? 'search-cloudflare' : 'sin-link', status: s.status, via: 'search' };
  }
  if (r.challenge) return { title: m.title, verdict: 'cloudflare', status: r.status, via };
  if (!r.ok) return { title: m.title, verdict: `http-${r.status}`, status: r.status, via };
  const data = nextData(r.body);
  if (!data) return { title: m.title, verdict: 'sin-next-data', status: r.status, via, bytes: r.body.length };
  const { videos, pp } = videosOf(data, 'movie');
  if (!videos) return { title: m.title, verdict: 'sin-videos', status: r.status, via, keys: Object.keys(pp).slice(0, 8) };
  const langs = Object.keys(videos).filter((k) => Array.isArray(videos[k]) && videos[k].length);
  const counts = langs.map((l) => `${l}:${videos[l].length}`).join(',');
  // Try ALL embeds across languages; report which servers actually yield streams.
  const extracted = [];
  const players = [];
  const serverTally = {};
  let stubDump = '';
  for (const lang of langs) {
    const langCode = /latino/.test(lang) ? 'LAT' : /spanish|castellano|espan/.test(lang) ? 'CAST' : 'SUB';
    for (const v of videos[lang].slice(0, 4)) {
      if (!v?.result) continue;
      const p = await resolvePlayer(v.result);
      const realHost = hostOf(p.realUrl || v.result);
      serverTally[realHost] = serverTally[realHost] || { tried: 0, ok: 0 };
      serverTally[realHost].tried++;
      if (!p.realUrl) { players.push(`${langCode}:${v.cyberlocker || '?'}→${p.verdict}`); continue; }
      let streams = [];
      let err = '';
      try {
        streams = await extractStreamsFromEmbed(p.realUrl, { referer: `${BASE}/`, language: langCode, timeoutMs: 12_000 });
      } catch (e) { err = (e?.message || String(e)).slice(0, 50); }
      if (streams.length) {
        serverTally[realHost].ok++;
        extracted.push(`${langCode}:${streams.length}×${streams[0].format || '?'}@${streams[0].quality || 'auto'}(${realHost})`);
      } else if (!stubDump) {
        const d = await get(p.realUrl);
        stubDump = `${realHost} HTTP ${d.status} ${d.body.length}B final=${hostOf(d.finalUrl)} :: ${d.body.replace(/\s+/g, ' ').slice(0, 180)}`;
        if (err) stubDump += ` err=${err}`;
      }
    }
  }
  const tally = Object.entries(serverTally).map(([h, t]) => `${h}:${t.ok}/${t.tried}`).join(', ');
  players.push(`tally[${tally}]`);
  if (stubDump) players.push(`stub[${stubDump}]`);
  return { title: m.title, verdict: 'ok', status: r.status, via, slug: r.finalUrl.replace(BASE, ''), counts, players, extracted };
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  else console.log(message);
}

async function main() {
  const lines = ['### PoseidonHD2 — sondeo en vivo (GitHub Actions)', '', `Base: \`${BASE}\``, ''];
  const home = await get(BASE);
  const slugSamples = [...new Set((home.body.match(/\/pelicula\/\d+\/[a-z0-9-]+/gi) || []).map((s) => s))].slice(0, 5);
  lines.push(`Home: HTTP ${home.status}, ${home.body.length}B, challenge=${home.challenge}. Links: ${slugSamples.join(', ') || '-'}`, '');
  annotate('notice', `Poseidon home: HTTP ${home.status}, ${home.body.length}B, links=[${slugSamples.join(', ')}]`);

  const results = [];
  for (const m of movies) {
    const r = await probeMovie(m);
    results.push(r);
    if (r.verdict === 'ok' && r.extracted?.length) break; // one fully-extracted movie confirms the chain
  }

  lines.push('| Película | Veredicto | Vía | Idiomas (n) | Players | Streams reales |', '| --- | --- | --- | --- | --- | --- |');
  let anyExtracted = false;
  for (const r of results) {
    lines.push(`| ${r.title} | ${r.verdict}${r.keys ? ` keys=${r.keys.join('/')}` : ''} | ${r.via || '-'} | ${r.counts || '-'} | ${(r.players || []).join('; ') || '-'} | ${(r.extracted || []).join('; ') || '-'} |`);
    if (r.extracted?.length) anyExtracted = true;
    annotate(r.extracted?.length ? 'notice' : 'warning', `Poseidon ${r.title}: ${r.verdict} [HTTP ${r.status ?? '-'}] via=${r.via} idiomas=[${r.counts || '-'}] players=[${(r.players || []).join('; ')}] streams=[${(r.extracted || []).join('; ')}]${r.keys ? ` keys=${r.keys.join('/')}` : ''}`);
  }
  lines.push('', anyExtracted ? '✅ PoseidonHD2 resolvió página→player→embed→stream real desde el runner: viable como proveedor nuevo.' : '🟡/ No se confirmó extracción completa desde el runner.');
  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = anyExtracted ? 0 : 1;
}

await main();
