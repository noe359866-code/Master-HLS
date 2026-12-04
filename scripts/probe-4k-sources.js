import { appendFile } from 'node:fs/promises';
import { buildBrowserHeaders, fetchJson, fetchText } from '../src/utils/http.js';
import { extractStreamsFromEmbed } from '../src/extractors/hosts.js';

/* ------------------------------------------------------------------ *\
 * Live 4K-source probe — runs from a GitHub Actions runner (datacenter
 * egress) to test replicable HTTP APIs surfaced by FMHY / P-Stream:
 *   - vidlink.pro : enc-dec.app encrypts the TMDB id, /api/b returns an
 *                   HLS master playlist (+ per-quality files). May carry 2160p.
 *   - primesrc.me : /api/v1/s lists servers, /api/v1/l resolves each to a
 *                   Streamwish/Filemoon/Dood embed the addon can extract.
 * Informational: the job is red only when every API is unreachable.
 * ------------------------------------------------------------------ */

const samples = [
  { title: 'Dune: Part Two', year: 2024, tmdbId: 693134 },
  { title: 'Interstellar', year: 2014, tmdbId: 157336 },
  { title: 'Inception', year: 2010, tmdbId: 27205 },
];

function annotate(level, message) {
  if (!process.env.GITHUB_ACTIONS) return console.log(message);
  console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return u || '?'; } };
const label = (m) => `${m.title} (${m.year})`;

