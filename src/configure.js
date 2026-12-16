import { getCatalogOptions } from './catalog.js';
import {
  CLIENT_APPS,
  DEFAULT_CLIENT_APP,
  TIMEOUT_MAX_MS,
  TIMEOUT_MIN_MS,
  getClientAppPresets,
} from './clientapps.js';
import { CONFIGURE_CSS } from './configure-ui.js';
import { CONFIG_LANGS, CONFIG_REGIONS } from './userconfig.js';
import { WEB_CSS, renderDiscordCta, renderFooter, renderNav, renderQualityShowcase } from './webui.js';

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function jsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

const LANG_LABELS = {
  'es-MX': 'Español (Latinoamérica)',
  'es-ES': 'Español (España)',
  'en-US': 'English',
  'pt-BR': 'Português (Brasil)',
  'fr-FR': 'Français',
  'de-DE': 'Deutsch',
  'it-IT': 'Italiano',
};

const REGION_LABELS = {
  US: 'Estados Unidos', MX: 'México', ES: 'España', AR: 'Argentina', CO: 'Colombia',
  CL: 'Chile', PE: 'Perú', BR: 'Brasil', GB: 'Reino Unido', CA: 'Canadá',
  DE: 'Alemania', FR: 'Francia', IT: 'Italia',
};

const ICON_PATHS = {
  play: '<path d="M9 6v12l10-6-10-6Z"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1m-1 6h1m-1 6h1"/>',
  grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  link: '<path d="m10 13 4-4M8 16l-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m5-1 1-1a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  external: '<path d="M14 4h6v6m0-6-9 9m7-1v7H5V6h7"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
};

function icon(name) {
  return `<svg class="setup-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name]}</svg>`;
}

function limitControl(id, label, caption, max) {
  return `<div class="limit-tile">
    <div><label class="field" for="${id}">${label}</label><small>${caption}</small></div>
    <div class="limit-stepper">
      <button type="button" data-limit="${id}" data-step="-1" aria-label="Reducir ${label.toLowerCase()}">−</button>
      <input id="${id}" type="number" min="1" max="${esc(max)}" step="1" inputmode="numeric" />
      <button type="button" data-limit="${id}" data-step="1" aria-label="Aumentar ${label.toLowerCase()}">+</button>
    </div>
  </div>`;
}

function timeoutControl(maxSeconds) {
  return `<div class="limit-tile timeout-tile">
    <div><label class="field" for="timeout">Tiempo máximo de espera</label><small>Segundos que espera tu app por los enlaces</small></div>
    <div class="limit-stepper">
      <button type="button" data-adjust="timeout" data-step="-1" aria-label="Reducir el tiempo de espera">−</button>
      <input id="timeout" type="number" min="${Math.round(TIMEOUT_MIN_MS / 1000)}" max="${maxSeconds}" step="1" inputmode="numeric" aria-describedby="appHint" />
      <span class="limit-unit" aria-hidden="true">s</span>
      <button type="button" data-adjust="timeout" data-step="1" aria-label="Aumentar el tiempo de espera">+</button>
    </div>
  </div>`;
}

