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

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithTimeout(
  url,
  {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 10_000,
    retries = 1,
    redirect = 'follow',
  } = {},
) {
  let lastErr = null;
  const maxAttempts = Math.max(1, retries + 1);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await sleep(Math.min(1200, 250 * 2 ** (attempt - 1)));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers,
        body,
        redirect,
        signal: controller.signal,
      });

      if (!res.ok && RETRYABLE_STATUSES.has(res.status) && attempt < maxAttempts - 1) {
        await res.body?.cancel?.().catch(() => {});
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts - 1) break;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error(`Fetch failed for ${url}`);
}

export async function fetchText(
  url,
  {
    headers = buildBrowserHeaders(),
    timeoutMs = 10_000,
    retries = 1,
    maxBytes = 2_500_000,
  } = {},
) {
  try {
    const res = await fetchWithTimeout(url, { headers, timeoutMs, retries });
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, status: res.status, url: res.url || url, text: '' };
    }
    const text = await res.text();
    const clipped = text.length > maxBytes ? text.slice(0, maxBytes) : text;
    return {
      ok: true,
      status: res.status,
      url: res.url || url,
      contentType: res.headers.get('content-type') || '',
      text: clipped,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url,
      text: '',
      error: err?.message || String(err),
    };
  }
}

export async function fetchJson(
  url,
  {
    headers = buildApiHeaders(),
    timeoutMs = 10_000,
    retries = 1,
  } = {},
) {
  const res = await fetchText(url, { headers, timeoutMs, retries });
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
  if (/^(?:#|javascript:|data:|mailto:|about:)/i.test(value)) return null;
  try {
    if (value.startsWith('//')) return `https:${value}`;
    return new URL(value, baseUrl).toString();
  } catch {
    return null;
  }
}
