import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import { getBaseConfig } from '../src/config.js';
import { resolveCineCalidadStreams } from '../src/providers/spanish-catalogs.js';
import { resolvePelisJuanitaStreams } from '../src/providers/pelisjuanita.js';
import { resolveLaMovieStreams } from '../src/providers/lamovie.js';
import { resolveVideoAppStreams } from '../src/providers/videoapp.js';
import { resolveVideoAPIStreams } from '../src/providers/videoapi.js';
import { resolveFlixLatamStreams } from '../src/providers/flixlatam.js';
import { getRequestContext, withBudget } from '../src/utils/context.js';
import { verifyCandidatesParallel } from '../src/utils/stream.js';

const samples = [
  { type: 'movie', title: 'Interstellar', titles: ['Interestelar'], year: 2014, tmdbId: 157336, imdbId: 'tt0816692' },
  { type: 'movie', title: 'Inception', titles: ['El origen'], year: 2010, tmdbId: 27205, imdbId: 'tt1375666' },
  { type: 'series', title: 'Breaking Bad', year: 2008, tmdbId: 1396, imdbId: 'tt0903747', season: 1, episode: 1 },
];

function transportError(response) {
  const message = response.error || '';
  if (/timeout|abort/i.test(message)) return 'timeout';
  if (/enotfound|eai_again/i.test(message)) return 'dns';
  return 'sin-conexion';
}

// Keep only bounded structural observations, never raw HTML, iframe URLs or query tokens.
export function describePage(response, requestedUrl) {
  const url = new URL(response.url || requestedUrl);
  const info = { status: response.status || 0, host: url.host, redirected: (response.url || requestedUrl) !== requestedUrl };
  if (!info.status) return { ...info, kind: transportError(response) };
  if (!response.ok) return { ...info, kind: [401, 403, 429].includes(info.status) ? 'acceso-restringido' : 'http-error' };
  if (!response.text) return { ...info, kind: 'cuerpo-vacio' };
  const $ = cheerio.load(response.text);
  const title = $('title').first().text().replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const restricted = /just a moment|attention required|access denied|checking your browser|acceso denegado/i.test(title)
    || $('form#challenge-form, #cf-challenge-running, script[src*="/cdn-cgi/challenge-platform/"]').length > 0;
  const parking = /domain for sale|domain parking|buy this domain|website is for sale/i.test(title);
  const internal = new Set();
  const prefixes = new Map();
  let detailLinks = 0;
  $('a[href]').each((_, el) => {
    let link;
    try { link = new URL($(el).attr('href'), url); } catch { return; }
    if (link.origin !== url.origin || link.pathname === '/' || internal.has(link.pathname)) return;
    internal.add(link.pathname);
    const prefix = link.pathname.split('/')[1];
    if (/^[a-z]{2,22}$/i.test(prefix)) prefixes.set(prefix, (prefixes.get(prefix) || 0) + 1);
    if (/^\/(?:peliculas?|movies?|series?|tvshows?|tv)\/[^/]+\/?$/i.test(link.pathname)) detailLinks++;
  });
  const fields = [...new Set($('form input[name]').map((_, el) => $(el).attr('name')).get())]
    .filter((name) => /^(s|q|search|query|keyword|keywords|buscar|term)$/i.test(name)).slice(0, 4);
  return {
    ...info, title, kind: restricted ? 'acceso-restringido' : parking ? 'dominio-aparcado' : 'html',
    internal: internal.size, detailLinks, fields,
    prefixes: [...prefixes].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([prefix, n]) => `${prefix}:${n}`),
    players: $('iframe, video, [data-embed], [data-player], [data-iframe]').length,
  };
}

function describeApi(response, requestedUrl, entries) {
  const info = { status: response.status || 0, host: new URL(requestedUrl).host };
  if (!info.status) return { ...info, kind: transportError(response) };
  if ([401, 403, 429].includes(info.status)) return { ...info, kind: 'acceso-restringido' };
  if (info.status >= 400) return { ...info, kind: 'http-error' };
  if (!response.ok) return { ...info, kind: 'json-invalido' };
  return { ...info, kind: 'json', entries };
}