/** Render the personal installer; credentials are never embedded in its HTML. */
export function renderConfigurePage({ baseUrl, initial = null, playbackDefaults, hasServerTmdb = false, version = '' }) {
  const groups = getCatalogOptions();
  const timeoutMaxSec = Math.max(
    Math.round(TIMEOUT_MIN_MS / 1000),
    Math.min(
      Math.round(TIMEOUT_MAX_MS / 1000),
      Math.floor((playbackDefaults.providerTimeoutMs ?? 18_000) / 1000),
    ),
  );
  const options = groups.flatMap(({ items }) => items);
  const initialJson = jsonForScript({ ...(initial || {}), tmdb: undefined });
  const langOptions = CONFIG_LANGS.map(
    (l) => `<option value="${l}">${esc(LANG_LABELS[l] || l)}</option>`,
  ).join('');
  const regionOptions = CONFIG_REGIONS.map(
    (r) => `<option value="${r}">${esc(REGION_LABELS[r] || r)} (${r})</option>`,
  ).join('');

  const catalogGroupsHtml = groups.map(({ key, label, caption, items }, index) => {
    const checks = items.map((item) => `<label class="check"><input type="checkbox" class="cat" value="${esc(item.key)}" checked /> <span>${esc(item.label)}${!item.keylessTypes.length ? '<small>Solo con clave TMDB</small>' : item.types.length === 1 ? '<small>Solo películas</small>' : ''}</span></label>`).join('');
    return `<details class="catalog-fold"${index === 0 ? ' open' : ''}>
      <summary>
        <span class="catalog-group-label"><strong>${esc(label)}</strong><small>${esc(caption)}</small></span>
        <span class="group-count" data-count-group="${key}" aria-label="Opciones activas"></span>
      </summary>
      <div class="catalog-body">
        <div class="checks" data-group="${key}">${checks}</div>
        <div class="mini-actions">
          <button type="button" class="catalog-text-btn" data-group="${key}" data-action="all" aria-label="Seleccionar todos en ${esc(label)}">Seleccionar</button>
          <button type="button" class="catalog-text-btn" data-group="${key}" data-action="none" aria-label="Quitar todos en ${esc(label)}">Quitar</button>
        </div>
      </div>
    </details>`;
  }).join('');

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Configurar Fanpelis — Stremio Addon</title>
  <link rel="icon" type="image/png" href="/assets/logo-small.png" />
  <style>${WEB_CSS}${CONFIGURE_CSS}</style>
</head>
<body class="setup">
  ${renderNav({ active: 'configure', installHref: '#instalar' })}

  <main class="setup-shell">
    <header class="setup-hero">
      <div>
        <p class="setup-kicker">Stremio · Configuración personal</p>
        <h1>Configura tu Fanpelis<span>.</span></h1>
        <p>Elige cómo ver películas y series y genera tu enlace personal para Stremio.</p>
      </div>
      <span class="hero-mark" aria-hidden="true">FANPELIS / SALA DE CINE</span>
    </header>

    <nav class="setup-path" aria-label="Secciones de configuración">
      <a href="#reproduccion"><span>01</span> Reproducción</a>
      <a href="#catalogos"><span>02</span> Catálogos</a>
      <a href="#metadatos"><span>03</span> Metadatos</a>
    </nav>

    <div class="setup-layout">
      <div class="setup-panels">
        <section class="setup-panel" id="reproduccion" aria-labelledby="playback-title">
          <div class="setup-heading">
            <span class="setup-index" aria-hidden="true">01</span>
            <div><h2 id="playback-title">Reproducción y resultados</h2><p class="section-copy">Elige cuántos enlaces directos HLS, MP4 y DASH aparecen en Stremio.</p></div>
          </div>
          <div class="limits-grid">
            ${limitControl('maxStreams', 'Máximo de resultados', 'Por película o episodio', playbackDefaults.maxStreams)}
            ${limitControl('maxStreamsPerProvider', 'Máximo por fuente', 'Por proveedor de enlaces', playbackDefaults.maxStreamsPerProvider)}
          </div>
          <p class="setup-help">Puedes ver menos enlaces según la disponibilidad.</p>
          <div class="app-block">
            <p class="field">¿En qué app lo vas a usar?</p>
            <div class="app-picker" role="radiogroup" aria-label="App donde usarás Fanpelis">
              ${CLIENT_APPS.map((app) => `<label class="app-option">
                <input type="radio" name="clientApp" value="${esc(app.id)}"${app.id === DEFAULT_CLIENT_APP ? ' checked' : ''} />
                <span class="app-copy"><strong>${esc(app.label)}</strong><small>${esc(app.caption)}</small></span>
                <em data-app-time="${esc(app.id)}">${Math.round(app.timeoutMs / 1000)} s</em>
              </label>`).join('')}
            </div>
            <div class="limits-grid">
              ${timeoutControl(timeoutMaxSec)}
            </div>
            <p class="setup-help" id="appHint">Cada app corta la búsqueda a su manera; el tiempo se ajusta a la que elijas y nunca supera el límite del servidor.</p>
          </div>
          <div class="quality-block">
            <p class="field">Calidades de video disponibles</p>
            ${renderQualityShowcase()}
          </div>
        </section>

        <section class="setup-panel" id="catalogos" aria-labelledby="catalog-title">
          <div class="setup-heading">
            <span class="setup-index" aria-hidden="true">02</span>
            <div>
              <h2 id="catalog-title">Tu catálogo en Stremio <span class="optional-pill">Opcional</span></h2>
              <p class="section-copy">Sin clave ya tienes novedades, tendencias, búsqueda, Netflix, Disney+ y Prime Video con Nuvio. Apple TV+, Max, Paramount+, Crunchyroll y En cines solo aparecen con TMDB personal.</p>
            </div>
          </div>
          <div class="catalog-controls">
            <div>
              <p class="field">Tipos de contenido</p>
              <div class="checks catalog-types">
                <label class="check"><input type="checkbox" id="typeMovie" checked /> <span>Películas</span></label>
                <label class="check"><input type="checkbox" id="typeSeries" checked /> <span>Series</span></label>
              </div>
            </div>
            <div>
              <p class="field">Selección rápida</p>
              <div class="catalog-presets" role="group" aria-label="Selección rápida de catálogos">
                <button type="button" data-catalog-preset="essential" aria-pressed="false">Esenciales</button>
                <button type="button" data-catalog-preset="all" aria-pressed="true">Todos</button>
                <button type="button" data-catalog-preset="none" aria-pressed="false">Ninguno</button>
              </div>
            </div>
          </div>
          ${catalogGroupsHtml}
        </section>

        <section class="setup-panel" id="metadatos" aria-labelledby="meta-title">
          <div class="setup-heading">
            <span class="setup-index" aria-hidden="true">03</span>
            <div>
              <h2 id="meta-title">Idioma y región <span class="optional-pill">Sin clave</span></h2>
              <p class="section-copy">Nuvio localiza títulos, sinopsis y episodios sin tu clave. Cinemeta respalda búsquedas y fichas; la reproducción depende de cada proveedor.</p>
            </div>
          </div>
          <div class="tmdb-ready-banner">
            <div>
              <strong>${hasServerTmdb ? '✓ El servidor ya incluye TMDB para catálogos' : '✓ Listo para usar sin API Key de TMDB'}</strong>
              <span>${hasServerTmdb
                ? 'Puedes dejar la clave vacía y usar los catálogos directamente, o pegar una clave propia si prefieres.'
                : 'Con Nuvio obtienes hasta 18 filas sin clave y fichas localizadas cuando están disponibles. Cinemeta sirve de respaldo (no garantiza español). La clave TMDB personal no hace falta.'}</span>
            </div>
          </div>
          <details class="tmdb-fold"${initial?.tmdb ? ' open' : ''}>
            <summary>Usar mi propia API Key de TMDB (v3 o v4) — opcional</summary>
            <div class="tmdb-fold-body">
              <label class="field" for="tmdb">Tu TMDB API Key (opcional)</label>
              <input id="tmdb" type="password" autocomplete="off" placeholder="Opcional · Pega tu clave v3 o token v4 de TMDB" />
              <div class="note">La clave es opcional. Si la añades, el servidor genera un enlace cifrado (requiere CONFIG_SECRET estable en el despliegue). No la publicaremos en el HTML; para editar una instalación con clave deberás volver a introducirla. Guarda el enlace como una contraseña.</div>
              <p class="setup-help"><a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">Cómo conseguir una clave gratuita de TMDB ${icon('external')}</a></p>
            </div>
          </details>
          <div class="form-grid" style="margin-top: 14px;">
            <div>
              <label class="field" for="lang">Idioma de textos</label>
              <select id="lang">${langOptions}</select>
            </div>
            <div>
              <label class="field" for="region">Región de catálogos</label>
              <select id="region">${regionOptions}</select>
            </div>
          </div>
        </section>
      </div>

      <aside class="setup-panel setup-install" id="instalar" aria-labelledby="install-title">
        <p class="setup-kicker">Resumen de instalación</p>
        <h2 id="install-title">Tu addon de Stremio</h2>
        <p class="section-copy">Listo para instalar con o sin TMDB. El enlace se actualiza con cada cambio.</p>
        <dl class="setup-summary">
          <div><dt>${icon('play')} Reproducción</dt><dd>Directos · HLS, MP4 y DASH</dd></div>
          <div><dt>${icon('list')} Tope de resultados</dt><dd id="summaryResults">—</dd></div>
          <div><dt>${icon('clock')} App y tiempo</dt><dd id="summaryApp">—</dd></div>
          <div><dt>${icon('grid')} Catálogos elegidos</dt><dd id="summaryCatalogs" aria-live="polite">—</dd></div>
          <div><dt>${icon('link')} API de TMDB</dt><dd id="summaryTmdb">${hasServerTmdb ? 'Activa (servidor)' : 'Opcional (no requerida)'}</dd></div>
        </dl>
        <label class="field" for="urlBox">${icon('link')} Enlace personal</label>
        <input id="urlBox" class="urlbox" type="text" readonly spellcheck="false" />
        <a id="installBtn" class="btn btn-primary" href="${esc(`${baseUrl}/manifest.json`)}">${icon('play')} Instalar en Stremio</a>
        <div class="install-actions">
          <button id="copyBtn" class="btn btn-glass" type="button">${icon('copy')} <span>Copiar</span></button>
          <a id="manifestBtn" class="btn btn-glass" href="${esc(`${baseUrl}/manifest.json`)}" target="_blank" rel="noopener">${icon('external')} Manifiesto</a>
        </div>
        ${renderDiscordCta({ label: 'Soporte y comunidad en Discord' })}
        <p class="install-help" id="installStatus" role="status">¿No se abre Stremio? Copia el enlace y pégalo en la sección Addons.</p>
        <noscript><p class="setup-noscript">Activa JavaScript para generar un enlace personalizado.</p></noscript>
      </aside>
    </div>
  </main>

  ${renderFooter(version)}

  <script>
    const BASE = ${jsonForScript(baseUrl)};
    const INITIAL = ${initialJson};
    const HAS_SERVER_TMDB = ${jsonForScript(Boolean(hasServerTmdb))};
    const PLAYBACK = ${jsonForScript(playbackDefaults)};
    const LIMITS = ['maxStreams', 'maxStreamsPerProvider'];
    const APPS = ${jsonForScript(getClientAppPresets())};
    const DEFAULT_APP = ${jsonForScript(DEFAULT_CLIENT_APP)};
    const TIMEOUT_MIN = ${Math.round(TIMEOUT_MIN_MS / 1000)};
    const TIMEOUT_MAX = ${timeoutMaxSec};
    const TIMEOUT_FLOOR = Math.min(TIMEOUT_MIN, TIMEOUT_MAX);
    const CATALOGS = ${jsonForScript(Object.fromEntries(options.map(({ key, types }) => [key, types])))};
    const KEYLESS_CATALOGS = ${jsonForScript(Object.fromEntries(options.map(({ key, keylessTypes }) => [key, keylessTypes])))};
    const PRESETS = ${jsonForScript({
      essential: options.filter((option) => option.essential).map(({ key }) => key),
      all: options.map(({ key }) => key),
      none: [],
    })};
    const catalogInputs = [...document.querySelectorAll('.cat')];
    const $ = (id) => document.getElementById(id);
    let linkRevision = 0;
    let linkTimer;

    function setInstallUrl(url) {
      $('urlBox').value = url;
      const ready = Boolean(url);
      $('installBtn').href = ready ? url.replace(/^https?:\\/\\//i, 'stremio://') : '#instalar';
      $('manifestBtn').href = ready ? url : '#instalar';
      $('installBtn').setAttribute('aria-disabled', String(!ready));
      $('manifestBtn').setAttribute('aria-disabled', String(!ready));
      $('copyBtn').disabled = !ready;
    }
    for (const id of ['installBtn', 'manifestBtn']) {
      $(id).addEventListener('click', (event) => {
        if ($(id).getAttribute('aria-disabled') === 'true') event.preventDefault();
      });
    }

    // Restore a previous configuration when arriving via /<config>/configure.
    (function prefill() {
      $('lang').value = INITIAL.lang || 'es-MX';
      $('region').value = INITIAL.region || 'US';
      $('typeMovie').checked = !INITIAL.types || INITIAL.types.includes('movie');
      $('typeSeries').checked = !INITIAL.types || INITIAL.types.includes('series');
      if (Array.isArray(INITIAL.cats)) {
        document.querySelectorAll('.cat').forEach((c) => { c.checked = INITIAL.cats.includes(c.value); });
      }
      LIMITS.forEach((key) => { $(key).value = String(Math.min(INITIAL[key] ?? PLAYBACK[key], PLAYBACK[key])); });
      const app = APPS.some((entry) => entry.id === INITIAL.app) ? INITIAL.app : DEFAULT_APP;
      document.querySelectorAll('input[name="clientApp"]').forEach((radio) => { radio.checked = radio.value === app; });
      $('timeout').value = String(clampTimeout(INITIAL.timeout ?? appPreset(app).timeoutSec));
    })();

    function currentApp() {
      return document.querySelector('input[name="clientApp"]:checked')?.value || DEFAULT_APP;
    }

    function appPreset(id) {
      return APPS.find((entry) => entry.id === id) || APPS[0];
    }

    // Preset in seconds, already capped by the server budget shown in the UI.
    function presetSeconds(id) {
      return Math.min(appPreset(id).timeoutSec, TIMEOUT_MAX);
    }

    function clampTimeout(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return presetSeconds(currentApp());
      return Math.max(TIMEOUT_FLOOR, Math.min(TIMEOUT_MAX, Math.round(n)));
    }

    function b64url(str) {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      bytes.forEach((b) => { bin += String.fromCharCode(b); });
      return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    }

    function resultLimit(key) {
      const value = $(key).valueAsNumber;
      return Number.isSafeInteger(value) ? Math.max(1, Math.min(value, PLAYBACK[key])) : PLAYBACK[key];
    }

    function buildConfig() {
      const cfg = {};
      const tmdb = $('tmdb').value.trim();
      if (tmdb) cfg.tmdb = tmdb;
      if ($('lang').value !== 'es-MX') cfg.lang = $('lang').value;
      if ($('region').value !== 'US') cfg.region = $('region').value;
      const types = [];
      if ($('typeMovie').checked) types.push('movie');
      if ($('typeSeries').checked) types.push('series');
      if (types.length === 0) { types.push('movie'); $('typeMovie').checked = true; }
      if (types.length !== 2) cfg.types = types;
      const cats = Array.from(document.querySelectorAll('.cat:checked')).map((c) => c.value);
      if (cats.length !== PRESETS.all.length) cfg.cats = cats;
      for (const key of LIMITS) {
        const value = resultLimit(key);
        if (value !== PLAYBACK[key]) cfg[key] = value;
      }
      const app = currentApp();
      const seconds = clampTimeout($('timeout').valueAsNumber);
      if (app !== DEFAULT_APP) cfg.app = app;
      if (seconds !== presetSeconds(app)) cfg.timeout = seconds;
      return cfg;
    }

    function update() {
      const cfg = buildConfig();
      const revision = ++linkRevision;
      clearTimeout(linkTimer);
      // Never generate a readable/base64 installation URL containing a key.
      // Until the encrypted response arrives, clear the old (now stale) link.
      if (cfg.tmdb) {
        setInstallUrl('');
        $('installStatus').textContent = 'Generando enlace cifrado…';
        linkTimer = setTimeout(async () => {
          try {
            const response = await fetch('/config-link', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(cfg),
              cache: 'no-store',
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'No se pudo crear el enlace');
            const url = new URL(payload.url);
            if (url.origin !== new URL(BASE).origin || !url.pathname.endsWith('/manifest.json')) {
              throw new Error('Enlace inválido del servidor');
            }
            if (revision !== linkRevision) return;
            setInstallUrl(url.href);
            $('installStatus').textContent = 'Enlace privado listo. Consérvalo como una contraseña.';
          } catch (error) {
            if (revision !== linkRevision) return;
            $('installStatus').textContent = 'No se generó el enlace privado: ' + error.message;
          }
        }, 450);
      } else {
        const hasCfg = Object.keys(cfg).length > 0;
        setInstallUrl(hasCfg ? BASE + '/' + b64url(JSON.stringify(cfg)) + '/manifest.json' : BASE + '/manifest.json');
        $('installStatus').textContent = '¿No se abre Stremio? Copia el enlace y pégalo en Addons.';
      }
      $('summaryResults').textContent = resultLimit('maxStreams');
      const app = appPreset(currentApp());
      const seconds = clampTimeout($('timeout').valueAsNumber);
      $('summaryApp').textContent = app.label + ' · ' + seconds + ' s';
      $('appHint').textContent = seconds === presetSeconds(app.id)
        ? app.note
        : 'Tiempo personalizado de ' + app.label + ': ' + seconds + ' s (máximo ' + TIMEOUT_MAX + ' s del servidor).';
      document.querySelectorAll('[data-adjust="timeout"]').forEach((btn) => {
        const atBoundary = Number(btn.dataset.step) < 0 ? seconds <= TIMEOUT_FLOOR : seconds >= TIMEOUT_MAX;
        btn.setAttribute('aria-disabled', String(atBoundary));
      });
      const types = new Set(cfg.types || ['movie', 'series']);
      const hasTmdb = Boolean(cfg.tmdb || HAS_SERVER_TMDB);
      const available = hasTmdb ? CATALOGS : KEYLESS_CATALOGS;
      const countRows = (key) => available[key].filter((type) => types.has(type)).length;
      const activeOptions = cfg.cats ?? PRESETS.all;
      const selected = new Set(activeOptions);
      const total = PRESETS.all.reduce((sum, key) => sum + countRows(key), 0);
      const count = activeOptions.reduce((sum, key) => sum + countRows(key), 0);
      $('summaryCatalogs').textContent = count + ' de ' + total + (hasTmdb ? ' (TMDB)' : ' (Nuvio)');
      $('summaryTmdb').textContent = cfg.tmdb ? 'Clave personal' : (HAS_SERVER_TMDB ? 'Activa (servidor)' : 'No hace falta');
      catalogInputs.forEach((input) => { input.disabled = countRows(input.value) === 0; });
      document.querySelectorAll('[data-catalog-preset]').forEach((button) => {
        const keys = PRESETS[button.dataset.catalogPreset];
        button.setAttribute('aria-pressed', String(keys.length === selected.size && keys.every((key) => selected.has(key))));
      });
      document.querySelectorAll('[data-count-group]').forEach((count) => {
        const group = document.querySelector('.checks[data-group="' + count.dataset.countGroup + '"]');
        count.textContent = group.querySelectorAll('.cat:checked:not(:disabled)').length + '/' + group.querySelectorAll('.cat:not(:disabled)').length;
      });
      document.querySelectorAll('[data-limit]').forEach((btn) => {
        const key = btn.dataset.limit;
        const value = resultLimit(key);
        const atBoundary = Number(btn.dataset.step) < 0 ? value <= 1 : value >= PLAYBACK[key];
        btn.setAttribute('aria-disabled', String(atBoundary));
      });
    }

    document.querySelectorAll('input:not([readonly]), select').forEach((el) => {
      el.addEventListener('input', update);
      el.addEventListener('change', () => {
        if (LIMITS.includes(el.id)) el.value = String(resultLimit(el.id));
        update();
      });
    });
    document.querySelectorAll('[data-catalog-preset]').forEach((button) => {
      button.addEventListener('click', () => {
        const keys = new Set(PRESETS[button.dataset.catalogPreset]);
        catalogInputs.forEach((input) => { input.checked = keys.has(input.value); });
        update();
      });
    });
    document.querySelectorAll('.catalog-text-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = document.querySelector('.checks[data-group="' + btn.dataset.group + '"]');
        group.querySelectorAll('.cat:not(:disabled)').forEach((c) => { c.checked = btn.dataset.action === 'all'; });
        update();
      });
    });
    document.querySelectorAll('[data-limit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-disabled') === 'true') return;
        const key = btn.dataset.limit;
        $(key).value = String(resultLimit(key) + Number(btn.dataset.step));
        update();
      });
    });
    document.querySelectorAll('input[name="clientApp"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        $('timeout').value = String(presetSeconds(radio.value));
        update();
      });
    });
    document.querySelectorAll('[data-adjust="timeout"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-disabled') === 'true') return;
        $('timeout').value = String(clampTimeout($('timeout').valueAsNumber + Number(btn.dataset.step)));
        update();
      });
    });
    $('timeout').addEventListener('change', () => {
      $('timeout').value = String(clampTimeout($('timeout').valueAsNumber));
      update();
    });
    $('copyBtn').addEventListener('click', async () => {
      const field = $('urlBox');
      try {
        await navigator.clipboard.writeText(field.value);
      } catch {
        field.focus();
        field.select();
        $('installStatus').textContent = 'Enlace seleccionado. Cópialo y pégalo en Stremio.';
        return;
      }
      $('installStatus').textContent = 'Enlace copiado. Ya puedes pegarlo en Stremio.';
    });
    update();
  </script>
</body>
</html>`;
}
