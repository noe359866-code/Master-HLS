// Metadatos INTERNOS: asocian un ID de Stremio (IMDb/TMDB) a un título
// para poder buscar streams. Nunca se publican como recursos catalog/meta.

const cache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), value });
}

async function fetchJson(url, timeoutMs, fetchImpl) {
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json', 'User-Agent': 'Fanpelis-Stremio-Addon/1.0' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function yearFrom(value) {
  const match = String(value || '').match(/\b(19|20)\d{2}\b/);
  return match ? Number(match[0]) : null;
}

/**
 * Devuelve { title, originalTitle, year } o null. Best-effort:
 * si Cinemeta/Nuvio fallan, los proveedores que buscan por ID siguen
 * funcionando y los que buscan por título simplemente no aportan nada.
 */
export async function getTitleHints(target, config, { fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  if (!target) return null;
  const key = `${target.type}:${target.canonicalId}`;
  const cached = cacheGet(key);
  if (cached !== null) return cached;

  let hints = null;

  if (target.imdbId) {
    try {
      const data = await fetchJson(
        `${config.cinemetaBase}/meta/${target.type}/${target.imdbId}.json`,
        timeoutMs,
        fetchImpl,
      );
      const meta = data?.meta || {};
      if (meta.name) {
        hints = {
          title: String(meta.name),
          originalTitle: meta.originalName || meta.name,
          year: yearFrom(meta.year || meta.released || meta.releaseInfo),
        };
      }
    } catch {
      // fallback a Nuvio abajo
    }
  }

  if (!hints && target.tmdbId) {
    try {
      const data = await fetchJson(
        `${config.nuvioBase}/meta/${target.type}/tmdb:${target.tmdbId}.json`,
        timeoutMs,
        fetchImpl,
      );
      const meta = data?.meta || {};
      if (meta.name) {
        hints = {
          title: String(meta.name),
          originalTitle: meta.originalName || meta.name,
          year: yearFrom(meta.year || meta.released || meta.releaseInfo),
        };
      }
    } catch {
      // sin título: se devuelve null y se cachea el vacío unos minutos
    }
  }

  if (!hints && target.imdbId) {
    try {
      const data = await fetchJson(
        `${config.nuvioBase}/meta/${target.type}/${target.imdbId}.json`,
        timeoutMs,
        fetchImpl,
      );
      const meta = data?.meta || {};
      if (meta.name) {
        hints = {
          title: String(meta.name),
          originalTitle: meta.originalName || meta.name,
          year: yearFrom(meta.year || meta.released || meta.releaseInfo),
        };
      }
    } catch {}
  }

  cacheSet(key, hints);
  return hints;
}

export function _clearMetadataCache() {
  cache.clear();
}
