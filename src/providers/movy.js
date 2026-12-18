import { chromium } from 'playwright-core';
import { getRequestContext, remainingBudgetMs } from '../utils/context.js';
import { assertOutboundUrl } from '../utils/outbound.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl } from '../utils/stream.js';

const DEFAULT_BASE = 'https://www.movy.sx';
const MOVY_HOST_SUFFIXES = ['movy.sx', 'goldenkite.top', 'olivewave.top', 'mildtrail.top'];
let activeBrowsers = 0;
const browserWaiters = [];
const MAX_ACTIVE_BROWSERS = 2;

export function buildMovyUrl(media, baseUrl = DEFAULT_BASE) {
  if (!media || !['movie', 'series'].includes(media.type)) return null;
  const tmdbId = String(media.tmdbId || '');
  if (!/^[1-9]\d{0,9}$/.test(tmdbId)) return null;
  const base = String(baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  if (media.type === 'movie') return `${base}/movie/${tmdbId}?play=true`;
  if (!Number.isSafeInteger(media.season) || media.season < 0
      || !Number.isSafeInteger(media.episode) || media.episode < 1) return null;
  return `${base}/tv/${tmdbId}/${media.season}/${media.episode}?play=true`;
}

export function candidateFromMovyUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || isBlacklistedUrl(rawUrl)) return null;
  let url;
  try {
    url = assertOutboundUrl(rawUrl, { allowPrivate: false });
  } catch {
    return null;
  }
  const parsed = new URL(url);
  const path = parsed.pathname.toLowerCase();
  if (/\/(?:init|seg(?:ment)?)[-_]/i.test(path) || /\.(?:m4s|ts|vtt|mpd)(?:$|\/)/i.test(path)) return null;
  const format = classifyMediaUrl(url);
  if (!format || !['hls', 'mp4', 'mkv'].includes(format)) return null;
  return {
    url,
    format,
    provider: 'Movy',
    language: 'Audio original',
    quality: detectQuality(url, path.match(/(?:^|[-_])s?(2160|1440|1080|720|576|480|360|240)p(?:[-_.]|$)/i)?.[1]
      ? `${path.match(/(?:^|[-_])s?(2160|1440|1080|720|576|480|360|240)p(?:[-_.]|$)/i)[1]}p` : ''),
  };
}

function isAllowedMovyHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return MOVY_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

async function acquireBrowserSlot(signal) {
  if (signal?.aborted) throw new Error('Aborted');
  if (activeBrowsers < MAX_ACTIVE_BROWSERS) {
    activeBrowsers++;
    return;
  }
  await new Promise((resolve, reject) => {
    const waiter = { resolve, reject, signal, onAbort: null };
    waiter.onAbort = () => {
      const index = browserWaiters.indexOf(waiter);
      if (index >= 0) browserWaiters.splice(index, 1);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', waiter.onAbort, { once: true });
    browserWaiters.push(waiter);
  });
}

function releaseBrowserSlot() {
  activeBrowsers = Math.max(0, activeBrowsers - 1);
  const waiter = browserWaiters.shift();
  if (waiter) {
    waiter.signal?.removeEventListener('abort', waiter.onAbort);
    activeBrowsers++;
    waiter.resolve();
  }
}

/**
 * Movy's player only exposes its media URL after running the site's browser-side
 * source resolver. Keep the browser short-lived, restrict it to public GET/HEAD
 * traffic, and abort media requests as soon as a direct HLS/MP4/MKV URL is observed.
 */
export async function resolveMovyStreams(media, config = {}) {
  const pageUrl = buildMovyUrl(media, config.movyBaseUrl || DEFAULT_BASE);
  if (!pageUrl) return [];
  const signal = getRequestContext()?.signal;
  await acquireBrowserSlot(signal);
  let browser;
  let context;
  let page;
  const streams = new Map();
  const budget = Math.max(1000, Math.min(config.perProviderTimeoutMs || 24_000, remainingBudgetMs() - 250));
  const deadline = Date.now() + budget;

  try {
    const executablePath = process.env.MOVY_CHROMIUM_EXECUTABLE || process.env.CHROME_PATH
      || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined);
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
      headless: true,
      timeout: Math.min(6000, budget),
    });
    context = await browser.newContext({
      serviceWorkers: 'block',
      javaScriptEnabled: true,
      acceptDownloads: false,
      ignoreHTTPSErrors: false,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
    });
    page = await context.newPage();
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (signal?.aborted || Date.now() >= deadline) return route.abort();
      if (!['GET', 'HEAD'].includes(request.method())) return route.abort();
      let parsed;
      try {
        const safeUrl = assertOutboundUrl(request.url(), { allowPrivate: false });
        parsed = new URL(safeUrl);
        if (!isAllowedMovyHost(parsed.hostname)) return route.abort();
      } catch {
        return route.abort();
      }

      const candidate = candidateFromMovyUrl(parsed.href);
      if (candidate) {
        if (streams.size < 8) streams.set(candidate.url, candidate);
        // The orchestrator verifies each extracted link with its own bounded
        // HTTP client; do not let a headless page download the video itself.
        return route.abort();
      }
      return route.continue();
    });

    await page.goto(pageUrl, {
      waitUntil: 'domcontentloaded',
      timeout: Math.min(9000, Math.max(1000, deadline - Date.now())),
    }).catch(() => null);
    if (Date.now() < deadline && !signal?.aborted) {
      await page.locator('video').first().evaluate((video) => video.play()).catch(() => {});
      await page.waitForTimeout(Math.min(4500, Math.max(0, deadline - Date.now()))).catch(() => {});
    }
    return [...streams.values()];
  } catch (error) {
    if (streams.size > 0) return [...streams.values()];
    throw error;
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    releaseBrowserSlot();
  }
}
