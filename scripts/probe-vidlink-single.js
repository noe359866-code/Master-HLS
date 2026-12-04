import { buildBrowserHeaders, fetchJson, fetchText } from '../src/utils/http.js';

function note(msg) {
  if (!process.env.GITHUB_ACTIONS) return note(msg);
  note(`::notice::${String(msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}

/* Minimal single-shot vidlink probe: one movie, one careful video request,
 * to tell whether the 429 is probe-induced rate-limiting or a CDN block. */
const tmdbId = 27205; // Inception (had 2160p in the previous probe)
const H = buildBrowserHeaders({ Referer: 'https://vidlink.pro/', Origin: 'https://vidlink.pro' });

const enc = await fetchJson(`https://enc-dec.app/api/enc-vidlink?text=${tmdbId}`, { headers: H, timeoutMs: 9000, retries: 1 });
const id = enc?.data?.result;
note('enc status', enc?.status, 'id?', Boolean(id));
if (!id) process.exit(0);

const res = await fetchText(`https://vidlink.pro/api/b/movie/${id}`, { headers: H, timeoutMs: 10000, retries: 1 });
let data; try { data = JSON.parse(res.text); } catch { data = {}; }
const stream = data?.stream || {};
const qualities = stream.qualities || {};
note('api status', res.status, 'qualities', Object.keys(qualities), 'stream.headers', JSON.stringify(stream.headers || {}));
const topKey = Object.keys(qualities).find((k) => /2160|4k/i.test(k)) || Object.keys(qualities).sort((a, b) => (Number(b) || 0) - (Number(a) || 0))[0];
const topUrl = typeof qualities[topKey] === 'string' ? qualities[topKey] : qualities[topKey]?.url;
note('topKey', topKey, 'videoHost', (() => { try { return new URL(topUrl).host; } catch { return '-'; } })());
if (topUrl) {
  // Single careful request with the stream's own headers + a browser range.
  const vr = await fetchText(topUrl, {
    headers: buildBrowserHeaders({ ...(stream.headers || {}), Referer: 'https://vidlink.pro/', Origin: 'https://vidlink.pro', Range: 'bytes=0-2047' }),
    timeoutMs: 12000, retries: 0, maxBytes: 8192,
  });
  note('video HTTP', vr.status, 'ok', vr.ok, 'bytes', vr.text ? vr.text.length : 0, 'error', vr.error || '-');
}
