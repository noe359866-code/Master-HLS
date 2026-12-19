import { detectFormat, isAllowedStreamUrl, verifyStream, buildStream, qualityFromText } from './media.js';
import { getTitleHints } from './metadata.js';

// ---------------------------------------------------------------------------
// Proveedores de streams directos.
//
// Contrato de un proveedor: dada la petición parseada de Stremio y el
// título resuelto internamente, devuelve candidatos { url, title?,
// language?, quality?, source? }. El orquestador filtra por formato
// (solo HLS/MP4/MKV/DASH/WebM directos), deduplica, verifica y limita.
//
// Fuentes por defecto:
//  1. archive.org — obras de dominio público/CC subidas a Internet Archive.
//  2. STREAM_SOURCES — servicios propios del operador (ver README).
// No hay scraping de embeds ni Chromium: si una fuente no devuelve un
// archivo directo válido, simplemente no aporta streams.
// ---------------------------------------------------------------------------

const metrics = new Map();

function metric(name) {
  if (!metrics.has(name)) metrics.set(name, { ok: 0, empty: 0, errors: 0, lastError: '' });
  return metrics.get(name);
}

export function getProviderMetrics() {
  return Object.fromEntries([...metrics.entries()].map(([k, v]) => [k, { ...v }]));
}

export function resetProviderMetrics() {
  metrics.clear();
}

export function enabledProviderNames(config) {
  const names = [];
  if (config.enableArchive) names.push('archive.org');
  for (const source of config.streamSources || []) names.push(source.name);
  return names;
}

function signalWithTimeout(signal, timeoutMs) {
  const timed = AbortSignal.timeout(timeoutMs);
  return typeof AbortSignal.any === 'function' && signal ? AbortSignal.any([signal, timed]) : timed;
}

