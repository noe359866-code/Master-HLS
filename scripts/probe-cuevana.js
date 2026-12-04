// Live Cuevana3.eu probe (GitHub Actions runner egress).
// Cuevana3.eu is a Next.js site whose movie/episode pages embed __NEXT_DATA__ with
// pageProps.thisMovie.videos / pageProps.episode.videos grouped by language
// (latino / spanish / english). Each video.result is an intermediate player URL
// that, when fetched, exposes `var url = '<real embed>'` (streamwish/vidhide/voe/
// filemoon) — all supported by the addon's extractors. This probe confirms the
// pages + player load from a datacenter host and reports the real structure.
//
// Reports bounded diagnostics only (slugs, languages, hosts, counts) — no full URLs.
import { appendFile } from 'node:fs/promises';

const BASE = process.env.CUEVANA_BASE || 'https://www.cuevana3.eu';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
};

// Candidate slugs (TMDB es-ES title normalized, no year). We discover the real
// format from the homepage links too.
const movieSlugs = ['origen', 'inception', 'matrix', 'the-matrix', 'interstellar', 'el-origen', 'john-wick-4', 'dune'];
const episodeSlugs = ['breaking-bad-temporada-1-episodio-1', 'breaking-bad-temporada-1-episodio-2'];

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '?';
  }
}
function isChallenge(status, body) {
  return status === 403 || status === 503 || /just a moment|checking your browser|challenge-platform|cf-chl/i.test(body.slice(0, 3000));
}

async function get(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    const body = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, ms: Date.now() - started, body, finalUrl: res.url, challenge: isChallenge(res.status, body) };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - started, body: '', error: (err?.message || String(err)).slice(0, 80) };
  }
}

function nextData(html) {
  // Next.js __NEXT_DATA__ script
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
  if (m) {
    try {
      return JSON.parse(m[1]);
    } catch {}
  }
  // Fallback: inline {"props":{"pageProps":...}}
  const idx = html.indexOf('{"props":{"pageProps":');
  if (idx >= 0) {
    const slice = html.slice(idx);
    const end = slice.indexOf('</script>');
    try {
      return JSON.parse(end > 0 ? slice.slice(0, end) : slice);
    } catch {}
  }
  return null;
}

function videosOf(data, type) {
  const pp = data?.props?.pageProps || {};
  const node = type === 'movie' ? pp.thisMovie : pp.episode;
  return node?.videos || null;
}

async function resolvePlayer(resultUrl) {
  const r = await get(resultUrl);
  if (!r.ok || r.challenge) return { host: hostOf(resultUrl), verdict: r.challenge ? 'player-cloudflare' : `player-http-${r.status}`, realHost: null };
  const m = r.body.match(/var url = '([^']+)'/) || r.body.match(/var url = "([^"]+)"/);
  if (m) return { host: hostOf(resultUrl), verdict: 'player-ok', realHost: hostOf(m[1]), realKind: /streamwish|hlswish|wish/.test(m[1]) ? 'streamwish' : /vidhide|filelions|luluvdo/.test(m[1]) ? 'vidhide' : /voe/.test(m[1]) ? 'voe' : /filemoon/.test(m[1]) ? 'filemoon' : 'other' };
  // maybe the result is already a direct embed
  if (/streamwish|vidhide|voe|filemoon/.test(resultUrl)) return { host: hostOf(resultUrl), verdict: 'direct-embed', realHost: hostOf(resultUrl) };
  return { host: hostOf(resultUrl), verdict: 'player-sin-url', realHost: null };
}

async function probePage(type, slug) {
  const url = type === 'movie' ? `${BASE}/ver-pelicula/${slug}` : `${BASE}/episodio/${slug}`;
  const r = await get(url);
  if (r.error) return { slug, verdict: 'dead', detail: r.error };
  if (r.challenge) return { slug, verdict: 'cloudflare', status: r.status };
  if (!r.ok) return { slug, verdict: `http-${r.status}`, status: r.status };
  const data = nextData(r.body);
  if (!data) return { slug, verdict: 'sin-next-data', status: r.status, bytes: r.body.length };
  const videos = videosOf(data, type);
  if (!videos) {
    const pp = data?.props?.pageProps || {};
    return { slug, verdict: 'sin-videos', status: r.status, keys: Object.keys(pp).slice(0, 8) };
  }
  const langs = Object.keys(videos).filter((k) => Array.isArray(videos[k]) && videos[k].length);
  const counts = langs.map((l) => `${l}:${videos[l].length}`).join(',');
  // Resolve up to 2 players (first latino, first spanish/english) to confirm the chain.
  const probes = [];
  for (const lang of langs.slice(0, 2)) {
    const first = videos[lang].find((v) => v?.result);
    if (first) probes.push({ lang, ...(await resolvePlayer(first.result)) });
  }
  return { slug, verdict: 'ok', status: r.status, langs, counts, probes, finalUrl: r.finalUrl };
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  else console.log(message);
}

async function main() {
  const lines = ['### Cuevana3.eu — sondeo en vivo (GitHub Actions)', '', `Base: \`${BASE}\``, ''];
  // Discover real movie slug format from homepage links.
  const home = await get(BASE);
  const slugSamples = [...new Set((home.body.match(/\/ver-pelicula\/[a-z0-9-]+/gi) || []).map((s) => s.replace('/ver-pelicula/', '')))].slice(0, 6);
  lines.push(`Home: HTTP ${home.status}, ${home.body.length}B, challenge=${home.challenge}. Slugs de ejemplo: ${slugSamples.join(', ') || '-'}`, '');
  annotate('notice', `Cuevana3 home: HTTP ${home.status}, ${home.body.length}B, slugs=[${slugSamples.join(', ')}]`);

  const tried = new Set();
  const results = [];
  for (const slug of [...slugSamples.slice(0, 3), ...movieSlugs]) {
    if (tried.has(slug)) continue;
    tried.add(slug);
    const r = await probePage('movie', slug);
    results.push(r);
    if (r.verdict === 'ok') break; // one working movie is enough to confirm the chain
  }
  for (const slug of episodeSlugs) {
    const r = await probePage('series', slug);
    results.push(r);
    if (r.verdict === 'ok') break;
  }

  lines.push('| Tipo | Slug | Veredicto | Idiomas (n) | Players |', '| --- | --- | --- | --- | --- |');
  let anyOk = false;
  for (const r of results) {
    const type = episodeSlugs.includes(r.slug) ? 'serie' : 'peli';
    const players = (r.probes || []).map((p) => `${p.lang}:${p.verdict}→${p.realHost || '?'}${p.realKind ? `(${p.realKind})` : ''}`).join('; ');
    lines.push(`| ${type} | ${r.slug} | ${r.verdict}${r.detail ? ` (${r.detail})` : ''}${r.keys ? ` keys=${r.keys.join('/')}` : ''} | ${r.counts || '-'} | ${players || '-'} |`);
    if (r.verdict === 'ok') anyOk = true;
    annotate(r.verdict === 'ok' ? 'notice' : 'warning', `Cuevana3 ${type} ${r.slug}: ${r.verdict} [HTTP ${r.status ?? '-'}] idiomas=[${r.counts || '-'}] players=[${players || '-'}]${r.keys ? ` keys=${r.keys.join('/')}` : ''}`);
  }
  lines.push('', anyOk ? '✅ Cuevana3.eu resolvió la cadena página→player→embed desde el runner: viable como proveedor.' : '🟡/⛔ No se confirmó la cadena completa desde el runner.');
  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = anyOk ? 0 : 1;
}

await main();
