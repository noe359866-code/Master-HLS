import { formatTitleLabel, resolveMediaMetadata } from '../tmdb.js';
import { TtlCache } from '../utils/cache.js';
import { runWithRequestContext, withBudget } from '../utils/context.js';
import {
  classifyMediaUrl,
  detectQuality,
  normalizeLanguage,
  qualityScore,
  toStremioStream,
  verifyCandidatesParallel,
} from '../utils/stream.js';
import { resolveAreaDocumentalStreams } from './areadocumental.js';
import { resolveCineHDPlusStreams } from './cinehdplus.js';
import { resolveCuevana3Streams } from './cuevana3.js';
import { resolveDocumaniaTVStreams } from './documaniatv.js';
import { resolveFanPelisStreams } from './fanpelis.js';
import { resolveFlixLatamStreams } from './flixlatam.js';
import { resolveMovieMasterStreams } from './moviemaster.js';
import { resolveMovienerdsStreams } from './movienerds.js';
import { resolvePelis182Streams } from './pelis182.js';
import { resolvePelisForteStreams } from './pelisforte.js';
import { resolveP2PStreams } from './p2p.js';
import { resolvePelisJuanitaStreams } from './pelisjuanita.js';
import { resolveLaMovieStreams } from './lamovie.js';
import { resolveCineCalidadStreams } from './spanish-catalogs.js';
import { resolveSpinFlixStreams } from './spinflix.js';
import { resolveUnLimPlayStreams } from './unlimplay.js';

const streamCache = new TtlCache({ maxEntries: 500, defaultTtlMs: 30 * 60 * 1000 });

/* ------------------------------------------------------------------ *
 * Provider health metrics (exposed on /health and the landing page)
 * ------------------------------------------------------------------ */
const providerMetrics = new Map();

export function getProviderMetrics() {
  const out = {};
  for (const [name, m] of providerMetrics.entries()) {
    out[name] = { ...m, avgMs: m.calls > 0 ? Math.round(m.totalMs / m.calls) : 0 };
  }
  return out;
}

export function resetProviderMetrics() {
  providerMetrics.clear();
}

function recordProviderMetric(name, { ok, found, error, timedOut, elapsedMs }) {
  const m =
    providerMetrics.get(name) || {
      calls: 0,
      ok: 0,
      empty: 0,
      errors: 0,
      timeouts: 0,
      totalMs: 0,
      lastError: null,
      lastElapsedMs: 0,
      lastAt: null,
    };
  m.calls++;
  m.totalMs += elapsedMs;
  m.lastElapsedMs = elapsedMs;
  m.lastAt = new Date().toISOString();
  if (timedOut) {
    m.timeouts++;
    m.lastError = error || 'Timeout';
  } else if (!ok) {
    m.errors++;
    m.lastError = error || 'Unknown error';
  } else if (found === 0) {
    m.empty++;
  } else {
    m.ok++;
    m.lastError = null;
  }
  providerMetrics.set(name, m);
}

/**
 * Run one provider inside its own cancellation budget. On timeout the
 * AbortSignal fires, so pending fetches are actually cancelled instead of
 * running as zombies after the response was already sent.
 */
function runProvider(name, resolver, meta, config) {
  const ms = config.providerTimeoutMs || 18_000;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const controller = new AbortController();
    const deadlineAt = startedAt + ms;
    let settled = false;
    let timer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const elapsedMs = Date.now() - startedAt;
      if (controller.signal.aborted || elapsedMs >= ms) {
        controller.abort();
        resolve({ ok: false, streams: [], error: `Timeout (${ms}ms) in ${name}`, timedOut: true, elapsedMs });
      } else {
        resolve({ ...result, elapsedMs });
      }
    };

    timer = setTimeout(() => {
      controller.abort();
      finish();
    }, ms);

    runWithRequestContext({ signal: controller.signal, deadlineAt }, () => resolver(meta, config))
      .then((streams) => finish({ ok: true, streams: Array.isArray(streams) ? streams : [] }))
      .catch((err) => finish({ ok: false, streams: [], error: err?.message || String(err) }));
  });
}

function languagePriority(rawLang) {
  const { code } = normalizeLanguage(rawLang);
  if (code === 'LAT') return 4;
  if (code === 'DUAL') return 3;
  if (code === 'CAST') return 2;
  if (code === 'SUB') return 1;
  return 0;
}

