import { getCatalogOptions } from './catalog.js';
import { CONFIGURE_CSS } from './configure-ui.js';
import { CONFIG_LANGS, CONFIG_REGIONS } from './userconfig.js';
import { WEB_CSS, renderFooter, renderNav } from './webui.js';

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

const MODE_OPTIONS = [
  { value: 'both', label: 'Directos + P2P', description: 'Ambos tipos de enlace', icon: 'layers' },
  { value: 'direct', label: 'Solo directos', description: 'HLS y MP4', icon: 'play' },
  { value: 'p2p', label: 'Solo P2P', description: 'Torrents de 1080p a 4K', icon: 'network' },
];

const ICON_PATHS = {
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z M3 12l9 5 9-5 M3 16l9 5 9-5"/>',
  play: '<path d="M9 6v12l10-6-10-6Z"/>',
  network: '<circle cx="12" cy="5" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="18" r="2"/><path d="m11 7-5 9m7-9 5 9M7 18h10"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1m-1 6h1m-1 6h1"/>',
  grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  link: '<path d="m10 13 4-4M8 16l-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m5-1 1-1a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  external: '<path d="M14 4h6v6m0-6-9 9m7-1v7H5V6h7"/>',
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

/** Render the personal installer; preferences are encoded in its URL. */
export function renderConfigurePage({ baseUrl, initial = null, playbackDefaults, hasServerTmdb = false, version = '' }) {
  const groups = getCatalogOptions();
  const initialJson = jsonForScript(initial || {});
  const langOptions = CONFIG_LANGS.map(
    (l) => `<option value="${l}">${esc(LANG_LABELS[l] || l)}</option>`,
  ).join('');
  const regionOptions = CONFIG_REGIONS.map(
    (r) => `<option value="${r}">${esc(REGION_LABELS[r] || r)} (${r})</option>`,
  ).join('');

  const catalogGroupsHtml = groups
    .map((g, gi) => {
      const items = g.items
        .map(
          (it) => `<label class="check"><input type="checkbox" class="cat" value="${esc(it.key)}" checked /> <span>${esc(it.label)}</span></label>`,
        )
        .join('\n          ');
      return `<details class="catalog-fold"${gi === 0 ? ' open' : ''}>
        <summary>${esc(g.group)} <span class="group-count" data-count-group="${gi}"></span></summary>
        <div class="catalog-body">
          <div class="mini-actions"><button type="button" class="linkbtn" data-group="${gi}" data-action="all">Todos</button> · <button type="button" class="linkbtn" data-group="${gi}" data-action="none">Ninguno</button></div>
          <div class="checks" data-group="${gi}">${items}</div>
        </div>
      </details>`;
    })
    .join('\n      ');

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
            <div><h2 id="playback-title">Reproducción y resultados</h2><p class="section-copy">Personaliza los enlaces que aparecen en Stremio.</p></div>
          </div>
          <fieldset id="streamMode">
            <legend>Tipo de enlaces</legend>
            <div class="mode-grid">
              ${MODE_OPTIONS.map(({ value, label, description, icon: modeIcon }) => `<label class="mode-card">
                <input type="radio" name="streamMode" value="${value}"${value === (playbackDefaults.p2p === 1 ? 'both' : 'direct') ? ' checked' : ''} />
                ${icon(modeIcon)}<strong>${label}</strong><small>${description}</small>
              </label>`).join('')}
            </div>
          </fieldset>
          <div class="limits-grid">
            ${limitControl('maxStreams', 'Máximo de resultados', 'Por película o episodio', playbackDefaults.maxStreams)}
            ${limitControl('maxStreamsPerProvider', 'Máximo por fuente', 'P2P cuenta como una fuente', playbackDefaults.maxStreamsPerProvider)}
          </div>
          <p class="setup-help">Puedes ver menos enlaces según la disponibilidad. Torrentio viene integrado: no hace falta pegar otro enlace.</p>
          <details class="advanced" id="p2pOptions">
            <summary>Opciones avanzadas de P2P</summary>
            <p>Los enlaces P2P usan el motor torrent de Stremio y se limitan a 1080p–4K. Al reproducirlos, tu IP es visible para otros participantes del torrent.</p>
            <div class="checks" style="margin-bottom: 14px;">
              <label class="check"><input type="checkbox" id="trio" /> <span>Usar Torrentio integrado</span></label>
            </div>
            <div class="form-grid">
              <div>
                <label class="field" for="p2pMin">Calidad mínima</label>
                <select id="p2pMin">
                  <option value="1080">1080p o superior (hasta 4K)</option>
                  <option value="2160">Solo 4K (2160p)</option>
                </select>
              </div>
              <div>
                <label class="field" for="p2pLang">Idioma de audio (prioridad Torrentio)</label>
                <select id="p2pLang">
                  <option value="es">🇲🇽 Español (latino + castellano)</option>
                  <option value="lat">🇲🇽 Preferir latino</option>
                  <option value="cast">🇪🇸 Preferir castellano</option>
                  <option value="en">🇬🇧 Preferir inglés</option>
                  <option value="all">🌐 Todos los idiomas</option>
                </select>
              </div>
              <div>
                <label class="field" for="p2pProfile">Perfil de release</label>
                <select id="p2pProfile">
                  <option value="prefer">💿 Preferir REMUX y BluRay</option>
                  <option value="remux">💎 Solo REMUX (máxima calidad)</option>
                  <option value="all">📦 Todos (WEB-DL, BluRay, REMUX…)</option>
                </select>
              </div>
            </div>
            <div class="checks" style="margin-top: 14px;">
              <label class="check"><input type="checkbox" id="esOnly" /> <span>🇪🇸 Solo audio en español (descarta releases sin español; puede dejar pocos resultados en 4K)</span></label>
            </div>
            <hr class="divider" />
            <p style="margin-bottom: 8px;"><strong>Opcionales</strong> (más fuentes): crea tu configuración en <a href="https://mediafusion.elfhosted.com/configure" target="_blank" rel="noopener">MediaFusion</a> o <a href="https://comet.elfhosted.com/configure" target="_blank" rel="noopener">Comet</a> (activa ahí el modo P2P/direct torrent) y pega aquí la URL de tu manifest. El filtro 1080p–4K se aplica igualmente.</p>
            <div class="form-grid">
              <div>
                <label class="field" for="mf">MediaFusion — URL de tu manifest (opcional)</label>
                <input id="mf" type="url" placeholder="https://mediafusion.elfhosted.com/…/manifest.json" />
              </div>
              <div>
                <label class="field" for="comet">Comet — URL de tu manifest (opcional)</label>
                <input id="comet" type="url" placeholder="https://comet.elfhosted.com/…/manifest.json" />
              </div>
            </div>
            <div class="note">La disponibilidad depende de los seeders. Usa P2P solo con contenido que tengas derecho a ver.</div>
          </details>
        </section>

        <section class="setup-panel" id="catalogos" aria-labelledby="catalog-title">
          <div class="setup-heading">
            <span class="setup-index" aria-hidden="true">02</span>
            <div><h2 id="catalog-title">Tus catálogos</h2><p class="section-copy">Elige las filas de películas y series que quieres ver en Stremio.</p></div>
          </div>
          <div class="checks" style="margin-bottom: 14px;">
            <label class="check"><input type="checkbox" id="typeMovie" checked /> <span>Películas</span></label>
            <label class="check"><input type="checkbox" id="typeSeries" checked /> <span>Series</span></label>
          </div>
          <hr class="divider" />
          ${catalogGroupsHtml}
        </section>

        <section class="setup-panel" id="metadatos" aria-labelledby="meta-title">
          <div class="setup-heading">
            <span class="setup-index" aria-hidden="true">03</span>
            <div><h2 id="meta-title">Metadatos y región</h2><p class="section-copy">Ajusta el idioma de las fichas y la disponibilidad regional de los catálogos.</p></div>
          </div>
          <label class="field" for="tmdb">Tu TMDB API Key (v3 o v4)</label>
          <input id="tmdb" type="password" autocomplete="off" placeholder="Pega aquí tu clave de TMDB" />
          <div class="note${hasServerTmdb ? '' : ' warn'}">${hasServerTmdb ? 'El servidor ya tiene una clave TMDB configurada: puedes dejar este campo vacío y se usará la del servidor.' : 'Sin clave TMDB el addon sigue dando streams, pero no muestra catálogos ni fichas. Tu clave viaja dentro de tu URL de instalación (base64, no cifrada): usa una clave propia.'}</div>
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
          <p class="setup-help"><a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">Cómo conseguir una clave de TMDB ${icon('external')}</a></p>
        </section>
      </div>

      <aside class="setup-panel setup-install" id="instalar" aria-labelledby="install-title">
        <p class="setup-kicker">Resumen de instalación</p>
        <h2 id="install-title">Tu addon de Stremio</h2>
        <p class="section-copy">El enlace se actualiza con cada cambio.</p>
        <dl class="setup-summary">
          <div><dt>${icon('play')} Reproducción</dt><dd id="summaryMode">—</dd></div>
          <div><dt>${icon('list')} Tope de resultados</dt><dd id="summaryResults">—</dd></div>
          <div><dt>${icon('grid')} Catálogos elegidos</dt><dd id="summaryCatalogs">—</dd></div>
        </dl>
        <label class="field" for="urlBox">${icon('link')} Enlace personal</label>
        <input id="urlBox" class="urlbox" type="text" readonly spellcheck="false" />
        <a id="installBtn" class="btn btn-primary" href="${esc(`${baseUrl}/manifest.json`)}">${icon('play')} Instalar en Stremio</a>
        <div class="install-actions">
          <button id="copyBtn" class="btn btn-glass" type="button">${icon('copy')} <span>Copiar</span></button>
          <a id="manifestBtn" class="btn btn-glass" href="${esc(`${baseUrl}/manifest.json`)}" target="_blank" rel="noopener">${icon('external')} Manifiesto</a>
        </div>
        <p class="install-help" id="installStatus" role="status">¿No se abre Stremio? Copia el enlace y pégalo en la sección Addons.</p>
        <noscript><p class="setup-noscript">Activa JavaScript para generar un enlace personalizado.</p></noscript>
      </aside>
    </div>
  </main>

  ${renderFooter(version)}

  <script>
    const BASE = ${jsonForScript(baseUrl)};
    const INITIAL = ${initialJson};
    const PLAYBACK = ${jsonForScript(playbackDefaults)};
    const LIMITS = ['maxStreams', 'maxStreamsPerProvider'];
    const ALL_KEYS = ${jsonForScript(groups.flatMap((g) => g.items.map((i) => i.key)))};
    const MODE_LABELS = ${jsonForScript(Object.fromEntries(MODE_OPTIONS.map(({ value, label }) => [value, label])))};
    const chosenMode = () => document.querySelector('input[name="streamMode"]:checked').value;
    const $ = (id) => document.getElementById(id);

    // Restore a previous configuration when arriving via /<config>/configure.
    (function prefill() {
      if (INITIAL.tmdb) $('tmdb').value = INITIAL.tmdb;
      $('lang').value = INITIAL.lang || 'es-MX';
      $('region').value = INITIAL.region || 'US';
      $('typeMovie').checked = !INITIAL.types || INITIAL.types.includes('movie');
      $('typeSeries').checked = !INITIAL.types || INITIAL.types.includes('series');
      if (Array.isArray(INITIAL.cats)) {
        document.querySelectorAll('.cat').forEach((c) => { c.checked = INITIAL.cats.includes(c.value); });
      }
      const direct = INITIAL.direct !== 0;
      const p2p = (INITIAL.p2p ?? PLAYBACK.p2p) === 1;
      const mode = p2p ? (direct ? 'both' : 'p2p') : 'direct';
      document.querySelector('input[name="streamMode"][value="' + mode + '"]').checked = true;
      LIMITS.forEach((key) => { $(key).value = String(Math.min(INITIAL[key] ?? PLAYBACK[key], PLAYBACK[key])); });
      $('trio').checked = (INITIAL.trio ?? PLAYBACK.trio) === 1;
      $('p2pMin').value = String(INITIAL.p2pMin ?? PLAYBACK.p2pMin);
      $('p2pLang').value = INITIAL.p2pLang ?? PLAYBACK.p2pLang;
      $('p2pProfile').value = INITIAL.p2pProfile ?? PLAYBACK.p2pProfile;
      $('esOnly').checked = (INITIAL.esOnly ?? PLAYBACK.esOnly) === 1;
      if (INITIAL.mf) $('mf').value = INITIAL.mf;
      if (INITIAL.comet) $('comet').value = INITIAL.comet;
    })();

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
      if (cats.length !== ALL_KEYS.length) cfg.cats = cats;
      const mode = chosenMode();
      const p2p = mode === 'direct' ? 0 : 1;
      if (mode === 'p2p') cfg.direct = 0;
      const playback = {
        p2p,
        trio: $('trio').checked ? 1 : 0,
        p2pMin: Number($('p2pMin').value),
        p2pLang: $('p2pLang').value,
        p2pProfile: $('p2pProfile').value,
        esOnly: $('esOnly').checked ? 1 : 0,
      };
      for (const key of LIMITS) playback[key] = resultLimit(key);
      for (const [key, value] of Object.entries(playback)) {
        if (value !== PLAYBACK[key]) cfg[key] = value;
      }
      const mf = $('mf').value.trim().replace(/\\/manifest\\.json$/i, '').replace(/\\/+$/, '');
      if (mf) cfg.mf = mf;
      const comet = $('comet').value.trim().replace(/\\/manifest\\.json$/i, '').replace(/\\/+$/, '');
      if (comet) cfg.comet = comet;
      return cfg;
    }

    function update() {
      const mode = chosenMode();
      $('p2pOptions').hidden = mode === 'direct';
      const cfg = buildConfig();
      const hasCfg = Object.keys(cfg).length > 0;
      const url = hasCfg ? BASE + '/' + b64url(JSON.stringify(cfg)) + '/manifest.json' : BASE + '/manifest.json';
      $('urlBox').value = url;
      $('summaryMode').textContent = MODE_LABELS[mode];
      $('summaryResults').textContent = resultLimit('maxStreams');
      $('summaryCatalogs').textContent = (cfg.cats ?? ALL_KEYS).length + ' de ' + ALL_KEYS.length;
      document.querySelectorAll('[data-count-group]').forEach((count) => {
        const group = document.querySelector('.checks[data-group="' + count.dataset.countGroup + '"]');
        count.textContent = group.querySelectorAll('.cat:checked').length + '/' + group.querySelectorAll('.cat').length;
      });
      document.querySelectorAll('[data-limit]').forEach((btn) => {
        const key = btn.dataset.limit;
        const value = resultLimit(key);
        const atBoundary = Number(btn.dataset.step) < 0 ? value <= 1 : value >= PLAYBACK[key];
        btn.setAttribute('aria-disabled', String(atBoundary));
      });
      $('installBtn').href = url.replace(/^https?:\\/\\//i, 'stremio://');
      $('manifestBtn').href = url;
    }

    document.querySelectorAll('input:not([readonly]), select').forEach((el) => {
      el.addEventListener('input', update);
      el.addEventListener('change', () => {
        if (LIMITS.includes(el.id)) el.value = String(resultLimit(el.id));
        update();
      });
    });
    document.querySelectorAll('.linkbtn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = document.querySelector('.checks[data-group="' + btn.dataset.group + '"]');
        group.querySelectorAll('.cat').forEach((c) => { c.checked = btn.dataset.action === 'all'; });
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
