/**
 * Shared design system for the web UI — Apple TV+ × Prime Video.
 *
 * Apple TV+: pure-black cinematic canvas, SF-style typography, frosted glass
 * surfaces, pill buttons, generous spacing.
 * Prime Video: deep navy (#0f171e), Prime blue accent (#00a8e1), horizontal
 * channel/poster rows, sticky blurred top nav.
 */

export const ACCENT = '#00a8e1';

export const WEB_CSS = `
  :root {
    color-scheme: dark;
    --bg: #000;
    --navy: #0f171e;
    --surface: rgba(255, 255, 255, 0.045);
    --border: rgba(255, 255, 255, 0.1);
    --text: #f5f5f7;
    --muted: #8197a4;
    --accent: #00a8e1;
    --accent-hover: #1fb6ff;
    --radius: 16px;
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { color: var(--accent-hover); }

  /* ---- Sticky frosted nav (Apple TV+ style) ---- */
  .nav {
    position: sticky; top: 0; z-index: 50;
    backdrop-filter: saturate(180%) blur(20px);
    -webkit-backdrop-filter: saturate(180%) blur(20px);
    background: rgba(10, 15, 20, 0.72);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }
  .nav-inner {
    max-width: 1080px; margin: 0 auto; padding: 14px 20px;
    display: flex; align-items: center; gap: 26px;
  }
  .logo { display: inline-flex; align-items: center; gap: 9px; font-size: 1.12rem; font-weight: 700; letter-spacing: -0.02em; color: var(--text); white-space: nowrap; }
  .logo:hover { color: var(--text); }
  .logo .plus { color: var(--accent); }
  .logo-img { width: 27px; height: 27px; border-radius: 7px; object-fit: cover; }
  .nav-links { display: flex; gap: 22px; flex: 1; }
  .nav-links a { color: var(--muted); font-size: 0.92rem; font-weight: 500; }
  .nav-links a:hover, .nav-links a.active { color: var(--text); }
  .nav-cta {
    background: var(--accent); color: #fff; font-weight: 600; font-size: 0.88rem;
    padding: 8px 18px; border-radius: 999px; white-space: nowrap;
  }
  .nav-cta:hover { background: var(--accent-hover); color: #fff; }

  /* ---- Hero (cinematic gradient, Prime navy -> black) ---- */
  .hero {
    background:
      linear-gradient(180deg, rgba(10, 15, 22, 0.6) 0%, rgba(0, 0, 0, 0.93) 84%),
      radial-gradient(1100px 560px at 72% -12%, rgba(0, 168, 225, 0.2), transparent 60%),
      url('/assets/hero.jpg') center / cover no-repeat,
      linear-gradient(180deg, #0f171e 0%, #000 78%);
    padding: 84px 20px 56px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  }
  .hero-inner { max-width: 1080px; margin: 0 auto; }
  .eyebrow {
    text-transform: uppercase; letter-spacing: 0.14em; font-size: 0.78rem;
    font-weight: 600; color: var(--accent); margin-bottom: 14px;
  }
  h1 {
    margin: 0 0 16px; font-size: clamp(2.3rem, 5.6vw, 3.9rem);
    font-weight: 700; letter-spacing: -0.03em; line-height: 1.06;
  }
  .hero p.lead { color: var(--muted); font-size: 1.12rem; max-width: 640px; margin: 0 0 28px; }
  .hero.compact { padding: 56px 20px 36px; }
  .hero.compact h1 { font-size: clamp(1.9rem, 4.5vw, 2.8rem); }

  /* ---- Layout ---- */
  .wrap { max-width: 1080px; margin: 0 auto; padding: 36px 20px 64px; display: grid; gap: 28px; }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; }
  section > h2, .card h2 {
    margin: 0 0 6px; font-size: 1.35rem; font-weight: 700; letter-spacing: -0.02em; color: var(--text);
  }
  .section-sub { color: var(--muted); margin: 0 0 18px; font-size: 0.98rem; }
  p { margin: 0 0 12px; color: var(--muted); }
  .card p:last-child { margin-bottom: 0; }

  /* ---- Frosted glass cards ---- */
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 24px;
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
  }

  /* ---- Buttons (pill, Prime blue / glass) ---- */
  .row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    padding: 12px 26px; border-radius: 999px; border: 0; cursor: pointer;
    font-weight: 600; font-size: 0.98rem; text-decoration: none;
    transition: transform 0.15s ease, background 0.15s ease;
  }
  .btn:hover { transform: translateY(-1px); }
  .btn-primary { background: var(--accent); color: #fff; }
  .btn-primary:hover { background: var(--accent-hover); color: #fff; }
  .btn-glass {
    background: rgba(255, 255, 255, 0.1); color: var(--text);
    border: 1px solid rgba(255, 255, 255, 0.16);
    backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
  }
  .btn-glass:hover { background: rgba(255, 255, 255, 0.16); color: var(--text); }

  /* ---- Chips / badges ---- */
  .chips { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
  .chip {
    font-size: 0.85rem; padding: 6px 14px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.07); border: 1px solid rgba(255, 255, 255, 0.12);
    color: #dfe7ee;
  }
  .chip.warn { border-color: rgba(243, 156, 18, 0.5); color: #ffd080; background: rgba(243, 156, 18, 0.08); }

  /* ---- Quality tiers (4K / 2K / 1080p / 720p / 480p / 360p) ---- */
  .quality-showcase { display: grid; gap: 16px; }
  .quality-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); gap: 10px; }
  .q-card {
    position: relative; overflow: hidden; display: flex; flex-direction: column; gap: 3px;
    padding: 14px 15px; border-radius: 14px; border: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.04); transition: transform 0.16s ease, border-color 0.16s ease;
  }
  .q-card:hover { transform: translateY(-2px); }
  .q-card .q-dot { font-size: 0.95rem; line-height: 1; }
  .q-card .q-res { font-size: 1.36rem; font-weight: 800; letter-spacing: -0.03em; color: var(--text); }
  .q-card .q-tier { font-size: 0.72rem; font-weight: 650; color: var(--muted); letter-spacing: 0.01em; }
  .q-card.q-4k { background: linear-gradient(140deg, rgba(168, 85, 247, 0.22), rgba(124, 58, 237, 0.05)); border-color: rgba(168, 85, 247, 0.45); }
  .q-card.q-2k { background: linear-gradient(140deg, rgba(139, 92, 246, 0.2), rgba(109, 40, 217, 0.05)); border-color: rgba(139, 92, 246, 0.42); }
  .q-card.q-1080 { background: linear-gradient(140deg, rgba(0, 168, 225, 0.22), rgba(0, 119, 182, 0.05)); border-color: rgba(0, 168, 225, 0.45); }
  .q-card.q-720 { background: linear-gradient(140deg, rgba(34, 197, 94, 0.2), rgba(22, 163, 74, 0.05)); border-color: rgba(34, 197, 94, 0.42); }
  .q-card.q-480 { background: linear-gradient(140deg, rgba(234, 179, 8, 0.2), rgba(202, 138, 4, 0.05)); border-color: rgba(234, 179, 8, 0.42); }
  .q-card.q-360 { background: linear-gradient(140deg, rgba(249, 115, 22, 0.2), rgba(234, 88, 12, 0.05)); border-color: rgba(249, 115, 22, 0.42); }

  /* ---- Stremio-style label preview ---- */
  .stream-preview { display: grid; gap: 8px; }
  .preview-row {
    position: relative; display: grid; gap: 3px; padding: 12px 14px 12px 17px;
    border-radius: 12px; background: rgba(255, 255, 255, 0.045); border: 1px solid var(--border);
  }
  .preview-row::before { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 999px; background: var(--muted); }
  .preview-row.q-4k::before { background: #a855f7; }
  .preview-row.q-1080::before { background: #00a8e1; }
  .preview-row.q-720::before { background: #22c55e; }
  .preview-row .pv-name { font-weight: 750; font-size: 0.96rem; color: var(--text); letter-spacing: -0.01em; }
  .preview-row .pv-title { font-size: 0.8rem; color: var(--muted); }
  .preview-caption { font-size: 0.78rem; color: var(--muted); margin: 2px 0 0; }
  .preview-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 0.76rem; color: var(--muted); margin: 2px 0 0; }
  .preview-legend span { display: inline-flex; align-items: center; gap: 5px; }
  .preview-legend b { color: var(--text); font-weight: 700; }

  /* ---- Horizontal rows (Prime Video channels / posters) ---- */
  .row-scroll {
    display: flex; gap: 14px; overflow-x: auto; padding: 4px 2px 10px;
    scroll-snap-type: x mandatory; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.2) transparent;
  }
  .tile {
    flex: 0 0 200px; aspect-ratio: 16 / 9; border-radius: 12px;
    display: flex; align-items: center; justify-content: center;
    font-weight: 700; font-size: 1.02rem; letter-spacing: 0.01em;
    border: 1px solid rgba(255, 255, 255, 0.14);
    scroll-snap-align: start; color: #fff; text-decoration: none;
    transition: transform 0.18s ease, border-color 0.18s ease;
  }
  .tile:hover { transform: scale(1.045); border-color: rgba(255, 255, 255, 0.35); color: #fff; }
  .tile.netflix { background: linear-gradient(135deg, #1a0505, #3d0a0a); color: #e50914; }
  .tile.disney { background: linear-gradient(135deg, #0b1e3f, #16346b); color: #cfe0ff; }
  .tile.prime { background: linear-gradient(135deg, #00263a, #004a6b); color: #00a8e1; }
  .tile.max { background: linear-gradient(135deg, #12082e, #2a1266); color: #b9a8ff; }
  .tile.apple { background: linear-gradient(135deg, #050505, #1c1c1e); color: #f5f5f7; border-color: rgba(255,255,255,0.3); }
  .tile.paramount { background: linear-gradient(135deg, #001a4d, #0033a0); color: #9cc3ff; }
  .tile.crunchyroll { background: linear-gradient(135deg, #2a1200, #5c2d00); color: #f47521; }

  .poster { flex: 0 0 150px; scroll-snap-align: start; text-decoration: none; }
  .poster img {
    width: 150px; aspect-ratio: 2 / 3; object-fit: cover; border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.12); display: block;
    transition: transform 0.18s ease;
  }
  .poster:hover img { transform: scale(1.05); }
  .poster .p-title {
    margin-top: 8px; font-size: 0.8rem; color: var(--muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }

  /* ---- URL box / code ---- */
  .urlbox {
    width: 100%; padding: 12px 14px; background: rgba(15, 23, 30, 0.85);
    border: 1px solid var(--border); border-radius: 12px;
    color: var(--accent); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.86rem; word-break: break-all;
  }
  pre {
    background: rgba(15, 23, 30, 0.85); border: 1px solid var(--border); border-radius: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.82rem; padding: 14px; overflow: auto; max-height: 360px; margin: 12px 0 0;
    color: #c7d3dd;
  }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #c7d3dd; }

  /* ---- Forms (Prime Video dark inputs) ---- */
  input[type="text"], input[type="password"], input[type="url"], input[type="number"], select {
    width: 100%; padding: 11px 14px; border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: var(--navy); color: var(--text); font-size: 0.94rem;
    outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  input:focus, select:focus {
    border-color: var(--accent); box-shadow: 0 0 0 3px rgba(0, 168, 225, 0.25);
  }
  label.field { display: block; font-size: 0.86rem; color: var(--muted); margin-bottom: 6px; }
  .advanced { margin-top: 16px; }
  .advanced summary { cursor: pointer; font-weight: 600; }
  .advanced[open] summary { margin-bottom: 12px; }
  .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
  .checks { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px 16px; }
  .check { display: flex; gap: 10px; align-items: center; font-size: 0.94rem; color: var(--text); cursor: pointer; }
  .check input { accent-color: var(--accent); width: 17px; height: 17px; flex: 0 0 auto; }
  .catgroup { margin-bottom: 16px; }
  .catgroup-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .mini-actions { font-size: 0.8rem; color: var(--muted); }
  .linkbtn { background: none; border: 0; color: var(--accent); cursor: pointer; font-size: 0.8rem; padding: 0; }
  .linkbtn:hover { color: var(--accent-hover); }
  .divider { border: 0; border-top: 1px solid var(--border); margin: 18px 0; }
  .note {
    font-size: 0.86rem; color: var(--muted);
    border-left: 3px solid var(--accent); padding-left: 12px; margin: 12px 0;
  }
  .note.warn { border-left-color: #f39c12; }
  .step {
    display: inline-flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; border-radius: 999px; background: var(--accent);
    color: #fff; font-weight: 700; font-size: 0.9rem; margin-right: 10px; vertical-align: middle;
  }

  footer {
    border-top: 1px solid rgba(255, 255, 255, 0.06);
    padding: 26px 20px 40px; color: var(--muted); font-size: 0.84rem;
  }
  footer .inner { max-width: 1080px; margin: 0 auto; }

  @media (max-width: 640px) {
    .nav-links { gap: 14px; }
    .hero { padding: 56px 18px 40px; }
    .tile { flex-basis: 160px; }
    .quality-grid { grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; }
    .q-card { padding: 12px; }
    .q-card .q-res { font-size: 1.16rem; }
  }
`;

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Sticky top navigation shared by every page. */
export function renderNav({ active = 'home', installHref = '/configure' } = {}) {
  const link = (href, label, key) =>
    `<a href="${href}"${active === key ? ' class="active" aria-current="page"' : ''}>${label}</a>`;
  return `<nav class="nav">
    <div class="nav-inner">
      <a class="logo" href="/"><img class="logo-img" src="/assets/logo-small.png" alt="" onerror="this.remove()" />Fan<span class="plus">pelis</span></a>
      <div class="nav-links">
        ${link('/', 'Inicio', 'home')}
        ${link('/configure', 'Configurar', 'configure')}
        ${link('/#estado', 'Estado', 'status')}
      </div>
      <a class="nav-cta" href="${esc(installHref)}">Instalar</a>
    </div>
  </nav>`;
}

