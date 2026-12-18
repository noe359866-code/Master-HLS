/**
 * Content allowlist shared by the classifiers: which file extensions and
 * Content-Types may ever become a stream, and which ones are media manifests we
 * downgrade to a playable HLS/MP4.
 */

/** Extensions that can be played directly (or downgraded) by the addon. */
export const MEDIA_EXTENSION_ALLOWLIST =
  /\.(?:m3u8|mp4|mkv|mpd|m4v|mov|webm|m4a|aac)(?:$|[/?#])/i;

/** Manifest extensions: their variants are fetched and re-emitted as HLS/MP4. */
export const MANIFEST_EXTENSION_RE = /\.mpd(?:$|[?#])/i;

/** Content-Types a verified stream may answer with. */
export const MEDIA_CONTENT_TYPE_RE =
  /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl|dash\+xml|octet-stream|(?:x-)?matroska|(?:x-)?mkv)|video\/|audio\/(?:mp4|mpeg|aac|webm)|application\/mp4)/i;

/** Content-Types that are never media, even when served from a media host. */
export const BLOCKED_CONTENT_TYPE_RE =
  /^(?:text\/html|text\/plain|text\/xml|application\/(?:json|javascript|xhtml\+xml|xml))/i;

/**
 * Classify a response Content-Type.
 * Returns 'hls' | 'mp4' | 'mkv' | 'dash' | 'video' | 'blocked' | ''.
 */
export function classifyContentType(rawContentType = '') {
  const ct = String(rawContentType || '').toLowerCase().split(';')[0].trim();
  if (!ct) return '';
  if (BLOCKED_CONTENT_TYPE_RE.test(ct) && !/mpegurl|dash/.test(ct)) return 'blocked';
  if (/mpegurl/.test(ct)) return 'hls';
  if (/dash\+xml/.test(ct)) return 'dash';
  if (ct === 'video/mp4' || ct === 'application/mp4') return 'mp4';
  if (/^(?:video|application)\/(?:x-)?(?:matroska|mkv)$/.test(ct)) return 'mkv';
  if (/^video\//.test(ct) || /^audio\//.test(ct) || ct === 'application/octet-stream') return 'video';
  return '';
}
