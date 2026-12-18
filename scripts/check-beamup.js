import { lookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readBodyCapped } from '../src/utils/http.js';
import { normalizeBeamupOrigin } from './beamup-project.js';
import { checkBeamupContract } from './beamup-contract.js';

export { normalizeBeamupOrigin } from './beamup-project.js';

const { version: ADDON_VERSION } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const DEFAULT_TIMEOUT_MS = 12_000; // Above Node's default 10s connect timeout, so its cause is visible.
const DEFAULT_ATTEMPTS = 18;
const ARTWORK = [
  ['logo', '/assets/logo-small.png', 'image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['background', '/assets/hero.jpg', 'image/jpeg', [0xff, 0xd8, 0xff]],
];

function errorCodes(error) {
  const codes = new Set();
  const seen = new Set();
  function visit(current) {
    if (!current || typeof current !== 'object' || seen.has(current)) return;
    seen.add(current);
    if (typeof current.code === 'string' && /^[A-Z][A-Z\d_]{2,64}$/.test(current.code)) codes.add(current.code);
    if (typeof current.name === 'string' && /^(?:TimeoutError|AbortError)$/.test(current.name)) codes.add(current.name);
    if (current.cause) visit(current.cause);
    if (Array.isArray(current.errors)) current.errors.forEach(visit);
  }
  visit(error);
  return [...codes];
}

function networkFailure(path, error, timeoutMs, stage = 'connection') {
  const codes = errorCodes(error);
  let reason = 'red, TLS o timeout';
  if (codes.some((code) => /^(?:EAI_AGAIN|ENOTFOUND|ENODATA|EAI_NODATA|EAI_NONAME|EAI_FAIL)$/.test(code))) reason = 'DNS';
  else if (codes.some((code) => /CERT|TLS|SSL|ALPN|EPROTO/.test(code))) reason = 'TLS/certificado';
  else if (codes.some((code) => /TIMEOUT|TIMEDOUT|TimeoutError|AbortError/.test(code))) reason = `timeout (${timeoutMs} ms)`;
  else if (codes.some((code) => /^(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|EHOSTUNREACH|EHOSTDOWN|ENETUNREACH|ENETDOWN|EPIPE|UND_ERR_SOCKET)$/.test(code))) reason = 'conexión rechazada, interrumpida o inaccesible';
  const details = codes.length ? `; ${codes.join(', ')}` : '';
  const failure = new Error(`${path.split('?')[0]}: ${stage === 'body' ? 'respuesta HTTP incompleta' : 'sin respuesta HTTP'} (${reason}${details})`, { cause: error });
  failure.networkStage = stage;
  failure.codes = codes;
  return failure;
}

async function fetchResponse(fetchImpl, origin, path, method, timeoutMs) {
  try {
    return await fetchImpl(`${origin}${path}`, {
      method,
      // A redirect is an HTTP response, not a network failure. Never follow it:
      // this checker must not contact a different origin (or hide a 3xx).
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Cache-Control': 'no-cache' },
    });
  } catch (error) {
    throw networkFailure(path, error, timeoutMs);
  }
}

async function request(fetchImpl, origin, path, method, timeoutMs) {
  const response = await fetchResponse(fetchImpl, origin, path, method, timeoutMs);
  if (!response.ok) {
    const location = response.headers.get('location');
    const isRedirect = response.status >= 300 && response.status < 400;
    await response.body?.cancel().catch(() => {});
    let detail = '';
    if (isRedirect) {
      let sameOrigin = false;
      try { sameOrigin = new URL(location, origin).origin === origin; } catch { /* Invalid Location. */ }
      detail = location ? ` (redirección ${sameOrigin ? 'al mismo origen' : 'a otro origen o inválida'}; no seguida)` : ' (redirección sin Location; no seguida)';
    }
    const failure = new Error(`${path.split('?')[0]}: HTTP ${response.status}${detail}`);
    failure.status = response.status;
    throw failure;
  }
  return response;
}

async function getJson(fetchImpl, origin, path, timeoutMs) {
  const response = await request(fetchImpl, origin, path, 'GET', timeoutMs);
  if (!/\bapplication\/json\b/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${path.split('?')[0]}: se esperaba JSON, no una página de error`);
  }
  let body;
  try {
    body = await readBodyCapped(response, 96_000);
  } catch (error) {
    throw networkFailure(path, error, timeoutMs, 'body');
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${path.split('?')[0]}: JSON ausente o inválido`);
  }
}

