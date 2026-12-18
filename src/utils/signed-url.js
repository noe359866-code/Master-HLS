/**
 * Expiry handling for signed media URLs.
 *
 * Two contracts are common among the supported CDNs:
 *   - `expires=<unix seconds|milliseconds>` (VixSrc)
 *   - `s=<issued unix seconds>&e=<lifetime seconds>` (Dropload/SaveFiles/Vidora)
 *
 * `e` is a duration in the second form, not an absolute Unix timestamp. Unknown
 * formats are left untouched: guessing an expiry could either leak a dead URL or
 * unnecessarily disable a healthy stream.
 */

function numericValue(raw) {
  const value = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function unixMilliseconds(value) {
  // Ten digits are contemporary Unix seconds. Eleven or more cannot be a
  // contemporary seconds value, so treat them as milliseconds rather than
  // turning an old millisecond date into a far-future seconds date.
  if (value >= 10_000_000_000) return value;
  // `expires` and `s` are absolute dates, including dates near the Unix epoch.
  // Do not reinterpret small historical values as a long-lived duration.
  return Number.isSafeInteger(value * 1000) ? value * 1000 : null;
}

/** Return the absolute expiry in milliseconds, or null when not declared. */
export function signedUrlExpiryMs(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const absolute = numericValue(url.searchParams.get('expires'));
  if (absolute !== null) return unixMilliseconds(absolute);

  const issued = numericValue(url.searchParams.get('s'));
  const lifetime = numericValue(url.searchParams.get('e'));
  if (issued === null || lifetime === null) return null;
  const issuedMs = unixMilliseconds(issued);
  if (issuedMs === null || lifetime > 10 * 366 * 24 * 60 * 60) return null;
  const expiresAt = issuedMs + lifetime * 1000;
  return Number.isSafeInteger(expiresAt) ? expiresAt : null;
}

/** Time reserved for playback startup and a final upstream revalidation. */
export const SIGNED_URL_SAFETY_MARGIN_MS = 15_000;

export function isSignedUrlExpired(rawUrl, now = Date.now(), safetyMarginMs = 0) {
  const expiresAt = signedUrlExpiryMs(rawUrl);
  if (expiresAt === null) return false;
  const margin = Number(safetyMarginMs);
  const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : 0;
  return now + safeMargin >= expiresAt;
}

/**
 * Clamp a cache TTL to the signed URL's safe deadline. An unknown format keeps
 * the requested TTL; callers can apply their conservative fallback separately.
 * With no known expiry, `safetyMarginMs` must not reduce the configured TTL.
 */
export function signedUrlCacheTtlMs(rawUrl, maxTtlMs, now = Date.now(), safetyMarginMs = SIGNED_URL_SAFETY_MARGIN_MS) {
  const maximum = Number(maxTtlMs);
  if (!Number.isFinite(maximum) || maximum <= 0) return 0;
  const expiresAt = signedUrlExpiryMs(rawUrl);
  if (expiresAt === null) return maximum;
  const margin = Number(safetyMarginMs);
  const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : SIGNED_URL_SAFETY_MARGIN_MS;
  return Math.max(0, Math.min(maximum, expiresAt - now - safeMargin));
}
