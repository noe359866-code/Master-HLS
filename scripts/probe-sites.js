// Generic reachability triage for candidate provider domains, run from a GitHub
// Actions runner (real datacenter egress, same profile as the Render deploy).
// For each candidate it fetches the homepage with a browser UA and classifies the
// response: live HTML vs Cloudflare challenge vs seizure page vs dead. This tells
// us which sites are worth integrating as server-side scrapers (no browser WAF).
//
// Reports bounded diagnostics only — status, server, content-type, title, flags.
import { appendFile } from 'node:fs/promises';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
  'Upgrade-Insecure-Requests': '1',
};

// Candidate Spanish / Latino streaming sites not yet integrated (or to re-verify).
const candidates = [
  ['cuevana3.eu', 'https://www.cuevana3.eu/'],
  ['cuevana3.ch', 'https://cuevana3.ch/'],
  ['cuevana.is', 'https://cuevana.is/'],
  ['catflix.su', 'https://catflix.su/'],
  ['doramasflix.io', 'https://doramasflix.io/'],
  ['seriespapaya', 'https://seriespapaya.com/'],
  ['repelisplus', 'https://repelisplus.io/'],
  ['repelis.to', 'https://repelis.to/'],
  ['pelispedia', 'https://pelispedia.tv/'],
  ['miradetodo', 'https://miradetodo.net/'],
  ['hackstore', 'https://hackstore.net/'],
  ['poseidonhd2', 'https://poseidonhd2.co/'],
  ['pelisflix', 'https://pelisflix2.foo/'],
  ['pelis24', 'https://pelis24.to/'],
  ['pelismx', 'https://pelismx.net/'],
  ['pelisgratishd', 'https://pelisgratishd.com/'],
  ['fsharetv', 'https://fsharetv.com/'],
  ['wecima', 'https://wecima.tube/'],
];

function classify(status, headers, body) {
  const server = (headers.get('server') || '').toLowerCase();
  const cfMitigated = headers.get('cf-mitigated');
  const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const lower = body.slice(0, 4000).toLowerCase();
  if (cfMitigated || /just a moment|checking your browser|cf-chl|challenge-platform|attention required/i.test(lower)) {
    return { verdict: 'cloudflare', title };
  }
  if (/alliance4creativity|alliance for creativity|seized|incautad|domain.*seizure/i.test(lower)) {
    return { verdict: 'seized', title };
  }
  if (status === 403 || status === 503) return { verdict: `blocked-${status}`, title };
  if (status >= 200 && status < 400 && body.length > 500) return { verdict: 'live', title, server };
  if (status >= 200 && status < 400) return { verdict: 'live-thin', title, server };
  return { verdict: `http-${status}`, title, server };
}

async function probe([name, url]) {
  const started = Date.now();
  try {
    const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    const body = await res.text().catch(() => '');
    const c = classify(res.status, res.headers, body);
    return { name, url, status: res.status, ms: Date.now() - started, bytes: body.length, finalUrl: res.url, ...c };
  } catch (err) {
    return { name, url, verdict: 'dead', detail: (err?.message || String(err)).slice(0, 80), ms: Date.now() - started };
  }
}

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  } else {
    console.log(message);
  }
}

async function main() {
  const results = await Promise.all(candidates.map(probe));
  const lines = [
    '### Triage de alcanzabilidad — candidatos a proveedor (GitHub Actions)',
    '',
    '| Sitio | Veredicto | HTTP | ms | Bytes | Título |',
    '| --- | --- | ---: | ---: | ---: | --- |',
  ];
  const live = [];
  for (const r of results) {
    if (r.verdict === 'live' || r.verdict === 'live-thin') live.push(r.name);
    lines.push(`| ${r.name} | ${r.verdict}${r.detail ? ` (${r.detail})` : ''} | ${r.status ?? '-'} | ${r.ms} | ${r.bytes ?? 0} | ${r.title || '-'} |`);
    annotate(r.verdict === 'live' ? 'notice' : 'warning', `${r.name}: ${r.verdict} [HTTP ${r.status ?? '-'}] ${r.bytes ?? 0}B ${r.title || r.detail || ''}`);
  }
  lines.push('', `✅ Alcanzables como HTML desde el runner: ${live.length ? live.join(', ') : 'ninguno'}.`);
  lines.push('Los marcados `cloudflare`/`blocked`/`seized`/`dead` no sirven como scraper de servidor sin proxy de navegador.');
  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = live.length ? 0 : 1;
}

await main();
