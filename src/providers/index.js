import { formatTitleLabel, resolveMediaMetadata } from '../tmdb.js';
import { buildMediaHostRules, findHostRule } from '../utils/allowlist.js';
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
import { resolveAnimeAV1Streams } from './animeav1.js';
import { resolveAnimeFLVStreams } from './animeflv.js';
import { resolveCuevana3Streams } from './cuevana3.js';
import { resolveFanPelisStreams } from './fanpelis.js';
import { resolveHenaojaraStreams } from './henaojara.js';
import { resolveMovieMasterStreams } from './moviemaster.js';
import { resolveMovienerdsStreams } from './movienerds.js';
import { resolvePelis182Streams } from './pelis182.js';
import { resolvePelisForteStreams } from './pelisforte.js';
import { resolvePelisJuanitaStreams } from './pelisjuanita.js';
import { resolveLaMovieStreams } from './lamovie.js';
import { resolveCineCalidadStreams } from './spanish-catalogs.js';
import { resolveCiberDocumentalesStreams, resolveDocumentalesOnlineStreams } from './documentaries.js';
import { resolveSpinFlixStreams } from './spinflix.js';
import { resolveVideoAppStreams } from './videoapp.js';
import { resolveVideoAPIStreams } from './videoapi.js';
import { resolveVidRiftStreams } from './vidrift.js';
import { resolveFlixHQStreams } from './flixhq.js';
import { resolveGanoVideoStreams } from './ganovideo.js';
import { resolveDramaFunStreams } from './dramafun.js';
import { resolveYouplexStreams } from './youplex.js';

const streamCache = new TtlCache({ maxEntries: 500, defaultTtlMs: 30 * 60 * 1000 });

/**
 * Allowlist decision for one extracted candidate: playable format (HLS/MP4/DASH)
 * and, when `strictHosts` is enabled, a host on the media allowlist (see
 * `utils/allowlist.js`). Rotating CDN hosts used by SpinFlix, Cuevana3,
 * MovieMaster, Pelis182 and third-party extractors pass format checks without
 * requiring every dynamic CDN domain to be pre-registered.
 */
export function allowlistCandidate(candidate, { rules = buildMediaHostRules(), strictHosts = true } = {}) {
  const fmt = classifyMediaUrl(candidate?.url, candidate?.format);
  if (!fmt) return { ok: false, reason: 'formato' };
  const match = findHostRule(candidate.url, { rules });
  if (!match && strictHosts) return { ok: false, reason: 'host' };
  return {
    ok: true,
    format: fmt,
    host: match?.host || null,
    rule: match?.rule || null,
    roles: match?.roles || [],
  };
}

export { buildMediaHostRules };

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
    const lp = languagePriority(b.language) - languagePriority(a.language);
    if (lp !== 0) return lp;

    const qa = qualityScore(detectQuality(a.url, a.quality, a.detectedHeight));
    const qb = qualityScore(detectQuality(b.url, b.quality, b.detectedHeight));
    if (qb !== qa) return qb - qa;

    if (a.format !== b.format) return a.format === 'hls' ? -1 : 1;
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
  ['Pelis182', 'enablePelis182', resolvePelis182Streams],
  ['MovieMaster', 'enableMovieMaster', resolveMovieMasterStreams],
  ['SpinFlix', 'enableSpinFlix', resolveSpinFlixStreams],
  ['Cuevana3', 'enableCuevana3', resolveCuevana3Streams],
  ['FanPelis', 'enableFanPelis', resolveFanPelisStreams],
  ['PelisForte', 'enablePelisForte', resolvePelisForteStreams],
  ['Movienerds', 'enableMovienerds', resolveMovienerdsStreams],
  ['Youplex', 'enableYouplex', resolveYouplexStreams],
  ['CineCalidad', 'enableCineCalidad', resolveCineCalidadStreams],
  ['PelisJuanita', 'enablePelisJuanita', resolvePelisJuanitaStreams],
  ['LaMovie', 'enableLaMovie', resolveLaMovieStreams],
  ['VideoApp', 'enableVideoApp', resolveVideoAppStreams],
  ['VideoAPI', 'enableVideoAPI', resolveVideoAPIStreams],
  ['VidRift', 'enableVidRift', resolveVidRiftStreams],
  ['FlixHQ', 'enableFlixHQ', resolveFlixHQStreams],
  ['GanoVideo', 'enableGanoVideo', resolveGanoVideoStreams],
  ['DramaFun', 'enableDramaFun', resolveDramaFunStreams],
  ['AnimeFLV', 'enableAnimeFLV', resolveAnimeFLVStreams],
  ['AnimeAV1', 'enableAnimeAV1', resolveAnimeAV1Streams],
  ['Henaojara', 'enableHenaojara', resolveHenaojaraStreams],
  ['CiberDocumentales', 'enableCiberDocumentales', resolveCiberDocumentalesStreams],
  ['DocumentalesOnline', 'enableDocumentalesOnline', resolveDocumentalesOnlineStreams],
];

export async function resolveAllStreams(target, config, { bypassCache = false } = {}) {
  const startedAt = Date.now();
  const enabledProviders = PROVIDER_RESOLVERS.filter(([, flag]) => config[flag]);
  const strictHosts = Boolean(config.strictMediaHostAllowlist);
  const cacheKey = JSON.stringify({
    raw: target.rawId,
    type: target.type,
    providers: enabledProviders.map(([name]) => name),
    tk: Boolean(config.tmdbApiKey),
    v: Boolean(config.verifyStreams),
    ms: config.maxStreams,
    msp: config.maxStreamsPerProvider,
    sh: strictHosts,
    mha: strictHosts ? config.mediaHostAllowlist || '' : '',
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

    const hostRules = buildMediaHostRules(config);

    settled.forEach((res, idx) => {
      const providerName = tasks[idx].name;
      const rejected = { host: 0, formato: 0 };
      const validOnly = res.streams.filter((s) => {
        const decision = allowlistCandidate(s, { rules: hostRules, strictHosts });
        if (!decision.ok) {
          rejected[decision.reason] += 1;
          return false;
        }
        s.format = decision.format;
        if (decision.host) s.allowlistedHost = decision.host;
        return true;
      });
      providerStats[providerName] = {
        ok: res.ok,
        found: validOnly.length,
        rejectedByAllowlist: rejected.host + rejected.formato,
        ...(rejected.host ? { rejectedHosts: rejected.host } : {}),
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
        if (seenUrls.has(s.url)) continue;
        seenUrls.add(s.url);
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
  const streams = cached.candidates.map((c) => toStremioStream(c, { titleLabel })).filter(Boolean);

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
