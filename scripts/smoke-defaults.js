import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { getBaseConfig } from '../src/config.js';
import { resolveAnimeAV1Streams } from '../src/providers/animeav1.js';
import { resolveCuevana3Streams } from '../src/providers/cuevana3.js';
import { resolveFanPelisStreams } from '../src/providers/fanpelis.js';
import { resolveFlixLatamStreams } from '../src/providers/flixlatam.js';
import { resolvePelis182Streams } from '../src/providers/pelis182.js';
import { resolveSpinFlixStreams } from '../src/providers/spinflix.js';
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
  ['Pelis182', 'enablePelis182', resolvePelis182Streams, [movie, series]],
  ['SpinFlix', 'enableSpinFlix', resolveSpinFlixStreams, [movie, series]],
  ['Cuevana3', 'enableCuevana3', resolveCuevana3Streams, [movie, series]],
  ['FanPelis', 'enableFanPelis', resolveFanPelisStreams, [movie, series]],
  ['FlixLatam', 'enableFlixLatam', resolveFlixLatamStreams, [movie, series]],
  ['AnimeAV1', 'enableAnimeAV1', resolveAnimeAV1Streams, [anime]],
];

function annotate(level, message) {
  const safe = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(process.env.GITHUB_ACTIONS ? `::${level}::${safe}` : message);
}

export async function main() {
  const defaults = getBaseConfig({});
  const disabled = providers.filter(([, flag]) => !defaults[flag]).map(([name]) => name);
  if (disabled.length) throw new Error(`El conjunto por defecto cambió: ${disabled.join(', ')}`);
  const config = { ...defaults, providerTimeoutMs: 15_000 };
  const runs = await Promise.all(providers.map(async ([name, , resolve, samples]) => ({
    name,
    results: await Promise.all(samples.map(async (media) => ({ media, ...await probe(resolve, media, config) }))),
  })));
  const lines = ['### Proveedores habilitados por defecto — respuestas de CDN (sin clave)', '',
    '| Proveedor | Muestra | Resultado | Candidatos | Verificados (máx. 3) |',
    '| --- | --- | --- | ---: | ---: |'];
  const failed = [];
  for (const { name, results } of runs) {
    if (!results.some(({ verified }) => verified > 0)) failed.push(name);
    const detail = results.map(({ media, reason, found, verified, trace }) => {
      const label = media.type === 'series' ? `${media.title} S${media.season}E${media.episode}` : `${media.title} (${media.year})`;
      lines.push(`| ${name} | ${label} | ${reason} | ${found} | ${verified} |`);
      return `${label}: ${reason}, ${found} candidatos, ${verified} verificados. ${trace.map(compact).join(' ~ ')}`;
    });
    // One annotation per provider (Actions keeps at most 10 per step).
    annotate(failed.includes(name) ? 'warning' : 'notice', `${name}: ${detail.join(' | ')}`);
  }
  if (failed.length) {
    const reason = `Sin streams verificados en estas muestras: ${failed.join(', ')}.`;
    lines.push('', reason);
    annotate('error', reason);
    process.exitCode = 1;
  }
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  return runs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