export function renderFooter(version) {
  return `<footer><div class="inner">
    Fanpelis${version ? ` v${esc(version)}` : ''} · Addon de Stremio · Catálogos y metadatos vía TMDB (datos de plataformas por JustWatch).
    Este producto usa la API de TMDB pero no está avalado ni certificado por TMDB.
  </div></footer>`;
}

/** Video quality tiers the addon surfaces, with marketing name + badge color. */
export const QUALITY_TIERS = [
  { res: '4K', tier: 'UHD', detail: '2160p', emoji: '🟣', cls: 'q-4k' },
  { res: '2K', tier: 'QHD', detail: '1440p', emoji: '🟣', cls: 'q-2k' },
  { res: '1080p', tier: 'FHD', detail: 'Full HD', emoji: '🔵', cls: 'q-1080' },
  { res: '720p', tier: 'HD', detail: 'HD Ready', emoji: '🟢', cls: 'q-720' },
  { res: '480p', tier: 'SD', detail: 'DVD', emoji: '🟡', cls: 'q-480' },
  { res: '360p', tier: 'SD', detail: 'Móvil', emoji: '🟠', cls: 'q-360' },
];

function previewRow(cls, name, title) {
  return `<div class="preview-row ${cls}"><span class="pv-name">${name}</span><span class="pv-title">${title}</span></div>`;
}