/** Validate a *real* deployment before announcing its public, non-personal install URL. */
export async function checkBeamup(rawOrigin, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, version = ADDON_VERSION } = {}) {
  const origin = normalizeBeamupOrigin(rawOrigin);
  // Beamup's Nginx caches plain 200s for two hours. A distinct key avoids an
  // old /health response from a previous image while the new one is starting.
  const health = await getJson(fetchImpl, origin, `/health?beamup=1&_=${Date.now()}`, timeoutMs);
  if (health?.ok !== true || health.addon !== 'Fanpelis' || health.version !== version) {
    throw new Error(`/health: addon o versión inesperada (esperada: ${version})`);
  }

  const manifest = await getJson(fetchImpl, origin, '/manifest.json', timeoutMs);
  if (manifest?.version !== version) {
    throw new Error(`/manifest.json: versión ${manifest?.version || 'ausente'} distinta de ${version}; puede haber caché de una versión anterior`);
  }
  if (health.streamOnly !== true || manifest?.id !== 'com.fanpelis.stremio' ||
      !Array.isArray(manifest.resources) ||
      manifest.resources.length !== 1 || manifest.resources[0] !== 'stream' ||
      !Array.isArray(manifest.catalogs) || manifest.catalogs.length !== 0) {
    throw new Error('/manifest.json: se esperaba exclusivamente stream, sin catálogos ni fichas');
  }
  // The workflow installs dev dependencies and runs the same linter as Beamup.
  // A production-only checkout can still use the public checker without it.
  let lintManifest;
  try { ({ lintManifest } = await import('stremio-addon-linter')); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !String(error.message).includes('stremio-addon-linter')) throw error;
  }
  if (lintManifest) {
    const result = lintManifest(manifest);
    if (!result.valid) {
      const details = (result.errors || []).map((entry) => entry.message || String(entry)).join('; ');
      throw new Error(`/manifest.json: stremio-addon-linter rechaza el manifiesto: ${details || 'sin detalle'}`);
    }
  }

  for (const [field, path, mime, magic] of ARTWORK) {
    let asset;
    try { asset = new URL(manifest[field]); } catch { /* Fail below. */ }
    if (!asset || asset.origin !== origin || asset.pathname !== path ||
        asset.searchParams.get('v') !== version || asset.hash) {
      throw new Error(`${field}: el manifiesto debe apuntar al recurso HTTPS público de Beamup`);
    }
    // GET, not HEAD: the addon must open and stream the file exactly as
    // Stremio does. HEAD only stats the path and hides read failures (the
    // error handler answers 500 when the host cannot read the image).
    const response = await request(fetchImpl, origin, `${asset.pathname}${asset.search}`, 'GET', timeoutMs);
    if (!String(response.headers.get('content-type') || '').toLowerCase().startsWith(mime) ||
        response.headers.get('access-control-allow-origin') !== '*') {
      throw new Error(`${field}: tipo de imagen o CORS incorrecto`);
    }
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length === 0) throw new Error(`${field}: imagen vacía`);
    if (!magic.every((byte, index) => body[index] === byte)) {
      throw new Error(`${field}: el contenido descargado no es ${mime}`);
    }
  }

  const configure = await request(fetchImpl, origin, '/configure', 'GET', timeoutMs);
  if (!/^text\/html\b/i.test(configure.headers.get('content-type') || '')) {
    throw new Error('/configure: no se devolvió HTML');
  }
  await configure.body?.cancel().catch(() => {});
  // A stream-only manifest must not hide still-live public catalog/meta routes.
  for (const path of ['/catalog/movie/mh-netflix.json', '/meta/movie/tt0816692.json']) {
    const response = await fetchResponse(fetchImpl, origin, path, 'GET', timeoutMs);
    await response.body?.cancel().catch(() => {});
    if (response.status !== 404) {
      const failure = new Error(`${path}: se esperaba HTTP 404, llegó ${response.status}`);
      failure.status = response.status;
      throw failure;
    }
  }
  return {
    manifestUrl: `${origin}/manifest.json`,
    configureUrl: `${origin}/configure`,
    streamOnly: true,
    version,
  };
}