function sortCandidates(list) {
  return [...list].sort((a, b) => {
    // Between P2P releases: resolution, then source (REMUX > BluRay > WEB-DL),
    // then swarm health — the user's quality profile wins over language order.
    if (a.format === 'torrent' && b.format === 'torrent') {
      const q = qualityScore(detectQuality('', b.quality)) - qualityScore(detectQuality('', a.quality));
      if (q !== 0) return q;
      const tier = (b.sourceTier || 0) - (a.sourceTier || 0);
      if (tier !== 0) return tier;
      const seed = (b.seeders || 0) - (a.seeders || 0);
      if (seed !== 0) return seed;
      return languagePriority(b.language) - languagePriority(a.language);
    }
    const lp = languagePriority(b.language) - languagePriority(a.language);
    if (lp !== 0) return lp;

    const qa = qualityScore(detectQuality(a.url, a.quality, a.detectedHeight));
    const qb = qualityScore(detectQuality(b.url, b.quality, b.detectedHeight));
    if (qb !== qa) return qb - qa;

    if (a.format !== b.format) return a.format === 'hls' ? -1 : 1;
    if (a.format === 'torrent' && b.format === 'torrent') {
      return (b.seeders || 0) - (a.seeders || 0);
    }
    return 0;
  });
}

/**
 * Cap the final list so Stremio doesn't show 40 near-duplicate entries:
 * keep the best `maxPerProvider` per provider (sorted order) up to `maxTotal`.
 */
export function limitCandidates(list, { maxTotal = 15, maxPerProvider = 5 } = {}) {
  const perProvider = new Map();
  const out = [];
  for (const c of list) {
    const provider = c.provider || 'Unknown';
    const count = perProvider.get(provider) || 0;
    if (count >= maxPerProvider) continue;
    perProvider.set(provider, count + 1);
    out.push(c);
    if (out.length >= maxTotal) break;
  }
  return out;
}

export function clearStreamCache() {
  streamCache.clear();
}

const PROVIDER_RESOLVERS = [
  ['UnLimPlay', 'enableUnLimPlay', resolveUnLimPlayStreams],
  ['FlixLatam', 'enableFlixLatam', resolveFlixLatamStreams],
  ['Pelis182', 'enablePelis182', resolvePelis182Streams],
  ['CineHDPlus', 'enableCineHDPlus', resolveCineHDPlusStreams],
  ['MovieMaster', 'enableMovieMaster', resolveMovieMasterStreams],
  ['SpinFlix', 'enableSpinFlix', resolveSpinFlixStreams],
  ['Cuevana3', 'enableCuevana3', resolveCuevana3Streams],
  ['FanPelis', 'enableFanPelis', resolveFanPelisStreams],
  ['PelisForte', 'enablePelisForte', resolvePelisForteStreams],
  ['AreaDocumental', 'enableAreaDocumental', resolveAreaDocumentalStreams],
  ['DocumaniaTV', 'enableDocumaniaTV', resolveDocumaniaTVStreams],
  ['Movienerds', 'enableMovienerds', resolveMovienerdsStreams],
  ['CineCalidad', 'enableCineCalidad', resolveCineCalidadStreams],
  ['PelisJuanita', 'enablePelisJuanita', resolvePelisJuanitaStreams],
  ['LaMovie', 'enableLaMovie', resolveLaMovieStreams],
  ['P2P', 'enableP2P', resolveP2PStreams],
];

