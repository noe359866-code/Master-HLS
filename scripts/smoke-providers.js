import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import { getBaseConfig } from '../src/config.js';
import { resolveAnimeAV1Streams } from '../src/providers/animeav1.js';
import { resolveAnimeFLVStreams } from '../src/providers/animeflv.js';
import { resolveCuevana3Streams } from '../src/providers/cuevana3.js';
import { resolveDramaFunStreams } from '../src/providers/dramafun.js';
import { resolveFanPelisStreams } from '../src/providers/fanpelis.js';
import { resolveFlixLatamStreams } from '../src/providers/flixlatam.js';
import { resolveGanoVideoStreams } from '../src/providers/ganovideo.js';
import { resolveLaMovieStreams } from '../src/providers/lamovie.js';
import { resolvePelis182Streams } from '../src/providers/pelis182.js';
import { resolvePelisJuanitaStreams } from '../src/providers/pelisjuanita.js';
import { resolveSpinFlixStreams } from '../src/providers/spinflix.js';
import { resolveCineCalidadStreams } from '../src/providers/spanish-catalogs.js';
import { resolveVideoAppStreams } from '../src/providers/videoapp.js';
import { resolveVideoAPIStreams } from '../src/providers/videoapi.js';
import { resolveVidRiftStreams } from '../src/providers/vidrift.js';
import { resolveYouplexStreams } from '../src/providers/youplex.js';
import { getRequestContext, withBudget } from '../src/utils/context.js';
import { verifyCandidatesParallel } from '../src/utils/stream.js';

const movieSamples = [
  { type: 'movie', title: 'Interstellar', titles: ['Interestelar'], year: 2014, tmdbId: 157336, imdbId: 'tt0816692' },
  { type: 'movie', title: 'Inception', titles: ['El origen'], year: 2010, tmdbId: 27205, imdbId: 'tt1375666' },
];
const seriesSamples = [
  { type: 'series', title: 'Breaking Bad', year: 2008, tmdbId: 1396, imdbId: 'tt0903747', season: 1, episode: 1 },
];
const animeSamples = [
  { type: 'series', title: 'Dan Da Dan', titles: ['Dandadan'], year: 2024, season: 1, episode: 2 },
];

// Smoke each adapter even when it is intentionally disabled in production.
// A search page or iframe is not sufficient: probe() verifies the final HLS.
const PROVIDERS = [
  ['Pelis182', 'enablePelis182', resolvePelis182Streams, [...movieSamples, ...seriesSamples]],
  ['SpinFlix', 'enableSpinFlix', resolveSpinFlixStreams, [...movieSamples, ...seriesSamples]],
  ['Cuevana3', 'enableCuevana3', resolveCuevana3Streams, [...movieSamples, ...seriesSamples]],
  ['FanPelis', 'enableFanPelis', resolveFanPelisStreams, [...movieSamples, ...seriesSamples]],
  ['FlixLatam', 'enableFlixLatam', resolveFlixLatamStreams, [...movieSamples, ...seriesSamples]],
  ['Youplex', 'enableYouplex', resolveYouplexStreams, [...movieSamples, ...seriesSamples]],
  ['CineCalidad', 'enableCineCalidad', resolveCineCalidadStreams, movieSamples],
  ['PelisJuanita', 'enablePelisJuanita', resolvePelisJuanitaStreams, [...movieSamples, ...seriesSamples]],
  ['LaMovie', 'enableLaMovie', resolveLaMovieStreams, [...movieSamples, ...seriesSamples]],
  ['VideoApp', 'enableVideoApp', resolveVideoAppStreams, [...movieSamples, ...seriesSamples]],
  ['VideoAPI', 'enableVideoAPI', resolveVideoAPIStreams, [...movieSamples, ...seriesSamples]],
  ['VidRift', 'enableVidRift', resolveVidRiftStreams, [...movieSamples, ...seriesSamples]],
  ['GanoVideo', 'enableGanoVideo', resolveGanoVideoStreams, [...movieSamples, ...seriesSamples]],
  ['DramaFun', 'enableDramaFun', resolveDramaFunStreams, [...movieSamples, ...seriesSamples]],
  ['AnimeFLV', 'enableAnimeFLV', resolveAnimeFLVStreams, animeSamples],
  ['AnimeAV1', 'enableAnimeAV1', resolveAnimeAV1Streams, animeSamples],
];

export function selectSmokeProviders({ general = false, config = getBaseConfig({}) } = {}) {
  return general ? PROVIDERS : PROVIDERS.filter(([, flag]) => config[flag]);
}

function expectedTypesFor(provider) {
  return ({
    CineCalidad: ['movie'],
    DramaFun: ['series'],
    AnimeFLV: ['series'],
    AnimeAV1: ['series'],
  })[provider] || ['movie', 'series'];
}

