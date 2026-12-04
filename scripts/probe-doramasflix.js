// Live DoramasFlix probe (GitHub Actions runner egress).
// DoramasFlix (doramasflix.io / .in) is backed by a public GraphQL API (Apollo) at
// user-api.seriesapi.co — no browser WAF. It carries Asian dramas + movies with
// Latino / Español / Subtitulado audio, served via Streamtape/VOE/Vidhide/Streamwish
// embeds (all supported by the addon's extractors). This probe confirms the API
// resolves links from a datacenter host.
//
// Reports bounded diagnostics only (servers, languages, link hosts, counts) — no full URLs.
import { appendFile } from 'node:fs/promises';

const API = process.env.DORAMASFLIX_API || 'https://user-api.seriesapi.co/graphql';
const SITE = 'https://doramasflix.in';
const APP_ID = 'com.asiapp.doramasgo';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LANG_CODES = { 13111: 'Latino', 13109: 'Español', 13113: 'Subtitulado' };
const HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA, Origin: SITE, Referer: `${SITE}/` };

const samples = [
  { type: 'series', title: 'Queen of Tears', season: 1, episode: 1 },
  { type: 'series', title: 'Lovely Runner', season: 1, episode: 1 },
  { type: 'series', title: 'Business Proposal', season: 1, episode: 1 },
  { type: 'movie', title: 'Train to Busan' },
  { type: 'movie', title: 'The Face Reader' },
];

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '?';
  }
}
function langOf(code) {
  return LANG_CODES[parseInt(code, 10)] || `code:${code}`;
}
function decodeBase64(str) {
  try {
    return Buffer.from(str, 'base64').toString('utf8');
  } catch {
    return '';
  }
}
function unwrapEmbedShortener(url) {
  if (!/embedshortener\.|fkplayer\./i.test(String(url || ''))) return null;
  const token = String(url).split('/e/').pop().split(/[?#]/)[0];
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(decodeBase64(parts[1]));
    if (payload?.embed && /^https?:/i.test(payload.embed)) return payload.embed;
    if (payload?.link) {
      const decoded = decodeBase64(payload.link);
      if (/^https?:/i.test(decoded)) return decoded;
    }
  } catch {}
  return null;
}

async function gql(query, variables) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(API, { method: 'POST', headers: HEADERS, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(25_000) });
  } catch (err) {
    return { ok: false, verdict: 'sin-conexion', detail: err?.message || String(err), ms: Date.now() - started };
  }
  const ms = Date.now() - started;
  const text = await res.text().catch(() => '');
  if (!res.ok) return { ok: false, status: res.status, ms, verdict: 'http-error', snippet: text.slice(0, 120).replace(/\s+/g, ' ') };
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, status: res.status, ms, verdict: 'no-json', snippet: text.slice(0, 120).replace(/\s+/g, ' ') };
  }
  if (body.errors?.length) return { ok: false, status: res.status, ms, verdict: 'graphql-error', snippet: body.errors[0].message };
  return { ok: true, status: res.status, ms, data: body.data || {} };
}

async function search(title, type) {
  const field = type === 'movie' ? 'searchFullMovies' : 'searchFullDoramas';
  const dateField = type === 'movie' ? 'release_date' : 'first_air_date';
  const doc = `query ($input: String!) { ${field}(input: $input, perPage: 12) { items { _id slug name name_es original_name ${dateField} } } }`;
  const r = await gql(doc, { input: title });
  if (!r.ok) return { error: r };
  return { items: r.data[field]?.items || [], status: r.status, ms: r.ms };
}

function bestMatch(items, title) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const want = norm(title);
  let best = null;
  let bestScore = -1;
  for (const it of items) {
    const names = [it.name, it.name_es, it.original_name].map(norm);
    let score = 0;
    if (names.some((n) => n === want)) score += 4;
    else if (names.some((n) => n.includes(want) || want.includes(n))) score += 2;
    else continue;
    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  return best;
}

