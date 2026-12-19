import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getBaseConfig, getClientIp, getPublicBaseUrl, parseStremioId, FORMAT_LABELS } from './config.js';
import { decodeUserConfig, encodeUserConfig, normalizeUserConfig, DEFAULT_USER_CONFIG } from './userconfig.js';
import { enabledProviderNames, getProviderMetrics, resolveStreams } from './providers.js';

const { version: ADDON_VERSION } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
const ASSETS_DIR = fileURLToPath(new URL('../public', import.meta.url));

const ASSET_FILES = {
  'logo-small.png': 'image/png',
  'hero.jpg': 'image/jpeg',
};

function loadAssets() {
  const assets = new Map();
  for (const [name, mime] of Object.entries(ASSET_FILES)) {
    try {
      assets.set(name, { body: readFileSync(new URL(name, `file://${ASSETS_DIR}/`)), mime });
    } catch {
      // sin asset: el manifiesto simplemente no lo anuncia
    }
  }
  return assets;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildManifest(config, userConfig, baseUrl = '') {
  const origin = String(baseUrl || '').replace(/\/+$/, '');
  const artwork = (filename) =>
    origin && loadAssetsCache.has(filename) ? `${origin}/assets/${filename}?v=${ADDON_VERSION}` : null;
  const logo = artwork('logo-small.png');
  const background = artwork('hero.jpg');
  const formats = (userConfig.formats || [])
    .map((f) => FORMAT_LABELS[f] || f.toUpperCase())
    .join('/');
  const sources = enabledProviderNames(config);
  return {
    id: 'com.fanpelis.stremio',
    version: ADDON_VERSION,
    name: 'Fanpelis',
    description:
      `Solo streams directos ${formats} de películas y series, sin catálogos ni fichas. ` +
      `Fuentes: ${sources.length ? sources.join(', ') : 'ninguna configurada'}.`,
    resources: ['stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: [],
    ...(logo ? { logo } : {}),
    ...(background ? { background } : {}),
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
    },
  };
}

let loadAssetsCache = loadAssets();

const PAGE_CSS = `
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background:#05070c; color:#eef2f7; }
  a { color:#38c6f4; }
  .wrap { max-width: 920px; margin: 0 auto; padding: 0 20px 64px; }
  header.hero { background: radial-gradient(900px 420px at 20% -10%, rgba(0,168,225,.35), transparent 60%), linear-gradient(#05070c, #05070c); padding: 56px 0 34px; }
  .eyebrow { color:#38c6f4; font-weight:700; letter-spacing:.12em; text-transform:uppercase; font-size:12px; }
  h1 { font-size: clamp(32px, 6vw, 54px); line-height:1.08; margin:14px 0; }
  h2 { margin-top: 40px; }
  .lead { color:#aeb9c6; font-size:18px; max-width: 680px; }
  .row { display:flex; gap:12px; flex-wrap:wrap; margin-top:22px; }
  .btn { display:inline-block; padding:12px 20px; border-radius:12px; border:1px solid #263247; color:#fff; text-decoration:none; font-weight:700; background:#0d1420; cursor:pointer; font-size:15px; }
  .btn-cinema { background:#00A8E1; border-color:#00A8E1; color:#02131c; }
  .urlbox { margin-top:20px; background:#0a0f18; border:1px solid #1c2940; border-radius:12px; padding:14px 16px; font-family: ui-monospace, monospace; word-break:break-all; }
  .chips { display:flex; gap:8px; flex-wrap:wrap; margin-top:16px; }
  .chip { border:1px solid #263247; border-radius:999px; padding:6px 12px; background:#0d1420; font-size:13px; color:#c8d3e0; }
  .chip.active { border-color:#00A8E1; color:#7fd8fa; }
  .card { background:#0a0f18; border:1px solid #1c2940; border-radius:16px; padding:22px; margin-top:16px; }
  .card p { color:#aeb9c6; }
  .grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap:16px; }
  label.field { display:block; font-weight:700; margin-bottom:8px; }
  .fmt { display:flex; gap:10px; align-items:center; padding:10px 12px; border:1px solid #263247; border-radius:10px; margin-bottom:8px; background:#0d1420; }
  input[type=number], select { width:100%; padding:11px; border-radius:10px; border:1px solid #263247; background:#0d1420; color:#fff; }
  pre { background:#05070c; border:1px solid #1c2940; border-radius:12px; padding:14px; overflow:auto; }
  code { color:#7fd8fa; }
  img.logo { height:54px; width:54px; border-radius:12px; vertical-align:middle; }
  .topbar { display:flex; justify-content:space-between; align-items:center; padding:18px 0; }
  .muted { color:#728196; font-size:13px; }
`;

function pageShell({ title, body }) {
  return `<!doctype html>
<html lang="es"><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/png" href="/assets/logo-small.png" />
<style>${PAGE_CSS}</style>
</head><body><div class="wrap">${body}</div></body></html>`;
}

function renderLanding(baseUrl, config) {
  const manifestUrl = `${baseUrl}/manifest.json`;
  const stremioUrl = manifestUrl.replace(/^https?:\/\//i, 'stremio://');
  const formats = config.formats.map((f) => FORMAT_LABELS[f] || f.toUpperCase()).join(' · ');
  const sources = enabledProviderNames(config);
  return pageShell({
    title: 'Fanpelis — Stremio Addon',
    body: `
  <div class="topbar">
    <div><img class="logo" src="/assets/logo-small.png" alt="Fanpelis" /> <strong>Fanpelis</strong></div>
    <a href="/configure">Configurar</a>
  </div>
  <header class="hero">
    <div class="eyebrow">Solo streams · Películas · Series</div>
    <h1>Enlaces directos para tu cine y series.<br />Sin catálogos.</h1>
    <p class="lead">Fanpelis anuncia únicamente el recurso <code>stream</code>: resuelve enlaces
    directos <strong>${escapeHtml(formats)}</strong> para IDs de Stremio (IMDb <code>tt…</code> y
    <code>tmdb:…</code>). No publica catálogos ni fichas y nunca retransmite el vídeo:
    tu reproductor abre la URL final directamente.</p>
    <div class="row">
      <a class="btn btn-cinema" href="${escapeHtml(stremioUrl)}">▶ Instalar en Stremio</a>
      <a class="btn" href="/configure">Personalizar addon</a>
      <button class="btn" type="button" onclick="copyManifest(this)">Copiar URL</button>
    </div>
    <div class="urlbox" id="manifestBox">${escapeHtml(manifestUrl)}</div>
    <div class="chips">
      <span class="chip active">✓ Solo recurso stream</span>
      <span class="chip">✓ ${escapeHtml(formats)}</span>
      <span class="chip">✓ Sin clave TMDB</span>
      <span class="chip">✓ Sin Chromium ni proxy</span>
    </div>
  </header>

  <h2>Cómo funciona</h2>
  <div class="grid">
    <div class="card">
      <h3>1 · Tu ID de Stremio</h3>
      <p>Stremio envía un ID de película o episodio (serie con temporada y episodio). Cinemeta/Nuvio
      lo asocian internamente a un título solo para buscar enlaces: este addon no expone esos metadatos.</p>
    </div>
    <div class="card">
      <h3>2 · Fuentes directas</h3>
      <p>${sources.length ? `Fuentes activas: <code>${escapeHtml(sources.join(', '))}</code>.` : 'Sin fuentes configuradas todavía.'}
      Solo se entregan archivos directos verificables (HLS <code>.m3u8</code>, MP4, MKV, DASH <code>.mpd</code>, WebM).
      Enlaces a páginas, embeds o torrents se descartan.</p>
    </div>
    <div class="card">
      <h3>3 · Verificación</h3>
      <p>Por defecto se comprueba cada enlace en el momento (playlist HLS con <code>#EXTM3U</code>,
      MP4/MKV con respuesta 200/206). Un título sin fuente disponible simplemente devuelve cero streams.</p>
    </div>
  </div>

  <h2>Estado</h2>
  <div class="card">
    <p>Salud y contadores en <code>/health</code>. Estadísticas por fuente:</p>
    <pre id="statusOut">Cargando…</pre>
  </div>

  <p class="muted">Fanpelis v${ADDON_VERSION} · Proyecto Beamup <code>fanpelis-stremio</code> ·
  Instala con <code>${escapeHtml(manifestUrl)}</code></p>
  <script>
    async function copyManifest(btn) {
      try { await navigator.clipboard.writeText(document.getElementById('manifestBox').textContent); } catch {}
      if (btn) { const t = btn.textContent; btn.textContent = '✓ Copiada'; setTimeout(() => btn.textContent = t, 1600); }
    }
    (async () => {
      try {
        const data = await (await fetch('/health', { cache: 'no-store' })).json();
        document.getElementById('statusOut').textContent =
          'ok: ' + data.ok + ' · versión: ' + data.version + ' · formatos: ' + data.mediaFormats.join(', ') + '\\n' +
          'fuentes: ' + JSON.stringify(data.providers) + '\\n' +
          'métricas: ' + JSON.stringify(data.metrics || {});
      } catch (e) {
        document.getElementById('statusOut').textContent = 'No se pudo cargar /health: ' + e.message;
      }
    })();
  </script>`,
  });
}

function renderConfigure(baseUrl, userConfig) {
  const formatsHtml = Object.keys(FORMAT_LABELS)
    .map(
      (f) => `<label class="fmt"><input type="checkbox" name="format" value="${f}" ${
        userConfig.formats.includes(f) ? 'checked' : ''
      } /> <span><strong>${FORMAT_LABELS[f]}</strong> <span class="muted">${escapeHtml(
        { hls: 'playlist .m3u8', mp4: 'archivo .mp4', mkv: 'archivo .mkv', dash: 'manifiesto .mpd', webm: 'archivo .webm' }[f] || '',
      )}</span></span></label>`,
    )
    .join('');

  return pageShell({
    title: 'Configurar Fanpelis',
    body: `
  <div class="topbar">
    <div><img class="logo" src="/assets/logo-small.png" alt="Fanpelis" /> <strong>Fanpelis</strong></div>
    <a href="/">Inicio</a>
  </div>
  <h1>Configurar addon</h1>
  <p>Elige qué formatos quieres ver y cuántos enlaces como máximo. La elección viaja en tu
  URL de instalación (sin contraseñas ni claves: no hay nada que cifrar).</p>

  <div class="card">
    <label class="field">Formatos directos</label>
    ${formatsHtml}
    <label class="field" for="maxStreams" style="margin-top:16px">Máximo de streams por título</label>
    <input id="maxStreams" type="number" min="1" max="15" value="${userConfig.maxStreams}" />
    <label class="fmt" style="margin-top:14px">
      <input type="checkbox" id="verify" ${userConfig.verify ? 'checked' : ''} />
      <span>Verificar cada enlace antes de entregarlo <span class="muted">(recomendado)</span></span>
    </label>
    <div class="row">
      <button class="btn btn-cinema" type="button" onclick="buildLinks()">Generar mi URL</button>
    </div>
    <div id="result" hidden>
      <label class="field" style="margin-top:20px">Manifiesto personal</label>
      <div class="urlbox" id="manifestBox"></div>
      <div class="row">
        <a class="btn btn-cinema" id="installLink" href="#">Instalar en Stremio</a>
        <button class="btn" type="button" onclick="copyManifest(this)">Copiar URL</button>
      </div>
    </div>
  </div>
  <p class="muted">También puedes usar la instalación simple en <code>${escapeHtml(baseUrl)}/manifest.json</code>
  (todos los formatos, máximo 15, con verificación).</p>
  <script>
    function buildLinks() {
      const formats = [...document.querySelectorAll('input[name=format]:checked')].map((i) => i.value);
      if (!formats.length) { alert('Elige al menos un formato.'); return; }
      const cfg = {
        formats,
        maxStreams: Math.min(15, Math.max(1, Number(document.getElementById('maxStreams').value) || 15)),
        verify: document.getElementById('verify').checked,
      };
      const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(cfg))))
        .replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
      const manifest = location.origin + '/' + encoded + '/manifest.json';
      document.getElementById('manifestBox').textContent = manifest;
      document.getElementById('installLink').href = manifest.replace(/^https?:\\/\\//i, 'stremio://');
      document.getElementById('result').hidden = false;
    }
    async function copyManifest(btn) {
      try { await navigator.clipboard.writeText(document.getElementById('manifestBox').textContent); } catch {}
      if (btn) { const t = btn.textContent; btn.textContent = '✓ Copiada'; setTimeout(() => btn.textContent = t, 1600); }
    }
  </script>`,
  });
}

function setNoStore(res) {
  res.setHeader('Cache-Control', 'no-store');
  // La Nginx de Beamup cachea 200/302 dos horas por defecto.
  res.setHeader('X-Accel-Expires', '0');
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function tokenMatches(candidate, expected) {
  const a = Buffer.from(String(candidate || ''));
  const b = Buffer.from(String(expected || ''));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export function createHandler(config = getBaseConfig()) {
  const assets = loadAssetsCache;
  const rateBuckets = new Map();
  let activeResolutions = 0;

  function isBeamupRequest(req) {
    const host = String(req.headers?.host || '');
    return /\.baby-beamup\.club(?::443)?$/i.test(host) || /^[a-f0-9]{12}-[a-z0-9][a-z0-9-]*$/i.test(host.split(':')[0]);
  }

  function rateLimited(req) {
    // Detrás de Beamup todas las peticiones comparten la IP del ingress:
    // contar por IP bloquearía a todos los usuarios. Allí manda el
    // semáforo global de resoluciones activas.
    if (config.trustProxyHops === 0 && isBeamupRequest(req)) return false;
    const key = getClientIp(req, config);
    const now = Date.now();
    const bucket = (rateBuckets.get(key) || []).filter((t) => now - t < 60_000);
    if (bucket.length >= config.requestsPerMinute) {
      rateBuckets.set(key, bucket);
      return true;
    }
    bucket.push(now);
    rateBuckets.set(key, bucket);
    return false;
  }

  return async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, User-Agent, Referer, Origin, Range, Accept, X-Requested-With, X-Debug-Token',
    );
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type, Retry-After');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'bad request' });
    }
    const pathname = url.pathname;

    try {
      // --- Assets de marca -------------------------------------------------
      if (pathname.startsWith('/assets/')) {
        const name = pathname.slice('/assets/'.length);
        const asset = assets.get(name);
        if (!asset) return sendJson(res, 404, { error: 'not found' });
        res.writeHead(200, {
          'Content-Type': asset.mime,
          'Content-Length': asset.body.length,
          'Cache-Control': 'public, max-age=86400',
        });
        return res.end(asset.body);
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(302, { Location: '/assets/logo-small.png' });
        return res.end();
      }

      // --- Solo stream: catalog/meta nunca existen -------------------------
      if (/^\/(?:[^/]+\/)?(?:catalog|meta)\//.test(pathname)) {
        return sendJson(res, 404, { error: 'not found' });
      }

      // --- Salud ------------------------------------------------------------
      if (pathname === '/health') {
        setNoStore(res);
        return sendJson(res, 200, {
          ok: true,
          status: 'healthy',
          addon: 'Fanpelis',
          version: ADDON_VERSION,
          streamOnly: true,
          directStreamsOnly: true,
          mediaFormats: config.formats,
          providers: {
            archiveOrg: config.enableArchive,
            configuredSources: config.streamSources.map((s) => s.name),
          },
          beamup: {
            projectName: 'fanpelis-stremio',
            domainPattern: '<hash>-fanpelis-stremio.baby-beamup.club',
          },
          limits: {
            maxStreams: config.maxStreams,
            maxStreamsPerProvider: config.maxStreamsPerProvider,
            providerTimeoutMs: config.providerTimeoutMs,
            verifyStreams: config.verifyStreams,
            verifyTimeoutMs: config.verifyTimeoutMs,
            requestsPerMinute: config.requestsPerMinute,
            maxActiveResolutions: config.maxActiveResolutions,
          },
          metrics: getProviderMetrics(),
        });
      }

      const baseUrl = getPublicBaseUrl(req, config);

      // --- Manifiesto --------------------------------------------------------
      const manifestMatch = pathname.match(/^\/(?:([^/]+)\/)?manifest\.json$/);
      if (manifestMatch && !['assets'].includes(manifestMatch[1])) {
        const userConfig = manifestMatch[1]
          ? decodeUserConfig(manifestMatch[1], config)
          : normalizeUserConfig(null, config);
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.setHeader('X-Accel-Expires', '60');
        res.setHeader('Vary', 'Host, X-Forwarded-Host, X-Forwarded-Proto');
        return sendJson(res, 200, buildManifest(config, userConfig, baseUrl));
      }

      // --- Configurador ------------------------------------------------------
      const configureMatch = pathname.match(/^\/(?:([^/]+)\/)?configure\/?$/);
      if (configureMatch && !['assets'].includes(configureMatch[1])) {
        const userConfig = configureMatch[1]
          ? decodeUserConfig(configureMatch[1], config)
          : normalizeUserConfig(null, config);
        setNoStore(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderConfigure(baseUrl, userConfig));
      }

      // --- Debug (solo con token; sin token 404 como el addon anterior) -----
      const debugMatch = pathname.match(/^\/(?:([^/]+)\/)?debug\/(movie|series)\/([^/]+)\.json$/);
      if (debugMatch) {
        if (!config.debugToken || !tokenMatches(req.headers?.['x-debug-token'], config.debugToken)) {
          return sendJson(res, 404, { error: 'not found' });
        }
        const target = parseStremioId(debugMatch[2], debugMatch[3]);
        if (!target) return sendJson(res, 400, { error: 'invalid id', streams: [] });
        const userConfig = debugMatch[1] ? decodeUserConfig(debugMatch[1], config) : normalizeUserConfig(null, config);
        const streams = await resolveStreams(target, userConfig, config);
        return sendJson(res, 200, { target, streams, metrics: getProviderMetrics() });
      }

      // --- Streams -----------------------------------------------------------
      const streamMatch = pathname.match(/^\/(?:([^/]+)\/)?stream\/(movie|series)\/([^/]+)\.json$/);
      if (streamMatch && !['assets', 'configure'].includes(streamMatch[1])) {
        setNoStore(res);
        const target = parseStremioId(streamMatch[2], streamMatch[3]);
        if (!target) return sendJson(res, 200, { streams: [] });
        if (rateLimited(req) || activeResolutions >= config.maxActiveResolutions) {
          res.setHeader('Retry-After', '2');
          return sendJson(res, 429, { streams: [], error: 'too many requests' });
        }
        const userConfig = streamMatch[1]
          ? decodeUserConfig(streamMatch[1], config)
          : normalizeUserConfig(null, config);
        activeResolutions += 1;
        try {
          const streams = await resolveStreams(target, userConfig, config);
          return sendJson(res, 200, { streams });
        } finally {
          activeResolutions -= 1;
        }
      }

      // --- Landing -------------------------------------------------------------
      if (pathname === '/') {
        setNoStore(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderLanding(baseUrl, config));
      }

      return sendJson(res, 404, { error: 'not found' });
    } catch (error) {
      console.error(`Error en ${req.method} ${pathname}:`, error?.message || error);
      if (/\/stream\/[^/]+\/[^/]+\.json$/.test(pathname)) {
        return sendJson(res, 200, { streams: [] });
      }
      return sendJson(res, 500, { error: 'internal error' });
    }
  };
}

export function startServer(config = getBaseConfig()) {
  const server = createServer(createHandler(config));
  server.listen(config.port, '0.0.0.0', () => {
    console.log(
      `Fanpelis v${ADDON_VERSION} escuchando en 0.0.0.0:${config.port} · manifest: /manifest.json · health: /health`,
    );
  });
  return server;
}

export { encodeUserConfig, DEFAULT_USER_CONFIG };

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startServer();
}
