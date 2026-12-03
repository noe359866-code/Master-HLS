import { pathToFileURL } from 'node:url';
import express from 'express';
import { getBaseConfig, parseStremioId } from './config.js';
import { resolveAllStreams } from './providers/index.js';

function getPublicBaseUrl(req, config) {
  if (config?.publicUrl) return config.publicUrl;
  const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const proto = protoHeader || req.protocol || 'http';
  return hostHeader ? `${proto}://${hostHeader}` : `http://127.0.0.1:${config?.port || 7000}`;
}

export function buildManifest(config) {
  const activeProviders = [
    config.enableFlixLatam ? 'FlixLatam' : null,
    config.enableUnLimPlay ? 'UnLimPlay' : null,
    config.enablePelis182 ? 'Pelis182' : null,
    config.enableCineHDPlus ? 'CineHDPlus' : null,
    config.enableMovieMaster ? 'MovieMaster' : null,
    config.enableUltraPelisHD ? 'UltraPelisHD' : null,
    config.enableSpinFlix ? 'SpinFlix' : null,
    config.enableCuevana3 ? 'Cuevana3' : null,
  ].filter(Boolean);

  return {
    id: 'com.masterhls.stremio',
    version: '1.3.0',
    name: 'Master HLS',
    description: `Solo streams directos HLS (.m3u8) y MP4 desde ${activeProviders.join(', ') || 'proveedores integrados'}.`,
    resources: ['stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: [],
    behaviorHints: {
      configurable: false,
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

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Master HLS — Stremio Addon</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b1020;
      --card: #121a30;
      --border: #243055;
      --text: #e8eefc;
      --muted: #9aa8cc;
      --accent: #6c5ce7;
      --accent2: #00cec9;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: radial-gradient(circle at top, #182246 0%, var(--bg) 60%);
      color: var(--text);
      line-height: 1.5;
      padding: 24px 16px 48px;
    }
    .wrap { max-width: 820px; margin: 0 auto; display: grid; gap: 20px; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 22px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.35);
    }
    h1 { margin: 0 0 6px; font-size: 1.7rem; }
    h2 { margin: 0 0 12px; font-size: 1.1rem; color: #fff; }
    p { margin: 0 0 12px; color: var(--muted); }
    .badges { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .badge {
      font-size: 0.82rem;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid rgba(46, 204, 113, 0.45);
      background: rgba(46, 204, 113, 0.08);
      color: #8af3b4;
    }
    .badge.warn {
      border-color: rgba(243, 156, 18, 0.45);
      background: rgba(243, 156, 18, 0.08);
      color: #ffd080;
    }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center;
      padding: 10px 16px; border-radius: 10px; border: 0; cursor: pointer;
      font-weight: 600; font-size: 0.95rem; text-decoration: none;
      background: linear-gradient(135deg, var(--accent), #5243d6);
      color: #fff;
    }
    .btn.secondary {
      background: rgba(255,255,255,0.08);
      border: 1px solid var(--border);
      color: var(--text);
    }
    input[type="text"], select {
      width: 100%;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: #0b1122;
      color: var(--text);
      font-size: 0.92rem;
    }
    label { display: block; font-size: 0.86rem; color: var(--muted); margin-bottom: 6px; }
    .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }
    pre {
      background: #080d1a;
      border: 1px solid var(--border);
      border-radius: 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.84rem;
      padding: 12px;
      overflow: auto;
      max-height: 360px;
      margin: 12px 0 0;
    }
    .urlbox {
      width: 100%;
      padding: 10px 12px;
      background: #080d1a;
      border: 1px solid var(--border);
      border-radius: 10px;
      color: var(--accent2);
      font-family: monospace;
      font-size: 0.86rem;
      word-break: break-all;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>Master HLS — Addon de Stremio</h1>
      <p>Listo para usar sin configuración. Resuelve únicamente streams directos <strong>HLS (.m3u8)</strong> y <strong>MP4 (.mp4)</strong> desde FlixLatam, UnLimPlay, Pelis182, CineHDPlus, MovieMaster, UltraPelisHD, SpinFlix y Cuevana3.</p>
      <div class="badges">
        <span class="badge ${hasTmdb ? '' : 'warn'}">${hasTmdb ? '✓ TMDB_API_KEY activa' : '⚠ Falta TMDB_API_KEY en Render'}</span>
        <span class="badge">✓ FlixLatam</span>
        <span class="badge">✓ UnLimPlay</span>
        <span class="badge">✓ Pelis182</span>
        <span class="badge">✓ CineHDPlus</span>
        <span class="badge">✓ MovieMaster</span>
        <span class="badge">✓ UltraPelisHD</span>
        <span class="badge">✓ SpinFlix</span>
        <span class="badge">✓ Cuevana3</span>
        <span class="badge">✓ Streams directos (sin proxy)</span>
        <span class="badge">✓ Solo HLS &amp; MP4</span>
      </div>
    </div>

    <div class="card">
      <h2>Instalar en Stremio</h2>
      <p>Copia la URL o pulsa <strong>Instalar en Stremio</strong> directamente:</p>
      <div id="manifestBox" class="urlbox">${escapeHtml(manifestUrl)}</div>
      <div class="row" style="margin-top: 12px;">
        <a class="btn" href="${escapeHtml(stremioUrl)}">Instalar en Stremio</a>
        <button class="btn secondary" type="button" onclick="copyManifest()">Copiar URL</button>
      </div>
    </div>

    <div class="card">
      <h2>Probar resolución de streams</h2>
      <div class="grid2">
        <div>
          <label for="testType">Tipo</label>
          <select id="testType">
            <option value="movie">Película (movie)</option>
            <option value="series">Serie / Anime (series)</option>
          </select>
        </div>
        <div>
          <label for="testId">ID (IMDb tt… o tmdb:ID[:S:E])</label>
          <input id="testId" type="text" value="tt0137523" placeholder="Ej. tt0137523 o tmdb:550 o tt0903747:1:1" />
        </div>
      </div>
      <div class="row" style="margin-top: 12px;">
        <button class="btn" type="button" onclick="runProbe()">Probar /debug</button>
      </div>
      <pre id="probeOut">Pulsa "Probar /debug" para inspeccionar los streams resueltos…</pre>
    </div>
  </div>

  <script>
    async function copyManifest() {
      const url = document.getElementById('manifestBox').textContent;
      await navigator.clipboard.writeText(url);
      alert('URL copiada: ' + url);
    }
    async function runProbe() {
      const type = document.getElementById('testType').value;
      const id = encodeURIComponent(document.getElementById('testId').value.trim());
      const out = document.getElementById('probeOut');
      out.textContent = 'Resolviendo streams en los 8 proveedores activos...';
      try {
        const res = await fetch('/debug/' + type + '/' + id + '.json');
        const data = await res.json();
        out.textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        out.textContent = 'Error: ' + err.message;
      }
    }
  </script>
</body>
</html>`;
}

export function createApp({ baseConfig = getBaseConfig() } = {}) {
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

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      addon: 'Master HLS',
      version: '1.3.0',
      tmdbConfigured: Boolean(baseConfig.tmdbApiKey),
      directStreamsOnly: true,
      providers: {
        flixlatam: baseConfig.enableFlixLatam,
        unlimplay: baseConfig.enableUnLimPlay,
        pelis182: baseConfig.enablePelis182,
        cinehdplus: baseConfig.enableCineHDPlus,
        moviemaster: baseConfig.enableMovieMaster,
        ultrapelishd: baseConfig.enableUltraPelisHD,
        spinflix: baseConfig.enableSpinFlix,
        cuevana3: baseConfig.enableCuevana3,
      },
    });
  });

  app.get('/', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderLandingPage(req, baseConfig));
  });

  app.get('/manifest.json', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(buildManifest(baseConfig));
  });

  async function handleStream(req, res, isDebug = false) {
    const target = parseStremioId(req.params.type, req.params.id);

    if (!target) {
      if (isDebug) {
        return res.status(400).json({ ok: false, error: 'Invalid Stremio ID (expected tt... or tmdb:...)', streams: [] });
      }
      return res.json({ streams: [] });
    }

    try {
      const result = await resolveAllStreams(target, baseConfig, {
        bypassCache: isDebug && req.query.nocache === '1',
      });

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
  app.listen(baseConfig.port, '0.0.0.0', () => {
    console.log(
      `[Master HLS] Stremio Addon listening on http://0.0.0.0:${baseConfig.port} (manifest: /manifest.json)`,
    );
  });
}
