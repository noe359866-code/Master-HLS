import { getCatalogOptions } from './catalog.js';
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

/**
 * Real, fully functional per-user configuration page (Apple TV+ × Prime Video
 * design). Everything the user picks is encoded into their own install URL —
 * nothing is stored server-side and there is no placeholder/preview data.
 */
export function renderConfigurePage({ baseUrl, initial = null, hasServerTmdb = false, version = '' }) {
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
      return `<div class="catgroup">
        <div class="catgroup-head"><strong>${esc(g.group)}</strong>
          <span class="mini-actions"><button type="button" class="linkbtn" data-group="${gi}" data-action="all">Todos</button> · <button type="button" class="linkbtn" data-group="${gi}" data-action="none">Ninguno</button></span>
        </div>
        <div class="checks" data-group="${gi}">
          ${items}
        </div>
      </div>`;
    })
    .join('\n      ');

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Configurar Fanpelis — Stremio Addon</title>
  <link rel="icon" type="image/png" href="/assets/logo-small.png" />
  <style>${WEB_CSS}</style>
</head>
<body>
  ${renderNav({ active: 'configure', installHref: '#instalar' })}

  <header class="hero compact">
    <div class="hero-inner">
      <div class="eyebrow">Configuración personal</div>
      <h1>Configura tu Fanpelis</h1>
      <p class="lead">Elige tus catálogos, idioma, región y fuentes P2P. Al final se genera <strong>tu URL personal de instalación</strong>: pégala en Stremio y listo. Tu configuración viaja en la URL; no se guarda nada en el servidor.</p>
      <div class="chips">
        <span class="chip">✓ Sin cuentas</span>
        <span class="chip">✓ Tu URL personal</span>
        <span class="chip">✓ P2P solo 1080p–4K</span>
      </div>
    </div>
  </header>

  <div class="wrap">
    <div class="card">
      <h2><span class="step">1</span>Catálogo y metadatos (TMDB)</h2>
      <p>Los catálogos (plataformas, géneros, estrenos, en cines) y las fichas con posters usan la API de TMDB. Consigue tu clave gratuita en <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">themoviedb.org → Settings → API</a>.</p>
      <label class="field" for="tmdb">Tu TMDB API Key (v3 o v4)</label>
      <input id="tmdb" type="password" autocomplete="off" placeholder="Pega aquí tu clave de TMDB" />
      <div class="note${hasServerTmdb ? '' : ' warn'}">${hasServerTmdb ? 'El servidor ya tiene una clave TMDB configurada: puedes dejar este campo vacío y se usará la del servidor.' : 'Sin clave TMDB el addon sigue dando streams, pero no muestra catálogos ni fichas. Tu clave viaja dentro de tu URL de instalación (base64, no cifrada): usa una clave propia.'}</div>
      <div class="form-grid" style="margin-top: 14px;">
        <div>
          <label class="field" for="lang">Idioma de textos</label>
          <select id="lang">${langOptions}</select>
        </div>
        <div>
          <label class="field" for="region">Región de plataformas (disponibilidad)</label>
          <select id="region">${regionOptions}</select>
        </div>
      </div>
    </div>

    <div class="card">
      <h2><span class="step">2</span>Tus catálogos</h2>
      <p>Marca solo las filas que quieres ver en Stremio (Discover y Board).</p>
      <div class="checks" style="margin-bottom: 14px;">
        <label class="check"><input type="checkbox" id="typeMovie" checked /> <span>🎬 Películas</span></label>
        <label class="check"><input type="checkbox" id="typeSeries" checked /> <span>📺 Series</span></label>
      </div>
      <hr class="divider" />
      ${catalogGroupsHtml}
    </div>

    <div class="card">
      <h2><span class="step">3</span>P2P (torrents) — solo 1080p a 4K</h2>
      <p>Fuentes torrent reales reproducidas por el motor P2P de Stremio. Por defecto: <strong>español (latino + castellano) con preferencia REMUX/BluRay</strong>. El addon <strong>descarta automáticamente</strong> todo lo que no sea 1080p, 1440p o 4K (nada de 720p, CAM ni TS/screener).</p>
      <div class="checks" style="margin-bottom: 14px;">
        <label class="check"><input type="checkbox" id="p2p" checked /> <span>🧲 Activar fuentes P2P</span></label>
        <label class="check"><input type="checkbox" id="trio" checked /> <span>Torrentio (20+ indexers, sin cuenta)</span></label>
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
            <option value="lat">🇲🇽 Solo latino</option>
            <option value="cast">🇪🇸 Solo castellano</option>
            <option value="en">🇬🇧 Inglés</option>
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
      <p style="margin-bottom: 8px;"><strong>¿Ya tienes tu Torrentio configurado?</strong> Pega aquí tu URL (la de <em>Copy Link</em> en <a href="https://torrentio.strem.fun/configure" target="_blank" rel="noopener">torrentio.strem.fun/configure</a>, con tu idioma, REMUX, providers, etc.). Se usa <strong>tal cual</strong> y el filtro 1080p–4K se aplica igualmente. Si tu config usa debrid, esas URLs no son P2P y se descartan: para P2P usa una config sin debrid.</p>
      <label class="field" for="trioUrl">Tu URL de Torrentio ya configurada (opcional)</label>
      <input id="trioUrl" type="url" placeholder="https://torrentio.strem.fun/language=spanish,latino|sort=qualitysize|…/manifest.json" />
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
      <div class="note warn">⚠ El P2P expone tu IP al swarm (como cualquier torrent): usa VPN si tu país lo requiere. La disponibilidad depende de los seeders; sin debrid, un 4K con pocos seeders puede tardar en arrancar. Úsalo solo con contenido que tengas derecho a ver.</div>
    </div>

    <div class="card" id="instalar">
      <h2><span class="step">4</span>Instalar</h2>
      <p>Tu URL personal se actualiza con cada cambio:</p>
      <div id="urlBox" class="urlbox"></div>
      <div class="row" style="margin-top: 14px;">
        <a id="installBtn" class="btn btn-primary" href="#">▶ Instalar en Stremio</a>
        <button id="copyBtn" class="btn btn-glass" type="button">Copiar URL</button>
        <a id="manifestBtn" class="btn btn-glass" href="#" target="_blank" rel="noopener">Ver manifest</a>
      </div>
      <div class="note">En Stremio: <strong>Addons → Community Addons → pegar URL → Install</strong>. Si ya lo tenías instalado, desinstala la versión anterior y usa esta URL nueva. Puedes volver a esta página cuando quieras y generar otra configuración.</div>
    </div>
  </div>

  ${renderFooter(version)}

  <script>
    const BASE = ${jsonForScript(baseUrl)};
    const INITIAL = ${initialJson};
    const ALL_KEYS = ${jsonForScript(groups.flatMap((g) => g.items.map((i) => i.key)))};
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
      $('p2p').checked = INITIAL.p2p !== 0;
      $('trio').checked = INITIAL.trio !== 0;
      $('p2pMin').value = String(INITIAL.p2pMin === 2160 ? 2160 : 1080);
      $('p2pLang').value = INITIAL.p2pLang || 'es';
      $('p2pProfile').value = INITIAL.p2pProfile || 'prefer';
      $('esOnly').checked = INITIAL.esOnly === 1;
      if (INITIAL.trioUrl) $('trioUrl').value = INITIAL.trioUrl;
      if (INITIAL.mf) $('mf').value = INITIAL.mf;
      if (INITIAL.comet) $('comet').value = INITIAL.comet;
    })();

    function b64url(str) {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      bytes.forEach((b) => { bin += String.fromCharCode(b); });
      return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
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
      if (!$('p2p').checked) cfg.p2p = 0;
      if (!$('trio').checked) cfg.trio = 0;
      if ($('p2pMin').value === '2160') cfg.p2pMin = 2160;
      if ($('p2pLang').value !== 'es') cfg.p2pLang = $('p2pLang').value;
      if ($('p2pProfile').value !== 'prefer') cfg.p2pProfile = $('p2pProfile').value;
      if ($('esOnly').checked) cfg.esOnly = 1;
      const trioUrl = $('trioUrl').value.trim().replace(/\\/manifest\\.json$/i, '').replace(/\\/+$/, '');
      if (trioUrl) cfg.trioUrl = trioUrl;
      const mf = $('mf').value.trim().replace(/\\/manifest\\.json$/i, '').replace(/\\/+$/, '');
      if (mf) cfg.mf = mf;
      const comet = $('comet').value.trim().replace(/\\/manifest\\.json$/i, '').replace(/\\/+$/, '');
      if (comet) cfg.comet = comet;
      return cfg;
    }

    function update() {
      const cfg = buildConfig();
      const hasCfg = Object.keys(cfg).length > 0;
      const url = hasCfg ? BASE + '/' + b64url(JSON.stringify(cfg)) + '/manifest.json' : BASE + '/manifest.json';
      $('urlBox').textContent = url;
      $('installBtn').href = url.replace(/^https?:\\/\\//i, 'stremio://');
      $('manifestBtn').href = url;
    }

    document.querySelectorAll('input, select').forEach((el) => {
      el.addEventListener('input', update);
      el.addEventListener('change', update);
    });
    document.querySelectorAll('.linkbtn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = document.querySelector('.checks[data-group="' + btn.dataset.group + '"]');
        group.querySelectorAll('.cat').forEach((c) => { c.checked = btn.dataset.action === 'all'; });
        update();
      });
    });
    $('copyBtn').addEventListener('click', async () => {
      const url = $('urlBox').textContent;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = url; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove();
      }
      $('copyBtn').textContent = '✓ Copiada';
      setTimeout(() => { $('copyBtn').textContent = 'Copiar URL'; }, 1600);
    });
    update();
  </script>
</body>
</html>`;
}
