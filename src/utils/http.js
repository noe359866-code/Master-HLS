import { getRequestContext } from './context.js';
import { allowPrivateNetwork, assertOutboundUrl, publicOnlyDispatcher } from './outbound.js';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function buildBrowserHeaders(extra = {}) {
  return {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
    ...extra,
  };
}

export function buildApiHeaders(extra = {}) {
  return {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: 'application/json, text/javascript, text/plain, */*;q=0.8',
    'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
    'X-Requested-With': 'XMLHttpRequest',
    ...extra,
  };
}

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Aborted'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/* ------------------------------------------------------------------ *
 * Concurrency control: a global cap plus a per-host cap so 8 providers
 * scraping in parallel never open 100 sockets to one CDN (which gets
 * the Render IP rate-limited or banned).
 * ------------------------------------------------------------------ */

const LIMITS = { global: 32, perHost: 6 };
let activeGlobal = 0;
const activeByHost = new Map();
const waitQueue = [];
const stats = { requests: 0, retries: 0, deduped: 0, queued: 0, failed: 0, aborted: 0 };

export function getHttpStats() {
  return { ...stats, active: activeGlobal, queued: waitQueue.length, hosts: activeByHost.size };
}

export function setHttpLimits({ global, perHost } = {}) {
  if (Number.isFinite(global) && global > 0) LIMITS.global = Math.floor(global);
  if (Number.isFinite(perHost) && perHost > 0) LIMITS.perHost = Math.floor(perHost);
}

function hostOf(url) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return 'unknown';
  }
}

function canRun(host) {
  return activeGlobal < LIMITS.global && (activeByHost.get(host) || 0) < LIMITS.perHost;
}