async function fetchJson(url, { timeoutMs = 8000, signal, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(url, {
    signal: signalWithTimeout(signal, timeoutMs),
    headers: { Accept: 'application/json', 'User-Agent': 'Fanpelis-Stremio-Addon/1.0' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function encodePath(fileName) {
  return String(fileName).split('/').map(encodeURIComponent).join('/');
}

function episodeMatches(fileName, target) {
  if (target?.season == null || target?.episode == null) return true;
  const match = String(fileName).toLowerCase().match(/s(\d{1,3})e(\d{1,4})\b/);
  if (!match) return false;
  return Number(match[1]) === target.season && Number(match[2]) === target.episode;
}

/** Internet Archive: busca por título y devuelve archivos directos. */
export async function archiveProvider(target, hints, config, { fetchImpl = fetch, timeoutMs = 8000, signal } = {}) {
  if (!hints?.title) return [];
  const base = config.archiveBase || 'https://archive.org';
  const query = `title:("${String(hints.title).replace(/"/g, '')}") AND mediatype:(movies)`;
  const params = new URLSearchParams({
    q: query,
    rows: '5',
    output: 'json',
  });
  params.append('fl[]', 'identifier');
  params.append('fl[]', 'title');
  params.append('fl[]', 'year');

  const search = await fetchJson(`${base}/advancedsearch.php?${params}`, { timeoutMs, signal, fetchImpl });
  const docs = Array.isArray(search?.response?.docs) ? search.response.docs.slice(0, 3) : [];

  const candidates = [];
  for (const doc of docs) {
    if (!doc?.identifier) continue;
    let meta;
    try {
      meta = await fetchJson(`${base}/metadata/${encodeURIComponent(doc.identifier)}`, {
        timeoutMs,
        signal,
        fetchImpl,
      });
    } catch {
      continue;
    }
    const files = (Array.isArray(meta?.files) ? meta.files : [])
      .filter((f) => f?.name && detectFormat(f.name))
      .filter((f) => !/sample|preview|trailer/i.test(f.name))
      .filter((f) => episodeMatches(f.name, target))
      .sort((a, b) => Number(b.size || 0) - Number(a.size || 0))
      .slice(0, 2);

    const language = meta?.metadata?.language
      ? String(Array.isArray(meta.metadata.language) ? meta.metadata.language[0] : meta.metadata.language)
      : '';

    for (const file of files) {
      candidates.push({
        url: `${base}/download/${encodeURIComponent(doc.identifier)}/${encodePath(file.name)}`,
        title: `${doc.title || hints.title}${doc.year ? ` (${doc.year})` : ''}`,
        language,
        source: 'archive.org',
      });
    }
  }
  return candidates;
}

/**
 * Fuente propia configurada con STREAM_SOURCES.
 * Pide GET {baseUrl}/stream/{type}/{id}.json?imdb=&tmdb=&season=&episode=&title=&year=
 * y acepta [{url,…}] o {"streams":[{url,…}]}.
 */
export function makeEnvSourceProvider(source) {
  return {
    name: source.name,
    async resolve(target, hints, config, { fetchImpl = fetch, timeoutMs = 8000, signal } = {}) {
      const params = new URLSearchParams();
      if (target.imdbId) params.set('imdb', target.imdbId);
      if (target.tmdbId) params.set('tmdb', target.tmdbId);
      if (target.season != null) params.set('season', String(target.season));
      if (target.episode != null) params.set('episode', String(target.episode));
      if (hints?.title) params.set('title', hints.title);
      if (hints?.year) params.set('year', String(hints.year));

      const url = `${source.baseUrl}/stream/${target.type}/${encodeURIComponent(target.canonicalId)}.json?${params}`;
      const data = await fetchJson(url, { timeoutMs, signal, fetchImpl });
      const list = Array.isArray(data) ? data : data?.streams;
      if (!Array.isArray(list)) return [];
      return list.map((item) => ({
        url: item?.url || item?.link || item?.src || '',
        title: item?.title || item?.name || hints?.title || '',
        language: item?.language || item?.lang || '',
        quality: item?.quality || '',
        source: item?.source || source.name,
      }));
    },
  };
}

export function getProviders(config) {
  const providers = [];
  if (config.enableArchive) {
    providers.push({
      name: 'archive.org',
      resolve: (target, hints, cfg, opts) => archiveProvider(target, hints, cfg, opts),
    });
  }
  for (const source of config.streamSources || []) {
    providers.push(makeEnvSourceProvider(source));
  }
  return providers;
}

function qualityScore(candidate) {
  const text = `${candidate.quality || ''} ${candidate.title || ''} ${candidate.url || ''}`;
  if (/\b(2160p|4k|uhd)\b/i.test(text)) return 5;
  if (/\b(1080p|fhd)\b/i.test(text)) return 4;
  if (/\b(720p|hd)\b/i.test(text)) return 3;
  if (/\b(480p)\b/i.test(text)) return 2;
  if (/\b(360p)\b/i.test(text)) return 1;
  return 0;
}

function normalizeCandidates(byProvider, allowedFormats, { allowPrivate = false } = {}) {
  const seen = new Set();
  const out = [];
  for (const { provider, candidates } of byProvider) {
    if (!Array.isArray(candidates)) continue;
    for (const raw of candidates) {
      if (!raw?.url) continue;
      const candidate = { ...raw, source: raw.source || provider };
      if (!isAllowedStreamUrl(candidate.url, { allowPrivate })) continue;
      const format = detectFormat(candidate.url, candidate.contentType);
      if (!format || !allowedFormats.includes(format)) continue;
      let key;
      try {
        key = new URL(candidate.url).href;
      } catch {
        continue;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...candidate, format, _provider: provider });
    }
  }
  // Mejor calidad primero, estable dentro del mismo nivel.
  return out
    .map((c, i) => ({ c, i }))
    .sort((a, b) => qualityScore(b.c) - qualityScore(a.c) || a.i - b.i)
    .map(({ c }) => c);
}

function applyCaps(candidates, { maxStreams, maxPerProvider }) {
  const perProvider = new Map();
  const out = [];
  for (const c of candidates) {
    if (out.length >= maxStreams) break;
    const count = perProvider.get(c._provider) || 0;
    if (count >= maxPerProvider) continue;
    perProvider.set(c._provider, count + 1);
    out.push(c);
  }
  return out;
}

/**
 * Orquestador: metadatos internos → proveedores → filtro de formato →
 * verificación opcional → deduplicado y límites → streams de Stremio.
 */
export async function resolveStreams(target, userConfig, config, opts = {}) {
  if (!target) return [];
  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs || config.providerTimeoutMs || 15000;
  const allowedFormats = (userConfig.formats || []).filter((f) => config.formats.includes(f));
  const formats = allowedFormats.length ? allowedFormats : config.formats;
  const providers = opts.providers || getProviders(config);
  if (!providers.length) return [];

  const hints = Object.prototype.hasOwnProperty.call(opts, 'hints')
    ? opts.hints
    : await getTitleHints(target, config, { fetchImpl, timeoutMs: Math.min(4000, timeoutMs) }).catch(() => null);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let settled;
  try {
    settled = await Promise.allSettled(
      providers.map((p) =>
        (p.resolve || p.run)(target, hints, config, {
          fetchImpl,
          timeoutMs,
          signal: controller.signal,
        }),
      ),
    );
  } finally {
    clearTimeout(timer);
  }

  const byProvider = settled.map((result, i) => {
    const name = providers[i].name;
    const m = metric(name);
    if (result.status === 'fulfilled') {
      const list = Array.isArray(result.value) ? result.value : [];
      if (list.length) m.ok += 1;
      else m.empty += 1;
      return { provider: name, candidates: list };
    }
    m.errors += 1;
    m.lastError = String(result.reason?.message || result.reason).slice(0, 160);
    return { provider: name, candidates: [] };
  });

  let candidates = normalizeCandidates(byProvider, formats, {
    allowPrivate: config.allowPrivateNetwork,
  });

  const maxStreams = Math.min(
    Math.max(1, userConfig.maxStreams || config.maxStreams),
    Math.max(1, config.maxStreams),
  );
  const maxPerProvider = Math.max(1, config.maxStreamsPerProvider || 5);

  // Verificación: se prueban como mucho el doble del máximo pedido para
  // poder descartar caídas sin quedarse sin resultados.
  const verify = opts.verify !== undefined ? opts.verify : userConfig.verify !== false && config.verifyStreams;
  if (verify && candidates.length) {
    const toCheck = applyCaps(candidates, {
      maxStreams: Math.min(candidates.length, maxStreams * 2),
      maxPerProvider,
    });
    const checked = await Promise.all(
      toCheck.map(async (c) => {
        const result = await verifyStream(c.url, {
          timeoutMs: config.verifyTimeoutMs || 5500,
          fetchImpl,
          allowPrivate: config.allowPrivateNetwork,
          expectedFormat: c.format,
        });
        if (!result.ok) return null;
        return { ...c, url: result.url || c.url, format: result.format || c.format };
      }),
    );
    candidates = checked.filter(Boolean);
  }

  const final = applyCaps(candidates, { maxStreams, maxPerProvider });
  return final.map(({ _provider, ...candidate }) => buildStream(candidate, candidate.format || detectFormat(candidate.url)));
}

export { qualityFromText };