/**
 * Quality showcase: a responsive grid of resolution badges plus a Stremio-style
 * preview of how the redesigned stream labels read. Shared by the landing page
 * and the configurator so the design stays consistent.
 */
export function renderQualityShowcase({ preview = true } = {}) {
  const cards = QUALITY_TIERS.map(
    (t) => `<div class="q-card ${t.cls}"><span class="q-dot" aria-hidden="true">${t.emoji}</span><span class="q-res">${t.res}</span><span class="q-tier">${t.tier} · ${t.detail}</span></div>`,
  ).join('');
  const previewHtml = preview
    ? `<div class="stream-preview" role="img" aria-label="Ejemplo de cómo se ven las etiquetas en Stremio">
        ${previewRow('q-4k', '🟣 4K · UHD · HLS · MovieBox', '📝 Subtitulado · 💾 ≈ 8.2 GB')}
        ${previewRow('q-1080', '🔵 1080p · FHD · HLS', '🇲🇽 Latino · 💾 ≈ 1.40 GB')}
        ${previewRow('q-720', '🟢 ~720p · HD · MP4', '🇪🇸 Castellano · 💾 700 MB')}
      </div>
      <p class="preview-legend"><span><b>~</b> calidad estimada (según el proveedor)</span><span><b>≈</b> peso aproximado</span></p>
      <p class="preview-caption">Así se leen en Stremio: calidad + tier + formato arriba; idioma y tamaño abajo. Solo el 4K muestra su fuente (p. ej. MovieBox); el resto sigue sin proveedor. Funciona en celular, PC y laptop.</p>`
    : '';
  return `<div class="quality-showcase"><div class="quality-grid">${cards}</div>${previewHtml}</div>`;
}

/** Prime Video-style channel tiles for the platforms the addon really catalogs. */
export const PLATFORM_TILES = [
  { name: 'Netflix', cls: 'netflix' },
  { name: 'Disney+', cls: 'disney' },
  { name: 'Prime Video', cls: 'prime' },
  { name: 'Max', cls: 'max' },
  { name: 'Apple TV+', cls: 'apple' },
  { name: 'Paramount+', cls: 'paramount' },
  { name: 'Crunchyroll', cls: 'crunchyroll' },
];