function acquire(host, signal) {
  if (signal?.aborted) return Promise.reject(new Error('Aborted'));
  if (canRun(host)) {
    activeGlobal++;
    activeByHost.set(host, (activeByHost.get(host) || 0) + 1);
    return Promise.resolve();
  }

  stats.queued++;
  return new Promise((resolve, reject) => {
    const waiter = { host, resolve, reject, signal };
    waitQueue.push(waiter);
    if (signal) {
      const onAbort = () => {
        const idx = waitQueue.indexOf(waiter);
        if (idx >= 0) waitQueue.splice(idx, 1);
        reject(new Error('Aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      waiter.cleanup = () => signal.removeEventListener('abort', onAbort);
    }
  });
}

function release(host) {
  activeGlobal = Math.max(0, activeGlobal - 1);
  const left = (activeByHost.get(host) || 1) - 1;
  if (left <= 0) activeByHost.delete(host);
  else activeByHost.set(host, left);

  // Wake the first waiter that can now run (FIFO, skip blocked hosts).
  for (let i = 0; i < waitQueue.length; i++) {
    const waiter = waitQueue[i];
    if (!canRun(waiter.host)) continue;
    waitQueue.splice(i, 1);
    waiter.cleanup?.();
    activeGlobal++;
    activeByHost.set(waiter.host, (activeByHost.get(waiter.host) || 0) + 1);
    waiter.resolve();
    break;
  }
}

function retryAfterMs(res) {
  const raw = res.headers?.get?.('retry-after');
  if (!raw) return 0;
  const secs = Number.parseInt(raw, 10);
  if (Number.isFinite(secs)) return Math.min(4000, Math.max(0, secs * 1000));
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.min(4000, Math.max(0, date - Date.now()));
  return 0;
}

/**
 * Fetch with a per-attempt timeout (including queue time). A consumer, when
 * supplied, runs before the timer and concurrency slot are released.
 */
async function request(
  url,
  {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 10_000,
    retries = 1,
    redirect = 'follow',
    signal = undefined,
    acceptUrl = undefined,
    allowPrivate = allowPrivateNetwork,
  },
  consume,
) {
  // This is an internal fixture/operator channel, never a URL parameter.
  // Truthy strings from scraped content must not weaken the SSRF policy.
  const privateAllowed = allowPrivate === true;
  const ctx = getRequestContext();
  const signals = [...new Set([signal, ctx?.signal].filter(Boolean))];
  const remaining = () => (ctx?.deadlineAt == null ? Infinity : ctx.deadlineAt - Date.now());
  const budgetAborted = () => signals.some((s) => s.aborted) || remaining() <= 0;
  const abortError = () => new Error('Aborted (request budget exceeded)');
  const budget = new AbortController();
  const onBudgetAbort = () => budget.abort();
  for (const s of signals) s.addEventListener('abort', onBudgetAbort, { once: true });

  let lastErr;
  const maxAttempts = Math.max(1, retries + 1);
  try {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (budgetAborted()) throw abortError();
      if (attempt > 0) {
        const backoff = Math.min(1500, 250 * 2 ** (attempt - 1));
        await sleep(Math.min(remaining(), Math.max(backoff, lastErr?.retryAfterMs || 0)), budget.signal);
        if (budgetAborted()) throw abortError();
        stats.retries++;
      }

      const controller = new AbortController();
      const timeout = new Error(`HTTP timeout (${timeoutMs}ms)`);
      const timer = setTimeout(() => controller.abort(timeout), Math.min(timeoutMs, remaining()));
      const onAbort = () => controller.abort(abortError());
      budget.signal.addEventListener('abort', onAbort, { once: true });
      try {
        let currentUrl = String(url);
        let currentMethod = method;
        let currentHeaders = headers;
        let currentBody = body;
        let redirects = 0;
        while (true) {
          // Do not delegate redirects to fetch: inspect EVERY hop before it is
          // requested, including a Location pointing at loopback/metadata IPs.
          let safeUrl;
          try {
            safeUrl = assertOutboundUrl(currentUrl, { allowPrivate: privateAllowed });
            if (acceptUrl && !acceptUrl(safeUrl)) throw new Error('Rejected redirect target');
          } catch (error) {
            error.policyRejected = true;
            throw error;
          }
          const host = hostOf(safeUrl);
          await acquire(host, controller.signal);
          let nextUrl;
          try {
            controller.signal.throwIfAborted();
            stats.requests++;
            const res = await fetch(safeUrl, {
              method: currentMethod,
              headers: currentHeaders,
              body: currentBody,
              redirect: 'manual',
              signal: controller.signal,
              ...(privateAllowed ? {} : { dispatcher: publicOnlyDispatcher }),
            });
            const location = res.headers?.get('location');
            const isRedirect = [301, 302, 303, 307, 308].includes(res.status);
            if (isRedirect && location && redirect === 'follow') {
              if (++redirects > 8) throw new Error('Too many HTTP redirects');
              // The next iteration performs the URL and policy checks before
              // connecting. Do not fetch the next hop if either rejects it.
              nextUrl = new URL(location, safeUrl).href;
              await res.body?.cancel().catch(() => {});
              const crossOrigin = new URL(nextUrl).origin !== new URL(safeUrl).origin;
              const upperMethod = currentMethod.toUpperCase();
              const becomesGet = (res.status === 303 && !['GET', 'HEAD'].includes(upperMethod))
                || ([301, 302].includes(res.status) && upperMethod === 'POST');
              if (crossOrigin && !becomesGet && (!['GET', 'HEAD'].includes(upperMethod) || currentBody != null)) {
                // A 307/308 (or an unchanged PUT/PATCH) would replay a provider
                // challenge or personal request body to a third party. Reject the
                // hop instead of trying to guess which body fields are sensitive.
                const error = new Error('Cross-origin redirect with a request body rejected');
                error.policyRejected = true;
                throw error;
              }
              if (crossOrigin) {
                // Manual redirects do not inherit fetch's credential stripping.
                // Referer can contain a signed query too, so remove it and Origin.
                const sanitized = new Headers(currentHeaders);
                for (const key of [
                  'authorization', 'proxy-authorization', 'cookie', 'cookie2',
                  'x-xvs-playback', 'x-api-key', 'api-key', 'x-auth-token',
                  'referer', 'origin',
                ]) {
                  sanitized.delete(key);
                }
                currentHeaders = sanitized;
              }
              if (becomesGet) {
                currentMethod = 'GET';
                currentBody = undefined;
                const sanitized = new Headers(currentHeaders);
                for (const key of ['content-type', 'content-length', 'transfer-encoding']) sanitized.delete(key);
                currentHeaders = sanitized;
              }
            } else if (isRedirect && redirect === 'error') {
              await res.body?.cancel().catch(() => {});
              throw new Error('HTTP redirect rejected');
            } else if (!res.ok && RETRYABLE_STATUSES.has(res.status) && attempt < maxAttempts - 1) {
              await res.body?.cancel().catch(() => {});
              lastErr = new Error(`HTTP ${res.status}`);
              lastErr.retryAfterMs = retryAfterMs(res);
            } else if (!consume) {
              return res;
            } else {
              try {
                // Keep the effective URL even when a fetch implementation does
                // not populate Response.url (e.g. a mocked redirect response).
                return await consume(res, safeUrl);
              } finally {
                if (!res.body?.locked) await res.body?.cancel().catch(() => {});
              }
            }
          } finally {
            release(host);
          }
          if (!nextUrl) break; // retry a retryable status
          currentUrl = nextUrl;
        }
      } catch (err) {
        if (budgetAborted()) throw abortError();
        if (err.policyRejected) throw err;
        lastErr = controller.signal.aborted ? controller.signal.reason : err;
      } finally {
        clearTimeout(timer);
        budget.signal.removeEventListener('abort', onAbort);
      }
    }
  } catch (err) {
    if (budgetAborted()) {
      stats.aborted++;
      throw abortError();
    }
    throw err;
  } finally {
    for (const s of signals) s.removeEventListener('abort', onBudgetAbort);
  }
  stats.failed++;
  throw lastErr;
}

/** Return a raw response; the timeout only covers arrival of headers. */
export function fetchWithTimeout(url, options = {}) {
  return request(url, options);
}

/** Keep the HTTP budget active while reading a response. */
export function withHttpResponse(url, options, consume) {
  return request(url, options, consume);
}

function charsetFrom(contentType) {
  const m = String(contentType || '').match(/charset=["']?([\w-]+)/i);
  if (!m) return 'utf-8';
  const cs = m[1].toLowerCase();
  if (cs === 'iso-8859-1' || cs === 'latin1') return 'windows-1252';
  return cs;
}

/** Decode at most maxBytes from the body, then cancel any remaining data. */
export async function readBodyCapped(res, maxBytes) {
  const reader = res.body?.getReader();
  if (!reader) return '';

  let out = '';
  let remaining = maxBytes;
  try {
    let decoder;
    try {
      decoder = new TextDecoder(charsetFrom(res.headers.get('content-type')));
    } catch {
      decoder = new TextDecoder();
    }
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) return out + decoder.decode();
      const chunk = value.subarray(0, remaining);
      remaining -= chunk.byteLength;
      out += decoder.decode(chunk, { stream: true });
    }
    // Don't emit a replacement character for a multibyte character cut by the cap.
    return out;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Only share reads with the same cancellation budget and identical options.
const globalFlights = new Map();
const contextualFlights = new WeakMap();

function currentFlights() {
  const ctx = getRequestContext();
  if (!ctx) return globalFlights;
  if (!contextualFlights.has(ctx)) contextualFlights.set(ctx, new Map());
  return contextualFlights.get(ctx);
}

export async function fetchText(
  url,
  {
    method = 'GET',
    body = undefined,
    headers = buildBrowserHeaders(),
    timeoutMs = 10_000,
    retries = 1,
    maxBytes = 2_500_000,
    redirect = 'follow',
    dedupe = true,
    acceptUrl = undefined,
    allowPrivate = allowPrivateNetwork,
  } = {},
) {
  const privateAllowed = allowPrivate === true;
  let flights;
  let key;
  try {
    if (dedupe && !acceptUrl && method.toUpperCase() === 'GET' && body == null) {
      flights = currentFlights();
      key = JSON.stringify([String(url), [...new Headers(headers)], timeoutMs, retries, maxBytes, redirect, privateAllowed]);
      const pending = flights.get(key);
      if (pending) {
        stats.deduped++;
        return await pending;
      }
    }

    const task = withHttpResponse(url, { method, headers, body, timeoutMs, retries, redirect, acceptUrl, allowPrivate: privateAllowed }, async (res, effectiveUrl) => {
      const result = { ok: res.ok, status: res.status, url: res.url || effectiveUrl || url, text: '' };
      if (!res.ok) return result;
      result.contentType = res.headers.get('content-type') || '';
      result.contentDisposition = res.headers.get('content-disposition') || '';
      result.text = await readBodyCapped(res, maxBytes);
      return result;
    });
    if (key) flights.set(key, task);
    try {
      return await task;
    } finally {
      if (key) flights.delete(key);
    }
  } catch (err) {
    return { ok: false, status: 0, url, text: '', error: err?.message || String(err) };
  }
}

export async function fetchJson(
  url,
  {
    method = 'GET',
    body = undefined,
    headers = buildApiHeaders(),
    timeoutMs = 10_000,
    retries = 1,
    maxBytes = 2_500_000,
    dedupe = true,
    acceptUrl = undefined,
    allowPrivate = allowPrivateNetwork,
  } = {},
) {
  const res = await fetchText(url, { method, body, headers, timeoutMs, retries, maxBytes, dedupe, acceptUrl, allowPrivate });
  if (!res.ok || !res.text) {
    return { ok: false, status: res.status, url: res.url || url, data: null, error: res.error };
  }
  try {
    return { ok: true, status: res.status, url: res.url || url, data: JSON.parse(res.text) };
  } catch (err) {
    return { ok: false, status: res.status, url: res.url || url, data: null, error: err?.message || 'Invalid JSON' };
  }
}

export function getOrigin(url, fallback = '') {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return fallback;
  }
}

export function resolveUrl(baseUrl, raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (/^(?:#|javascript:|data:|mailto:|about:|blob:)/i.test(value)) return null;
  try {
    const url = value.startsWith('//') ? new URL(`https:${value}`) : new URL(value, baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
