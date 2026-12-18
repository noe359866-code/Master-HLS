import { PARTIAL_METADATA_TTL_MS, formatTitleLabel, resolveMediaMetadata } from '../tmdb.js';
import { buildMediaHostRules, findHostRule } from '../utils/allowlist.js';
import { TtlCache } from '../utils/cache.js';
import { credentialFingerprint } from '../utils/cache-key.js';
import { BudgetExceededError, getRequestContext, remainingBudgetMs, runWithRequestContext, withBudget } from '../utils/context.js';
import { assertOutboundUrl } from '../utils/outbound.js';
import {
  candidateIdentity,
  classifyMediaUrl,
  detectQuality,
  normalizeLanguage,
  qualityScore,
  sanitizeSubtitleTracks,
  toStremioStream,
  verifyCandidatesParallel,
  vimeosPlaybackCredential,
} from '../utils/stream.js';
import { resolveMovyStreams } from './movy.js';
import { resolveSevenMoviesStreams } from './sevenmovies.js';
import { resolveFlystreamStreams } from './flystream.js';
import { resolveAnimeLatamStreams } from './animelatam.js';
import { resolveAnimeAV1Streams } from './animeav1.js';
import { resolveAnimeFLVStreams } from './animeflv.js';
import { resolveCuevana3Streams } from './cuevana3.js';
import { resolveFanPelisStreams } from './fanpelis.js';
import { resolveFlixLatamStreams } from './flixlatam.js';
import { resolveLatanimeStreams } from './latanime.js';
import { resolvePelis182Streams } from './pelis182.js';
import { resolvePelisJuanitaStreams } from './pelisjuanita.js';
import { resolveLaMovieStreams } from './lamovie.js';
import { resolveCineCalidadStreams } from './spanish-catalogs.js';
import { resolveSpinFlixStreams } from './spinflix.js';
import { resolveVideoAppStreams } from './videoapp.js';
import { resolveVideoAPIStreams } from './videoapi.js';
import { resolveVidRiftStreams } from './vidrift.js';
import { resolveGanoVideoStreams } from './ganovideo.js';
import { resolveDramaFunStreams } from './dramafun.js';
import { resolveYouplexStreams } from './youplex.js';
import { resolveRgShowsStreams, resolveVidZeeStreams, resolveVixSrcStreams } from './direct-providers.js';
import { resolveMP4HydraStreams } from './mp4hydra.js';
import { resolveCineHDPlusStreams, resolveVerHdLinkStreams } from './spanish-mirrors.js';
import { SIGNED_URL_SAFETY_MARGIN_MS, isSignedUrlExpired, signedUrlCacheTtlMs, signedUrlExpiryMs } from '../utils/signed-url.js';
import { filterCandidatesByAudioLanguage, matchesAudioLanguage, normalizeAudioFilter } from '../utils/languages.js';
import { BROWSER_PROVIDER_KEYS, browserStatus } from '../utils/browser.js';
import { resolveTungTubeStreams } from './tungtube.js';

const streamCache = new TtlCache({ maxEntries: 500, defaultTtlMs: 30 * 60 * 1000 });

/**
 * Allowlist decision for one extracted candidate: playable format (HLS/MP4/MKV/DASH)
 * and, when `strictHosts` is enabled, a host on the media allowlist (see
 * `utils/allowlist.js`). Movy's rotating CDN hosts pass format checks in the
 * default mode without requiring every dynamic hostname to be pre-registered.
 */
