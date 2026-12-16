import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { getCatalogManifest, parseCatalogExtra, resolveCatalog, resolveTmdbMeta } from './catalog.js';
import { getBaseConfig, parseStremioId } from './config.js';
import { getClientAppPresets } from './clientapps.js';
import { renderConfigurePage } from './configure.js';
import { PLATFORM_TILES, WEB_CSS, renderDiscordCta, renderFooter, renderNav, renderQualityShowcase } from './webui.js';
import { encodeUserConfig, encryptUserConfig, getMediaAllowlist, mergeConfig, parseUserConfig } from './userconfig.js';
import { getProviderMetrics, resolveAllStreams } from './providers/index.js';
import { getHttpStats, setHttpLimits } from './utils/http.js';
import { createResolutionGuard } from './utils/rate-limit.js';

const { version: ADDON_VERSION } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const ASSETS_DIR = fileURLToPath(new URL('../public', import.meta.url));

function getPublicBaseUrl(req, config) {
  if (config?.publicUrl) return config.publicUrl;
  const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const proto = protoHeader || req.protocol || 'http';
  return hostHeader ? `${proto}://${hostHeader}` : `http://127.0.0.1:${config?.port || 7000}`;
}

export function buildManifest(config, baseUrl = '') {
  const activeProviders = [
    config.enablePelis182 ? 'Pelis182' : null,
    config.enableSpinFlix ? 'SpinFlix' : null,
    config.enableCuevana3 ? 'Cuevana3' : null,
    config.enableFanPelis ? 'FanPelis' : null,
    config.enablePelisForte ? 'PelisForte' : null,
    config.enableFlixLatam ? 'FlixLatam' : null,
    config.enableYouplex ? 'Youplex' : null,
    config.enableCineCalidad ? 'CineCalidad' : null,
    config.enablePelisJuanita ? 'PelisJuanita' : null,
    config.enableLaMovie ? 'LaMovie' : null,
    config.enableVideoApp ? 'VideoApp' : null,
    config.enableVideoAPI ? 'VideoAPI' : null,
    config.enableVidRift ? 'VidRift' : null,
    config.enableFlixHQ ? 'FlixHQ' : null,
    config.enableGanoVideo ? 'GanoVideo' : null,
    config.enableDramaFun ? 'DramaFun' : null,
    config.enableAnimeFLV ? 'AnimeFLV' : null,
    config.enableAnimeAV1 ? 'AnimeAV1' : null,
  ].filter(Boolean);

  const catalogsEnabled = Boolean(config.enableCatalogs);
  const catalogs = catalogsEnabled ? getCatalogManifest(config) : [];
  const types = Array.isArray(config.catalogTypes) && config.catalogTypes.length
    ? config.catalogTypes
    : ['movie', 'series'];
  const resources = catalogsEnabled ? ['stream', 'catalog', 'meta'] : ['stream'];
  const description = catalogsEnabled
    ? config.tmdbApiKey
      ? 'Catálogos TMDB (plataformas, géneros y estrenos) y metadatos, más streams HLS y MP4 de proveedores independientes.'
      : 'Catálogos y metadatos localizados de Nuvio, con respaldo de búsqueda y fichas de Cinemeta; streams HLS y MP4 de proveedores independientes. No se requiere clave TMDB.'
    : `Streams directos HLS (.m3u8) y MP4 en 🇲🇽 Latino, 🇪🇸 Castellano y 📝 audio original. ${activeProviders.length} fuentes integradas.`;

  const origin = baseUrl.replace(/\/+$/, '');
  const artwork = (filename) => `${origin}/assets/${filename}?v=${ADDON_VERSION}`;

  return {
    id: 'com.fanpelis.stremio',
    version: ADDON_VERSION,
    name: 'Fanpelis',
    description,
    resources,
    types,
    idPrefixes: ['tt', 'tmdb:'],
    catalogs,
    ...(origin
      ? { logo: artwork('logo-small.png'), background: artwork('hero.jpg') }
      : {}),
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
    },
  };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderLandingPage(req, config) {
  const baseUrl = getPublicBaseUrl(req, config);
  const manifestUrl = `${baseUrl}/manifest.json`;
  const stremioUrl = manifestUrl.replace(/^https?:\/\//i, 'stremio://');
  const hasTmdb = Boolean(config.tmdbApiKey);
  const tiles = PLATFORM_TILES
    .filter((pl) => hasTmdb || ['Netflix', 'Disney+', 'Prime Video'].includes(pl.name))
    .map((pl) => `<a class="tile ${pl.cls}" href="/configure#catalogos">${escapeHtml(pl.name)}<small>${escapeHtml(pl.sub || 'Catálogo')}</small></a>`)
    .join('\n        ');

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Fanpelis — Stremio Addon</title>
  <link rel="icon" type="image/png" href="/assets/logo-small.png" />
  <style>${WEB_CSS}</style>
</head>
<body>
  ${renderNav({ active: 'home', installHref: stremioUrl })}

  <header class="hero">
    <div class="hero-inner">
      <div class="eyebrow"><span class="eyebrow-dot" aria-hidden="true"></span>${hasTmdb ? 'Apple TV+ · Netflix · Paramount+ · Prime Video' : 'Nuvio · Netflix · Prime Video · Disney+'}</div>
      <h1>Todo tu cine y series.<br>Sin barreras.</h1>
      <p class="lead">${hasTmdb ? 'Explora películas y series con TMDB.' : 'Explora películas y series con Nuvio configurado en español y Cinemeta de respaldo, sin clave personal TMDB.'} Los streams directos dependen de proveedores externos: algunos títulos pueden no tener enlaces reproducibles.</p>
      <div class="row">
        <a class="btn btn-cinema" href="${escapeHtml(stremioUrl)}">▶ Instalar en Stremio</a>
        <a class="btn btn-primary" href="/configure">Personalizar addon</a>
        ${renderDiscordCta()}
        <button class="btn btn-glass" type="button" onclick="copyManifest(this)">Copiar URL</button>
      </div>
      <div id="manifestBox" class="urlbox" style="margin-top: 22px;">${escapeHtml(manifestUrl)}</div>
      <div class="chips">
        <span class="chip active">${hasTmdb ? '✓ Catálogos TMDB activos' : '✓ Catálogos Nuvio sin API Key de TMDB'}</span>
        <span class="chip optional">${hasTmdb ? '✓ 27 filas TMDB' : '✦ TMDB 100% opcional'}</span>
        <span class="chip">✓ HLS · MP4 directos</span>
        <span class="chip">✓ Subtítulos integrados</span>
        <span class="chip">🇲🇽 Latino · 🇪🇸 Castellano · 📝 Original</span>
      </div>
    </div>
  </header>

  <div class="wrap">
    <section>
      <div class="section-head">
        <div>
          <h2>Tus plataformas, en filas</h2>
          <p class="section-sub">${hasTmdb ? 'Filas de plataformas según TMDB/JustWatch para la región elegida.' : 'Netflix, Prime Video y Disney+ desde Nuvio sin clave. Las otras plataformas requieren TMDB personal y no se sustituyen por listas ajenas.'} El catálogo no confirma disponibilidad de reproducción.</p>
        </div>
        <a class="btn btn-glass" href="/configure#catalogos" style="padding: 9px 18px; font-size: 0.84rem;">Elegir catálogos →</a>
      </div>
      <div class="row-scroll">
        ${tiles}
      </div>
    </section>

    <section id="calidad">
      <h2>Calidad de video, a la vista</h2>
      <p class="section-sub">Desde 4K Ultra HD hasta SD para móvil. Cada enlace muestra resolución, tier, formato, idioma, subtítulos y peso real en celular, PC, laptop y TV.</p>
      ${renderQualityShowcase()}
    </section>

    <section id="estrenosSection" hidden>
      <h2>${hasTmdb ? 'Estrenos' : 'Novedades y próximos estrenos'}</h2>
      <p class="section-sub">${hasTmdb ? 'Lanzamientos recientes de TMDB.' : 'Novedades desde Nuvio, incluidas películas todavía no estrenadas.'} Aparecer en el catálogo no garantiza vídeo.</p>
      <div class="row-scroll" id="estrenosRow"></div>
    </section>

    <div class="grid2">
      <div class="card feature-card">
        <div class="card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg></div>
        <h2>${hasTmdb ? 'Catálogos TMDB' : 'Catálogos sin clave'} <span class="chip optional" style="font-size:0.68rem;padding:2px 8px;margin-left:6px;vertical-align:middle;">${hasTmdb ? 'TMDB / JustWatch' : 'Nuvio + Cinemeta'}</span></h2>
        <p>${hasTmdb ? '27 filas de TMDB, incluidas En cines, Apple TV+, Max, Paramount+ y Crunchyroll.' : 'Hasta 18 filas de Nuvio para películas y series: novedades, tendencias, populares, búsqueda, Netflix, Disney+, Prime Video, acción y drama. Títulos y episodios localizados cuando Nuvio los ofrece.'}</p>
        <p>${hasTmdb ? 'También puedes usar Nuvio y Cinemeta sin clave en otra instalación.' : 'Cinemeta respalda búsquedas y fichas IMDb cuando Nuvio no responde, pero no garantiza textos en español.'} El vídeo depende de proveedores separados. <a href="/configure">Configurar</a>.</p>
      </div>
      <div class="card feature-card">
        <div class="card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M3 12h18"/><circle cx="12" cy="12" r="9"/></svg></div>
        <h2>Resultados a tu medida</h2>
        <p>Elige exactamente cuántos enlaces ver por película o episodio, en total y por fuente, desde <a href="/configure">Configurar</a>.</p>
        <p>Orden inteligente por idioma (Latino &gt; Dual &gt; Castellano &gt; Subtitulado) y resolución medida real.</p>
      </div>
      <div class="card feature-card">
        <div class="card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg></div>
        <h2>Streams directos, sin proxy</h2>
        <p>HLS (<code>.m3u8</code>), MP4 y DASH verificados antes de entregarse: playlists con <code>#EXTM3U</code>, MP4 con 200/206, fuera HTML y paywalls.</p>
        <p>El addon nunca retransmite ni consume tu ancho de banda: Stremio reproduce la URL final directamente.</p>
      </div>
      <div class="card feature-card">
        <div class="card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg></div>
        <h2>Etiquetas diseñadas</h2>
        <p>Sin nombres de proveedores ni hosts, excepto en 4K (<code>🟣 4K · UHD · HLS</code>). Izquierda: <code>🔵 1080p · FHD · HLS</code>.</p>
        <p>Derecha: título con icono + <code>🇲🇽 Latino · 💬 Sub ES · 💾 ≈ 1.40 GB · ✓ Directo</code>. <code>~</code> = calidad estimada; <code>≈</code> = peso aproximado.</p>
      </div>
    </div>

    <section id="estado">
      <div class="card">
        <h2>Estado de los scrapers</h2>
        <p>Métricas en vivo desde <code>/health</code>: aciertos, vacíos, errores, timeouts y tráfico HTTP por proveedor.</p>
        <div id="statusKpis" class="kpi-bar" hidden></div>
        <pre id="providerStatus">Cargando métricas…</pre>
      </div>
    </section>

    <section>
      <div class="card">
        <h2>Probar resolución de streams</h2>
        <p>Diagnóstico de administración: <code>/debug</code> requiere el token privado <code>DEBUG_TOKEN</code>. Sin token, usa <code>/health</code> para ver las métricas.</p>
        <div class="form-grid">
          <div>
            <label class="field" for="testType">Tipo</label>
            <select id="testType">
              <option value="movie">Película (movie)</option>
              <option value="series">Serie / Anime (series)</option>
            </select>
          </div>
          <div>
            <label class="field" for="testId">ID (IMDb tt… o tmdb:ID[:S:E])</label>
            <input id="testId" type="text" value="tt0137523" placeholder="Ej. tt0137523 o tmdb:550 o tt0903747:1:1" />
          </div>
          <div>
            <label class="field" for="debugToken">Token de administración (no se guarda)</label>
            <input id="debugToken" type="password" autocomplete="off" placeholder="DEBUG_TOKEN" />
          </div>
        </div>
        <div class="row" style="margin-top: 14px;">
          <button class="btn btn-primary" type="button" onclick="runProbe()">Probar /debug</button>
        </div>
        <pre id="probeOut">Pulsa "Probar /debug" para inspeccionar los streams resueltos…</pre>
      </div>
    </section>
  </div>

  ${renderFooter(ADDON_VERSION)}

  <script>
    async function copyManifest(btn) {
      const url = document.getElementById('manifestBox').textContent;
      try { await navigator.clipboard.writeText(url); } catch { /* clipboard bloqueado */ }
      if (btn) {
        const old = btn.textContent;
        btn.textContent = '✓ Copiada';
        setTimeout(() => { btn.textContent = old; }, 1600);
      }
    }
    async function loadStatus() {
      const out = document.getElementById('providerStatus');
      const kpis = document.getElementById('statusKpis');
      try {
        const res = await fetch('/health');
        const data = await res.json();
        const metrics = data.metrics || {};
        const names = Object.keys(metrics);
        const activeCount = Object.values(data.providers || {}).filter(Boolean).length;
        const http = data.http || {};
        if (kpis) {
          kpis.innerHTML = [
            '<div class="kpi-pill"><span>Fuentes activas</span><strong>' + activeCount + '</strong></div>',
            '<div class="kpi-pill"><span>Con tráfico</span><strong>' + names.length + '</strong></div>',
            '<div class="kpi-pill"><span>Peticiones HTTP</span><strong>' + (http.requests || 0) + '</strong></div>',
            '<div class="kpi-pill"><span>Deduplicadas</span><strong>' + (http.deduped || 0) + '</strong></div>',
          ].join('');
          kpis.hidden = false;
        }
        if (names.length === 0) {
          out.textContent = 'Sin tráfico todavía. Las métricas aparecen tras la primera resolución (prueba /debug abajo).';
          return;
        }
        const rows = names.map((name) => {
          const m = metrics[name];
          return [
            name.padEnd(16),
            ('ok:' + m.ok).padEnd(7),
            ('vacío:' + m.empty).padEnd(10),
            ('err:' + m.errors).padEnd(7),
            ('timeout:' + m.timeouts).padEnd(11),
            ('media:' + m.avgMs + 'ms').padEnd(14),
            m.lastError ? ('último: ' + m.lastError) : '',
          ].join(' ');
        });
        out.textContent = rows.join('\\n') + '\\n\\nHTTP: ' + (http.requests || 0) + ' peticiones, ' +
          (http.deduped || 0) + ' deduplicadas, ' + (http.retries || 0) + ' reintentos, ' +
          (http.aborted || 0) + ' canceladas por presupuesto.';
      } catch (err) {
        out.textContent = 'No se pudieron cargar las métricas: ' + err.message;
      }
    }
    async function runProbe() {
      const type = document.getElementById('testType').value;
      const id = encodeURIComponent(document.getElementById('testId').value.trim());
      const out = document.getElementById('probeOut');
      const token = document.getElementById('debugToken').value;
      if (!token) { out.textContent = 'Introduce DEBUG_TOKEN para usar el diagnóstico.'; return; }
      out.textContent = 'Resolviendo streams en los proveedores activos...';
      try {
        const res = await fetch('/debug/' + type + '/' + id + '.json', {
          headers: { 'X-Debug-Token': token }, cache: 'no-store',
        });
        const data = await res.json();
        out.textContent = JSON.stringify(data, null, 2);
        loadStatus();
      } catch (err) {
        out.textContent = 'Error: ' + err.message;
      }
    }
    function escHtml(str) {
      return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    async function loadEstrenos() {
      // Solo datos reales de Nuvio o TMDB; sin resultados no se muestra la fila.
      try {
        const res = await fetch('/catalog/movie/mh-estrenos.json');
        const data = await res.json();
        const metas = (data.metas || []).filter((m) => m && m.poster).slice(0, 20);
        if (metas.length === 0) return;
        const row = document.getElementById('estrenosRow');
        row.innerHTML = metas.map((m) => {
          const id = String(m.id || '');
          const href = /^tt\\d{5,12}$/.test(id)
            ? 'https://www.imdb.com/title/' + id + '/'
            : /^tmdb:\\d{1,12}$/.test(id)
              ? 'https://www.themoviedb.org/movie/' + id.slice(5) : null;
          if (!href) return '';
          return '<a class="poster" href="' + href + '" target="_blank" rel="noopener">' +
            '<img src="' + escHtml(m.poster) + '" alt="' + escHtml(m.name) + '" loading="lazy" />' +
            '<div class="p-title">' + escHtml(m.name) + '</div></a>';
        }).join('');
        document.getElementById('estrenosSection').hidden = false;
      } catch { /* sin catálogo: la fila no se muestra */ }
    }
    loadStatus();
    loadEstrenos();
  </script>
</body>
</html>`;
}

export function createApp({ baseConfig = getBaseConfig() } = {}) {
  setHttpLimits({
    global: baseConfig.httpGlobalConcurrency,
    perHost: baseConfig.httpHostConcurrency,
  });

  const app = express();
  app.disable('x-powered-by');
  // Only trust forwarded client IPs behind an explicitly configured ingress.
  // Direct deployments must not let callers evade limits via X-Forwarded-For.
  app.set('trust proxy', baseConfig.trustProxyHops ?? 0);
  const resolutionGuard = createResolutionGuard({
    perMinute: baseConfig.requestsPerMinute ?? 60,
    maxActive: baseConfig.maxActiveResolutions ?? 8,
  });
  const privateCache = (req, otherwise) => req.userConfig ? 'private, no-store' : otherwise;

  // Stremio CORS headers on all routes
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, User-Agent, Referer, Origin, Range, Accept, X-Requested-With, X-Debug-Token',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Content-Type',
    );
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  // Brand assets (logo, hero background) generated for Fanpelis.
  app.use('/assets', express.static(ASSETS_DIR, { maxAge: '1d', fallthrough: true }));
  app.get('/favicon.ico', (req, res) => res.redirect(302, '/assets/logo-small.png'));

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      addon: 'Fanpelis',
      version: ADDON_VERSION,
      tmdbConfigured: Boolean(baseConfig.tmdbApiKey),
      catalogSource: !baseConfig.enableCatalogs ? 'disabled' : (baseConfig.tmdbApiKey ? 'tmdb' : 'nuvio-cinemeta'),
      catalogCount: baseConfig.enableCatalogs ? getCatalogManifest(baseConfig).length : 0,
      directStreamsOnly: true,
      providers: {
        pelis182: baseConfig.enablePelis182,
        spinflix: baseConfig.enableSpinFlix,
        cuevana3: baseConfig.enableCuevana3,
        fanpelis: baseConfig.enableFanPelis,
        pelisforte: baseConfig.enablePelisForte,
        flixlatam: baseConfig.enableFlixLatam,
        youplex: baseConfig.enableYouplex,
        cinecalidad: baseConfig.enableCineCalidad,
        pelisjuanita: baseConfig.enablePelisJuanita,
        lamovie: baseConfig.enableLaMovie,
        videoapp: baseConfig.enableVideoApp,
        videoapi: baseConfig.enableVideoAPI,
        vidrift: baseConfig.enableVidRift,
        flixhq: baseConfig.enableFlixHQ,
        ganovideo: baseConfig.enableGanoVideo,
        dramafun: baseConfig.enableDramaFun,
        animeflv: baseConfig.enableAnimeFLV,
        animeav1: baseConfig.enableAnimeAV1,
      },
      limits: {
        maxStreams: baseConfig.maxStreams,
        maxStreamsPerProvider: baseConfig.maxStreamsPerProvider,
        providerTimeoutMs: baseConfig.providerTimeoutMs,
        verifyTimeoutMs: baseConfig.verifyTimeoutMs,
      },
      // Time budget each client app (Stremio, Nuvio, Wuplay, …) gets from /configure.
      clientApps: getClientAppPresets().map(({ id, label, timeoutMs }) => ({ id, label, timeoutMs })),
      // Only direct media is ever handed out: HLS/MP4 (DASH is downgraded).
      mediaFormats: ['hls', 'mp4', 'dash->hls|mp4'],
      mediaAllowlist: getMediaAllowlist(),
      metrics: getProviderMetrics(),
      http: getHttpStats(),
    });
  });

  app.get('/', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderLandingPage(req, baseConfig));
  });

  app.get('/manifest.json', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(buildManifest(baseConfig, getPublicBaseUrl(req, baseConfig)));
  });

  // Per-user configuration: older base64url paths still work, but new links
  // with a personal key use an authenticated, encrypted URL segment.
  function withUserConfig(handler) {
    return (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      const user = parseUserConfig(req.params.cfg, baseConfig.configSecret);
      if (!user) return res.status(404).json({ error: 'Invalid configuration' });
      req.userConfig = user;
      return handler(req, res);
    };
  }

  const configFor = (req) => (req.userConfig ? mergeConfig(baseConfig, req.userConfig) : baseConfig);

  function handleConfigure(req, res) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(
      renderConfigurePage({
        baseUrl: getPublicBaseUrl(req, baseConfig),
        // Never render a personal credential into HTML (even inside a script).
        // Existing users can keep their installed URL or re-enter the key to
        // generate an updated link.
        initial: req.userConfig ? { ...req.userConfig, tmdb: undefined } : null,
        playbackDefaults: {
          maxStreams: baseConfig.maxStreams ?? 15,
          maxStreamsPerProvider: baseConfig.maxStreamsPerProvider ?? 5,
          providerTimeoutMs: baseConfig.providerTimeoutMs ?? 18_000,
        },
        hasServerTmdb: Boolean(baseConfig.tmdbApiKey),
        version: ADDON_VERSION,
      }),
    );
  }

  app.post('/config-link', express.json({ limit: '8kb' }), (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!req.body || Array.isArray(req.body) || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Invalid configuration' });
    }
    const normalized = parseUserConfig(encodeUserConfig(req.body));
    if (!normalized || (req.body.tmdb != null && req.body.tmdb !== ''
      && (typeof req.body.tmdb !== 'string' || normalized.tmdb !== req.body.tmdb.trim()))) {
      return res.status(400).json({ error: 'Invalid configuration' });
    }
    if (normalized.tmdb && baseConfig.configSecret?.length < 32) {
      return res.status(503).json({ error: 'Encrypted configuration is unavailable (set CONFIG_SECRET).' });
    }
    const segment = normalized.tmdb
      ? encryptUserConfig(normalized, baseConfig.configSecret)
      : encodeUserConfig(normalized);
    const installUrl = `${getPublicBaseUrl(req, baseConfig)}/${segment}/manifest.json`;
    return res.json({ url: installUrl });
  });

  app.get('/configure', handleConfigure);
  app.get('/:cfg/configure', withUserConfig(handleConfigure));

  app.get(
    '/:cfg/manifest.json',
    withUserConfig((req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(buildManifest(configFor(req), getPublicBaseUrl(req, baseConfig)));
    }),
  );

  function requireDebugToken(req, res, next) {
    res.setHeader('Cache-Control', 'private, no-store');
    const secret = baseConfig.debugToken;
    const supplied = String(req.headers['x-debug-token'] || '');
    if (!secret || !supplied || Buffer.byteLength(secret) !== Buffer.byteLength(supplied)
      || !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
      return res.status(404).json({ error: 'Not found' });
    }
    return next();
  }

  async function handleStream(req, res, isDebug = false) {
    res.setHeader('Cache-Control', isDebug ? 'private, no-store' : privateCache(req, 'no-store'));
    const config = configFor(req);
    const target = parseStremioId(req.params.type, req.params.id);

    if (!target) {
      if (isDebug) {
        return res.status(400).json({ ok: false, error: 'Invalid Stremio ID (expected tt... or tmdb:...)', streams: [] });
      }
      return res.json({ streams: [] });
    }

    try {
      const result = await resolveAllStreams(target, config, {
        bypassCache: isDebug && req.query.nocache === '1',
      });

      if (config.logRequests && !isDebug) {
        const providerSummary = Object.entries(result.diagnostics?.providers || {})
          .map(([name, s]) => `${name}:${s.found}${s.timedOut ? '(timeout)' : s.error ? '(err)' : ''}`)
          .join(' ');
        console.log(
          `[stream] ${target.type}/${target.rawId} -> ${result.streams.length} streams in ${result.diagnostics?.elapsedMs}ms${result.diagnostics?.cacheHit ? ' (cache)' : ''} | ${providerSummary}`,
        );
      }

      if (isDebug) {
        return res.json({
          ok: true,
          target,
          meta: result.meta,
          diagnostics: result.diagnostics,
          streams: result.streams,
        });
      }

      // Verified links are short-lived and rechecked when served from the
      // process cache; a public HTTP cache cannot perform that validation.
      res.setHeader('Cache-Control', privateCache(req, 'no-store'));
      return res.json({ streams: result.streams });
    } catch (err) {
      if (isDebug) {
        return res.status(500).json({ ok: false, error: 'Internal error', streams: [] });
      }
      return res.json({ streams: [] });
    }
  }

  app.get(['/stream/:type/:id.json', '/stream/:type/:id'], resolutionGuard, (req, res) =>
    handleStream(req, res, false),
  );

  app.get(['/debug/:type/:id.json', '/debug/:type/:id'], requireDebugToken, resolutionGuard, (req, res) =>
    handleStream(req, res, true),
  );

  app.get(
    ['/:cfg/stream/:type/:id.json', '/:cfg/stream/:type/:id'],
    withUserConfig((req, res) => resolutionGuard(req, res, () => handleStream(req, res, false))),
  );

  async function handleCatalog(req, res) {
    try {
      const extra = parseCatalogExtra(req.params.extra);
      const { metas } = await resolveCatalog(
        { type: req.params.type, id: req.params.id, extra },
        configFor(req),
      );
      res.setHeader('Cache-Control', privateCache(req, metas.length > 0 ? 'public, max-age=1800' : 'no-store'));
      return res.json({ metas });
    } catch {
      res.setHeader('Cache-Control', privateCache(req, 'no-store'));
      return res.json({ metas: [] });
    }
  }

  app.get(
    ['/catalog/:type/:id.json', '/catalog/:type/:id', '/catalog/:type/:id/:extra.json', '/catalog/:type/:id/:extra'],
    handleCatalog,
  );

  app.get(
    [
      '/:cfg/catalog/:type/:id.json',
      '/:cfg/catalog/:type/:id',
      '/:cfg/catalog/:type/:id/:extra.json',
      '/:cfg/catalog/:type/:id/:extra',
    ],
    withUserConfig(handleCatalog),
  );

  async function handleMeta(req, res) {
    const target = parseStremioId(req.params.type, req.params.id, { requireEpisode: false });
    if (!target) {
      res.setHeader('Cache-Control', privateCache(req, 'no-store'));
      return res.json({ meta: null });
    }
    try {
      const { meta } = await resolveTmdbMeta(target, configFor(req));
      res.setHeader('Cache-Control', privateCache(req, meta ? 'public, max-age=21600' : 'no-store'));
      return res.json({ meta: meta || null });
    } catch {
      res.setHeader('Cache-Control', privateCache(req, 'no-store'));
      return res.json({ meta: null });
    }
  }

  app.get(['/meta/:type/:id.json', '/meta/:type/:id'], handleMeta);

  app.get(
    ['/:cfg/meta/:type/:id.json', '/:cfg/meta/:type/:id'],
    withUserConfig(handleMeta),
  );

  app.use((error, _req, res, _next) => {
    // express.json errors may include the POST body in their message; never
    // reflect a personal key back in an error response or a shared cache.
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(error.status >= 400 && error.status < 500 ? error.status : 500)
      .json({ error: 'Invalid request' });
  });
  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  return app;
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const baseConfig = getBaseConfig();
  const app = createApp({ baseConfig });
  const server = app.listen(baseConfig.port, '0.0.0.0', () => {
    console.log(
      `[Fanpelis] Stremio Addon v${ADDON_VERSION} listening on http://0.0.0.0:${baseConfig.port} (manifest: /manifest.json)`,
    );
  });

  // Graceful shutdown for Beamup/Render deploys and restarts: stop accepting
  // new connections and let in-flight resolutions finish (max 10s).
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Fanpelis] ${signal} received, closing server…`);
    const force = setTimeout(() => process.exit(0), 10_000);
    force.unref();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