async function diagnoseDns(hostname, lookupImpl, logger) {
  let timer;
  try {
    const records = await Promise.race([
      lookupImpl(hostname, { all: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('DNS timeout'), { code: 'DNS_TIMEOUT' })), 5000);
      }),
    ]);
    const families = [...new Set(records.map(({ family }) => `IPv${family}`))];
    logger.error(`DNS: ${hostname} ${families.length ? `resuelve (${families.join('/')})` : 'no devolvió direcciones'}.`);
    return [];
  } catch (error) {
    const codes = errorCodes(error);
    logger.error(`DNS: ${hostname} no se pudo resolver${codes.length ? ` (${codes.join(', ')})` : ''}.`);
    return codes;
  } finally {
    clearTimeout(timer);
  }
}

function hintFor(error, dnsCodes = []) {
  if (error.networkStage === 'connection') {
    const codes = [...new Set([...error.codes, ...dnsCodes])];
    if (codes.some((code) => /^(?:EAI_AGAIN|ENOTFOUND|ENODATA|EAI_NODATA|EAI_NONAME|EAI_FAIL|DNS_TIMEOUT)$/.test(code))) {
      return 'Comprueba que Beamup haya creado el registro DNS del subdominio; en un primer despliegue puede tardar en propagarse.';
    }
    if (codes.some((code) => /CERT|TLS|SSL|ALPN|EPROTO/.test(code))) {
      return 'Comprueba el certificado TLS del dominio de Beamup; no desactives la verificación HTTPS.';
    }
    if (codes.some((code) => /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET/.test(code))) {
      return 'El DNS pudo resolverse, pero el proxy no acepta o no permite la conexión; revisa Beamup y los logs del servicio.';
    }
    if (codes.some((code) => /TIMEOUT|TIMEDOUT|TimeoutError|AbortError/.test(code))) {
      return 'El runner agotó el tiempo de conexión; comprueba el proxy/TLS de Beamup y los logs del servicio.';
    }
    return 'El runner no recibió HTTP: comprueba la red/TLS de Beamup y los logs del servicio. El push de Git no garantiza que el proxy esté listo.';
  }
  if (error.networkStage === 'body') return 'Beamup respondió cabeceras, pero no completó la respuesta; revisa el proxy y los logs del servicio.';
  if ([502, 503, 504].includes(error.status)) return 'El proxy respondió, pero el servicio aún no está listo; revisa los logs de Beamup.';
  return '';
}

/** Retry a full verification so a new Beamup DNS record or swarm service can become ready. */
export async function runBeamupCheck(rawOrigin, {
  fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, version = ADDON_VERSION,
  attempts = DEFAULT_ATTEMPTS, delayForAttempt = (attempt) => Math.min(20_000, attempt * 5000),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), lookupImpl = lookup, logger = console,
} = {}) {
  const origin = normalizeBeamupOrigin(rawOrigin);
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 60) throw new Error('Intentos de Beamup inválidos.');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new Error('Timeout de Beamup inválido.');
  logger.log(`Comprobando Beamup: ${origin} (hasta ${attempts} intentos; timeout por solicitud: ${timeoutMs} ms).`);
  let lastError;
  let dnsCodes = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await checkBeamup(origin, { fetchImpl, timeoutMs, version });
    } catch (error) {
      lastError = error;
      logger.error(`Intento ${attempt}/${attempts}: ${error.message}`);
      if (error.networkStage === 'connection' && (attempt === 1 || attempt === attempts)) {
        dnsCodes = await diagnoseDns(new URL(origin).hostname, lookupImpl, logger);
      }
      if (attempt < attempts) await sleep(delayForAttempt(attempt));
    }
  }
  const hint = hintFor(lastError, dnsCodes);
  if (hint) logger.error(`Diagnóstico: ${hint}`);
  throw lastError;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.includes('--offline')) {
      const result = await checkBeamupContract();
      console.log(`Contrato Beamup correcto: ${result.project} (Node buildpack, ${result.manifestId} v${result.version}, linter oficial).`);
    } else {
      const result = await runBeamupCheck(process.argv[2]);
      console.log(`Beamup verificado: ${result.manifestUrl}`);
      console.log(`Configurar: ${result.configureUrl}`);
      console.log('Solo stream anunciado; las rutas de catálogo/ficha devuelven 404. La reproducción requiere pruebas aparte.');
    }
  } catch (error) {
    console.error(`No se pudo verificar Beamup: ${error.message}`);
    process.exitCode = 1;
  }
}
