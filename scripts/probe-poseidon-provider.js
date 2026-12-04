// End-to-end validation of the REAL PoseidonHD provider against the live site.
// Runs resolvePoseidonStreams with an observe trace so we can see exactly how far
// the production code gets (search match → detail page videos → player → embed →
// stream) from the runner. The final video embeds are JS-challenged on datacenter
// ASNs, so streams may be 0 here even when the page layer matches; that step
// resolves on the deployment egress (same extractors as Cuevana3).
import { appendFile } from 'node:fs/promises';
import { resolvePoseidonStreams } from '../src/providers/poseidon.js';

const samples = [
  { type: 'movie', tmdbId: '27205', title: 'Origen', originalTitle: 'Inception', year: 2010 },
  { type: 'movie', tmdbId: '603', title: 'Matrix', originalTitle: 'The Matrix', year: 1999 },
  { type: 'series', tmdbId: '1396', title: 'Breaking Bad', originalTitle: 'Breaking Bad', season: 1, episode: 1 },
];

function annotate(level, message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  else console.log(message);
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return '?'; } };

async function main() {
  const lines = ['### PoseidonHD — provider real en vivo (GitHub Actions)', '', '| Muestra | Búsqueda | Ficha (videos) | Streams | Idiomas |', '| --- | --- | --- | ---: | --- |'];
  let pageLayerOk = false;
  for (const media of samples) {
    const stages = [];
    const observe = (e) => stages.push(e);
    let streams = [];
    let err = '';
    try {
      streams = await resolvePoseidonStreams(media, { providerTimeoutMs: 16_000 }, { observe });
    } catch (e) { err = (e?.message || String(e)).slice(0, 80); }
    const search = stages.find((s) => s.stage === 'search' && s.matched) || stages.find((s) => s.stage === 'search');
    const page = stages.find((s) => s.stage === 'page');
    const searchInfo = search ? `${search.matched ? 'match' : 'no-match'} (${search.entries ?? 0} resultados, HTTP ${search.response?.status ?? '-'})` : 'sin-búsqueda';
    const pageInfo = page ? `${page.matched ? 'videos-ok' : 'sin-videos'} (HTTP ${page.response?.status ?? '-'})` : 'sin-ficha';
    if (page?.matched) pageLayerOk = true;
    const langs = [...new Set(streams.map((s) => s.language))].join(', ') || '-';
    const label = media.type === 'series' ? `${media.title} S${media.season}E${media.episode}` : media.title;
    lines.push(`| ${label} | ${searchInfo} | ${pageInfo} | ${streams.length} | ${langs} |`);
    annotate(page?.matched ? 'notice' : 'warning', `PoseidonHD provider ${label}: search=${searchInfo} page=${pageInfo} streams=${streams.length} langs=[${langs}]${err ? ` err=${err}` : ''} hosts=[${[...new Set(streams.map((s) => hostOf(s.url)))].join(',')}]`);
  }
  lines.push('', pageLayerOk
    ? '✅ El provider real resolvió búsqueda + ficha (videos por idioma) sobre el HTML en vivo desde el runner. El paso final de embed depende del egress del despliegue (reto JS anti-bot en ASN de datacenter).'
    : '🟡/ El provider no confirmó la capa de página desde el runner.');
  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.exitCode = pageLayerOk ? 0 : 1;
}
await main();