// Parse an HLS master for the top resolution / bandwidth (4K detection).
function parseMaster(text) {
  let maxH = 0;
  let maxBw = 0;
  for (const m of String(text || '').matchAll(/RESOLUTION=\d+x(\d+)/gi)) maxH = Math.max(maxH, Number(m[1]));
  for (const m of String(text || '').matchAll(/BANDWIDTH=(\d+)/gi)) maxBw = Math.max(maxBw, Number(m[1]));
  return { maxH, maxBw, variants: (String(text || '').match(/#EXT-X-STREAM-INF/gi) || []).length };
}

async function probeVidlink(media) {
  const out = { source: 'vidlink', media, status: '-', verdict: 'sin-respuesta', detail: '' };
  try {
    const enc = await fetchJson(`https://enc-dec.app/api/enc-vidlink?text=${media.tmdbId}`, {
      headers: buildBrowserHeaders({ Referer: 'https://vidlink.pro/' }), timeoutMs: 9000, retries: 1,
    });
    const id = enc?.data?.result;
    if (!id) { out.verdict = enc?.ok ? 'cifrado-sin-result' : `cifrado-http-${enc?.status || 'sin-conexion'}`; return out; }
    const res = await fetchText(`https://vidlink.pro/api/b/movie/${id}`, {
      headers: buildBrowserHeaders({ Referer: 'https://vidlink.pro/', Origin: 'https://vidlink.pro' }), timeoutMs: 10000, retries: 1,
    });
    out.status = res.status || 'sin-conexion';
    if (!res.ok || !res.text) { out.verdict = `api-http-${out.status}`; return out; }
    let data; try { data = JSON.parse(res.text); } catch { out.verdict = 'json-invalido'; return out; }
    const stream = data?.stream || {};
    const qualities = stream.qualities ? Object.keys(stream.qualities) : [];
    out.detail = `playlist=${stream.playlist ? hostOf(stream.playlist) : '-'} qualities=[${qualities.join(',') || '-'}] subs=${(stream.captions || []).length}`;
    if (stream.playlist) {
      const pl = await fetchText(stream.playlist, { headers: buildBrowserHeaders(stream.headers || { Referer: 'https://vidlink.pro/' }), timeoutMs: 9000, retries: 0 });
      if (pl.ok && pl.text) {
        const { maxH, maxBw, variants } = parseMaster(pl.text);
        out.detail += ` | master: ${variants} variantes, max=${maxH || '?'}p, bw=${Math.round(maxBw / 1000)}kbps`;
        out.verdict = maxH >= 2160 ? '4K' : maxH > 0 ? `${maxH}p` : 'hls-sin-resolucion';
      } else {
        out.verdict = `playlist-http-${pl.status || 'sin-conexion'}`;
      }
    } else if (qualities.length) {
      out.verdict = qualities.some((q) => /2160|4k/i.test(q)) ? '4K' : `files-${qualities.join('/')}`;
    } else {
      out.verdict = 'sin-stream';
    }
    // Verify the top-quality file actually serves video from a datacenter (range probe).
    const qkeys = Object.keys(stream.qualities || {});
    const topKey = qkeys.find((k) => /2160|4k/i.test(k)) || qkeys.sort((a, b) => (Number(b) || 0) - (Number(a) || 0))[0];
    const topFile = topKey ? stream.qualities[topKey] : null;
    const topUrl = typeof topFile === 'string' ? topFile : topFile?.url;
    if (topUrl) {
      const vr = await fetchText(topUrl, {
        headers: buildBrowserHeaders({ ...(stream.headers || {}), Referer: 'https://vidlink.pro/', Range: 'bytes=0-1023' }),
        timeoutMs: 10000, retries: 0, maxBytes: 4096,
      });
      out.detail += ` | video[${topKey}] HTTP ${vr.status || 'sin-conexion'} bytes=${vr.text ? vr.text.length : 0}`;
      out.videoOk = Boolean(vr.ok);
    }
    const langs = (stream.captions || []).map((c) => c.language).filter(Boolean);
    out.detail += ` | subsLangs=[${[...new Set(langs)].join(',') || '-'}]`;
    out.spanishSubs = langs.some((l) => /span|spa|es\b|es-|latino|castell/i.test(l));
  } catch (e) {
    out.verdict = `error-${String(e?.message || e).slice(0, 40)}`;
  }
  return out;
}

async function probePrimesrc(media) {
  const out = { source: 'primesrc', media, status: '-', verdict: 'sin-respuesta', detail: '' };
  try {
    const res = await fetchJson(`https://primesrc.me/api/v1/s?tmdb=${media.tmdbId}&type=movie`, {
      headers: buildBrowserHeaders({ Referer: 'https://primesrc.me/' }), timeoutMs: 9000, retries: 1,
    });
    out.status = res.status || 'sin-conexion';
    const data = res.data;
    if (!res.ok || !data) { out.verdict = `api-http-${out.status}`; return out; }
    const servers = Array.isArray(data.servers) ? data.servers : [];
    if (!servers.length) { out.verdict = 'sin-servers'; return out; }
    const embeds = [];
    for (const server of servers.slice(0, 4)) {
      if (!server.key) continue;
      const link = await fetchJson(`https://primesrc.me/api/v1/l?key=${encodeURIComponent(server.key)}`, {
        headers: buildBrowserHeaders({ Referer: 'https://primesrc.me/' }), timeoutMs: 8000, retries: 0,
      });
      const url = link?.data?.link || link?.data?.url;
      if (url) embeds.push({ name: server.name, url });
    }
    out.detail = `servers=[${servers.map((s) => s.name).join(',') || '-'}] embeds=[${embeds.map((e) => hostOf(e.url)).join(',') || '-'}]`;
    // Try to resolve the first embed through the addon's host extractors.
    let resolved = 0;
    let topQuality = '';
    for (const e of embeds.slice(0, 2)) {
      const streams = await extractStreamsFromEmbed(e.url, { referer: 'https://primesrc.me/', timeoutMs: 9000 });
      resolved += streams.length;
      for (const s of streams) if (s.quality) topQuality = s.quality;
    }
    out.detail += ` | extraídos=${resolved}${topQuality ? ` (${topQuality})` : ''}`;
    out.verdict = resolved > 0 ? `streams-${resolved}` : embeds.length ? 'embeds-sin-extraer' : 'sin-embeds';
  } catch (e) {
    out.verdict = `error-${String(e?.message || e).slice(0, 40)}`;
  }
  return out;
}

async function main() {
  const runs = [];
  for (const media of samples) {
    runs.push(await probeVidlink(media));
    runs.push(await probePrimesrc(media));
  }

  const lines = ['### Probe de fuentes 4K (vidlink / primesrc) — egress datacenter', '',
    '| Fuente | Muestra | HTTP | Veredicto | Detalle |', '| --- | --- | --- | --- | --- |'];
  for (const r of runs) {
    const good = /4K|streams-|^\d+p$/.test(r.verdict);
    annotate(good ? 'notice' : 'warning', `${r.source} / ${label(r.media)}: ${r.verdict} (HTTP ${r.status}). ${r.detail}`);
    lines.push(`| ${r.source} | ${label(r.media)} | ${r.status} | ${r.verdict} | ${r.detail} |`);
  }

  const any4K = runs.some((r) => r.verdict === '4K');
  const anyStream = runs.some((r) => /4K|streams-|^\d+p$/.test(r.verdict));
  const anyReachable = runs.some((r) => String(r.status) === '200');
  lines.push('');
  if (any4K) lines.push('✅ Al menos una fuente entregó 4K desde el runner.');
  else if (anyStream) lines.push('🟡 Hay fuentes que entregan streams desde el runner (sin 4K confirmado en estas muestras).');
  else if (anyReachable) lines.push('🟠 Las API responden pero no entregaron streams (bloqueo de CDN, cifrado o sin coincidencia).');
  else lines.push('⛔ Ninguna API es alcanzable desde el runner (bloqueo datacenter / timeout).');

  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = anyReachable ? 0 : 1;
}

await main();
