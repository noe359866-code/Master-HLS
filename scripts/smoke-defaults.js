import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { resolveAllStreams } from '../src/providers/index.js';
import { resolveMovyStreams } from '../src/providers/movy.js';
import { resolveSevenMoviesStreams } from '../src/providers/sevenmovies.js';
import { resolveFlystreamStreams } from '../src/providers/flystream.js';
import { compact, probe } from './smoke-providers.js';

// Known titles, no deployment secrets or TMDB key. This tests extraction plus
// the CDN response, not merely the catalog or the existence of an iframe.
const movie = { type: 'movie', title: 'Interstellar', titles: ['Interestelar'], year: 2014,
  tmdbId: 157336, imdbId: 'tt0816692' };
const series = { type: 'series', title: 'Breaking Bad', year: 2008, tmdbId: 1396,
  imdbId: 'tt0903747', season: 1, episode: 1 };
const anime = { type: 'series', title: 'Dan Da Dan', titles: ['Dandadan'], year: 2024,
  season: 1, episode: 2 };

const providers = [
  ['Movy', 'enableMovy', resolveMovyStreams, [movie, series]],
  ['7Movies', 'enableSevenMovies', resolveSevenMoviesStreams, [movie, series]],
  ['FlyStream', 'enableFlyStream', resolveFlystreamStreams, [movie, series]],
];

function annotate(level, message) {
  const safe = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(process.env.GITHUB_ACTIONS ? `::${level}::${safe}` : message);
}

// Deliberately exclude the resolved URLs, provider errors, titles and headers.
export function summarizeResolution({ meta, streams = [], diagnostics = {} }, { error = false } = {}) {
  const providerStates = Object.entries(diagnostics.providers || {})
    .map(([name, provider]) => `${name}:${provider.found || 0}/${provider.timedOut ? 'timeout' : provider.ok ? 'ok' : 'error'}`);
  const titleKind = meta?.title === 'Interstellar' ? 'inglés'
    : meta?.title === 'Interestelar' ? 'español' : 'otro';
  return `IMDb Interstellar: metadata=${meta?.title && meta.title !== 'tt0816692' ? 'ok' : 'sin-título'} ` +
    `candidatos=${diagnostics.rawCandidates || 0} verificados=${diagnostics.verifiedCandidates || 0} ` +
    `entregados=${streams.length} timeout=${Boolean(diagnostics.timedOut)} error=${error} ` +
    `titulo=${titleKind} títulos=${meta?.titles?.length || 0} ` +
    `proveedores=${providerStates.join(',') || '-'}`;
}

export async function main() {
  const defaults = getBaseConfig({});
  const activeProviders = providers.filter(([, flag]) => defaults[flag]);
  const config = { ...defaults, providerTimeoutMs: 30_000 };
  const runs = await Promise.all(activeProviders.map(async ([name, , resolve, samples]) => ({
    name,
    results: await Promise.all(samples.map(async (media) => ({ media, ...await probe(resolve, media, config) }))),
  })));
  const lines = ['### Proveedores habilitados por defecto — respuestas de CDN (sin clave)', '',
    '| Proveedor | Muestra | Resultado | Candidatos | Streams verificados | HLS |',
    '| --- | --- | --- | ---: | ---: | ---: |'];
  const failed = [];
  for (const { name, results } of runs) {
    if (!results.some(({ verified }) => verified > 0)) failed.push(name);
    const detail = results.map(({ media, reason, found, verified, hls, trace }) => {
      const label = media.type === 'series' ? `${media.title} S${media.season}E${media.episode}` : `${media.title} (${media.year})`;
      lines.push(`| ${name} | ${label} | ${reason} | ${found} | ${verified} | ${hls} |`);
      return `${label}: ${reason}, ${found} candidatos, ${verified} streams verificados (${hls} HLS). ${trace.map(compact).join(' ~ ')}`;
    });
    // One annotation per provider (Actions keeps at most 10 per step).
    annotate(failed.includes(name) ? 'warning' : 'notice', `${name}: ${detail.join(' | ')}`);
  }
  if (failed.length) {
    const reason = `Sin streams HLS/MP4 verificados en estas muestras: ${failed.join(', ')}.`;
    lines.push('', reason);
    annotate('error', reason);
    process.exitCode = 1;
  }
  // Also exercise the real Stremio pipeline: Nuvio + Cinemeta metadata, the
  // concurrent default providers, one global deadline, and final verification.
  // Individual resolver probes alone cannot establish that /stream works.
  const target = parseStremioId('movie', 'tt0816692');
  let resolutionError = false;
  const result = await resolveAllStreams(target, defaults, { bypassCache: true }).catch(() => {
    resolutionError = true;
    return { meta: null, streams: [], diagnostics: {} };
  });
  const endToEnd = summarizeResolution(result, { error: resolutionError });
  lines.push('', `### Resolución completa sin clave TMDB`, '', endToEnd);
  if (!result.streams.length) process.exitCode = 1;
  let metadataComparison = '';
  if (result.meta && !result.streams.length) {
    // Retry Movy with the actual Nuvio/Cinemeta metadata to separate title
    // identification from the browser-backed resolver.
    const withMetadata = await probe(resolveMovyStreams, result.meta, config);
    metadataComparison = `Movy con metadatos de la ruta real: ${withMetadata.reason}, ` +
      `${withMetadata.found} candidatos, ${withMetadata.verified} verificados`;
    lines.push(metadataComparison);
  }
  annotate(result.streams.length ? 'notice' : 'warning', `${endToEnd}; ${metadataComparison}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  return runs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
