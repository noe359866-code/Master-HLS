import { appendFile } from 'node:fs/promises';
import { getBaseConfig } from '../src/config.js';
import {
  resolveCineCalidadStreams, resolveLaMovieStreams, resolvePelisJuanitaStreams,
} from '../src/providers/spanish-catalogs.js';
import { withBudget } from '../src/utils/context.js';
import { fetchText } from '../src/utils/http.js';
import { verifyCandidatesParallel } from '../src/utils/stream.js';

const config = getBaseConfig({}); // Do not use deployment secrets or overridden URLs.
const media = { type: 'movie', title: 'Interstellar', originalTitle: 'Interstellar', year: 2014 };
const providers = [
  ['CineCalidad', config.cinecalidadBaseUrl, resolveCineCalidadStreams],
  ['PelisJuanita', config.pelisjuanitaBaseUrl, resolvePelisJuanitaStreams],
  ['LaMovie', config.lamovieBaseUrl, resolveLaMovieStreams],
];

async function probe(base, resolve) {
  const search = await fetchText(`${base}/?s=${encodeURIComponent(media.title)}`, {
    timeoutMs: 7000, retries: 0, maxBytes: 65_536,
  });
  if (!search.ok) {
    return { status: search.status ? `Búsqueda: HTTP ${search.status}` : 'Sin respuesta HTTP', found: 0, verified: 0 };
  }
  if (/<title[^>]*>\s*(?:just a moment|attention required|access denied|checking your browser)/i.test(search.text)) {
    return { status: 'Búsqueda: página de bloqueo', found: 0, verified: 0 };
  }

  const candidates = await withBudget(15_000, () => resolve(media, { ...config, providerTimeoutMs: 15_000 }));
  if (!candidates.length) return { status: 'Búsqueda: HTTP 200; sin candidatos', found: 0, verified: 0 };
  const verified = await withBudget(9000, () => verifyCandidatesParallel(candidates.slice(0, 2), {
    timeoutMs: 4000, concurrency: 1,
  }));
  return {
    status: verified.length ? 'HLS/MP4 verificado por HTTP' : 'Ningún enlace de la muestra pasó la verificación',
    found: candidates.length,
    verified: verified.length,
  };
}

const summary = ['### Proveedores en vivo — Interstellar (2014)', '',
  '| Proveedor | Resultado | Candidatos | Verificados (máx. 2) |', '| --- | --- | ---: | ---: |'];
const reports = await Promise.all(providers.map(async ([name, base, resolve]) => {
  try {
    return await probe(base, resolve);
  } catch {
    return { status: 'Error durante el diagnóstico', found: 0, verified: 0 };
  }
}));
for (const [index, { status, found, verified }] of reports.entries()) {
  const [name] = providers[index];
  const message = `${name}: ${status} (${found} candidatos, ${verified} verificados)`;
  console.log(verified || !process.env.GITHUB_ACTIONS ? message : `::warning::${message}`);
  summary.push(`| ${name} | ${status} | ${found} | ${verified} |`);
}
summary.push('', 'Un bloqueo, un título ausente o un reproductor incompatible son resultados del diagnóstico, no fallos de las pruebas unitarias. No se descargan videos completos.');
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
