import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readBodyCapped } from '../src/utils/http.js';

const { version: ADDON_VERSION } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const ARTWORK = [
  ['logo', '/assets/logo-small.png', 'image/png'],
  ['background', '/assets/hero.jpg', 'image/jpeg'],
];

/** Accept a Beamup deployment origin, never a configured Stremio URL or an arbitrary fetch target. */
export function normalizeBeamupOrigin(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash ||
        !/^[a-f0-9]{12}-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.baby-beamup\.club$/.test(url.hostname)) {
      throw new Error('Invalid Beamup origin');
    }
    return url.origin;
  } catch {
    throw new Error('Se requiere el origen HTTPS de Beamup, sin ruta, query ni credenciales.');
  }
}

async function request(fetchImpl, origin, path, method, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(`${origin}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Cache-Control': 'no-cache' },
    });
  } catch {
    throw new Error(`${path.split('?')[0]}: sin respuesta HTTP (red, TLS o timeout)`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${path.split('?')[0]}: HTTP ${response.status}`);
  }
  return response;
}

async function getJson(fetchImpl, origin, path, timeoutMs) {
  const response = await request(fetchImpl, origin, path, 'GET', timeoutMs);
  if (!/\bapplication\/json\b/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${path}: se esperaba JSON, no una página de error`);
  }
  try {
    return JSON.parse(await readBodyCapped(response, 96_000));
  } catch {
    throw new Error(`${path}: JSON ausente o inválido`);
  }
}

/** Validate a *real* deployment before announcing its public, non-personal install URL. */
export async function checkBeamup(rawOrigin, { fetchImpl = fetch, timeoutMs = 8000, version = ADDON_VERSION } = {}) {
  const origin = normalizeBeamupOrigin(rawOrigin);
  const health = await getJson(fetchImpl, origin, '/health', timeoutMs);
  if (health?.ok !== true || health.addon !== 'Fanpelis' || health.version !== version) {
    throw new Error(`/health: addon o versión inesperada (esperada: ${version})`);
  }

  const manifest = await getJson(fetchImpl, origin, '/manifest.json', timeoutMs);
  if (health.streamOnly !== true || manifest?.id !== 'com.fanpelis.stremio' ||
      manifest.version !== version || !Array.isArray(manifest.resources) ||
      manifest.resources.length !== 1 || manifest.resources[0] !== 'stream' ||
      !Array.isArray(manifest.catalogs) || manifest.catalogs.length !== 0) {
    throw new Error('/manifest.json: se esperaba exclusivamente stream, sin catálogos ni fichas');
  }

  for (const [field, path, mime] of ARTWORK) {
    let asset;
    try { asset = new URL(manifest[field]); } catch { /* Fail below. */ }
    if (!asset || asset.origin !== origin || asset.pathname !== path ||
        asset.searchParams.get('v') !== version || asset.hash) {
      throw new Error(`${field}: el manifiesto debe apuntar al recurso HTTPS público de Beamup`);
    }
    const response = await request(fetchImpl, origin, `${asset.pathname}${asset.search}`, 'HEAD', timeoutMs);
    if (!String(response.headers.get('content-type') || '').toLowerCase().startsWith(mime) ||
        response.headers.get('access-control-allow-origin') !== '*') {
      throw new Error(`${field}: tipo de imagen o CORS incorrecto`);
    }
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) <= 0) throw new Error(`${field}: imagen vacía`);
    await response.body?.cancel().catch(() => {});
  }

  const configure = await request(fetchImpl, origin, '/configure', 'GET', timeoutMs);
  if (!/^text\/html\b/i.test(configure.headers.get('content-type') || '')) {
    throw new Error('/configure: no se devolvió HTML');
  }
  await configure.body?.cancel().catch(() => {});
  // A stream-only manifest must not hide still-live public catalog/meta routes.
  for (const path of ['/catalog/movie/mh-netflix.json', '/meta/movie/tt0816692.json']) {
    let response;
    try {
      response = await fetchImpl(`${origin}${path}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Cache-Control': 'no-cache' },
      });
    } catch {
      throw new Error(`${path}: sin respuesta HTTP (red, TLS o timeout)`);
    }
    await response.body?.cancel().catch(() => {});
    if (response.status !== 404) throw new Error(`${path}: se esperaba HTTP 404, llegó ${response.status}`);
  }
  return {
    manifestUrl: `${origin}/manifest.json`,
    configureUrl: `${origin}/configure`,
    streamOnly: true,
    version,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rawOrigin = process.argv[2];
  let validOrigin = false;
  try {
    normalizeBeamupOrigin(rawOrigin);
    validOrigin = true;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
  if (validOrigin) {
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const result = await checkBeamup(rawOrigin);
        console.log(`Beamup verificado: ${result.manifestUrl}`);
        console.log(`Configurar: ${result.configureUrl}`);
        console.log('Solo stream anunciado; las rutas de catálogo/ficha devuelven 404. La reproducción requiere pruebas aparte.');
        break;
      } catch (error) {
        console.error(`Intento ${attempt}/6: ${error.message}`);
        if (attempt === 6) process.exitCode = 1;
        else await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
      }
    }
  }
}