export function allowlistCandidate(candidate, { rules = buildMediaHostRules(), strictHosts = true } = {}) {
  const urls = [...new Set([candidate?.url, candidate?.finalUrl].filter(Boolean))];
  if (urls.some((url) => isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS))) {
    return { ok: false, reason: 'expiracion' };
  }
  const targetUrl = candidate?.finalUrl || candidate?.url;
  const fmt = classifyMediaUrl(targetUrl, candidate?.format || candidate?.declaredType);
  if (!fmt) return { ok: false, reason: 'formato' };
  let match = null;
  try {
    for (const url of urls) {
      const parsed = new URL(assertOutboundUrl(url));
      if (parsed.username || parsed.password) return { ok: false, reason: 'host' };
      const current = findHostRule(url, { rules });
      if (strictHosts && !current?.roles.includes('video')) return { ok: false, reason: 'host' };
      if (url === targetUrl) match = current;
    }
  } catch {
    return { ok: false, reason: 'host' };
  }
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
export function safeProviderError(error, config = {}) {
  let message = String(error?.message || error || 'Unknown error');
  for (const credential of [config.tmdbApiKey, config.youplexScraperSecret, config.configSecret]) {
    if (typeof credential === 'string' && credential.length >= 3) {
      message = message.replaceAll(credential, '[redacted]');
      message = message.replaceAll(encodeURIComponent(credential), '[redacted]');
    }
  }
  message = message
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/((?:cookie|cookie2|authorization|proxy-authorization|x-xvs-playback|x-api-key|api-key)\s*[:=]\s*)[^\r\n]*/gi, '$1[redacted]')
    // Error text is diagnostic, not a replay log. No signed query parameter is
    // needed to troubleshoot a provider and all of them can carry credentials.
    .replace(/([?&])[^=\s&]+=[^&\s]*/gi, '$1[redacted]')
    .replace(/Bearer\s+[a-zA-Z0-9._~+/-]+/gi, 'Bearer [redacted]');
  return message.slice(0, 200);
}

function runProvider(name, resolver, meta, config) {
  const parent = getRequestContext();
  const ms = Math.max(1, Math.min(
    config.providerTimeoutMs || 30_000,
    config.perProviderTimeoutMs || 24_000,
    // Settle strictly before the provider-stage deadline: a source landing on
    // exactly that tick would race the stage cutoff and could discard the
    // streams that other providers already delivered.
    Math.max(1, remainingBudgetMs() - 200),
  ));
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const controller = new AbortController();
    const deadlineAt = Math.min(startedAt + ms, parent?.deadlineAt ?? Infinity);
    let settled = false;
    let timer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      parent?.signal?.removeEventListener('abort', onParentAbort);
      const elapsedMs = Date.now() - startedAt;
      if (controller.signal.aborted || parent?.signal?.aborted || elapsedMs >= ms) {
        controller.abort();
        resolve({ ok: false, streams: [], error: `Timeout (${ms}ms) in ${name}`, timedOut: true, elapsedMs });
      } else {
        resolve({ ...result, elapsedMs });
      }
    };

    const onParentAbort = () => {
      controller.abort();
      finish();
    };
    if (parent?.signal?.aborted) return onParentAbort();
    parent?.signal?.addEventListener('abort', onParentAbort, { once: true });
    timer = setTimeout(onParentAbort, ms);

    Promise.resolve()
      .then(() => runWithRequestContext({ signal: controller.signal, deadlineAt }, () => resolver(meta, config)))
      .then((streams) => finish({ ok: true, streams: Array.isArray(streams) ? streams : [] }))
      .catch((err) => finish({ ok: false, streams: [], error: safeProviderError(err, config) }));
  });
}

function languagePriority(rawLang) {
  const { code } = normalizeLanguage(rawLang);
  if (code === 'LAT') return 5;
  if (code === 'DUAL') return 4;
  if (code === 'CAST') return 3;
  if (code === 'SUB') return 2;
  if (code === 'ENG') return 1;
  return 0;
}

