import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { getCatalogManifest, parseCatalogExtra, resolveCatalog, resolveTmdbMeta } from './catalog.js';
import { getBaseConfig, parseStremioId } from './config.js';
import { renderConfigurePage } from './configure.js';
import { PLATFORM_TILES, WEB_CSS, renderFooter, renderNav, renderQualityShowcase } from './webui.js';
import { mergeConfig, parseUserConfig } from './userconfig.js';
import { getProviderMetrics, resolveAllStreams } from './providers/index.js';
import { getHttpStats, setHttpLimits } from './utils/http.js';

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
    config.enableFlixLatam ? 'FlixLatam' : null,
    config.enablePelis182 ? 'Pelis182' : null,
    config.enableCineHDPlus ? 'CineHDPlus' : null,
    config.enableMovieMaster ? 'MovieMaster' : null,
    config.enableSpinFlix ? 'SpinFlix' : null,
    config.enableCuevana3 ? 'Cuevana3' : null,
    config.enablePoseidon ? 'PoseidonHD' : null,
    config.enableFanPelis ? 'FanPelis' : null,
    config.enablePelisForte ? 'PelisForte' : null,
    config.enableAreaDocumental ? 'AreaDocumental' : null,
    config.enableDocumaniaTV ? 'DocumaniaTV' : null,
    config.enableMovienerds ? 'Movienerds' : null,
    config.enableYouplex ? 'Youplex' : null,
    config.enableMoviebox ? 'MovieBox' : null,
    config.enableCineCalidad ? 'CineCalidad' : null,
    config.enablePelisJuanita ? 'PelisJuanita' : null,
    config.enableLaMovie ? 'LaMovie' : null,
    config.enableVideoApp ? 'VideoApp' : null,
    config.enableFrikiSerie ? 'FrikiSeries' : null,
    config.enableAnimeFLV ? 'AnimeFLV' : null,
    config.enableAnimeAV1 ? 'AnimeAV1' : null,
    config.enableHenaojara ? 'Henaojara' : null,
    config.enableTioAnime ? 'TioAnime' : null,
    config.enableLatanime ? 'Latanime' : null,
    config.enablePorygonSubs ? 'PorygonSubs' : null,
  ].filter(Boolean);

  const catalogsEnabled = Boolean(config.enableCatalogs && config.tmdbApiKey);
  const catalogs = catalogsEnabled ? getCatalogManifest(config) : [];
  const types = Array.isArray(config.catalogTypes) && config.catalogTypes.length
    ? config.catalogTypes
    : ['movie', 'series'];
  const resources = catalogsEnabled ? ['stream', 'catalog', 'meta'] : ['stream'];
  const description = catalogsEnabled
    ? 'Catálogo TMDB (plataformas, géneros, estrenos y en cines) con posters y metadatos, más streams directos HLS y MP4 en 🇲🇽 Latino, 🇪🇸 Castellano y 📝 audio original.'
    : `Streams directos HLS (.m3u8) y MP4 en 🇲🇽 Latino, 🇪 Castellano y 📝 audio original. ${activeProviders.length} fuentes integradas.`;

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
  const tiles = PLATFORM_TILES.map(
    (pl) => `<a class="tile ${pl.cls}" href="/configure">${escapeHtml(pl.name)}</a>`,
  ).join('\n        ');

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
      <div class="eyebrow">Stremio · Addon</div>
      <h1>Todo tu cine y series.<br>Un solo addon.</h1>
      <p class="lead">Catálogos con posters al estilo de tus plataformas favoritas, streams directos HLS y MP4 en latino, castellano y audio original. Sin nombres de proveedores y sin proxy.</p>
      <div class="row">
        <a class="btn btn-primary" href="/configure">Configurar mi addon</a>
        <a class="btn btn-glass" href="${escapeHtml(stremioUrl)}">▶ Instalar por defecto</a>
        <button class="btn btn-glass" type="button" onclick="copyManifest(this)">Copiar URL</button>
      </div>
      <div id="manifestBox" class="urlbox" style="margin-top: 18px;">${escapeHtml(manifestUrl)}</div>
      <div class="chips">
        <span class="chip ${hasTmdb ? '' : 'warn'}">${hasTmdb ? '✓ TMDB activo' : '⚠ Configura tu TMDB API Key'}</span>
        <span class="chip">✓ Catálogos TMDB</span>
        <span class="chip">✓ HLS · MP4 directos</span>
        <span class="chip">🇲🇽 Latino · 🇪🇸 Castellano · 📝 Original</span>
      </div>
    </div>
  </header>

  <div class="wrap">
    <section>
      <h2>Tus plataformas, en filas</h2>
      <p class="section-sub">Una fila por plataforma en Stremio, con posters y fichas completas. Elige las tuyas en el configurador.</p>
      <div class="row-scroll">
        ${tiles}
      </div>
    </section>

    <section id="calidad">
      <h2>Calidad de video, a la vista</h2>
      <p class="section-sub">Desde 4K Ultra HD hasta SD para móvil. Cada enlace muestra su resolución, tier y formato con etiquetas claras — en celular, PC y laptop.</p>
      ${renderQualityShowcase()}
    </section>

    <section id="estrenosSection" hidden>
      <h2>Estrenos</h2>
      <p class="section-sub">Lo último en cines y plataformas, directo de tu catálogo TMDB.</p>
      <div class="row-scroll" id="estrenosRow"></div>
    </section>

    <div class="grid2">
      <div class="card">
        <h2>Catálogos TMDB</h2>
        <p>27 catálogos con posters y fichas completas (episodios de series incluidos): <strong>Estrenos, En cines, Tendencia, Populares, Acción, Drama</strong> y una fila por plataforma — Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+ y Crunchyroll — para películas y series.</p>
        <p>Texto en español latino y disponibilidad de la región US por defecto; cada usuario elige idioma, región y filas en <a href="/configure">Configurar</a>.</p>
      </div>
      <div class="card">
        <h2>Resultados a tu medida</h2>
        <p>Elige cuántos enlaces quieres ver por película o episodio, en total y por fuente, desde <a href="/configure">Configurar</a>.</p>
      </div>
      <div class="card">
        <h2>Streams directos, sin proxy</h2>
        <p>HLS (.m3u8) y MP4 (.mp4) verificados antes de entregarse: playlists con <code>#EXTM3U</code>, MP4 con 200/206, fuera HTML y paywalls. El addon nunca retransmite: Stremio reproduce la URL final.</p>
      </div>
      <div class="card">
        <h2>Etiquetas diseñadas</h2>
        <p>Sin nombres de proveedores ni hosts, excepto en 4K: muestra su fuente, p. ej. <code>🟣 4K · UHD · HLS · MovieBox</code>. Nombre: <code>🔵 1080p · FHD · HLS</code>. Detalle: <code>🇲🇽 Latino · 💾 ≈ 1.40 GB</code> más el título. <code>~</code> = calidad estimada; <code>≈</code> = peso aproximado. Orden por idioma y calidad, con topes por proveedor para no inundar la lista.</p>
      </div>
    </div>

    <section id="estado">
      <div class="card">
        <h2>Estado de los scrapers</h2>
        <p>Métricas en vivo desde <code>/health</code>: aciertos, vacíos, errores y timeouts por proveedor.</p>
        <pre id="providerStatus">Cargando métricas…</pre>
      </div>
    </section>

    <section>
      <div class="card">
        <h2>Probar resolución de streams</h2>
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
      try {
        const res = await fetch('/health');
        const data = await res.json();
        const metrics = data.metrics || {};
        const names = Object.keys(metrics);
        if (names.length === 0) {
          out.textContent = 'Sin tráfico todavía. Las métricas aparecen tras la primera resolución (prueba /debug abajo).';
          return;
        }
        const rows = names.map((name) => {
          const m = metrics[name];
          return [
            name.padEnd(14),
            ('ok:' + m.ok).padEnd(7),
            ('vacío:' + m.empty).padEnd(10),
            ('err:' + m.errors).padEnd(7),
            ('timeout:' + m.timeouts).padEnd(11),
            ('media:' + m.avgMs + 'ms').padEnd(14),
            m.lastError ? ('último: ' + m.lastError) : '',
          ].join(' ');
        });
        const http = data.http || {};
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
      out.textContent = 'Resolviendo streams en los proveedores activos...';
      try {
        const res = await fetch('/debug/' + type + '/' + id + '.json');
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
      // Solo datos reales del catálogo TMDB del addon: si no hay clave o no hay
      // resultados, la fila permanece oculta (nada de contenido de relleno).
      try {
        const res = await fetch('/catalog/movie/mh-estrenos.json');
        const data = await res.json();
        const metas = (data.metas || []).filter((m) => m && m.poster).slice(0, 20);
        if (metas.length === 0) return;
        const row = document.getElementById('estrenosRow');
        row.innerHTML = metas.map((m) => {
          const tmdbId = String(m.id || '').replace(/^tmdb:/, '');
          const href = 'https://www.themoviedb.org/movie/' + encodeURIComponent(tmdbId);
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
  app.set('trust proxy', true);

  // Stremio CORS headers on all routes
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, User-Agent, Referer, Origin, Range, Accept, X-Requested-With',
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
      directStreamsOnly: true,
      providers: {
        flixlatam: baseConfig.enableFlixLatam,
        pelis182: baseConfig.enablePelis182,
        cinehdplus: baseConfig.enableCineHDPlus,
        moviemaster: baseConfig.enableMovieMaster,
        spinflix: baseConfig.enableSpinFlix,
        cuevana3: baseConfig.enableCuevana3,
        poseidon: baseConfig.enablePoseidon,
        fanpelis: baseConfig.enableFanPelis,
        pelisforte: baseConfig.enablePelisForte,
        areadocumental: baseConfig.enableAreaDocumental,
        documaniatv: baseConfig.enableDocumaniaTV,
        movienerds: baseConfig.enableMovienerds,
        youplex: baseConfig.enableYouplex,
        moviebox: baseConfig.enableMoviebox,
        cinecalidad: baseConfig.enableCineCalidad,
        pelisjuanita: baseConfig.enablePelisJuanita,
        lamovie: baseConfig.enableLaMovie,
        videoapp: baseConfig.enableVideoApp,
        frikiserie: baseConfig.enableFrikiSerie,
        animeflv: baseConfig.enableAnimeFLV,
        animeav1: baseConfig.enableAnimeAV1,
        henaojara: baseConfig.enableHenaojara,
        tioanime: baseConfig.enableTioAnime,
        latanime: baseConfig.enableLatanime,
        porygonsubs: baseConfig.enablePorygonSubs,
      },
      limits: {
        maxStreams: baseConfig.maxStreams,
        maxStreamsPerProvider: baseConfig.maxStreamsPerProvider,
        providerTimeoutMs: baseConfig.providerTimeoutMs,
        verifyTimeoutMs: baseConfig.verifyTimeoutMs,
      },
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

  // Per-user configuration: /configure renders the picker; every configured
  // install gets its own /<base64url-config>/... namespace (Stremio-style).
  function withUserConfig(handler) {
    return (req, res) => {
      const user = parseUserConfig(req.params.cfg);
      if (!user) return res.status(404).json({ error: 'Invalid configuration' });
      req.userConfig = user;
      return handler(req, res);
    };
  }

  const configFor = (req) => (req.userConfig ? mergeConfig(baseConfig, req.userConfig) : baseConfig);

  function handleConfigure(req, res) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(
      renderConfigurePage({
        baseUrl: getPublicBaseUrl(req, baseConfig),
        initial: req.userConfig || null,
        playbackDefaults: {
          maxStreams: baseConfig.maxStreams ?? 15,
          maxStreamsPerProvider: baseConfig.maxStreamsPerProvider ?? 5,
        },
        hasServerTmdb: Boolean(baseConfig.tmdbApiKey),
        version: ADDON_VERSION,
      }),
    );
  }

  app.get('/configure', handleConfigure);
  app.get('/:cfg/configure', withUserConfig(handleConfigure));

  app.get(
    '/:cfg/manifest.json',
    withUserConfig((req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json(buildManifest(configFor(req), getPublicBaseUrl(req, baseConfig)));
    }),
  );

  async function handleStream(req, res, isDebug = false) {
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

      res.setHeader('Cache-Control', 'public, max-age=120');
      return res.json({ streams: result.streams });
    } catch (err) {
      if (isDebug) {
        return res.status(500).json({ ok: false, error: err?.message || 'Internal error', streams: [] });
      }
      return res.json({ streams: [] });
    }
  }

  app.get(['/stream/:type/:id.json', '/stream/:type/:id'], (req, res) =>
    handleStream(req, res, false),
  );

  app.get(['/debug/:type/:id.json', '/debug/:type/:id'], (req, res) =>
    handleStream(req, res, true),
  );

  app.get(
    ['/:cfg/stream/:type/:id.json', '/:cfg/stream/:type/:id'],
    withUserConfig((req, res) => handleStream(req, res, false)),
  );

  async function handleCatalog(req, res) {
    try {
      const extra = parseCatalogExtra(req.params.extra);
      const { metas } = await resolveCatalog(
        { type: req.params.type, id: req.params.id, extra },
        configFor(req),
      );
      res.setHeader('Cache-Control', 'public, max-age=1800');
      return res.json({ metas });
    } catch {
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
    const target = parseStremioId(req.params.type, req.params.id);
    if (!target) return res.json({ meta: null });
    try {
      const { meta } = await resolveTmdbMeta(target, configFor(req));
      res.setHeader('Cache-Control', 'public, max-age=21600');
      return res.json({ meta: meta || null });
    } catch {
      return res.json({ meta: null });
    }
  }

  app.get(['/meta/:type/:id.json', '/meta/:type/:id'], handleMeta);

  app.get(
    ['/:cfg/meta/:type/:id.json', '/:cfg/meta/:type/:id'],
    withUserConfig(handleMeta),
  );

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

  // Graceful shutdown for Render deploys/restarts: stop accepting new
  // connections and let in-flight resolutions finish (max 10s).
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