export async function probe(resolve, media, config) {
  const trace = [];
  const makeResult = (reason, found = 0, verified = 0, hls = 0) => ({ reason, found, verified, hls, trace });
  try {
    const result = await withBudget(16_000, async () => {
      const candidates = await resolve(media, config, {
        observe({ stage, response, requestedUrl, matched, format, entries }) {
          const observation = response && (format === 'json' ? describeApi(response, requestedUrl, entries) : describePage(response, requestedUrl));
          trace.push({ stage, matched, ...observation });
        },
      });
      return { candidates, timedOut: getRequestContext().signal.aborted };
    });
    const { candidates, timedOut } = result;
    if (!candidates.length) {
      // Several default resolvers do not expose stage observations yet. Do not
      // mistake missing instrumentation for a failed HTTP search.
      if (!trace.length) return makeResult(timedOut ? 'timeout-resolver' : 'sin-candidatos');
      const search = trace.filter((entry) => entry.stage === 'search');
      const watch = trace.findLast(({ stage }) => stage === 'detail' || stage === 'episode' || stage === 'player');
      if (timedOut) return makeResult('timeout-resolver');
      if (trace.some(({ stage }) => stage === 'episode-missing')) return makeResult('episodio-no-identificado');
      if (trace.some(({ stage }) => stage === 'episode-mismatch')) return makeResult('episodio-incorrecto');
      if (watch) return makeResult(['html', 'json'].includes(watch.kind) ? 'reproductor-sin-streams' : `ficha-${watch.kind}`);
      if (search.some(({ kind }) => kind === 'acceso-restringido')) return makeResult('acceso-restringido');
      if (search.some(({ kind }) => kind === 'dominio-aparcado')) return makeResult('dominio-aparcado');
      if (search.some(({ kind }) => ['html', 'json'].includes(kind))) return makeResult('sin-coincidencia-en-busqueda');
      return makeResult('busqueda-sin-respuesta-util');
    }
    let verificationTimedOut = false;
    const verified = await withBudget(10_000, () => verifyCandidatesParallel(candidates.slice(0, 3), {
      // Live CDNs can take more than three seconds to return a signed HLS
      // manifest. Probe two mirrors concurrently while keeping the total
      // diagnostic bounded by the enclosing ten-second budget.
      timeoutMs: 4500,
      concurrency: 2,
      onIncomplete: () => { verificationTimedOut = true; },
    }));
    const hls = verified.filter((candidate) => candidate.format === 'hls').length;
    const reason = hls ? 'hls-verificado'
      : verified.length ? 'sin-hls-verificado'
        : verificationTimedOut ? 'timeout-verificacion' : 'enlaces-no-verificados';
    return makeResult(reason, candidates.length, verified.length, hls);
  } catch {
    return makeResult('error-de-diagnostico');
  }
}

export function compact(entry) {
  if (!entry.host) return entry.stage;
  const shape = entry.kind === 'html'
    ? ` internos=${entry.internal} fichas=${entry.detailLinks} player=${entry.players} formas=${entry.fields.join(',') || '-'} rutas=${entry.prefixes.join(',') || '-'} titulo=${entry.title || '-'}`
    : entry.kind === 'json' ? ` entradas=${entry.entries ?? 'esquema-no-reconocido'}` : '';
  return `${entry.stage} ${entry.host} ${entry.status || '-'} ${entry.kind}${entry.redirected ? ' redirigido' : ''}${entry.matched ? ' coincide' : ''}${shape}`;
}

function annotate(level, message) {
  if (!process.env.GITHUB_ACTIONS) return console.log(message);
  console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}

async function main() {
  const config = { ...getBaseConfig({}), providerTimeoutMs: 15_000 }; // No deployment secrets or overrides.
  const providers = [
    ['CineCalidad', 'enableCineCalidad', resolveCineCalidadStreams],
    ['PelisJuanita', 'enablePelisJuanita', resolvePelisJuanitaStreams],
    ['LaMovie', 'enableLaMovie', resolveLaMovieStreams],
    ['VideoApp', 'enableVideoApp', resolveVideoAppStreams],
    ['VideoAPI', 'enableVideoAPI', resolveVideoAPIStreams],
    ['FlixLatam', 'enableFlixLatam', resolveFlixLatamStreams],
  ];
  const selection = providers.filter(([, flag]) => config[flag]);
  if (!selection.length) {
    const message = 'Sin proveedores de este grupo habilitados por defecto; usar ENABLE_<PROVEEDOR>=1 para revalidarlos.';
    annotate('notice', message);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Smoke de proveedores\n\n${message}\n`);
    return [];
  }
  const runs = await Promise.all(selection.map(async ([provider, , resolver, titles = samples]) => {
    const results = [];
    for (const media of titles) {
      results.push({ provider, media, ...(await probe(resolver, media, config)) });
    }
    return results;
  }));
  const summary = ['### Prueba de proveedores — película y episodio', '',
    '| Proveedor | Muestra | Resultado | Candidatos | Streams verificados | HLS |', '| --- | --- | --- | ---: | ---: | ---: |'];
  // GitHub Actions only retains ten annotations per step. Emit one per
  // provider, not one per sample, so the last providers remain diagnosable.
  for (const run of runs) {
    const provider = run[0].provider;
    const details = [];
    for (const { media, reason, found, verified, hls, trace } of run) {
      const label = media.type === 'series' ? `${media.title} S${media.season}E${media.episode}` : `${media.title} (${media.year})`;
      details.push(`${label}: ${reason}, ${found} candidatos, ${verified} streams verificados (${hls} HLS). ${trace.map(compact).join(' ~ ')}`);
      summary.push(`| ${provider} | ${label} | ${reason} | ${found} | ${verified} | ${hls} |`);
    }
    annotate(run.some(({ hls }) => hls > 0) ? 'notice' : 'warning', `${provider}: ${details.join(' | ')}`);
  }
  // Require a media verification for each content type supported by the provider.
  const failed = runs.filter((run) => {
    const expectedTypes = ({ CineCalidad: ['movie'] })[run[0].provider] || ['movie', 'series'];
    return !expectedTypes.every((type) => run.some((item) => item.media.type === type && item.hls > 0));
  });
  if (failed.length) {
    const line = `Sin HLS verificado en la cobertura esperada: ${failed.map((run) => run[0].provider).join(', ')}.`;
    summary.push('', line);
    annotate('error', line);
    process.exitCode = 1;
  }
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