async function linksFor(match, media) {
  if (media.type === 'movie') {
    const doc = `query ($movie_id: ID!) { getMovieLinks(id: $movie_id, app: "${APP_ID}") { links_online { server lang link _id } } }`;
    const r = await gql(doc, { movie_id: match._id });
    return r.ok ? { links: r.data.getMovieLinks?.links_online || [], status: r.status } : { error: r };
  }
  const slug = `${match.slug}-${media.season}x${media.episode}`;
  const epDoc = 'query ($slug: String!) { detailEpisode(filter: { slug: $slug }) { _id slug episode_number season_number } }';
  const ep = await gql(epDoc, { slug });
  if (!ep.ok || !ep.data.detailEpisode?._id) return { error: ep.ok ? { verdict: 'sin-episodio', status: ep.status } : ep };
  const doc = `query ($episode_id: ID!) { getEpisodeLinks(id: $episode_id, app: "${APP_ID}") { links_online { server lang link _id } } }`;
  const r = await gql(doc, { episode_id: ep.data.detailEpisode._id });
  return r.ok ? { links: r.data.getEpisodeLinks?.links_online || [], status: r.status } : { error: r };
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  } else {
    console.log(message);
  }
}

async function probeSample(media) {
  const s = await search(media.title, media.type);
  if (s.error) return { verdict: s.error.verdict || 'busqueda-fallida', status: s.error.status, snippet: s.error.snippet };
  const match = bestMatch(s.items, media.title);
  if (!match) return { verdict: 'sin-coincidencia', status: s.status, resultCount: s.items.length };
  const l = await linksFor(match, media);
  if (l.error) return { verdict: l.error.verdict || 'links-fallido', status: l.error.status, matched: match.name_es || match.name, snippet: l.error.snippet };
  const links = l.links.map((x) => ({ server: x.server, lang: langOf(x.lang), host: hostOf(unwrapEmbedShortener(x.link) || x.link) }));
  const langs = [...new Set(links.map((x) => x.lang))];
  const servers = [...new Set(links.map((x) => x.server))];
  const hosts = [...new Set(links.map((x) => x.host))];
  return { verdict: links.length ? 'api-ok' : 'api-sin-links', status: l.status, matched: match.name_es || match.name, count: links.length, langs, servers, hosts };
}

async function main() {
  const lines = [
    '### DoramasFlix — sondeo en vivo (GitHub Actions)',
    '',
    `API: \`${API}\` · app: \`${APP_ID}\``,
    '',
    '| Muestra | Veredicto | Match | Links | Idiomas | Servidores | Hosts |',
    '| --- | --- | --- | ---: | --- | --- | --- |',
  ];
  let reachable = false;
  let anyLinks = false;
  for (const media of samples) {
    const r = await probeSample(media);
    const label = media.type === 'series' ? `${media.title} S${media.season}E${media.episode}` : media.title;
    if (r.status === 200) reachable = true;
    if (r.count > 0) anyLinks = true;
    lines.push(`| ${label} | ${r.verdict}${r.snippet ? ` (${r.snippet})` : ''} | ${r.matched || '-'} | ${r.count ?? 0} | ${(r.langs || []).join(', ') || '-'} | ${(r.servers || []).join(', ') || '-'} | ${(r.hosts || []).join(', ') || '-'} |`);
    annotate(r.count > 0 ? 'notice' : 'warning', `DoramasFlix / ${label}: ${r.verdict} [HTTP ${r.status ?? '-'}], ${r.count ?? 0} links, idiomas=[${(r.langs || []).join(', ')}], hosts=[${(r.hosts || []).join(', ')}]${r.snippet ? ` :: ${r.snippet}` : ''}`);
  }
  lines.push('');
  if (anyLinks) lines.push('✅ DoramasFlix GraphQL entregó enlaces desde el runner: viable como fuente de doramas/películas asiáticas en Latino/Español/SUB.');
  else if (reachable) lines.push('🟡 La API responde pero no devolvió enlaces para estas muestras.');
  else lines.push('⛔ La API no es alcanzable desde el runner.');
  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = reachable ? 0 : 1;
}

await main();
