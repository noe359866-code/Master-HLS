import { getRequestContext } from './context.js';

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
 * Fetch with timeout, bounded retries (honouring Retry-After), concurrency
 * limits and automatic cancellation from the active request budget.
 */
export async function fetchWithTimeout(
  url,
  {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 10_000,
    retries = 1,
    redirect = 'follow',
    signal = undefined,
  } = {},
) {
  const ctx = getRequestContext();
  const budgetSignal = signal || ctx?.signal;
  const host = hostOf(url);
  let lastErr = null;
  const maxAttempts = Math.max(1, retries + 1);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (budgetSignal?.aborted) {
      stats.aborted++;
      throw new Error('Aborted (request budget exceeded)');
    }

    if (attempt > 0) {
      const backoff = Math.min(1500, 250 * 2 ** (attempt - 1));
      await sleep(Math.max(backoff, lastErr?.retryAfterMs || 0), budgetSignal);
    }

    // Never wait longer than the remaining request budget.
    const remaining = ctx?.deadlineAt ? ctx.deadlineAt - Date.now() : timeoutMs;
    const effectiveTimeout = Math.max(300, Math.min(timeoutMs, remaining));

    await acquire(host, budgetSignal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);
    const onBudgetAbort = () => controller.abort();
    if (budgetSignal?.aborted) controller.abort();
    else budgetSignal?.addEventListener('abort', onBudgetAbort, { once: true });

    try {
      // The budget may have fired while we were queued for a slot.
      if (controller.signal.aborted) {
        stats.aborted++;
        throw new Error('Aborted (request budget exceeded)');
      }
      stats.requests++;
      const res = await fetch(url, {
        method,
        headers,
        body,
        redirect,
        signal: controller.signal,
      });

      if (!res.ok && RETRYABLE_STATUSES.has(res.status) && attempt < maxAttempts - 1) {
        await res.body?.cancel?.().catch(() => {});
        const err = new Error(`HTTP ${res.status}`);
        err.retryAfterMs = retryAfterMs(res);
        lastErr = err;
        stats.retries++;
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (budgetSignal?.aborted) {
        stats.aborted++;
        throw new Error('Aborted (request budget exceeded)');
      }
      stats.retries++;
      if (attempt >= maxAttempts - 1) break;
    } finally {
      clearTimeout(timer);
      budgetSignal?.removeEventListener('abort', onBudgetAbort);
      release(host);
    }
  }

  stats.failed++;
  throw lastErr || new Error(`Fetch failed for ${url}`);
}

function charsetFrom(contentType) {
  const m = String(contentType || '').match(/charset=["']?([\w-]+)/i);
  if (!m) return 'utf-8';
  const cs = m[1].toLowerCase();
  if (cs === 'iso-8859-1' || cs === 'latin1') return 'windows-1252';
  return cs;
}

/** Read at most maxBytes from a response body, then cancel the stream. */
async function readBodyCapped(res, maxBytes) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }

  const decoder = new TextDecoder(charsetFrom(res.headers.get('content-type')));
  let out = '';
  let bytes = 0;
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      out += decoder.decode(value, { stream: true });
      if (out.length >= maxBytes) break;
    }
    out += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out.length > maxBytes ? out.slice(0, maxBytes) : out;
}

// In-flight dedupe: identical concurrent page/API reads share one request.
const inFlight = new Map();

function flightKey(url, { method = 'GET', headers = {}, body = '' } = {}) {
  return [
    method,
    url,
    headers.Referer || headers.referer || '',
    headers.Cookie || headers.cookie || '',
    headers.Accept || headers.accept || '',
    typeof body === 'string' ? body : '',
  ].join('|');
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
  } = {},
) {
  const key = flightKey(url, { method, headers, body });
  if (dedupe && method === 'GET' && inFlight.has(key)) {
    stats.deduped++;
    const shared = await inFlight.get(key);
    // If the shared request was cancelled by another caller's budget,
    // retry independently instead of inheriting its failure.
    if (shared.ok || !/abort/i.test(shared.error || '')) return shared;
  }

  const task = (async () => {
    try {
      const res = await fetchWithTimeout(url, { method, headers, body, timeoutMs, retries, redirect });
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        return { ok: false, status: res.status, url: res.url || url, text: '' };
      }
      const text = await readBodyCapped(res, maxBytes);
      return {
        ok: true,
        status: res.status,
        url: res.url || url,
        contentType: res.headers.get('content-type') || '',
        text,
      };
    } catch (err) {
      return { ok: false, status: 0, url, text: '', error: err?.message || String(err) };
    } finally {
      inFlight.delete(key);
    }
  })();

  if (dedupe && method === 'GET') inFlight.set(key, task);
  return task;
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
  } = {},
) {
  const res = await fetchText(url, { method, body, headers, timeoutMs, retries, maxBytes, dedupe });
  if (!res.ok || !res.text) {
    return { ok: false, status: res.status, data: null, error: res.error };
  }
  try {
    return { ok: true, status: res.status, data: JSON.parse(res.text) };
  } catch (err) {
    return { ok: false, status: res.status, data: null, error: err?.message || 'Invalid JSON' };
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
    if (value.startsWith('//')) return `https:${value}`;
    return new URL(value, baseUrl).toString();
  } catch {
    return null;
  }
}
