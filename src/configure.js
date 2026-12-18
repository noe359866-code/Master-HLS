import {
  CLIENT_APPS,
  DEFAULT_CLIENT_APP,
  TIMEOUT_MAX_MS,
  TIMEOUT_MIN_MS,
  getClientAppPresets,
} from './clientapps.js';
import { CONFIGURE_CSS } from './configure-ui.js';
import { CONFIG_LANGS, CONFIG_REGIONS } from './userconfig.js';
import { AUDIO_FILTER_OPTIONS, normalizeAudioFilter } from './utils/languages.js';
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
export function renderConfigurePage({ baseUrl, initial = null, playbackDefaults, metadataDefaults = {}, version = '' }) {
  const defaultLang = CONFIG_LANGS.includes(metadataDefaults.lang) ? metadataDefaults.lang : 'es-MX';
  const defaultRegion = CONFIG_REGIONS.includes(metadataDefaults.region) ? metadataDefaults.region : 'US';
  const defaultAudioLanguage = normalizeAudioFilter(playbackDefaults.audioLanguage, 'all');
  const timeoutMaxSec = Math.max(
    Math.round(TIMEOUT_MIN_MS / 1000),
    Math.min(
      Math.round(TIMEOUT_MAX_MS / 1000),
      Math.floor((playbackDefaults.providerTimeoutMs ?? 30_000) / 1000),
    ),
  );
  const initialJson = jsonForScript({ ...(initial || {}), tmdb: undefined });
  const langOptions = CONFIG_LANGS.map(
    (l) => `<option value="${l}">${esc(LANG_LABELS[l] || l)}</option>`,
  ).join('');
  const regionOptions = CONFIG_REGIONS.map(
    (r) => `<option value="${r}">${esc(REGION_LABELS[r] || r)} (${r})</option>`,
  ).join('');
  const audioLanguageOptions = AUDIO_FILTER_OPTIONS.map(
    ({ value, label }) => `<option value="${esc(value)}">${esc(label)}</option>`,
  ).join('');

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
      <a href="#identificacion"><span>02</span> Identificación</a>
    </nav>

    <div class="setup-layout">
      <div class="setup-panels">
        <section class="setup-panel" id="reproduccion" aria-labelledby="playback-title">
          <div class="setup-heading">
            <span class="setup-index" aria-hidden="true">01</span>
            <div><h2 id="playback-title">Reproducción y resultados</h2><p class="section-copy">Elige cuántos enlaces directos HLS, MP4, MKV y DASH aparecen en Stremio.</p></div>
          </div>
          <div class="limits-grid">
            ${limitControl('maxStreams', 'Máximo de resultados', 'Por película o episodio', playbackDefaults.maxStreams)}
            ${limitControl('maxStreamsPerProvider', 'Máximo por fuente', 'Por proveedor de enlaces', playbackDefaults.maxStreamsPerProvider)}
          </div>
          <p class="setup-help">Puedes ver menos enlaces según la disponibilidad.</p>
          <div class="form-grid" style="margin-top: 14px;">
            <div>
              <label class="field" for="audioLanguage">Filtrar streams por audio</label>
              <select id="audioLanguage">${audioLanguageOptions}</select>
              <p class="setup-help">Latino, castellano, inglés, dual, turco, ruso y más. Si no hay evidencia del audio, no se le asigna un idioma por suposición.</p>
            </div>
          </div>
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
            <p class="field">Cómo se muestran las calidades de video</p>
            ${renderQualityShowcase()}
          </div>
        </section>

        <section class="setup-panel" id="identificacion" aria-labelledby="metadata-title">
          <div class="setup-heading">
            <span class="setup-index" aria-hidden="true">02</span>
            <div>
              <h2 id="metadata-title">Identificar títulos <span class="optional-pill">Sin clave</span></h2>
              <p class="section-copy">Idioma y región para buscar los títulos que usan los proveedores. Nuvio y Cinemeta aportan alias, IDs y nombres de episodios internamente; Fanpelis no añade catálogos ni fichas a Stremio.</p>
            </div>
          </div>
          <div class="metadata-banner">
            <div>
              <strong>✓ No necesitas una API Key de TMDB</strong>
              <span>La búsqueda de streams usa Nuvio para títulos localizados y Cinemeta para nombres originales y equivalencias IMDb/TMDB. No ofrecen vídeo: cada enlace depende de proveedores independientes.</span>
            </div>
          </div>
          <div class="form-grid" style="margin-top: 14px;">
            <div>
              <label class="field" for="lang">Idioma de búsqueda</label>
              <select id="lang">${langOptions}</select>
            </div>
            <div>
              <label class="field" for="region">Región para los títulos</label>
              <select id="region">${regionOptions}</select>
            </div>
          </div>
        </section>
      </div>

      <aside class="setup-panel setup-install" id="instalar" aria-labelledby="install-title">
        <p class="setup-kicker">Resumen de instalación</p>
        <h2 id="install-title">Tu addon de Stremio</h2>
        <p class="section-copy">Solo streams, sin clave personal TMDB. El enlace se actualiza con cada cambio.</p>
        <dl class="setup-summary">
          <div><dt>${icon('play')} Reproducción</dt><dd>Directos · HLS, MP4, MKV y DASH</dd></div>
          <div><dt>${icon('list')} Tope de resultados</dt><dd id="summaryResults">—</dd></div>
          <div><dt>${icon('list')} Filtro de audio</dt><dd id="summaryAudio">—</dd></div>
          <div><dt>${icon('clock')} App y tiempo</dt><dd id="summaryApp">—</dd></div>
          <div><dt>${icon('link')} Recurso de Stremio</dt><dd>Solo stream</dd></div>
          <div><dt>${icon('list')} Identificación interna</dt><dd>Nuvio + Cinemeta</dd></div>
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
    const DEFAULT_LANG = ${jsonForScript(defaultLang)};
    const DEFAULT_REGION = ${jsonForScript(defaultRegion)};
    const DEFAULT_AUDIO_LANGUAGE = ${jsonForScript(defaultAudioLanguage)};
    const PLAYBACK = ${jsonForScript(playbackDefaults)};
    const LIMITS = ['maxStreams', 'maxStreamsPerProvider'];
    const APPS = ${jsonForScript(getClientAppPresets())};
    const DEFAULT_APP = ${jsonForScript(DEFAULT_CLIENT_APP)};
    const TIMEOUT_MIN = ${Math.round(TIMEOUT_MIN_MS / 1000)};
    const TIMEOUT_MAX = ${timeoutMaxSec};
    const TIMEOUT_FLOOR = Math.min(TIMEOUT_MIN, TIMEOUT_MAX);
    const $ = (id) => document.getElementById(id);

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
      $('lang').value = INITIAL.lang || DEFAULT_LANG;
      $('region').value = INITIAL.region || DEFAULT_REGION;
      $('audioLanguage').value = INITIAL.audioLanguage || DEFAULT_AUDIO_LANGUAGE;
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
      if ($('lang').value !== DEFAULT_LANG) cfg.lang = $('lang').value;
      if ($('region').value !== DEFAULT_REGION) cfg.region = $('region').value;
      if ($('audioLanguage').value !== DEFAULT_AUDIO_LANGUAGE) cfg.audioLanguage = $('audioLanguage').value;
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
      const hasCfg = Object.keys(cfg).length > 0;
      setInstallUrl(hasCfg ? BASE + '/' + b64url(JSON.stringify(cfg)) + '/manifest.json' : BASE + '/manifest.json');
      $('installStatus').textContent = '¿No se abre Stremio? Copia el enlace y pégalo en Addons.';
      $('summaryResults').textContent = resultLimit('maxStreams');
      $('summaryAudio').textContent = $('audioLanguage').selectedOptions[0]?.textContent || 'Todos los audios';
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
