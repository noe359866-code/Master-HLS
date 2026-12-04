import { buildBrowserHeaders, fetchJson, fetchText } from '../src/utils/http.js';

/* Minimal single-shot vidlink probe, crash-proof: always emit annotations so
 * the verdict is readable even when a fetch throws (e.g. HTTP 429). */
function note(msg) {
  if (!process.env.GITHUB_ACTIONS) return console.log(msg);
  console.log(`::notice::${String(msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return '-'; } };

async function main() {
  const tmdbId = 27205; // Inception (had 2160p previously)
  const H = buildBrowserHeaders({ Referer: 'https://vidlink.pro/', Origin: 'https://vidlink.pro' });
  let id;
  try {
    const enc = await fetchJson(`https://enc-dec.app/api/enc-vidlink?text=${tmdbId}`, { headers: H, timeoutMs: 9000, retries: 1 });
    id = enc?.data?.result;
    note(`enc status=${enc?.status} id=${id ? 'ok' : 'no'}`);
  } catch (e) { note(`enc ERROR ${String(e?.message || e).slice(0, 80)}`); }
  if (!id) return;

  let stream = {};
  try {
    const res = await fetchText(`https://vidlink.pro/api/b/movie/${id}`, { headers: H, timeoutMs: 10000, retries: 1 });
    let data; try { data = JSON.parse(res.text); } catch { data = {}; }
    stream = data?.stream || {};
    note(`api status=${res.status} qualities=[${Object.keys(stream.qualities || {}).join(',')}] headers=${JSON.stringify(stream.headers || {})}`);
  } catch (e) { note(`api ERROR ${String(e?.message || e).slice(0, 80)}`); }

  const qualities = stream.qualities || {};
  const topKey = Object.keys(qualities).find((k) => /2160|4k/i.test(k)) || Object.keys(qualities).sort((a, b) => (Number(b) || 0) - (Number(a) || 0))[0];
  const topUrl = typeof qualities[topKey] === 'string' ? qualities[topKey] : qualities[topKey]?.url;
  note(`topKey=${topKey || '-'} videoHost=${hostOf(topUrl)}`);
  if (topUrl) {
    try {
      const vr = await fetchText(topUrl, {
        headers: buildBrowserHeaders({ ...(stream.headers || {}), Referer: 'https://vidlink.pro/', Origin: 'https://vidlink.pro', Range: 'bytes=0-2047' }),
        timeoutMs: 12000, retries: 0, maxBytes: 8192,
      });
      note(`video HTTP=${vr.status} ok=${vr.ok} bytes=${vr.text ? vr.text.length : 0} error=${vr.error || '-'}`);
    } catch (e) { note(`video ERROR ${String(e?.message || e).slice(0, 100)}`); }
  }
}

await main();