/** Distinguish an entirely empty sample from a provider that works for one type. */
export function coverageStatus(run) {
  const provider = run[0]?.provider;
  const expected = expectedTypesFor(provider);
  const covered = expected.filter((type) => run.some((item) => item.media.type === type && item.hls > 0));
  if (covered.length === expected.length) return 'HLS verificado';
  return covered.length ? 'cobertura parcial' : 'sin HLS verificado';
}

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
  const formRoutes = [...new Set($('form').toArray().map((el) => {
    let action;
    try { action = new URL($(el).attr('action') || url.pathname, url); } catch { return ''; }
    if (action.origin !== url.origin) return '';
    const method = String($(el).attr('method') || 'get').toLowerCase();
    return `${method}:${action.pathname}`;
  }).filter(Boolean))].slice(0, 3);
  return {
    ...info, title, kind: restricted ? 'acceso-restringido' : parking ? 'dominio-aparcado' : 'html',
    internal: internal.size, detailLinks, fields, formRoutes,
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
    ? ` internos=${entry.internal} fichas=${entry.detailLinks} player=${entry.players} formas=${entry.fields.join(',') || '-'}@${entry.formRoutes?.join(',') || '-'} rutas=${entry.prefixes.join(',') || '-'} titulo=${entry.title || '-'}`
    : entry.kind === 'json' ? ` entradas=${entry.entries ?? 'esquema-no-reconocido'}` : '';
  return `${entry.stage} ${entry.host} ${entry.status || '-'} ${entry.kind}${entry.redirected ? ' redirigido' : ''}${entry.matched ? ' coincide' : ''}${shape}`;
}

function annotate(level, message) {
  if (!process.env.GITHUB_ACTIONS) return console.log(message);
  console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}

async function main() {
  const config = { ...getBaseConfig({}), providerTimeoutMs: 15_000 }; // No deployment secrets or overrides.
  const general = process.argv.includes('--general');
  const selection = selectSmokeProviders({ general, config });
  if (!selection.length) {
    const message = 'No hay proveedores del grupo habilitados; el modo normal solo valida flags activos. Usa --general para diagnosticar todos.';
    annotate('notice', message);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Smoke de proveedores\n\n${message}\n`);
    return [];
  }
  const runs = await Promise.all(selection.map(async ([provider, , resolver, titles]) => {
    const results = [];
    for (const media of titles) {
      results.push({ provider, media, ...(await probe(resolver, media, config)) });
    }
    return results;
  }));
  const generalDetails = [];
  const summary = [general
    ? '### Diagnóstico en vivo de todos los proveedores (incluidos los desactivados)'
    : '### Prueba de proveedores habilitados', '',
    '| Proveedor | Muestra | Resultado | Candidatos | Streams verificados | HLS | Evidencia (host/etapa) |',
    '| --- | --- | --- | ---: | ---: | ---: | --- |'];
  // Persist bounded structural traces for every provider. General mode batches
  // diagnostics into a few annotations to stay below GitHub's per-step limit.
  for (const run of runs) {
    const provider = run[0].provider;
    const details = [];
    for (const { media, reason, found, verified, hls, trace } of run) {
      const label = media.type === 'series' ? `${media.title} S${media.season}E${media.episode}` : `${media.title} (${media.year})`;
      const evidence = trace.map(compact).join(' ~ ') || '-';
      details.push(`${label}: ${reason}, ${found} candidatos, ${verified} streams verificados (${hls} HLS). ${evidence}`);
      summary.push(`| ${provider} | ${label} | ${reason} | ${found} | ${verified} | ${hls} | ${evidence.replaceAll('|', '\\|')} |`);
    }
    const detail = `${provider}: ${details.join(' | ')}`;
    const coverage = coverageStatus(run);
    if (general) generalDetails.push({ provider, detail, coverage });
    else annotate(coverage === 'HLS verificado' ? 'notice' : 'warning', `${coverage}: ${detail}`);
  }
  // Fully qualify only when each content type sampled for that provider works.
  const failed = runs.filter((run) => coverageStatus(run) !== 'HLS verificado');
  if (failed.length) {
    const line = `Cobertura completa aún no verificada (parcial o sin HLS): ${failed.map((run) => `${run[0].provider}=${coverageStatus(run)}`).join(', ')}.`;
    summary.push('', line);
    if (general) {
      // Optional providers are intentionally not production-enabled until they
      // produce verified media; their failure is diagnostic, not CI breakage.
      annotate('warning', line);
    } else {
      annotate('error', line);
      process.exitCode = 1;
    }
  }
  if (general) {
    for (let index = 0; index < generalDetails.length; index += 3) {
      const batch = generalDetails.slice(index, index + 3);
      const body = batch.map(({ provider, detail, coverage }) =>
        `${provider} [${coverage}]: ${detail}`,
      ).join(' || ');
      annotate(batch.some(({ coverage }) => coverage !== 'HLS verificado') ? 'warning' : 'notice',
        `Diagnóstico general ${index + 1}-${index + batch.length}/${generalDetails.length}: ${body}`);
    }
    summary.push('', 'Este diagnóstico no habilita proveedores automáticamente. Solo se conserva como activo el resolver que supere la verificación de medios.');
  }
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
