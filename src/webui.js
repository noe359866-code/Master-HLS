/**
 * Shared design system for the web UI — Apple TV+ × Prime Video.
 *
 * Pure obsidian canvas (#04060a) with subtle ambient Prime-blue lighting,
 * specular glass surfaces, crisp hairline borders, tabular numerals and
 * responsive horizontal streaming rails.
 */

export const ACCENT = '#00a8e1';

export const WEB_CSS = `
  :root {
    color-scheme: dark;
    --bg: #04060a;
    --bg-elevated: #0a0f17;
    --navy: #0e1621;
    --surface: rgba(255, 255, 255, 0.038);
    --surface-hover: rgba(255, 255, 255, 0.065);
    --border: rgba(255, 255, 255, 0.09);
    --border-strong: rgba(255, 255, 255, 0.16);
    --text: #f5f7fa;
    --muted: #8ea0b2;
    --subtle: #697a8c;
    --accent: #00a8e1;
    --accent-hover: #29beff;
    --accent-glow: rgba(0, 168, 225, 0.28);
    --success: #22c55e;
    --warn: #f59e0b;
    --radius: 18px;
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background:
      radial-gradient(900px 480px at 15% -6%, rgba(0, 168, 225, 0.08), transparent 60%),
      radial-gradient(760px 420px at 88% 4%, rgba(56, 189, 248, 0.06), transparent 60%),
      var(--bg);
    color: var(--text);
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  a { color: var(--accent); text-decoration: none; transition: color 0.16s ease; }
  a:hover { color: var(--accent-hover); }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

  /* ---- Sticky frosted nav ---- */
  .nav {
    position: sticky; top: 0; z-index: 50;
    backdrop-filter: saturate(180%) blur(22px);
    -webkit-backdrop-filter: saturate(180%) blur(22px);
    background: rgba(6, 10, 16, 0.76);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }
  .nav-inner {
    max-width: 1120px; margin: 0 auto; padding: 13px 22px;
    display: flex; align-items: center; gap: 26px;
  }
  .logo {
    display: inline-flex; align-items: center; gap: 10px;
    font-size: 1.14rem; font-weight: 760; letter-spacing: -0.025em;
    color: var(--text); white-space: nowrap;
  }
  .logo:hover { color: var(--text); }
  .logo .plus { color: var(--accent); }
  .logo-img {
    width: 28px; height: 28px; border-radius: 8px; object-fit: cover;
    box-shadow: 0 2px 10px rgba(0, 168, 225, 0.25);
  }
  .nav-links { display: flex; gap: 6px; flex: 1; }
  .nav-links a {
    color: var(--muted); font-size: 0.9rem; font-weight: 540;
    padding: 6px 12px; border-radius: 999px; transition: color 0.16s ease, background 0.16s ease;
  }
  .nav-links a:hover { color: var(--text); background: rgba(255, 255, 255, 0.05); }
  .nav-links a.active { color: var(--text); background: rgba(255, 255, 255, 0.09); }
  .nav-cta {
    background: linear-gradient(135deg, var(--accent), #008cc2);
    color: #fff; font-weight: 640; font-size: 0.86rem;
    padding: 8px 18px; border-radius: 999px; white-space: nowrap;
    box-shadow: 0 4px 16px rgba(0, 168, 225, 0.28);
    transition: transform 0.15s ease, box-shadow 0.15s ease, filter 0.15s ease;
  }
  .nav-cta:hover { transform: translateY(-1px); filter: brightness(1.08); box-shadow: 0 6px 22px rgba(0, 168, 225, 0.38); color: #fff; }

  /* ---- Hero ---- */
  .hero {
    position: relative; overflow: hidden;
    background:
      linear-gradient(180deg, rgba(6, 10, 16, 0.56) 0%, rgba(4, 6, 10, 0.94) 84%, var(--bg) 100%),
      radial-gradient(1080px 540px at 78% -10%, rgba(0, 168, 225, 0.24), transparent 62%),
      url('/assets/hero.jpg') center / cover no-repeat,
      linear-gradient(180deg, #0d1621 0%, #04060a 80%);
    padding: 78px 22px 54px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  }
  .hero-inner { max-width: 1120px; margin: 0 auto; position: relative; z-index: 1; }
  .eyebrow {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 5px 13px; border-radius: 999px;
    background: rgba(0, 168, 225, 0.1); border: 1px solid rgba(0, 168, 225, 0.28);
    text-transform: uppercase; letter-spacing: 0.13em; font-size: 0.72rem;
    font-weight: 700; color: #7cdbff; margin-bottom: 18px;
  }
  .eyebrow-dot {
    width: 7px; height: 7px; border-radius: 999px; background: var(--accent);
    box-shadow: 0 0 10px var(--accent);
  }
  h1 {
    margin: 0 0 16px; font-size: clamp(2.4rem, 5.6vw, 4.1rem);
    font-weight: 780; letter-spacing: -0.036em; line-height: 1.04;
    background: linear-gradient(180deg, #ffffff 30%, #cbd7e6 100%);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    background-clip: text;
  }
  .hero p.lead { color: #a7b8c9; font-size: clamp(1.02rem, 1.8vw, 1.15rem); max-width: 640px; margin: 0 0 28px; }
  .hero.compact { padding: 56px 22px 36px; }
  .hero.compact h1 { font-size: clamp(1.9rem, 4.5vw, 2.8rem); }

  /* ---- Layout ---- */
  .wrap { max-width: 1120px; margin: 0 auto; padding: 38px 22px 72px; display: grid; gap: 34px; }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; }
  section > h2, .card h2 {
    margin: 0 0 6px; font-size: 1.38rem; font-weight: 740; letter-spacing: -0.025em; color: var(--text);
  }
  .section-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 8px 18px; margin-bottom: 16px; }
  .section-head h2 { margin: 0; }
  .section-sub { color: var(--muted); margin: 0 0 18px; font-size: 0.96rem; }
  .section-head .section-sub { margin: 4px 0 0; }
  p { margin: 0 0 12px; color: var(--muted); }
  .card p:last-child { margin-bottom: 0; }

  /* ---- Frosted glass cards ---- */
  .card {
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.024));
    border: 1px solid var(--border);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 12px 34px rgba(0, 0, 0, 0.28);
    border-radius: var(--radius);
    padding: 24px;
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    transition: border-color 0.2s ease, transform 0.2s ease;
  }
  .feature-card:hover { border-color: rgba(0, 168, 225, 0.34); transform: translateY(-2px); }
  .card-icon {
    width: 38px; height: 38px; border-radius: 11px; margin-bottom: 14px;
    display: inline-grid; place-items: center;
    background: rgba(0, 168, 225, 0.12); border: 1px solid rgba(0, 168, 225, 0.26);
    color: #7cdbff;
  }
  .card-icon svg { width: 19px; height: 19px; }

  /* ---- Buttons ---- */
  .row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    padding: 12px 24px; border-radius: 999px; border: 0; cursor: pointer;
    font-weight: 650; font-size: 0.95rem; text-decoration: none;
    transition: transform 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
  }
  .btn:hover { transform: translateY(-1px); }
  .btn-primary {
    background: linear-gradient(135deg, var(--accent), #008cc2);
    color: #fff;
    box-shadow: 0 8px 24px rgba(0, 168, 225, 0.28);
  }
  .btn-primary:hover { background: linear-gradient(135deg, var(--accent-hover), var(--accent)); box-shadow: 0 10px 28px rgba(0, 168, 225, 0.38); color: #fff; }
  .btn-glass {
    background: rgba(255, 255, 255, 0.085); color: var(--text);
    border: 1px solid rgba(255, 255, 255, 0.15);
    backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
  }
  .btn-glass:hover { background: rgba(255, 255, 255, 0.14); border-color: rgba(255, 255, 255, 0.26); color: #fff; }

  /* ---- Chips / KPI bar ---- */
  .chips { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 22px; }
  .chip {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 0.82rem; font-weight: 560; padding: 6px 13px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.065); border: 1px solid rgba(255, 255, 255, 0.12);
    color: #e4ecf4;
  }
  .chip.warn { border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; background: rgba(245, 158, 11, 0.09); }
  .kpi-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 14px 0 6px; }
  .kpi-pill {
    padding: 11px 14px; border-radius: 12px;
    background: rgba(255, 255, 255, 0.032); border: 1px solid var(--border);
  }
  .kpi-pill span { display: block; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--subtle); font-weight: 650; }
  .kpi-pill strong { display: block; margin-top: 2px; font-size: 1.18rem; font-weight: 740; color: var(--text); font-variant-numeric: tabular-nums; }

  /* ---- Quality tiers (4K / 2K / 1080p / 720p / 480p / 360p) ---- */
  .quality-showcase { display: grid; gap: 16px; }
  .quality-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(126px, 1fr)); gap: 10px; }
  .q-card {
    position: relative; overflow: hidden; display: flex; flex-direction: column; gap: 4px;
    padding: 15px 15px 14px; border-radius: 15px; border: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.036);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.07);
    transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
  }
  .q-card::after {
    content: ''; position: absolute; left: 12px; right: 12px; top: 0; height: 2px; border-radius: 999px; opacity: 0.85;
  }
  .q-card:hover { transform: translateY(-2px); }
  .q-card .q-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .q-card .q-dot { font-size: 0.92rem; line-height: 1; }
  .q-card .q-badge {
    font-size: 0.66rem; font-weight: 750; letter-spacing: 0.06em;
    padding: 2px 7px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.09); color: #e2e8f0;
  }
  .q-card .q-res { font-size: 1.42rem; font-weight: 800; letter-spacing: -0.03em; color: var(--text); line-height: 1.1; margin-top: 2px; }
  .q-card .q-tier { font-size: 0.74rem; font-weight: 600; color: var(--muted); }
  .q-card.q-4k { background: linear-gradient(155deg, rgba(168, 85, 247, 0.22), rgba(124, 58, 237, 0.04)); border-color: rgba(168, 85, 247, 0.45); }
  .q-card.q-4k::after { background: #a855f7; }
  .q-card.q-2k { background: linear-gradient(155deg, rgba(139, 92, 246, 0.2), rgba(109, 40, 217, 0.04)); border-color: rgba(139, 92, 246, 0.4); }
  .q-card.q-2k::after { background: #8b5cf6; }
  .q-card.q-1080 { background: linear-gradient(155deg, rgba(0, 168, 225, 0.22), rgba(0, 119, 182, 0.04)); border-color: rgba(0, 168, 225, 0.45); }
  .q-card.q-1080::after { background: #00a8e1; }
  .q-card.q-720 { background: linear-gradient(155deg, rgba(34, 197, 94, 0.2), rgba(22, 163, 74, 0.04)); border-color: rgba(34, 197, 94, 0.4); }
  .q-card.q-720::after { background: #22c55e; }
  .q-card.q-480 { background: linear-gradient(155deg, rgba(234, 179, 8, 0.19), rgba(202, 138, 4, 0.04)); border-color: rgba(234, 179, 8, 0.4); }
  .q-card.q-480::after { background: #eab308; }
  .q-card.q-360 { background: linear-gradient(155deg, rgba(249, 115, 22, 0.19), rgba(234, 88, 12, 0.04)); border-color: rgba(249, 115, 22, 0.4); }
  .q-card.q-360::after { background: #f97316; }

  /* ---- Stremio-style label preview ---- */
  .stream-preview {
    display: grid; gap: 9px; padding: 12px;
    border-radius: 16px; border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(8, 12, 18, 0.72);
  }
  .preview-row {
    position: relative; display: grid; grid-template-columns: minmax(170px, 230px) 1fr; align-items: center; gap: 6px 16px;
    padding: 13px 16px 13px 19px;
    border-radius: 12px; background: rgba(255, 255, 255, 0.04); border: 1px solid var(--border);
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .preview-row:hover { background: rgba(255, 255, 255, 0.06); border-color: var(--border-strong); }
  .preview-row::before { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 999px; background: var(--muted); }
  .preview-row.q-4k::before { background: #a855f7; }
  .preview-row.q-1080::before { background: #00a8e1; }
  .preview-row.q-720::before { background: #22c55e; }
  .preview-row .pv-name { font-weight: 760; font-size: 0.94rem; color: var(--text); letter-spacing: -0.01em; white-space: nowrap; }
  .preview-row .pv-meta { display: grid; gap: 2px; min-width: 0; }
  .preview-row .pv-heading { font-size: 0.84rem; font-weight: 620; color: #dbe6f1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .preview-row .pv-title { font-size: 0.79rem; color: var(--muted); }
  .preview-caption { font-size: 0.8rem; color: var(--muted); margin: 2px 0 0; }
  .preview-legend { display: flex; flex-wrap: wrap; gap: 8px 18px; font-size: 0.78rem; color: var(--muted); margin: 2px 0 0; }
  .preview-legend span { display: inline-flex; align-items: center; gap: 5px; }
  .preview-legend b { color: var(--text); font-weight: 700; }

  /* ---- Horizontal rows (Prime Video channels / posters) ---- */
  .row-scroll {
    display: flex; gap: 14px; overflow-x: auto; padding: 4px 2px 12px;
    scroll-snap-type: x mandatory; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.2) transparent;
  }
  .tile {
    position: relative; overflow: hidden;
    flex: 0 0 198px; aspect-ratio: 16 / 9; border-radius: 14px;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
    font-weight: 760; font-size: 1.04rem; letter-spacing: -0.01em;
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 8px 20px rgba(0, 0, 0, 0.35);
    scroll-snap-align: start; color: #fff; text-decoration: none;
    transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
  }
  .tile small { font-size: 0.66rem; font-weight: 650; text-transform: uppercase; letter-spacing: 0.12em; opacity: 0.68; }
  .tile:hover { transform: translateY(-3px) scale(1.02); border-color: rgba(255, 255, 255, 0.36); color: #fff; }
  .tile.netflix { background: linear-gradient(135deg, #1b0507, #4a0a10); color: #ff444f; }
  .tile.disney { background: linear-gradient(135deg, #071936, #143773); color: #dbeafe; }
  .tile.prime { background: linear-gradient(135deg, #002336, #004c73); color: #38c5ff; }
  .tile.max { background: linear-gradient(135deg, #130833, #2f147a); color: #c4b5fd; }
  .tile.apple { background: linear-gradient(135deg, #0a0a0c, #222328); color: #f5f5f7; border-color: rgba(255,255,255,0.26); }
  .tile.paramount { background: linear-gradient(135deg, #001847, #003cb3); color: #bfdbfe; }
  .tile.crunchyroll { background: linear-gradient(135deg, #2d1200, #662e00); color: #ff8c3a; }

  .poster { flex: 0 0 152px; scroll-snap-align: start; text-decoration: none; }
  .poster img {
    width: 152px; aspect-ratio: 2 / 3; object-fit: cover; border-radius: 12px;
    border: 1px solid rgba(255, 255, 255, 0.12); display: block;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45);
    transition: transform 0.18s ease, border-color 0.18s ease;
  }
  .poster:hover img { transform: translateY(-3px) scale(1.03); border-color: rgba(0, 168, 225, 0.5); }
  .poster .p-title {
    margin-top: 9px; font-size: 0.82rem; font-weight: 560; color: #c8d3df;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }

  /* ---- URL box / code / status ---- */
  .urlbox {
    width: 100%; padding: 12px 15px; background: rgba(12, 19, 28, 0.9);
    border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 12px;
    color: #5cd3ff; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.84rem; word-break: break-all;
  }
  pre {
    background: rgba(10, 16, 24, 0.92); border: 1px solid var(--border); border-radius: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.8rem; line-height: 1.55; padding: 15px; overflow: auto; max-height: 360px; margin: 12px 0 0;
    color: #c8d6e5;
  }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #b5e7ff; background: rgba(0, 168, 225, 0.1); padding: 1px 6px; border-radius: 6px; font-size: 0.86em; }
  pre code { background: none; padding: 0; color: inherit; }

  /* ---- Forms ---- */
  input[type="text"], input[type="password"], input[type="url"], input[type="number"], select {
    width: 100%; padding: 11px 14px; border-radius: 11px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: var(--navy); color: var(--text); font-size: 0.94rem;
    outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  input:focus, select:focus {
    border-color: var(--accent); box-shadow: 0 0 0 3px rgba(0, 168, 225, 0.24);
  }
  label.field { display: block; font-size: 0.85rem; font-weight: 560; color: var(--muted); margin-bottom: 6px; }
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
    border-left: 3px solid var(--accent); padding: 2px 0 2px 13px; margin: 12px 0;
  }
  .note.warn { border-left-color: var(--warn); }
  .step {
    display: inline-flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; border-radius: 999px; background: var(--accent);
    color: #fff; font-weight: 700; font-size: 0.9rem; margin-right: 10px; vertical-align: middle;
  }

  footer {
    border-top: 1px solid rgba(255, 255, 255, 0.07);
    padding: 28px 22px 44px; color: var(--subtle); font-size: 0.83rem;
  }
  footer .inner { max-width: 1120px; margin: 0 auto; }

  @media (max-width: 680px) {
    .nav-links { gap: 4px; }
    .nav-links a { padding: 6px 9px; font-size: 0.84rem; }
    .hero { padding: 54px 18px 38px; }
    .tile { flex-basis: 158px; }
    .quality-grid { grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: 8px; }
    .q-card { padding: 12px; }
    .q-card .q-res { font-size: 1.16rem; }
    .preview-row { grid-template-columns: 1fr; gap: 4px; }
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

function previewRow(cls, name, heading, title) {
  return `<div class="preview-row ${cls}">
    <span class="pv-name">${name}</span>
    <span class="pv-meta"><span class="pv-heading">${heading}</span><span class="pv-title">${title}</span></span>
  </div>`;
}

/**
 * Quality showcase: a responsive grid of resolution badges plus a Stremio-style
 * preview of how the redesigned stream labels read. Shared by the landing page
 * and the configurator so the design stays consistent.
 */
export function renderQualityShowcase({ preview = true } = {}) {
  const cards = QUALITY_TIERS.map(
    (t) => `<div class="q-card ${t.cls}">
      <div class="q-top"><span class="q-dot" aria-hidden="true">${t.emoji}</span><span class="q-badge">${t.tier}</span></div>
      <span class="q-res">${t.res}</span>
      <span class="q-tier">${t.detail}</span>
    </div>`,
  ).join('');
  const previewHtml = preview
    ? `<div class="stream-preview" role="img" aria-label="Ejemplo de cómo se ven las etiquetas en Stremio">
        ${previewRow('q-4k', '🟣 4K · UHD · HLS', '🎬 Dune: Part Two (2024)', '📝 Subtitulado  ·  💬 Sub ES/EN  ·  💾 ≈ 8.2 GB  ·  ✓ Directo')}
        ${previewRow('q-1080', '🔵 1080p · FHD · HLS', '🎬 Fight Club (1999)', '🇲🇽 Latino  ·  💬 Sub ES  ·  💾 ≈ 1.40 GB  ·  ✓ Directo')}
        ${previewRow('q-720', '🟢 ~720p · HD · MP4', '📺 Breaking Bad · S01E01 — Pilot', '🇪🇸 Castellano  ·  💾 700.0 MB  ·  ✓ Directo')}
      </div>
      <p class="preview-legend"><span><b>~</b> calidad estimada (según el proveedor)</span><span><b>≈</b> peso aproximado</span><span><b>💬 Sub</b> pistas integradas</span><span><b>✓ Directo</b> verificado en vivo</span></p>
      <p class="preview-caption">Así se leen en Stremio: resolución, tier y formato a la izquierda; título, idioma, subtítulos, peso y verificación a la derecha. Solo el 4K muestra su fuente; el resto sigue sin proveedor. Funciona en TV, celular, PC y laptop.</p>`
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
