import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { getRequestContext, remainingBudgetMs } from '../utils/context.js';
import { assertOutboundUrl } from '../utils/outbound.js';
import { classifyMediaUrl, detectQuality, isBlacklistedUrl } from '../utils/stream.js';

const DEFAULT_ORIGIN = 'https://flystream.net';
const DEFAULT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHALLENGE_HOSTS = ['flystream.net', 'within.website', 'challenges.cloudflare.com'];
const MAX_STREAMS = 8;

export function buildFlystreamApiUrl(media, baseUrl = DEFAULT_ORIGIN, viewerId = randomUUID()) {
  if (!media || !['movie', 'series'].includes(media.type)) return null;
  const title = String(media.title || '').trim();
  if (!title || title.length > 180) return null;
  if (media.type === 'series' && (!Number.isSafeInteger(media.season) || media.season < 0
      || !Number.isSafeInteger(media.episode) || media.episode < 1)) return null;
  const url = new URL('/api/streams', baseUrl);
  url.searchParams.set('type', media.type === 'series' ? 'tv' : 'movie');
  url.searchParams.set('viewerId', String(viewerId));
  url.searchParams.set('title', title);
  if (media.tmdbId) url.searchParams.set('tmdbId', String(media.tmdbId));
  if (media.imdbId) url.searchParams.set('imdb', String(media.imdbId));
  if (media.year) url.searchParams.set('year', String(media.year));
  if (media.type === 'series') {
    url.searchParams.set('season', String(media.season));
    url.searchParams.set('episode', String(media.episode));
  }
  return url.href;
}

function allowedPlaybackUrl(raw, origin, declaredType = '') {
  if (typeof raw !== 'string' || !raw || isBlacklistedUrl(raw)) return null;
  let url;
  try {
    url = new URL(raw, origin);
    const root = new URL(origin).hostname.toLowerCase();
    const host = url.hostname.toLowerCase();
    if (host !== root && !host.endsWith(`.${root}`)) return null;
    url.href = assertOutboundUrl(url.href, { allowPrivate: false });
  } catch {
    return null;
  }
  const format = classifyMediaUrl(url.href, declaredType);
  if (!['hls', 'mp4', 'mkv'].includes(format)) return null;
  return { url: url.href, format };
}

/** Map the documented `/api/streams` response while keeping session material in headers. */
export function mapFlystreamResponse(payload, media, session = {}, origin = DEFAULT_ORIGIN) {
  if (!Array.isArray(payload?.streams)) return [];
  const cookie = String(session.cookie || '').slice(0, 16_000);
  if (!cookie) return [];
  let cookieDomain = '';
  try { cookieDomain = new URL(origin).hostname.toLowerCase(); } catch { return []; }
  const headers = {
    'User-Agent': String(session.userAgent || DEFAULT_UA).slice(0, 300),
    Referer: `${origin.replace(/\/+$/, '')}/`,
    Cookie: cookie,
  };
  const out = [];
  const seen = new Set();
  for (const entry of payload.streams) {
    if (!entry || typeof entry !== 'object') continue;
    const safe = allowedPlaybackUrl(
      entry.url,
      origin,
      entry.format || entry.mime || entry.contentType || entry.type,
    );
    if (!safe || seen.has(safe.url)) continue;
    seen.add(safe.url);
    const quality = String(entry.quality || 'Auto').slice(0, 24);
    const codec = String(entry.videoCodec || '').slice(0, 24);
    const bucket = /^s\d{1,2}$/i.test(String(entry.sourceBucket || '')) ? ` ${String(entry.sourceBucket).toUpperCase()}` : '';
    out.push({
      ...safe,
      provider: 'FlyStream',
      cookieDomain,
      quality: detectQuality(safe.url, quality),
      language: 'Audio original',
      title: `FlyStream${bucket} ${quality}${codec ? ` ${codec}` : ''}`,
      headers,
      subtitles: [],
    });
    if (out.length >= MAX_STREAMS) break;
  }
  return out;
}

function isAllowedChallengeHost(host) {
  const normalized = String(host || '').toLowerCase().replace(/\.$/, '');
  return CHALLENGE_HOSTS.some((suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`));
}

/**
 * Historical resolver retained for offline fixtures and reference, not part of
 * `PROVIDER_RESOLVERS`. Playback requires short-lived session cookies, so do not
 * re-register this source without a separate security review.
 */
export async function resolveFlystreamStreams(media, config = {}) {
  const origin = String(config.flystreamBaseUrl || DEFAULT_ORIGIN).replace(/\/+$/, '');
  const apiUrl = buildFlystreamApiUrl(media, origin);
  if (!apiUrl) return [];
  const signal = getRequestContext()?.signal;
  const budget = Math.max(1000, Math.min(config.perProviderTimeoutMs || 24_000, remainingBudgetMs() - 250));
  const deadline = Date.now() + budget;
  let browser;
  let context;
  try {
    const executablePath = process.env.FLYSTREAM_CHROMIUM_EXECUTABLE
      || process.env.MOVY_CHROMIUM_EXECUTABLE || process.env.CHROME_PATH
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
      userAgent: DEFAULT_UA,
    });
    const page = await context.newPage();
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (signal?.aborted || Date.now() >= deadline) return route.abort();
      if (!['GET', 'HEAD'].includes(request.method())) return route.abort();
      try {
        const safeUrl = assertOutboundUrl(request.url(), { allowPrivate: false });
        if (!isAllowedChallengeHost(new URL(safeUrl).hostname)) return route.abort();
      } catch {
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(`${origin}/`, {
      waitUntil: 'domcontentloaded',
      timeout: Math.min(10_000, Math.max(1000, deadline - Date.now())),
    }).catch(() => null);
    if (Date.now() < deadline && !signal?.aborted) await page.waitForTimeout(2500).catch(() => {});
    const requestApi = async () => page.evaluate(async (url) => {
      try {
        const response = await fetch(url, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        const text = await response.text();
        let data = null;
        try { data = JSON.parse(text); } catch { /* challenge page, not JSON */ }
        return { status: response.status, data };
      } catch {
        return { status: 0, data: null };
      }
    }, apiUrl);
    let response = await requestApi();
    if (response.status === 403 && Date.now() < deadline - 2500 && !signal?.aborted) {
      await page.waitForTimeout(2500).catch(() => {});
      response = await requestApi();
    }
    if (response.status < 200 || response.status >= 300 || !response.data) return [];
    const cookies = await context.cookies(origin);
    const sessionCookie = cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    return mapFlystreamResponse(response.data, media, {
      cookie: sessionCookie,
      userAgent: await page.evaluate(() => navigator.userAgent).catch(() => DEFAULT_UA),
    }, origin);
  } catch {
    return [];
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

export const flystreamConstants = Object.freeze({ DEFAULT_ORIGIN, DEFAULT_UA });
