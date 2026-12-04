// Decisive single-embed chain dump for PoseidonHD2: shows the real `result` and
// `var url` values (host + path, IDs truncated), whether an r.php POST is needed,
// and the final embed host. Bounded diagnostics only.
import { appendFile } from 'node:fs/promises';

const BASE = 'https://www.poseidonhd2.co';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const H = { 'User-Agent': UA, Accept: 'text/html,*/*;q=0.8', 'Accept-Language': 'es-ES,es;q=0.9' };
const trunc = (u) => { try { const x = new URL(u); return `${x.host}${x.pathname.slice(0, 24)}${x.search ? '?…' : ''}`; } catch { return String(u).slice(0, 40); } };

async function get(url, opts = {}) {
  try {
    const res = await fetch(url, { headers: H, redirect: 'follow', signal: AbortSignal.timeout(20_000), ...opts });
    return { ok: res.ok, status: res.status, body: await res.text().catch(() => ''), finalUrl: res.url };
  } catch (e) { return { ok: false, status: 0, body: '', error: (e?.message || '').slice(0, 60) }; }
}
function nextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
  if (m) { try { return JSON.parse(m[1]); } catch {} }
  return null;
}

async function main() {
  const out = [];
  const log = (s) => { out.push(s); if (process.env.GITHUB_ACTIONS) console.log(`::notice::${s.replace(/%/g, '%25').replace(/\n/g, '%0A')}`); else console.log(s); };
  // Decisive: does PoseidonHD2 expose the shared /wp-api/v1 JSON protocol (like Cuevana3)?
  for (const apiBase of [`${BASE}/wp-api/v1`, `https://api.poseidonhd2.co/wp-api/v1`]) {
    const u = `${apiBase}/search?${new URLSearchParams({ q: 'Inception', page: '1', postType: 'any', postsPerPage: '24' })}`;
    const r = await get(u, { headers: { ...H, Accept: 'application/json', Referer: `${BASE}/` } });
    let posts = null;
    try { posts = JSON.parse(r.body)?.data?.posts; } catch {}
    log(`WP-API ${trunc(apiBase)} HTTP ${r.status} ${r.body.length}B posts=${Array.isArray(posts) ? posts.length : 'no-json'} :: ${r.body.replace(/\s+/g, ' ').slice(0, 120)}`);
    if (Array.isArray(posts) && posts.length) {
      const p = posts[0];
      log(`WP-API post0 keys=${Object.keys(p).slice(0, 12).join(',')} _id=${p._id} title=${p.title} type=${p.type || p.postType}`);
      const pl = await get(`${apiBase}/player?postId=${encodeURIComponent(p._id)}`, { headers: { ...H, Accept: 'application/json', Referer: `${BASE}/` } });
      let embeds = null;
      try { embeds = JSON.parse(pl.body)?.data?.embeds; } catch {}
      log(`WP-API player HTTP ${pl.status} embeds=${Array.isArray(embeds) ? embeds.length : 'no-json'} :: ${Array.isArray(embeds) ? embeds.slice(0, 3).map((e) => `${e.language || e.lang || '?'}:${trunc(e.url || '')}`).join(' | ') : pl.body.slice(0, 100)}`);
      break;
    }
  }
  const s = await get(`${BASE}/search?q=Inception`);
  const link = (s.body.match(/\/pelicula\/\d+\/[a-z0-9-]+/i) || [])[0];
  if (!link) { log(`sin-link search HTTP ${s.status}`); return; }
  const page = await get(`${BASE}${link}`);
  const data = nextData(page.body);
  const videos = data?.props?.pageProps?.thisMovie?.videos;
  if (!videos) { log('sin-videos'); return; }
  const lang = Object.keys(videos).find((k) => videos[k]?.length);
  const v = videos[lang].find((x) => x?.result);
  log(`movie=${link} lang=${lang} cyberlocker=${v.cyberlocker} quality=${v.quality}`);
  log(`result=${trunc(v.result)}`);
  const player = await get(v.result);
  log(`player HTTP ${player.status} ${player.body.length}B final=${trunc(player.finalUrl)}`);
  const allUrls = [...player.body.matchAll(/var\s+url\s*=\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  log(`var-url-matches=${allUrls.length}: ${allUrls.map((u) => (/^https?:/.test(u) ? trunc(u) : `REL(${u.slice(0, 30)})`)).join(' | ')}`);
  const around = player.body.indexOf('var url');
  if (around >= 0) log(`ctx=${player.body.slice(around, around + 160).replace(/\s+/g, ' ')}`);
  const rphp = player.body.match(/r\.php|fs\.poseidon|\/api\/|fetch\(|\.post\(/gi);
  log(`chain-markers=${[...new Set(rphp || [])].join(',') || 'none'}`);
  // If var url is relative, try the r.php POST.
  const first = allUrls[0];
  if (first && !/^https?:/.test(first)) {
    const post = await get(`${BASE}/r.php`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(first)}` });
    log(`r.php POST HTTP ${post.status} ${post.body.length}B :: ${post.body.replace(/\s+/g, ' ').slice(0, 160)}`);
  } else if (first && /fs\.poseidon/i.test(first)) {
    const hid = (first.match(/\?h=([A-Za-z0-9]+)/) || [])[1];
    const post = await get(`https://fs.poseidonhd2.co/r.php`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `h=${hid}` });
    log(`fs.r.php POST HTTP ${post.status} ${post.body.length}B :: ${post.body.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  // Decisive: fetch the real embed with the CORRECT referer (the player page) and dump it.
  if (first && /^https?:/.test(first)) {
    for (const ref of [player.finalUrl, `${BASE}/`]) {
      const e = await get(first, { headers: { ...H, Referer: ref } });
      const media = (e.body.match(/https?:\/\/[^'"\s]+\.m3u8[^'"\s]*|https?:\/\/[^'"\s]+\.mp4[^'"\s]*|eval\(function\(p,a,c,k,e,d\)/gi) || []).length;
      log(`embed ref=${trunc(ref)} HTTP ${e.status} ${e.body.length}B final=${trunc(e.finalUrl)} media=${media} :: ${e.body.replace(/\s+/g, ' ').slice(0, 220)}`);
    }
  }
  // Series structure: thisSerie.seasons[].episodes[].url.slug + episode page videos.
  const ss = await get(`${BASE}/search?q=Breaking%20Bad`);
  const slink = (ss.body.match(/\/serie\/\d+\/[a-z0-9-]+/i) || [])[0];
  if (slink) {
    const spage = await get(`${BASE}${slink}`);
    const sdata = nextData(spage.body);
    const serie = sdata?.props?.pageProps?.thisSerie;
    const seasons = serie?.seasons || [];
    log(`SERIE=${slink} seasons=${seasons.length} keys=${Object.keys(serie || {}).slice(0, 10).join(',')}`);
    const s1 = seasons.find((x) => Number(x.number) === 1) || seasons[0];
    const ep1 = (s1?.episodes || []).find((e) => Number(e.number) === 1) || (s1?.episodes || [])[0];
    if (ep1) {
      log(`EP1 number=${ep1.number} url.slug=${ep1.url?.slug} keys=${Object.keys(ep1).slice(0, 10).join(',')}`);
      const epSlug = String(ep1.url?.slug || '').replace('seasons', 'temporada').replace('episodes', 'episodio').replace('series/', 'serie/');
      const epage = await get(`${BASE}/${epSlug.replace(/^\//, '')}`);
      const edata = nextData(epage.body);
      const evideos = edata?.props?.pageProps?.episode?.videos;
      log(`EP page /${epSlug} HTTP ${epage.status} videos=${evideos ? Object.keys(evideos).map((k) => `${k}:${evideos[k]?.length}`).join(',') : 'none'}`);
    }
  } else {
    log(`SERIE sin-link HTTP ${ss.status}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Poseidon chain\n\n${out.join('\n')}\n`);
}
await main();
