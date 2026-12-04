// Live Youplex probe meant to run from a GitHub Actions runner (unrestricted egress).
// It answers one question: can a datacenter host reach the Youplex scraper backend and
// get 4K sources, or does the upstream WAF block non-browser clients?
//
// Reports bounded diagnostics only (status, source counts, qualities, stream hosts) —
// never full stream URLs or signing tokens.
import { appendFile } from 'node:fs/promises';
import { buildBrowserHeaders } from '../src/utils/http.js';
import { decryptYouplexPayload, resolveYouplexStreams, youplexScrapeUrl } from '../src/providers/youplex.js';

const API_URL = process.env.YOUPLEX_API_URL || 'https://api.youplex.site';
const BASE_URL = process.env.YOUPLEX_BASE_URL || 'https://www.youplex.site';

const samples = [
  { type: 'movie', tmdbId: '27205', title: 'Inception', year: 2010, imdbId: 'tt1375666' },
  { type: 'movie', tmdbId: '550', title: 'Fight Club', year: 1999, imdbId: 'tt0137523' },
  { type: 'series', tmdbId: '1396', title: 'Breaking Bad', year: 2008, season: 1, episode: 2, imdbId: 'tt0903747' },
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

async function rawProbe(media) {
  const url = youplexScrapeUrl(media, { apiUrl: API_URL });
  if (!url) return { verdict: 'url-invalida' };
  const started = Date.now();
  let res;
  try {
    res = await fetch(url, {
      headers: buildBrowserHeaders({ Accept: 'application/json', Referer: `${BASE_URL}/`, Origin: BASE_URL }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    return { verdict: 'sin-conexion', detail: err?.message || String(err), ms: Date.now() - started };
  }
  const ms = Date.now() - started;
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text().catch(() => '');
  const info = { status: res.status, ms };

  if (!res.ok) {
    const isHtml = /text\/html/i.test(contentType) || /<html/i.test(text.slice(0, 300));
    return { ...info, verdict: isHtml ? 'waf-bloqueo' : 'http-error', snippet: text.slice(0, 100).replace(/\s+/g, ' ') };
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ...info, verdict: 'no-json', snippet: text.slice(0, 100).replace(/\s+/g, ' ') };
  }
  const wasEncrypted = Boolean(payload?.encrypted);
  payload = decryptYouplexPayload(payload);
  if (!payload) return { ...info, verdict: 'descifrado-fallido', wasEncrypted };
  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  const qualities = [...new Set(sources.map((s) => s.quality || s.qualityKey || '?'))];
  return {
    ...info,
    verdict: payload.success && sources.length ? 'api-ok' : 'api-sin-sources',
    wasEncrypted,
    sourceCount: sources.length,
    qualities,
    error: payload.error || null,
  };
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  } else {
    console.log(message);
  }
}

async function main() {
  const lines = [
    '### Youplex — sondeo en vivo (GitHub Actions)',
    '',
    `Backend: \`${API_URL}\` · Frontend: \`${BASE_URL}\``,
    '',
    '| Muestra | HTTP | Veredicto | Sources | Calidades | Cifrado | ms |',
    '| --- | ---: | --- | ---: | --- | --- | ---: |',
  ];
  let reachable = false;
  let anySources = false;

  for (const media of samples) {
    const raw = await rawProbe(media);
    if (raw.status === 200 && ['api-ok', 'api-sin-sources'].includes(raw.verdict)) reachable = true;
    if (raw.verdict === 'api-ok') anySources = true;

    // Only run the real resolver when the API actually answered, to confirm the 4K/SUB
    // mapping on live data (a blocked endpoint would just fail the same way again).
    let resolved = [];
    if (raw.verdict === 'api-ok') {
      try {
        resolved = await resolveYouplexStreams(media, {
          youplexApiUrl: API_URL,
          youplexBaseUrl: BASE_URL,
          providerTimeoutMs: 20_000,
        });
      } catch {
        resolved = [];
      }
    }

    lines.push(
      `| ${label(media)} | ${raw.status ?? '-'} | ${raw.verdict}${raw.error ? ` (${raw.error})` : ''} | ${raw.sourceCount ?? 0} | ${(raw.qualities || []).join(', ') || '-'} | ${raw.wasEncrypted ? 'sí' : 'no'} | ${raw.ms ?? '-'} |`,
    );
    annotate(
      raw.verdict === 'api-ok' ? 'notice' : 'warning',
      `Youplex / ${label(media)}: ${raw.verdict}, HTTP ${raw.status ?? '-'}, ${raw.sourceCount ?? 0} sources, resolver 4K=${resolved.length}`,
    );
    if (resolved.length) {
      const sample = resolved.slice(0, 3).map((s) => `${s.quality}/${s.format}@${hostOf(s.url)}`).join(', ');
      lines.push(`| ↳ resolver 4K/SUB | | ${resolved.length} streams | | ${sample} | | |`);
    }
  }

  lines.push('');
  if (anySources) lines.push('✅ El backend entregó sources desde el runner: la ruta directa es viable desde datacenter.');
  else if (reachable) lines.push('🟡 La API es alcanzable desde el runner pero no devolvió sources para estas muestras (revisar títulos/proveedores).');
  else lines.push('⛔ El backend no es alcanzable desde el runner (WAF/bloqueo datacenter o timeout).');

  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);

  // Signal reachability in the job status: red only when the API is unreachable/blocked.
  process.exitCode = reachable ? 0 : 1;
}

await main();
