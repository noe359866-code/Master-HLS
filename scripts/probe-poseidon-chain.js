// Minimal PoseidonHD2 SERIES structure dump (movie chain already confirmed):
// thisSerie.seasons[].episodes[].url.slug + episode page videos. Few logs to avoid
// the GitHub annotation cap. Bounded diagnostics only.
import { appendFile } from 'node:fs/promises';

const BASE = 'https://www.poseidonhd2.co';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const H = { 'User-Agent': UA, Accept: 'text/html,*/*;q=0.8', 'Accept-Language': 'es-ES,es;q=0.9' };
const trunc = (u) => { try { const x = new URL(u); return `${x.host}${x.pathname.slice(0, 30)}`; } catch { return String(u).slice(0, 50); } };

async function get(url) {
  try {
    const res = await fetch(url, { headers: H, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    return { ok: res.ok, status: res.status, body: await res.text().catch(() => ''), finalUrl: res.url };
  } catch (e) { return { ok: false, status: 0, body: '', error: (e?.message || '').slice(0, 60) }; }
}
function nextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
  if (m) { try { return JSON.parse(m[1]); } catch {} }
  return null;
}
const log = (s) => { if (process.env.GITHUB_ACTIONS) console.log(`::notice::${s.replace(/%/g, '%25').replace(/\n/g, '%0A')}`); else console.log(s); };

async function main() {
  const out = [];
  const push = (s) => { out.push(s); log(s); };
  const ss = await get(`${BASE}/search?q=Breaking%20Bad`);
  const slink = (ss.body.match(/\/serie\/\d+\/[a-z0-9-]+/i) || [])[0];
  if (!slink) { push(`SERIE sin-link HTTP ${ss.status} ${ss.body.length}B`); return; }
  const spage = await get(`${BASE}${slink}`);
  const serie = nextData(spage.body)?.props?.pageProps?.thisSerie;
  const seasons = serie?.seasons || [];
  push(`SERIE=${slink} seasons=${seasons.length} serieKeys=${Object.keys(serie || {}).slice(0, 12).join(',')}`);
  const s1 = seasons.find((x) => Number(x.number) === 1) || seasons[0];
  const ep1 = (s1?.episodes || []).find((e) => Number(e.number) === 1) || (s1?.episodes || [])[0];
  if (!ep1) { push(`S1 sin episodios; seasonKeys=${Object.keys(s1 || {}).join(',')}`); return; }
  push(`EP1 number=${ep1.number} slug=${ep1.url?.slug} epKeys=${Object.keys(ep1).slice(0, 12).join(',')}`);
  const epSlug = String(ep1.url?.slug || '').replace('seasons', 'temporada').replace('episodes', 'episodio').replace('series/', 'serie/').replace(/^\//, '');
  const epage = await get(`${BASE}/${epSlug}`);
  const evideos = nextData(epage.body)?.props?.pageProps?.episode?.videos;
  push(`EPpage /${epSlug} HTTP ${epage.status} videos=${evideos ? Object.keys(evideos).map((k) => `${k}:${evideos[k]?.length}`).join(',') : 'none'} final=${trunc(epage.finalUrl)}`);
  if (evideos) {
    const lang = Object.keys(evideos).find((k) => evideos[k]?.length);
    const v = evideos[lang]?.find((x) => x?.result);
    if (v) push(`EPvideo lang=${lang} cyberlocker=${v.cyberlocker} result=${trunc(v.result)}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Poseidon series\n\n${out.join('\n')}\n`);
}
await main();