export async function resolveAllStreams(target, config, { bypassCache = false } = {}) {
  const startedAt = Date.now();
  const enabledProviders = PROVIDER_RESOLVERS.filter(
    ([name, flag]) => config[flag] && (name === 'P2P' || config.enableDirectStreams !== false),
  );
  const cacheKey = JSON.stringify({
    raw: target.rawId,
    type: target.type,
    providers: enabledProviders.map(([name]) => name),
    uk: Boolean(config.unlimplayApiKey),
    tk: Boolean(config.tmdbApiKey),
    v: Boolean(config.verifyStreams),
    ms: config.maxStreams,
    msp: config.maxStreamsPerProvider,
    p2pMin: config.p2pMinQuality || 1080,
    p2pTrio: config.p2pTorrentio !== false,
    p2pLang: config.p2pLanguage || 'es',
    p2pProfile: config.p2pProfile || 'prefer',
    p2pEs: Boolean(config.p2pSpanishOnly),
    trioUrl: config.torrentioConfigUrl || '',
    mf: config.mediafusionUrl || '',
    comet: config.cometUrl || '',
  });

  let cached = !bypassCache ? streamCache.get(cacheKey) : undefined;
  const cacheHit = Boolean(cached);

  if (!cached) {
    // Metadata lookup has its own budget so a slow TMDB/Cinemeta can't
    // eat the whole request before the scrapers even start.
    const meta = await withBudget(8000, () => resolveMediaMetadata(target, config.tmdbApiKey));

    const tasks = enabledProviders.map(([name, , resolver]) => ({
      name,
      promise: runProvider(name, resolver, meta, config),
    }));

    const settled = await Promise.all(tasks.map((t) => t.promise));
    const providerStats = {};
    const rawCandidates = [];
    const seenUrls = new Set();

    settled.forEach((res, idx) => {
      const providerName = tasks[idx].name;
      const validOnly = res.streams.filter((s) => {
        // P2P candidates carry an infoHash instead of a URL (already gated to
        // 1080p–4K by the provider); everything else must be direct HLS/MP4.
        if (s?.format === 'torrent' && /^[a-f0-9]{40}$/i.test(String(s.infoHash || ''))) {
          return true;
        }
        const fmt = classifyMediaUrl(s?.url, s?.format);
        if (!fmt) return false;
        s.format = fmt;
        return true;
      });
      providerStats[providerName] = {
        ok: res.ok,
        found: validOnly.length,
        elapsedMs: res.elapsedMs,
        timedOut: Boolean(res.timedOut),
        error: res.error || null,
      };
      recordProviderMetric(providerName, {
        ok: res.ok,
        found: validOnly.length,
        error: res.error,
        timedOut: res.timedOut,
        elapsedMs: res.elapsedMs,
      });
      for (const s of validOnly) {
        const dedupeKey = s.format === 'torrent' ? `ih:${s.infoHash}:${s.fileIdx ?? ''}` : s.url;
        if (seenUrls.has(dedupeKey)) continue;
        seenUrls.add(dedupeKey);
        rawCandidates.push(s);
      }
    });

    let finalCandidates = rawCandidates;
    let verifiedCount = null;
    if (config.verifyStreams && rawCandidates.length > 0) {
      // Pre-trim before paying the verification cost: keep a generous working
      // set (2x the final caps) so we don't probe streams we'd discard anyway.
      const working = limitCandidates(sortCandidates(rawCandidates), {
        maxTotal: (config.maxStreams ?? 15) * 2,
        maxPerProvider: (config.maxStreamsPerProvider ?? 5) + 2,
      });
      const verifyTimeout = config.verifyTimeoutMs || 5500;
      finalCandidates = await withBudget(verifyTimeout * 2 + 4000, () =>
        verifyCandidatesParallel(working, {
          timeoutMs: verifyTimeout,
          concurrency: 8,
          bypassCache,
        }),
      );
      verifiedCount = finalCandidates.length;
    }

    finalCandidates = limitCandidates(sortCandidates(finalCandidates), {
      maxTotal: config.maxStreams ?? 15,
      maxPerProvider: config.maxStreamsPerProvider ?? 5,
    });

    cached = {
      meta,
      candidates: finalCandidates,
      providerStats,
      rawCount: rawCandidates.length,
      verifiedCount,
    };

    const ttl = finalCandidates.length > 0 ? config.streamCacheTtlMs : 2 * 60 * 1000;
    streamCache.set(cacheKey, cached, ttl);
  }

  const titleLabel = formatTitleLabel(cached.meta);
  const streams = cached.candidates.map((c) => toStremioStream(c, { titleLabel }));

  return {
    meta: cached.meta,
    streams,
    candidates: cached.candidates,
    diagnostics: {
      elapsedMs: Date.now() - startedAt,
      cacheHit,
      providers: cached.providerStats,
      rawCandidates: cached.rawCount,
      verifiedCandidates: cached.verifiedCount,
      totalStreams: streams.length,
    },
  };
}
