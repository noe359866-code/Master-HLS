import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { getBaseConfig, parseStremioId } from './config.js';
import { getClientAppPresets } from './clientapps.js';
import { renderConfigurePage } from './configure.js';
import { WEB_CSS, renderDiscordCta, renderFooter, renderNav, renderQualityShowcase } from './webui.js';
import { encodeUserConfig, encryptUserConfig, getMediaAllowlist, mergeConfig, parseUserConfig } from './userconfig.js';
import { enabledProviderNames, getProviderMetrics, resolveAllStreams, safeProviderError } from './providers/index.js';
import { getHttpStats, setHttpLimits } from './utils/http.js';
import { createResolutionGuard } from './utils/rate-limit.js';
import { browserStatus } from './utils/browser.js';

const { version: ADDON_VERSION } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const ASSETS_DIR = fileURLToPath(new URL('../public', import.meta.url));
const BEAMUP_SLUG = '[a-f0-9]{12}-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const BEAMUP_PUBLIC_HOST = new RegExp(`^(${BEAMUP_SLUG}\\.baby-beamup\\.club)(?::443)?$`, 'i');
const BEAMUP_INTERNAL_HOST = new RegExp(`^(${BEAMUP_SLUG})(?::[0-9]+)?$`, 'i');

function setNoStore(res, value = 'no-store') {
  res.setHeader('Cache-Control', value);
  // Beamup's Nginx otherwise caches plain 200/302 responses for two hours.
  res.setHeader('X-Accel-Expires', '0');
}

