// Live FlixLatam diagnostic probe (GitHub Actions runner egress).
// Reviews every layer of the FlixLatam provider against the live site:
//   1. Domain reachability (homepage) — alive vs Cloudflare vs dead.
//   2. Direct /vidurl/{imdb}/ player page — HTTP, Anubis challenge, Embed69 servers.
//   3. embed69.org/f/{imdb}/ mirror — same.
//   4. The real resolveFlixLatamStreams end-to-end — streams, languages, hosts.
// Reports bounded diagnostics only (status, counts, hosts) — no full URLs/keys.
import { appendFile } from 'node:fs/promises';
import { resolveFlixLatamStreams, fetchEmbed69Page } from '../src/providers/flixlatam.js';
import { resolveEmbed69Html, extractAnubisChallenge } from '../src/utils/crypto.js';

const BASE = process.env.FLIXLATAM_BASE_URL || 'https://flixlatam.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const H = { 'User-Agent': UA, Accept: 'text/html,*/*;q=0.8', 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8' };

const samples = [
  { type: 'movie', imdbId: 'tt1375666', title: 'Inception', originalTitle: 'Inception', year: 2010 },
  { type: 'movie', imdbId: 'tt0133093', title: 'Matrix', originalTitle: 'The Matrix', year: 1999 },
  { type: 'movie', imdbId: 'tt10366204', title: 'John Wick 4', originalTitle: 'John Wick: Chapter 4', year: 2023 },
  { type: 'series', imdbId: 'tt0903747', title: 'Breaking Bad', originalTitle: 'Breaking Bad', season: 1, episode: 1, year: 2008 },
];

const hostOf = (u) => { try { return new URL(u).host; } catch { return '?'; } };
const isChallenge = (s, b) => s === 403 || s === 503 || /just a moment|checking your browser|challenge-platform|cf-chl|anubis/i.test(b.slice(0, 4000));

async function raw(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, { headers: H, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    const body = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, ms: Date.now() - started, body, finalUrl: res.url, challenge: isChallenge(res.status, body) };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - started, body: '', error: (err?.message || String(err)).slice(0, 70) };
  }
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  else console.log(message);
}

async function probePlayer(url, referer) {
  const page = await fetchEmbed69Page(url, { referer, timeoutMs: 9000 });
  const anubis = extractAnubisChallenge(page.text || '');
  const servers = page.ok && page.text ? resolveEmbed69Html(page.text, page.url || url) : [];
  const hosts = [...new Set(servers.map((s) => hostOf(s.url)))];
  const langs = [...new Set(servers.map((s) => s.language))];
  return {
    status: page.status,
    ok: page.ok,
    bytes: (page.text || '').length,
    anubis: Boolean(anubis),
    anubisDifficulty: anubis?.difficulty ?? null,
    servers: servers.length,
    hosts,
    langs,
  };
}

async function main() {
  const lines = ['### FlixLatam — revisión en vivo (GitHub Actions)', '', `Base: \`${BASE}\``, ''];

  // 1. Domain reachability.
  const home = await raw(BASE);
  lines.push(`**Dominio:** HTTP ${home.status}, ${home.body.length}B, challenge=${home.challenge}${home.error ? `, error=${home.error}` : ''}, final=${hostOf(home.finalUrl || BASE)}`);
  annotate(home.ok ? 'notice' : 'warning', `FlixLatam dominio ${BASE}: HTTP ${home.status} ${home.body.length}B challenge=${home.challenge}${home.error ? ` err=${home.error}` : ''}`);
  lines.push('', '| Muestra | vidurl (HTTP/anubis/servers) | embed69 (HTTP/anubis/servers) | Resolver real | Idiomas | Hosts |', '| --- | --- | --- | --- | --- | --- |');

  let anyStreams = false;
  let anyServers = false;
  for (const m of samples) {
    const label = m.type === 'series' ? `${m.title} S${m.season}E${m.episode}` : m.title;
    const epSuffix = m.type === 'series' ? `-${m.season}x${String(m.episode).padStart(2, '0')}` : '';
    const vidurl = `${BASE}/vidurl/${m.imdbId}${epSuffix}/`;
    const embed69 = `https://embed69.org/f/${m.imdbId}${epSuffix}/`;

    const v = await probePlayer(vidurl, `${BASE}/`);
    const e = await probePlayer(embed69, `${BASE}/`);
    if (v.servers > 0 || e.servers > 0) anyServers = true;

    let streams = [];
    let err = '';
    try {
      streams = await resolveFlixLatamStreams(m, { flixlatamBaseUrl: BASE, providerTimeoutMs: 16_000 });
    } catch (ex) { err = (ex?.message || String(ex)).slice(0, 70); }
    if (streams.length) anyStreams = true;
    const langs = [...new Set(streams.map((s) => s.language))].join(',') || '-';
    const hosts = [...new Set(streams.map((s) => hostOf(s.url)))].join(',') || '-';
    const fmt = (p) => `${p.status}${p.anubis ? `/anubis(d${p.anubisDifficulty})` : ''}/${p.servers}srv${p.hosts.length ? `[${p.hosts.join(',')}]` : ''}`;

    lines.push(`| ${label} | ${fmt(v)} | ${fmt(e)} | ${streams.length}${err ? ` (err)` : ''} | ${langs} | ${hosts} |`);
    annotate(streams.length ? 'notice' : 'warning', `FlixLatam ${label}: vidurl=${fmt(v)} embed69=${fmt(e)} streams=${streams.length} langs=[${langs}] hosts=[${hosts}]${err ? ` err=${err}` : ''}`);
  }

  lines.push('');
  if (anyStreams) lines.push('✅ FlixLatam resolvió streams reales desde el runner: el proveedor funciona end-to-end.');
  else if (anyServers) lines.push('🟡 FlixLatam descifró servidores Embed69 pero ningún embed final resolvió stream desde el runner (posible reto JS en los hosts de video).');
  else if (home.ok) lines.push('🟠 El dominio responde pero no se obtuvieron servidores Embed69 (¿cambió el cifrado/Anubis o las rutas /vidurl/?).');
  else lines.push('⛔ El dominio no es alcanzable desde el runner (caído o tras WAF).');
  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = anyStreams ? 0 : 1;
}

await main();
