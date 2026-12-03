import { formatTitleLabel, resolveMediaMetadata } from '../tmdb.js';
import { TtlCache } from '../utils/cache.js';
import {
  classifyMediaUrl,
  detectQuality,
  normalizeLanguage,
  qualityScore,
  toStremioStream,
  verifyCandidatesParallel,
} from '../utils/stream.js';
import { resolveCineHDPlusStreams } from './cinehdplus.js';
import { resolveCuevana3Streams } from './cuevana3.js';
import { resolveFlixLatamStreams } from './flixlatam.js';
import { resolveMovieMasterStreams } from './moviemaster.js';
import { resolvePelis182Streams } from './pelis182.js';
import { resolveSpinFlixStreams } from './spinflix.js';
import { resolveUltraPelisHDStreams } from './ultrapelishd.js';
import { resolveUnLimPlayStreams } from './unlimplay.js';

const streamCache = new TtlCache({ maxEntries: 500, defaultTtlMs: 30 * 60 * 1000 });

function withTimeout(promise, ms, label) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ ok: false, streams: [], error: `Timeout (${ms}ms) in ${label}` });
    }, ms);
    promise
      .then((streams) => {
        clearTimeout(timer);
        resolve({ ok: true, streams: Array.isArray(streams) ? streams : [] });
      })
      .catch((err) => {
        clearTimeout(timer);
        resolve({ ok: false, streams: [], error: err?.message || String(err) });
      });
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

export function clearStreamCache() {
  streamCache.clear();
}

export async function resolveAllStreams(target, config, { bypassCache = false } = {}) {
  const startedAt = Date.now();
  const cacheKey = JSON.stringify({
    raw: target.rawId,
    type: target.type,
    f: Boolean(config.enableFlixLatam),
    u: Boolean(config.enableUnLimPlay),
    p: Boolean(config.enablePelis182),
    c: Boolean(config.enableCineHDPlus),
    m: Boolean(config.enableMovieMaster),
    up: Boolean(config.enableUltraPelisHD),
    sf: Boolean(config.enableSpinFlix),
    c3: Boolean(config.enableCuevana3),
    uk: Boolean(config.unlimplayApiKey),
    tk: Boolean(config.tmdbApiKey),
    v: Boolean(config.verifyStreams),
  });

  let cached = !bypassCache ? streamCache.get(cacheKey) : undefined;
  if (!cached) {
    const meta = await resolveMediaMetadata(target, config.tmdbApiKey);

    const tasks = [];
    if (config.enableUnLimPlay) {
      tasks.push({
        name: 'UnLimPlay',
        promise: withTimeout(resolveUnLimPlayStreams(meta, config), config.providerTimeoutMs, 'UnLimPlay'),
      });
    }
    if (config.enableFlixLatam) {
      tasks.push({
        name: 'FlixLatam',
        promise: withTimeout(resolveFlixLatamStreams(meta, config), config.providerTimeoutMs, 'FlixLatam'),
      });
    }
    if (config.enablePelis182) {
      tasks.push({
        name: 'Pelis182',
        promise: withTimeout(resolvePelis182Streams(meta, config), config.providerTimeoutMs, 'Pelis182'),
      });
    }
    if (config.enableCineHDPlus) {
      tasks.push({
        name: 'CineHDPlus',
        promise: withTimeout(resolveCineHDPlusStreams(meta, config), config.providerTimeoutMs, 'CineHDPlus'),
      });
    }
    if (config.enableMovieMaster) {
      tasks.push({
        name: 'MovieMaster',
        promise: withTimeout(resolveMovieMasterStreams(meta, config), config.providerTimeoutMs, 'MovieMaster'),
      });
    }
    if (config.enableUltraPelisHD) {
      tasks.push({
        name: 'UltraPelisHD',
        promise: withTimeout(resolveUltraPelisHDStreams(meta, config), config.providerTimeoutMs, 'UltraPelisHD'),
      });
    }
    if (config.enableSpinFlix) {
      tasks.push({
        name: 'SpinFlix',
        promise: withTimeout(resolveSpinFlixStreams(meta, config), config.providerTimeoutMs, 'SpinFlix'),
      });
    }
    if (config.enableCuevana3) {
      tasks.push({
        name: 'Cuevana3',
        promise: withTimeout(resolveCuevana3Streams(meta, config), config.providerTimeoutMs, 'Cuevana3'),
      });
    }

    const settled = await Promise.all(tasks.map((t) => t.promise));
    const providerStats = {};
    const rawCandidates = [];
    const seenUrls = new Set();

    settled.forEach((res, idx) => {
      const providerName = tasks[idx].name;
      const validOnly = res.streams.filter((s) => {
        const fmt = classifyMediaUrl(s?.url, s?.format);
        if (!fmt) return false;
        s.format = fmt;
        return true;
      });
      providerStats[providerName] = {
        ok: res.ok,
        found: validOnly.length,
        error: res.error || null,
      };
      for (const s of validOnly) {
        if (seenUrls.has(s.url)) continue;
        seenUrls.add(s.url);
        rawCandidates.push(s);
      }
    });

    let finalCandidates = rawCandidates;
    if (config.verifyStreams && rawCandidates.length > 0) {
      const verified = await verifyCandidatesParallel(rawCandidates, {
        timeoutMs: 5500,
        concurrency: 8,
      });
      finalCandidates = verified;
    }

    finalCandidates = sortCandidates(finalCandidates);

    cached = {
      meta,
      candidates: finalCandidates,
      providerStats,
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
      providers: cached.providerStats,
      totalStreams: streams.length,
    },
  };
}