function headerAuthority(value) {
  const raw = String(value || '').trim();
  if (!raw || /[\s,/@\\?#]/.test(raw)) return '';
  try {
    const url = new URL(`http://${raw}`);
    return url.hostname && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
      ? url.host : '';
  } catch { return ''; }
}

function forwardedValue(header, hops) {
  if (!hops || !header) return '';
  const parts = String(header).split(',').map((value) => value.trim());
  // The closest trusted proxy is on the right; never use an untrusted leftmost value.
  return parts[Math.max(0, parts.length - hops)] || '';
}

function getPublicBaseUrl(req, config) {
  if (config?.publicUrl) return config.publicUrl;
  const hops = Number.isFinite(Number(config?.trustProxyHops)) ? Math.max(0, Math.floor(Number(config.trustProxyHops))) : 0;
  const rawHost = headerAuthority(req.headers.host);
  // Beamup's swarm Nginx forwards the single-label upstream name as Host by
  // default. Reconstruct that known namespace; never replace it with a caller's
  // forwarded host. Other deployments must opt in to forwarded host/proto.
  const publicMatch = rawHost.match(BEAMUP_PUBLIC_HOST);
  const internalMatch = rawHost.match(BEAMUP_INTERNAL_HOST);
  if (publicMatch) return `https://${publicMatch[1].toLowerCase()}`;
  if (internalMatch) return `https://${internalMatch[1].toLowerCase()}.baby-beamup.club`;

  const forwardedHost = headerAuthority(forwardedValue(req.headers['x-forwarded-host'], hops));
  const forwardedPublic = forwardedHost.match(BEAMUP_PUBLIC_HOST);
  const forwardedInternal = forwardedHost.match(BEAMUP_INTERNAL_HOST);
  if (forwardedPublic) return `https://${forwardedPublic[1].toLowerCase()}`;
  if (forwardedInternal) return `https://${forwardedInternal[1].toLowerCase()}.baby-beamup.club`;

  const host = forwardedHost || rawHost;
  const protoHeader = forwardedValue(req.headers['x-forwarded-proto'], hops).toLowerCase();
  const proto = /^(?:http|https)$/.test(protoHeader) ? protoHeader : req.socket?.encrypted ? 'https' : 'http';
  return host ? `${proto}://${host}` : `http://127.0.0.1:${config?.port || 7000}`;
}

export function buildManifest(config, baseUrl = '') {
  // Keep the manifest derived from the same registry used for resolution. With
  // the default config this remains exactly the original seven sources.
  const activeProviders = enabledProviderNames(config);

  // Nuvio and Cinemeta only help resolve IMDb/TMDB IDs to titles internally.
  // Stremio must never see a catalog or meta resource from this addon.
  const description = `Solo streams directos HLS/MP4/MKV/DASH de proveedores independientes, sin clave TMDB obligatoria. Nuvio y Cinemeta identifican títulos internamente; ${activeProviders.length} fuentes de vídeo configuradas.`;

  const origin = baseUrl.replace(/\/+$/, '');
  const artwork = (filename) => `${origin}/assets/${filename}?v=${ADDON_VERSION}`;

  return {
    id: 'com.fanpelis.stremio',
    version: ADDON_VERSION,
    name: 'Fanpelis',
    description,
    resources: ['stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: [],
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
      <div class="eyebrow"><span class="eyebrow-dot" aria-hidden="true"></span>Solo streams · Películas · Series</div>
      <h1>Enlaces para tu cine y series.<br>No añade catálogos.</h1>
      <p class="lead">Instala Fanpelis junto a tus catálogos habituales de Stremio: este addon únicamente resuelve streams. Consulta Nuvio y Cinemeta internamente para identificar títulos y episodios, sin exigir tu clave TMDB. Los enlaces dependen de proveedores externos y pueden no estar disponibles o reproducirse en todas las redes.</p>
      <div class="row">
        <a class="btn btn-cinema" href="${escapeHtml(stremioUrl)}">▶ Instalar en Stremio</a>
        <a class="btn btn-primary" href="/configure">Personalizar addon</a>
        ${renderDiscordCta()}
        <button class="btn btn-glass" type="button" onclick="copyManifest(this)">Copiar URL</button>
      </div>
      <div id="manifestBox" class="urlbox" style="margin-top: 22px;">${escapeHtml(manifestUrl)}</div>
      <div class="chips">
        <span class="chip active">✓ Solo recurso stream</span>
        <span class="chip optional">✦ Sin clave TMDB obligatoria</span>
        <span class="chip">✓ HLS · MP4 directos</span>
        <span class="chip">✓ Subtítulos integrados</span>
        <span class="chip">🇲🇽 Latino · 🇪🇸 Castellano · 📝 Original</span>
      </div>
    </div>
  </header>

  <div class="wrap">
    <section id="calidad">
      <h2>Calidad de video, a la vista</h2>
      <p class="section-sub">Así se presentan las calidades, desde 4K hasta SD: resolución, formato, idioma y, si el proveedor los informa, subtítulos y tamaño. Son ejemplos de etiquetas, no enlaces disponibles para esos títulos.</p>
      ${renderQualityShowcase()}
    </section>

    <div class="grid2">
      <div class="card feature-card">
        <div class="card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M4 12h10M4 17h13"/></svg></div>
        <h2>Títulos para buscar enlaces</h2>
        <p>Stremio envía un ID de película o episodio. Nuvio y Cinemeta ayudan internamente a asociarlo a títulos localizados, nombres originales e IDs equivalentes.</p>
        <p>Este addon no publica sus catálogos ni fichas: solo entrega enlaces de proveedores independientes. La verificación activada por defecto comprueba cada enlace en ese momento, sin garantizar su disponibilidad posterior.</p>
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
        <p>Por defecto comprueba HLS (<code>.m3u8</code>), MP4 y DASH antes de entregarlos: playlists con <code>#EXTM3U</code>, MP4 con 200/206; rechaza HTML y paywalls disfrazados de vídeo.</p>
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
    loadStatus();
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
    // Behind a shared egress IP every client lands in the same bucket, so the
    // default must leave headroom for a whole deployment, not one browser tab.
    perMinute: baseConfig.requestsPerMinute ?? 300,
    maxActive: baseConfig.maxActiveResolutions ?? 8,
  });
  const privateCache = (req, otherwise) => req.userConfig ? 'private, no-store' : otherwise;

  // Stremio CORS headers on all routes
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, User-Agent, Referer, Origin, Range, Accept, X-Requested-With, X-Debug-Token',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Content-Type, Retry-After',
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
    // Beamup's Nginx caches 200 responses by default; health/metrics must stay live.
    setNoStore(res);
    const browser = browserStatus();
    res.json({
      ok: true,
      status: 'healthy',
      addon: 'Fanpelis',
      version: ADDON_VERSION,
      tmdbConfigured: Boolean(baseConfig.tmdbApiKey),
      internalMetadataSources: baseConfig.tmdbApiKey ? ['tmdb', 'nuvio', 'cinemeta'] : ['nuvio', 'cinemeta'],
      streamOnly: true,
      directStreamsOnly: true,
      providers: {
        // Effective runtime state: a browser-backed provider counts as active
        // only when its Chromium executable exists, otherwise it would error
        // on every request. `browser` below explains the verdict.
        movy: Boolean(baseConfig.enableMovy && browser.movy.available),
        sevenMovies: baseConfig.enableSevenMovies,
        flyStream: Boolean(baseConfig.enableFlyStream && browser.flyStream.available),
      },
      browser,
      optInProviders: {
        vixSrc: baseConfig.enableVixSrc,
        rgShows: baseConfig.enableRgShows,
        vidZee: baseConfig.enableVidZee,
        mp4Hydra: baseConfig.enableMP4Hydra,
        cineHDPlus: baseConfig.enableCineHDPlus,
        verHdLink: baseConfig.enableVerHdLink,
        tungTube: baseConfig.enableTungTube,
      },
      limits: {
        maxStreams: baseConfig.maxStreams,
        maxStreamsPerProvider: baseConfig.maxStreamsPerProvider,
        providerTimeoutMs: baseConfig.providerTimeoutMs,
        perProviderTimeoutMs: baseConfig.perProviderTimeoutMs,
        verifyTimeoutMs: baseConfig.verifyTimeoutMs,
        audioLanguage: baseConfig.audioLanguage || 'all',
      },
      // Time budget each client app (Stremio, Nuvio, Wuplay, …) gets from /configure.
      clientApps: getClientAppPresets().map(({ id, label, timeoutMs }) => ({ id, label, timeoutMs })),
      // Only direct media is ever handed out: HLS/MP4/MKV (DASH is downgraded).
      mediaFormats: ['hls', 'mp4', 'mkv', 'dash->hls|mp4'],
      mediaAllowlist: getMediaAllowlist(),
      metrics: getProviderMetrics(),
      http: getHttpStats(),
    });
  });

  app.get('/', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    setNoStore(res);
    res.send(renderLandingPage(req, baseConfig));
  });

  app.get('/manifest.json', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    // Keep the Beamup edge from holding an old manifest for its default two hours.
    res.setHeader('X-Accel-Expires', '60');
    res.vary('Host');
    res.vary('X-Forwarded-Host');
    res.vary('X-Forwarded-Proto');
    res.json(buildManifest(baseConfig, getPublicBaseUrl(req, baseConfig)));
  });

  // Per-user configuration: older base64url paths still work, but new links
  // with a personal key use an authenticated, encrypted URL segment.
  function withUserConfig(handler) {
    return (req, res) => {
      setNoStore(res, 'private, no-store');
      const user = parseUserConfig(req.params.cfg, baseConfig.configSecret);
      if (!user) return res.status(404).json({ error: 'Invalid configuration' });
      req.userConfig = user;
      return handler(req, res);
    };
  }

  const configFor = (req) => (req.userConfig ? mergeConfig(baseConfig, req.userConfig) : baseConfig);

  function handleConfigure(req, res) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    setNoStore(res, 'private, no-store');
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
          providerTimeoutMs: baseConfig.providerTimeoutMs ?? 30_000,
          audioLanguage: baseConfig.audioLanguage || 'all',
        },
        metadataDefaults: {
          lang: baseConfig.metadataLanguage || 'es-MX',
          region: baseConfig.metadataRegion || 'US',
        },
        version: ADDON_VERSION,
      }),
    );
  }

  app.post('/config-link', express.json({ limit: '8kb' }), express.text({ type: 'text/plain', limit: '8kb' }), (req, res) => {
    setNoStore(res, 'private, no-store');
    // A simple text/plain POST avoids preflight on proxies that intercept
    // OPTIONS but omit Access-Control-Allow-Headers (e.g. Beamup's Nginx).
    if (typeof req.body === 'string') {
      try { req.body = JSON.parse(req.body); } catch { return res.status(400).json({ error: 'Invalid configuration' }); }
    }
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
      setNoStore(res, 'private, no-store');
      res.json(buildManifest(configFor(req), getPublicBaseUrl(req, baseConfig)));
    }),
  );

  function requireDebugToken(req, res, next) {
    setNoStore(res, 'private, no-store');
    const secret = baseConfig.debugToken;
    const supplied = String(req.headers['x-debug-token'] || '');
    if (!secret || !supplied || Buffer.byteLength(secret) !== Buffer.byteLength(supplied)
      || !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
      return res.status(404).json({ error: 'Not found' });
    }
    return next();
  }

  async function handleStream(req, res, isDebug = false) {
    setNoStore(res, isDebug ? 'private, no-store' : privateCache(req, 'no-store'));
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
        const metadataStatus = result.diagnostics?.metadataError
          ? `metadata:${result.diagnostics.metadataError}`
          : result.diagnostics?.metadataIncomplete ? 'metadata:partial' : '';
        console.log(
          `[stream] ${target.type}/${target.rawId} -> ${result.streams.length} streams in ${result.diagnostics?.elapsedMs}ms${result.diagnostics?.cacheHit ? ' (cache)' : ''}${result.diagnostics?.cachePruned ? ' (pruned)' : ''} | ${[metadataStatus, providerSummary].filter(Boolean).join(' ')}`,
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
      setNoStore(res, privateCache(req, 'no-store'));
      return res.json({ streams: result.streams });
    } catch (err) {
      // Provider failures are already isolated per source; anything reaching
      // here is unexpected. Log it redacted so an internal error is visible
      // in the service logs instead of a silent empty response.
      console.error(`[stream] ${target.type}/${target.rawId}: ${safeProviderError(err, config)}`);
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

  app.use((error, req, res, _next) => {
    // express.json errors may include the POST body in their message; never
    // reflect a personal key back in an error response or a shared cache.
    setNoStore(res, 'private, no-store');
    // Static-asset read failures (EMFILE/EIO on the host) otherwise vanish:
    // the response is a generic JSON and nothing is logged. GET/HEAD carry
    // no body and /assets/ cannot contain a private configuration segment,
    // so this line cannot leak a personal key.
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path.startsWith('/assets/')) {
      console.error(`[${new Date().toISOString()}] ${req.method} ${req.path} -> ${error.code || error.name || 'Error'}: ${error.message}`);
    }
    res.status(error.status >= 400 && error.status < 500 ? error.status : 500)
      .json({ error: 'Invalid request' });
  });
  app.use((req, res) => {
    // Unknown paths may contain a private configuration segment.
    setNoStore(res, 'private, no-store');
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
  // Nginx's upstream keepalive is 60s; keep Node sockets open slightly longer.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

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
