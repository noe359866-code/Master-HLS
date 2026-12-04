import { appendFile } from 'node:fs/promises';
import * as cheerio from 'cheerio';
import { getBaseConfig } from '../src/config.js';
import { resolveCiberDocumentalesStreams, resolveDocumentalesOnlineStreams } from '../src/providers/documentaries.js';
import { buildBrowserHeaders, fetchText, getOrigin, resolveUrl } from '../src/utils/http.js';
import { probe } from './smoke-providers.js';

/* ------------------------------------------------------------------ *\
 * Live documentary probe — runs from a GitHub Actions runner (real
 * datacenter egress) to confirm whether the WordPress documentary
 * aggregators deliver verifiable HLS/MP4. Reuses the bounded `probe()`
 * helper from smoke-providers (search → detail → player → verify).
 * Informational: the job is red only when the sites are unreachable.
 * ------------------------------------------------------------------ */

const samples = [
  { type: 'movie', title: 'El Hombre y la Tierra', titles: ['El Hombre y la Tierra'] },
  { type: 'movie', title: 'Planeta Azul', year: 2001, titles: ['The Blue Planet', 'Planeta Azul'] },
  { type: 'movie', title: 'Fyre', year: 2019, titles: ['Fyre', 'Fyre: The Greatest Party That Never Happened'] },
  { type: 'movie', title: 'Wham!', year: 2023, titles: ['Wham!'] },
];

const providers = [
  ['CiberDocumentales', resolveCiberDocumentalesStreams],
  ['DocumentalesOnline', resolveDocumentalesOnlineStreams],
];

function annotate(level, message) {
  if (!process.env.GITHUB_ACTIONS) return console.log(message);
  console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}

function compact(entry) {
  if (!entry.host) return entry.stage;
  const shape = entry.kind === 'html'
    ? ` fichas=${entry.detailLinks} player=${entry.players} titulo=${entry.title || '-'}`
    : '';
  return `${entry.stage} ${entry.host} ${entry.status || '-'} ${entry.kind}${entry.matched ? ' coincide' : ''}${shape}`;
}

function label(media) {
  return media.year ? `${media.title} (${media.year})` : media.title;
}

function isReachable(run) {
  return run.trace.some((e) => ['html', 'json'].includes(e.kind));
}

// Bounded structural dump of a search page (paths + heading texts only, no
// tokens/raw HTML) to diagnose why the card parser may miss the results.
async function diagnoseSearch(baseUrl, query) {
  const url = `${baseUrl}/?s=${encodeURIComponent(query)}`;
  const res = await fetchText(url, { headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }), timeoutMs: 8000, retries: 1 });
  if (!res.ok || !res.text) return `search ${res.status || 'sin-conexion'}`;
  const $ = cheerio.load(res.text);
  const origin = getOrigin(baseUrl);
  const rootLinks = [];
  $('a[href]').each((_, el) => {
    const href = resolveUrl(baseUrl, $(el).attr('href') || '');
    if (!href) return;
    try {
      const u = new URL(href);
      if (u.origin === origin && /^\/[^/]+\/?$/.test(u.pathname)) rootLinks.push(u.pathname);
    } catch { /* ignore */ }
  });
  const uniq = [...new Set(rootLinks)];
  const headTexts = $('h2 a, h3 a, article a').map((_, el) => $(el).text().trim()).get().filter(Boolean).slice(0, 6);
  return `200 | raíz=${uniq.length} article=${$('article').length} h2=${$('h2').length} h3=${$('h3').length} | rutas: ${uniq.slice(0, 8).join(', ')} | títulos: ${headTexts.join(' / ') || '-'}`;
}

async function main() {
  const config = { ...getBaseConfig({}), providerTimeoutMs: 15_000 };
  const runs = await Promise.all(providers.map(async ([provider, resolver]) => {
    const results = [];
    for (const media of samples) {
      results.push({ provider, media, ...(await probe(resolver, media, config)) });
    }
    return results;
  }));
  const flat = runs.flat();

  const lines = ['### Probe de documentales — egress datacenter (runner)', '',
    '| Proveedor | Muestra | Resultado | Candidatos | Verificados (máx. 3) |',
    '| --- | --- | --- | ---: | ---: |'];
  for (const { provider, media, reason, found, verified, trace } of flat) {
    annotate(verified ? 'notice' : 'warning',
      `${provider} / ${label(media)}: ${reason}, ${found} candidatos, ${verified} verificados. ${trace.map(compact).join(' ~ ')}`);
    lines.push(`| ${provider} | ${label(media)} | ${reason} | ${found} | ${verified} |`);
  }

  // Structural diagnostics: dump the first-sample search page per provider.
  lines.push('', '#### Diagnóstico estructural de la búsqueda', '');
  const baseUrls = {
    CiberDocumentales: config.ciberdocumentalesBaseUrl,
    DocumentalesOnline: config.documentalesonlineBaseUrl,
  };
  for (const [provider] of providers) {
    const diag = await diagnoseSearch(baseUrls[provider], samples[0].title);
    lines.push(`- **${provider}** (\`/?s=${samples[0].title}\`): ${diag}`);
    annotate('notice', `DIAG ${provider}: ${diag}`);
  }

  const anyVerified = flat.some((r) => r.verified > 0);
  const anyReachable = flat.some(isReachable);
  lines.push('');
  if (anyVerified) {
    lines.push('✅ Los agregadores entregaron streams verificables desde el runner: la ruta es viable desde datacenter.');
  } else if (anyReachable) {
    lines.push('🟡 Los sitios responden desde el runner pero no se verificó ningún stream (reproductor vacío, embeds no soportados o sin coincidencia de título). Revisar las trazas.');
  } else {
    lines.push('⛔ Los sitios no son alcanzables desde el runner (bloqueo datacenter / WAF / timeout).');
  }
  // Per-provider reachability roll-up.
  for (const [provider] of providers) {
    const pr = flat.filter((r) => r.provider === provider);
    const verified = pr.reduce((n, r) => n + r.verified, 0);
    const reachable = pr.some(isReachable);
    lines.push(`- **${provider}**: ${verified} verificados en total; ${reachable ? 'alcanzable' : 'no alcanzable'} desde el runner.`);
  }

  const summary = lines.join('\n');
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);

  // Red only when the sites are unreachable/blocked from the datacenter.
  process.exitCode = anyReachable ? 0 : 1;
}

await main();