function sortCandidates(list) {
  return [...list].sort((a, b) => {
    // Prefer positively verified candidates when the final stream cap is tight.
    const verifiedPriority = Number(Boolean(b.verified)) - Number(Boolean(a.verified));
    if (verifiedPriority !== 0) return verifiedPriority;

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

export const PROVIDER_RESOLVERS = [
  ['Movy', 'enableMovy', resolveMovyStreams],
  ['7Movies', 'enableSevenMovies', resolveSevenMoviesStreams],
  ['FlyStream', 'enableFlyStream', resolveFlystreamStreams],
  ['AnimeLatam', 'enableAnimeLatam', resolveAnimeLatamStreams],
  ['FlixLatam', 'enableFlixLatam', resolveFlixLatamStreams],
  ['Latanime', 'enableLatanime', resolveLatanimeStreams],
  ['Pelis182', 'enablePelis182', resolvePelis182Streams],
  ['SpinFlix', 'enableSpinFlix', resolveSpinFlixStreams],
  ['Cuevana3', 'enableCuevana3', resolveCuevana3Streams],
  ['FanPelis', 'enableFanPelis', resolveFanPelisStreams],
  ['Youplex', 'enableYouplex', resolveYouplexStreams],
  ['CineCalidad', 'enableCineCalidad', resolveCineCalidadStreams],
  ['PelisJuanita', 'enablePelisJuanita', resolvePelisJuanitaStreams],
  ['LaMovie', 'enableLaMovie', resolveLaMovieStreams],
  ['VideoApp', 'enableVideoApp', resolveVideoAppStreams],
  ['VideoAPI', 'enableVideoAPI', resolveVideoAPIStreams],
  ['VidRift', 'enableVidRift', resolveVidRiftStreams],
  ['GanoVideo', 'enableGanoVideo', resolveGanoVideoStreams],
  ['DramaFun', 'enableDramaFun', resolveDramaFunStreams],
  ['AnimeFLV', 'enableAnimeFLV', resolveAnimeFLVStreams],
  ['AnimeAV1', 'enableAnimeAV1', resolveAnimeAV1Streams],
  // Direct HTTP additions are opt-in until their current mirrors are validated.
  ['VixSrc', 'enableVixSrc', resolveVixSrcStreams],
  ['RgShows', 'enableRgShows', resolveRgShowsStreams],
  ['VidZee', 'enableVidZee', resolveVidZeeStreams],
  ['MP4Hydra', 'enableMP4Hydra', resolveMP4HydraStreams],
  ['CineHDPlus', 'enableCineHDPlus', resolveCineHDPlusStreams],
  ['VerHdLink', 'enableVerHdLink', resolveVerHdLinkStreams],
  ['TungTube', 'enableTungTube', resolveTungTubeStreams],
];

export function enabledProviderNames(config = {}) {
  return PROVIDER_RESOLVERS.filter(([, flag]) => config[flag]).map(([name]) => name);
}

export async function resolveAllStreams(target, config, { bypassCache = false } = {}) {
  const startedAt = Date.now();
  // The entire response, including TMDB, providers, verification AND a cache
  // recheck, has one deadline. A hanging stage cannot hold the HTTP response.
  const requestedMs = config.providerTimeoutMs || 30_000;
  // Strict apps (Nuvio, Wuplay) cut the connection at their own deadline: a
  // response that spends 99% of the budget arrives after the client gave up.
  // Reserve the tail (10%, at least 250 ms) for network latency and the
  // client's own processing so "finished on time" still means "arrives in time".
  const budgetMs = Math.max(1, requestedMs - Math.max(250, Math.round(requestedMs * 0.10)));
  try {
    return await withBudget(budgetMs, () =>
      resolveAllStreamsWithinBudget(target, config, { bypassCache, startedAt, budgetMs }), { enforce: true });
  } catch (error) {
    if (!(error instanceof BudgetExceededError)) throw error;
    return {
      meta: null, streams: [], candidates: [],
      diagnostics: {
        elapsedMs: Date.now() - startedAt,
        budgetMs,
        cacheHit: false,
        timedOut: true,
        providers: {}, rawCandidates: 0, verifiedCandidates: 0, totalStreams: 0,
      },
    };
  }
}

async function resolveAllStreamsWithinBudget(target, config, { bypassCache, startedAt, budgetMs }) {
  // Browser-backed providers launch a local Chromium. When the executable is
  // missing they fail on every call, their errors mark each resolution as
  // incomplete, and the stream cache never warms up — so every request
  // re-resolves from scratch and blows the client's deadline. Skip them
  // instead of running a launcher that cannot work; the skip is reported in
  // diagnostics.browserDisabled and /health.browser.
  const browser = browserStatus();
  const browserDisabled = [];
  const enabledProviders = PROVIDER_RESOLVERS.filter(([name, flag]) => {
    if (!config[flag]) return false;
    const browserKey = BROWSER_PROVIDER_KEYS[name];
    if (browserKey && !browser[browserKey].available) {
      browserDisabled.push(name);
      return false;
    }
    return true;
  });
  // Reject links that are already inside their playback safety margin before
  // consulting caches, verification, or Stremio's response serializer.
  const unexpiredCandidates = (candidates) => (Array.isArray(candidates) ? candidates : [])
    .filter((candidate) => [candidate?.url, candidate?.finalUrl].every((url) =>
      !url || !isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS)));
  const strictHosts = Boolean(config.strictMediaHostAllowlist);
  const audioLanguage = normalizeAudioFilter(config.audioLanguage, 'all');
  // With strict hosts, skipping verification would let the playback client's
  // own redirects evade the final-host policy. Strict mode always probes URLs.
  const verifyRequired = Boolean(config.verifyStreams || strictHosts);
  const hostRules = buildMediaHostRules(config);
  const allowUrl = (url, candidate) => allowlistCandidate(
    { url, format: candidate.format || candidate.declaredType },
    { rules: hostRules, strictHosts },
  ).ok;
  const allowSubtitleUrl = (url) => {
    if (isSignedUrlExpired(url, Date.now(), SIGNED_URL_SAFETY_MARGIN_MS)) return false;
    try {
      const parsed = new URL(assertOutboundUrl(url));
      if (parsed.username || parsed.password) return false;
      const match = findHostRule(url, { rules: hostRules });
      return !strictHosts || Boolean(match?.roles.some((role) => ['video', 'subtitle'].includes(role)));
    } catch {
      return false;
    }
  };
  const allowedFinal = (candidate) => allowUrl(candidate.finalUrl || candidate.url, candidate);
  // Providers can point at different origins or use a different scraper key on
  // the same process. Keep those results isolated without storing credentials
  // or signed provider URLs as plaintext cache keys.
  const sources = Object.entries(config)
    .filter(([name]) => /(?:BaseUrl|ApiUrl|Api|EncryptUrl)$/.test(name) || name === 'youplexScraperSecret')
    .sort(([a], [b]) => a.localeCompare(b));
  const cacheKey = JSON.stringify({
    raw: target.rawId,
    type: target.type,
    providers: enabledProviders.map(([name]) => name),
    tk: credentialFingerprint(config.tmdbApiKey),
    sources: credentialFingerprint(JSON.stringify(sources)),
    metadata: credentialFingerprint(JSON.stringify([
      config.nuvioBase, config.cinemetaBase, config.metadataLanguage, config.metadataRegion,
      config.tmdbApiBase,
    ])),
    pt: config.providerTimeoutMs,
    ppt: config.perProviderTimeoutMs,
    vt: config.verifyTimeoutMs,
    v: verifyRequired,
    ms: config.maxStreams,
    msp: config.maxStreamsPerProvider,
    sh: strictHosts,
    al: audioLanguage,
    mha: config.mediaHostAllowlist || '',
  });

  let cached = !bypassCache ? streamCache.get(cacheKey) : undefined;
  if (cached?.candidates) {
    const live = unexpiredCandidates(cached.candidates);
    if (live.length !== cached.candidates.length) {
      streamCache.delete(cacheKey);
      cached = live.length ? { ...cached, candidates: live } : undefined;
    }
  }
  let cacheHit = Boolean(cached);
  let cachePruned = false;
  const failedCachedIdentities = new Set();
  // A cached signed link may have expired since its first check. Re-verify on
  // every cache hit (bypassing the short verification cache). Never return a
  // previously verified-but-now-dead URL; keep independently verified healthy
  // siblings for this response and re-scrape on the next request.
  if (cached?.candidates.length && verifyRequired) {
    const available = Math.max(0, remainingBudgetMs() - 150);
    const fresh = available > 100
      ? await withBudget(available, () => verifyCandidatesParallel(
        cached.candidates.map((candidate) => ({
          ...candidate,
          url: candidate.finalUrl || candidate.url,
          format: classifyMediaUrl(candidate.finalUrl || candidate.url, candidate.format),
        })),
        { timeoutMs: Math.min(config.verifyTimeoutMs || 5500, available), concurrency: 8, bypassCache: true, allowUrl },
      ), { enforce: true }).catch((error) => {
        if (error instanceof BudgetExceededError) return [];
        throw error;
      })
      : [];
    const live = fresh.filter(allowedFinal);
    const liveIdentities = new Set(live.map(candidateIdentity).filter(Boolean));
    const previousUnverified = strictHosts ? [] : cached.candidates
      .filter((candidate) => !candidate.verified)
      .filter((candidate) => !liveIdentities.has(candidateIdentity(candidate)))
      .map((candidate) => ({ ...candidate, verified: false }));
    for (const candidate of cached.candidates) {
      const identity = candidateIdentity(candidate);
      if (candidate.verified && identity && !liveIdentities.has(identity)) failedCachedIdentities.add(identity);
    }
    const retained = [...live, ...previousUnverified];
    if (retained.length === cached.candidates.length) {
      cached = { ...cached, candidates: retained, verifiedCount: live.length };
    } else {
      streamCache.delete(cacheKey);
      if (retained.length > 0) {
        cached = { ...cached, candidates: retained, verifiedCount: live.length };
        cachePruned = true;
      } else {
        cached = undefined;
        cacheHit = false;
      }
    }
  }

  if (!cached) {
    // Reserve most of the request for providers and verification. Nested
    // budgets inherit the outer deadline; they cannot extend the client time.
    const totalMs = budgetMs ?? config.providerTimeoutMs ?? 30_000;
    const metaMs = Math.max(1, Math.min(3500, Math.floor(totalMs * 0.20), remainingBudgetMs() - 150));
    let metadataError = null;
    const meta = await withBudget(metaMs, () => resolveMediaMetadata(target, config.tmdbApiKey, config.tmdbApiBase, config),
      { enforce: true }).catch((error) => {
      // Metadata is optional for providers that use the supplied IMDb/TMDB ID
      // directly. Do not fail the entire stream request (or cache an empty
      // response) if an upstream lookup times out or returns malformed data.
      metadataError = error instanceof BudgetExceededError ? 'timeout' : 'error';
      return {
        ...target, title: target.imdbId || `TMDB ${target.tmdbId || ''}`,
        titles: [], year: null, metadataIncomplete: true,
      };
    });

    const remaining = remainingBudgetMs();
    const verifyReserve = verifyRequired ? Math.min(2500, Math.floor(remaining * 0.15)) : 0;
    const providerMs = Math.max(1, remaining - verifyReserve - 150);
    const providerPromises = enabledProviders.map(([name, , resolver]) =>
      runProvider(name, resolver, meta, config));
    let settled;
    try {
      settled = await withBudget(providerMs, () => Promise.all(providerPromises));
    } catch (error) {
      if (!(error instanceof BudgetExceededError)) throw error;
      // The stage cutoff arrived with sources still in flight. Every
      // runProvider settles when the stage signal aborts, so collect those
      // outcomes and deliver the providers that already answered instead of
      // discarding the whole response: non-responders are excluded, not fatal.
      settled = (await Promise.allSettled(providerPromises)).map((entry, index) => entry.value ?? {
        ok: false,
        streams: [],
        error: `Sin respuesta dentro del limite (${providerMs}ms) en ${enabledProviders[index][0]}`,
        timedOut: true,
        elapsedMs: providerMs,
      });
    }
    const providerStats = {};
    const rawCandidates = [];
    const seenCandidates = new Set();

    settled.forEach((res, idx) => {
      const providerName = enabledProviders[idx][0];
      const rejected = { host: 0, formato: 0, expiracion: 0, idioma: 0 };
      const validOnly = unexpiredCandidates(res.streams).filter((s) => {
        if (!matchesAudioLanguage(s, audioLanguage)) {
          rejected.idioma += 1;
          return false;
        }
        const decision = allowlistCandidate(s, { rules: hostRules, strictHosts });
        if (!decision.ok) {
          rejected[decision.reason] = (rejected[decision.reason] || 0) + 1;
          return false;
        }
        s.format = decision.format;
        if (decision.host) s.allowlistedHost = decision.host;
        return true;
      });
      providerStats[providerName] = {
        ok: res.ok,
        found: validOnly.length,
        rejectedByAllowlist: rejected.host + rejected.formato + rejected.expiracion,
        ...(rejected.host ? { rejectedHosts: rejected.host } : {}),
        ...(rejected.expiracion ? { rejectedExpired: rejected.expiracion } : {}),
        ...(rejected.idioma ? { rejectedByLanguage: rejected.idioma } : {}),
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
        const identity = candidateIdentity(s);
        if (!identity || failedCachedIdentities.has(identity) || seenCandidates.has(identity)) continue;
        seenCandidates.add(identity);
        rawCandidates.push(s);
      }
    });

    let finalCandidates = rawCandidates;
    let verifiedCount = null;
    let verificationIncomplete = false;
    if (verifyRequired && rawCandidates.length > 0) {
      // Pre-trim before paying the verification cost: keep a generous working
      // set (2x the final caps) so we don't probe streams we'd discard anyway.
      const working = limitCandidates(sortCandidates(rawCandidates), {
        maxTotal: (config.maxStreams ?? 15) * 2,
        maxPerProvider: (config.maxStreamsPerProvider ?? 5) + 2,
      });
      const available = Math.max(0, remainingBudgetMs() - 100);
      if (available <= 100) verificationIncomplete = true;
      const verifiedCandidates = available > 100
        ? await withBudget(available, () => verifyCandidatesParallel(working, {
          timeoutMs: Math.min(config.verifyTimeoutMs || 5500, available),
          concurrency: 8,
          // A stream-cache MISS must not reuse a five-minute positive result
          // from another user's config after a signed URL has expired.
          bypassCache: true,
          allowUrl,
          onIncomplete: () => { verificationIncomplete = true; },
        }), { enforce: true }).catch((error) => {
          if (error instanceof BudgetExceededError) {
            verificationIncomplete = true;
            return [];
          }
          throw error;
        })
        : [];
      const verifiedIdentities = new Set(verifiedCandidates.map(candidateIdentity).filter(Boolean));
      // Keep candidates that passed format/allowlist checks even if probing did
      // not confirm them. Verification is a best-effort availability signal,
      // not a reason to hide otherwise playable provider results.
      // Strict-host mode requires the redirect chain itself to verify against
      // the video allowlist, so only that mode suppresses failed probes.
      const unverifiedCandidates = strictHosts ? [] : working
        .filter((candidate) => !verifiedIdentities.has(candidateIdentity(candidate)))
        .map((candidate) => ({ ...candidate, verified: false }));
      finalCandidates = [...verifiedCandidates, ...unverifiedCandidates].filter(allowedFinal);
      verifiedCount = verifiedCandidates.filter(allowedFinal).length;
    } else {
      finalCandidates = finalCandidates.filter(allowedFinal);
    }

    finalCandidates = limitCandidates(sortCandidates(unexpiredCandidates(finalCandidates)), {
      maxTotal: config.maxStreams ?? 15,
      maxPerProvider: config.maxStreamsPerProvider ?? 5,
    });
    const knownExpiryTtls = finalCandidates.flatMap((candidate) =>
      [candidate.url, candidate.finalUrl]
        .filter((url) => url && signedUrlExpiryMs(url) !== null)
        .map((url) => signedUrlCacheTtlMs(url, config.streamCacheTtlMs || 30 * 60 * 1000)));
    const unsignedTtls = finalCandidates
      .filter((candidate) => [candidate.url, candidate.finalUrl]
        .every((url) => !url || signedUrlExpiryMs(url) === null))
      .map((candidate) => Number(candidate.unsignedCacheTtlMs))
      .filter((ttl) => Number.isFinite(ttl) && ttl > 0);
    const signedTtl = [...knownExpiryTtls, ...unsignedTtls].length
      ? Math.min(...knownExpiryTtls, ...unsignedTtls)
      : Infinity;

    cached = {
      meta,
      candidates: finalCandidates,
      providerStats,
      rawCount: rawCandidates.length,
      verifiedCount,
      metadataError,
    };

    const incomplete = verificationIncomplete
      || (verifyRequired && rawCandidates.length > 0 && finalCandidates.length === 0)
      || Object.values(providerStats).some((stat) => stat.timedOut || stat.error);
    if (!incomplete && remainingBudgetMs() > 0) {
      // Positive results with incomplete metadata stay usable but expire soon;
      // a missing title/ID or provider outage must never create a long-lived
      // empty response that hides recovery for users of another catalog.
      const maxTtl = config.streamCacheTtlMs || 30 * 60 * 1000;
      if (finalCandidates.length > 0) {
        // With verification switched off there is no safe recheck on a cache
        // hit. Limit unverified signed links to a brief window as well.
        const hasEphemeralPlayback = finalCandidates.some(
          (candidate) => candidate.provider === 'FlyStream' || vimeosPlaybackCredential(candidate),
        );
        const ttl = hasEphemeralPlayback
          ? Math.min(maxTtl, 30_000)
          : meta.metadataIncomplete || !verifyRequired
            ? Math.min(maxTtl, PARTIAL_METADATA_TTL_MS) : maxTtl;
        const safeTtl = Math.min(ttl, signedTtl);
        // TtlCache has a one-second floor; do not turn a shorter safe window
        // into a longer-lived entry than the signed URL permits.
        if (safeTtl >= 1000) streamCache.set(cacheKey, cached, safeTtl);
      } else if (!meta.metadataIncomplete && Array.isArray(meta.titles) && meta.titles.length > 0) {
        streamCache.set(cacheKey, cached, Math.min(maxTtl, PARTIAL_METADATA_TTL_MS));
      }
    }
  }

  const titleLabel = formatTitleLabel(cached.meta);
  // Recheck policy at the serialization boundary too. A cache entry must not
  // bypass a changed runtime allowlist or deliver an unvalidated finalUrl.
  const deliverableCandidates = filterCandidatesByAudioLanguage(
    unexpiredCandidates(cached.candidates), audioLanguage,
  ).filter(allowedFinal).map((candidate) => (Array.isArray(candidate.subtitles) ? {
    ...candidate,
    subtitles: sanitizeSubtitleTracks(candidate, { allowUrl, allowSubtitleUrl }),
  } : candidate));
  const streams = deliverableCandidates
    .map((c) => toStremioStream(c, { titleLabel, allowUrl, allowSubtitleUrl }))
    .filter(Boolean);

  return {
    meta: cached.meta,
    streams,
    candidates: deliverableCandidates,
    diagnostics: {
      elapsedMs: Date.now() - startedAt,
      ...(budgetMs != null ? { budgetMs } : {}),
      cacheHit,
      cachePruned,
      metadataIncomplete: Boolean(cached.meta?.metadataIncomplete),
      ...(cached.metadataError ? { metadataError: cached.metadataError } : {}),
      providers: cached.providerStats,
      rawCandidates: cached.rawCount,
      verifiedCandidates: cached.verifiedCount,
      totalStreams: streams.length,
      ...(browserDisabled.length ? { browserDisabled } : {}),
    },
  };
}
