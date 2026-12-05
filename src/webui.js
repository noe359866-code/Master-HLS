/**
 * Shared design system for the web UI — Apple TV+ × Netflix × Paramount+ × Prime Video.
 *
 * Pure obsidian cinema canvas (#040508) layered with Prime Video cyan (#00a8e1),
 * Paramount+ cobalt (#0064ff), Netflix crimson rim lighting (#e50914), and
 * Apple TV+ specular frosted glass surfaces with crisp hairline borders.
 */

export const ACCENT = '#00a8e1';

/** Community Discord invite, linked from the nav, footer and install CTAs. */
export const DISCORD_URL = 'https://discord.gg/F3afWuze5';

export const WEB_CSS = `
  :root {
    color-scheme: dark;
    --bg: #040508;
    --bg-elevated: #0a0e16;
    --navy: #0e1621;
    --surface: rgba(255, 255, 255, 0.042);
    --surface-hover: rgba(255, 255, 255, 0.075);
    --border: rgba(255, 255, 255, 0.095);
    --border-strong: rgba(255, 255, 255, 0.18);
    --text: #f5f7fa;
    --muted: #93a4b6;
    --subtle: #6e7f91;
    --accent: #00a8e1;
    --accent-cobalt: #0064ff;
    --accent-crimson: #e50914;
    --accent-hover: #29beff;
    --accent-glow: rgba(0, 168, 225, 0.3);
    --success: #22c55e;
    --warn: #f59e0b;
    --radius: 20px;
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background:
      radial-gradient(1040px 520px at 14% -8%, rgba(0, 100, 255, 0.14), transparent 60%),
      radial-gradient(820px 440px at 88% -2%, rgba(0, 168, 225, 0.11), transparent 58%),
      radial-gradient(620px 380px at 52% 18%, rgba(229, 9, 20, 0.05), transparent 65%),
      var(--bg);
    color: var(--text);
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  a { color: var(--accent); text-decoration: none; transition: color 0.16s ease; }
  a:hover { color: var(--accent-hover); }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

  /* ---- Sticky frosted nav (Apple TV+ / Paramount+ bar) ---- */
  .nav {
    position: sticky; top: 0; z-index: 50;
    backdrop-filter: saturate(190%) blur(26px);
    -webkit-backdrop-filter: saturate(190%) blur(26px);
    background: rgba(5, 7, 12, 0.74);
    border-bottom: 1px solid rgba(255, 255, 255, 0.085);
  }
  .nav-inner {
    max-width: 1180px; margin: 0 auto; padding: 13px 24px;
    display: flex; align-items: center; gap: 26px;
  }
  .logo {
    display: inline-flex; align-items: center; gap: 10px;
    font-size: 1.16rem; font-weight: 780; letter-spacing: -0.03em;
    color: var(--text); white-space: nowrap;
  }
  .logo:hover { color: var(--text); }
  .logo .plus { color: var(--accent); }
  .logo-img {
    width: 30px; height: 30px; border-radius: 9px; object-fit: cover;
    box-shadow: 0 3px 14px rgba(0, 168, 225, 0.28);
  }
  .nav-links { display: flex; gap: 6px; flex: 1; }
  .nav-links a {
    color: var(--muted); font-size: 0.89rem; font-weight: 560;
    padding: 7px 14px; border-radius: 999px; transition: color 0.16s ease, background 0.16s ease;
  }
  .nav-links a:hover { color: var(--text); background: rgba(255, 255, 255, 0.06); }
  .nav-links a.active { color: var(--text); background: rgba(255, 255, 255, 0.11); }
  .nav-cta {
    background: #ffffff;
    color: #05070c; font-weight: 700; font-size: 0.85rem;
    padding: 8px 18px; border-radius: 999px; white-space: nowrap;
    box-shadow: 0 4px 18px rgba(255, 255, 255, 0.16);
    transition: transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  }
  .nav-cta:hover { transform: translateY(-1px); background: #eaf7ff; box-shadow: 0 6px 24px rgba(0, 168, 225, 0.34); color: #05070c; }

  /* ---- Hero (Apple TV+ cinema stage × Netflix vignette × Paramount spotlight) ---- */
  .hero {
    position: relative; overflow: hidden;
    background:
      linear-gradient(180deg, rgba(4, 5, 8, 0.42) 0%, rgba(4, 5, 8, 0.88) 78%, var(--bg) 100%),
      linear-gradient(96deg, rgba(4, 5, 8, 0.92) 8%, rgba(4, 5, 8, 0.56) 52%, rgba(4, 5, 8, 0.36) 100%),
      radial-gradient(960px 520px at 80% 10%, rgba(0, 100, 255, 0.25), transparent 62%),
      radial-gradient(640px 400px at 14% 25%, rgba(229, 9, 20, 0.12), transparent 65%),
      url('/assets/hero.jpg') center / cover no-repeat,
      linear-gradient(180deg, #0b1320 0%, #040508 82%);
    padding: 88px 24px 62px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.075);
  }
  .hero-inner { max-width: 1180px; margin: 0 auto; position: relative; z-index: 1; }
  .eyebrow {
    display: inline-flex; align-items: center; gap: 9px;
    padding: 6px 14px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.075); border: 1px solid rgba(255, 255, 255, 0.16);
    backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
    text-transform: uppercase; letter-spacing: 0.14em; font-size: 0.7rem;
    font-weight: 720; color: #dbeafe; margin-bottom: 20px;
  }
  .eyebrow-dot {
    width: 7px; height: 7px; border-radius: 999px; background: var(--accent);
    box-shadow: 0 0 12px var(--accent);
  }
  h1 {
    margin: 0 0 16px; font-size: clamp(2.55rem, 5.8vw, 4.45rem);
    font-weight: 800; letter-spacing: -0.04em; line-height: 1.02;
    background: linear-gradient(180deg, #ffffff 35%, #c5d4e6 100%);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    background-clip: text;
    text-wrap: balance;
  }
  .hero p.lead { color: #b7c6d7; font-size: clamp(1.03rem, 1.8vw, 1.18rem); max-width: 650px; margin: 0 0 30px; line-height: 1.55; }
  .hero.compact { padding: 56px 24px 36px; }
  .hero.compact h1 { font-size: clamp(1.9rem, 4.5vw, 2.8rem); }

  /* ---- Layout ---- */
  .wrap { max-width: 1180px; margin: 0 auto; padding: 44px 24px 78px; display: grid; gap: 40px; }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(265px, 1fr)); gap: 18px; }
  section > h2, .card h2 {
    margin: 0 0 6px; font-size: 1.44rem; font-weight: 760; letter-spacing: -0.028em; color: var(--text);
  }
  .section-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 8px 18px; margin-bottom: 18px; }
  .section-head h2 { margin: 0; }
  .section-sub { color: var(--muted); margin: 0 0 18px; font-size: 0.96rem; }
  .section-head .section-sub { margin: 4px 0 0; }
  p { margin: 0 0 12px; color: var(--muted); }
  .card p:last-child { margin-bottom: 0; }

  /* ---- Frosted glass cards ---- */
  .card {
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.022));
    border: 1px solid var(--border);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 16px 40px rgba(0, 0, 0, 0.34);
    border-radius: var(--radius);
    padding: 25px;
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    transition: border-color 0.22s ease, transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.22s ease;
  }
  .feature-card:hover {
    border-color: rgba(0, 168, 225, 0.38);
    transform: translateY(-3px);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 22px 48px rgba(0, 0, 0, 0.45);
  }
  .card-icon {
    width: 40px; height: 40px; border-radius: 12px; margin-bottom: 15px;
    display: inline-grid; place-items: center;
    background: linear-gradient(135deg, rgba(0, 168, 225, 0.18), rgba(0, 100, 255, 0.12));
    border: 1px solid rgba(0, 168, 225, 0.32);
    color: #8ee0ff;
  }
  .card-icon svg { width: 19px; height: 19px; }

  /* ---- Buttons (Apple TV+ solid white & Prime/Paramount luminous gradient) ---- */
  .row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    padding: 13px 25px; border-radius: 999px; border: 0; cursor: pointer;
    font-weight: 680; font-size: 0.95rem; text-decoration: none; letter-spacing: -0.01em;
    transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
  }
  .btn:hover { transform: translateY(-1px); }
  .btn-primary {
    background: linear-gradient(135deg, #00a8e1 0%, #0064ff 100%);
    color: #fff;
    box-shadow: 0 10px 28px rgba(0, 132, 255, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  }
  .btn-primary:hover {
    background: linear-gradient(135deg, #22bcff 0%, #1677ff 100%);
    box-shadow: 0 12px 34px rgba(0, 168, 225, 0.44), inset 0 1px 0 rgba(255, 255, 255, 0.32);
    color: #fff;
  }
  .btn-cinema {
    background: #ffffff;
    color: #05070c;
    box-shadow: 0 10px 26px rgba(255, 255, 255, 0.18);
  }
  .btn-cinema:hover { background: #eaf7ff; color: #05070c; box-shadow: 0 12px 30px rgba(0, 168, 225, 0.3); }
  .btn-glass {
    background: rgba(255, 255, 255, 0.085); color: var(--text);
    border: 1px solid rgba(255, 255, 255, 0.16);
    backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  }
  .btn-glass:hover { background: rgba(255, 255, 255, 0.15); border-color: rgba(255, 255, 255, 0.3); color: #fff; }
  .btn-discord {
    background: #5865F2;
    color: #fff;
    box-shadow: 0 10px 28px rgba(88, 101, 242, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  }
  .btn-discord:hover {
    background: #4752c4;
    box-shadow: 0 12px 34px rgba(88, 101, 242, 0.44), inset 0 1px 0 rgba(255, 255, 255, 0.32);
    color: #fff;
  }
  .btn-discord svg { width: 20px; height: 20px; flex: 0 0 auto; }

  /* ---- Chips / KPI bar ---- */
  .chips { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 22px; }
  .chip {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 0.81rem; font-weight: 590; padding: 6px 13px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.068); border: 1px solid rgba(255, 255, 255, 0.13);
    color: #e6eef6; backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
  }
  .chip.active { border-color: rgba(0, 168, 225, 0.45); background: rgba(0, 168, 225, 0.12); color: #b5ebff; }
  .chip.optional { border-color: rgba(255, 255, 255, 0.2); background: rgba(255, 255, 255, 0.05); color: #cbd8e6; }
  .chip.warn { border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; background: rgba(245, 158, 11, 0.09); }
  .kpi-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 14px 0 6px; }
  .kpi-pill {
    padding: 12px 15px; border-radius: 14px;
    background: rgba(255, 255, 255, 0.036); border: 1px solid var(--border);
  }
  .kpi-pill span { display: block; font-size: 0.71rem; text-transform: uppercase; letter-spacing: 0.09em; color: var(--subtle); font-weight: 660; }
  .kpi-pill strong { display: block; margin-top: 3px; font-size: 1.22rem; font-weight: 760; color: var(--text); font-variant-numeric: tabular-nums; }

  /* ---- Quality tiers (4K / 2K / 1080p / 720p / 480p / 360p) ---- */
  .quality-showcase { display: grid; gap: 16px; }
  .quality-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(126px, 1fr)); gap: 11px; }
  .q-card {
    position: relative; overflow: hidden; display: flex; flex-direction: column; gap: 4px;
    padding: 15px 15px 14px; border-radius: 16px; border: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.036);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
    transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.18s ease, box-shadow 0.18s ease;
  }
  .q-card::after {
    content: ''; position: absolute; left: 12px; right: 12px; top: 0; height: 2px; border-radius: 999px; opacity: 0.85;
  }
  .q-card:hover { transform: translateY(-2px); }
  .q-card .q-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .q-card .q-dot { font-size: 0.92rem; line-height: 1; }
  .q-card .q-badge {
    font-size: 0.66rem; font-weight: 760; letter-spacing: 0.06em;
    padding: 2px 7px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.1); color: #e2e8f0;
  }
  .q-card .q-res { font-size: 1.44rem; font-weight: 800; letter-spacing: -0.03em; color: var(--text); line-height: 1.1; margin-top: 2px; }
  .q-card .q-tier { font-size: 0.74rem; font-weight: 600; color: var(--muted); }
  .q-card.q-4k { background: linear-gradient(155deg, rgba(168, 85, 247, 0.24), rgba(124, 58, 237, 0.04)); border-color: rgba(168, 85, 247, 0.45); }
  .q-card.q-4k::after { background: #a855f7; }
  .q-card.q-2k { background: linear-gradient(155deg, rgba(139, 92, 246, 0.22), rgba(109, 40, 217, 0.04)); border-color: rgba(139, 92, 246, 0.4); }
  .q-card.q-2k::after { background: #8b5cf6; }
  .q-card.q-1080 { background: linear-gradient(155deg, rgba(0, 168, 225, 0.24), rgba(0, 100, 255, 0.05)); border-color: rgba(0, 168, 225, 0.48); }
  .q-card.q-1080::after { background: #00a8e1; }
  .q-card.q-720 { background: linear-gradient(155deg, rgba(34, 197, 94, 0.22), rgba(22, 163, 74, 0.04)); border-color: rgba(34, 197, 94, 0.4); }
  .q-card.q-720::after { background: #22c55e; }
  .q-card.q-480 { background: linear-gradient(155deg, rgba(234, 179, 8, 0.2), rgba(202, 138, 4, 0.04)); border-color: rgba(234, 179, 8, 0.4); }
  .q-card.q-480::after { background: #eab308; }
  .q-card.q-360 { background: linear-gradient(155deg, rgba(249, 115, 22, 0.2), rgba(234, 88, 12, 0.04)); border-color: rgba(249, 115, 22, 0.4); }
  .q-card.q-360::after { background: #f97316; }

  /* ---- Stremio-style label preview ---- */
  .stream-preview {
    display: grid; gap: 9px; padding: 13px;
    border-radius: 17px; border: 1px solid rgba(255, 255, 255, 0.09);
    background: rgba(7, 10, 16, 0.78);
  }
  .preview-row {
    position: relative; display: grid; grid-template-columns: minmax(170px, 230px) 1fr; align-items: center; gap: 6px 16px;
    padding: 13px 16px 13px 19px;
    border-radius: 12px; background: rgba(255, 255, 255, 0.042); border: 1px solid var(--border);
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .preview-row:hover { background: rgba(255, 255, 255, 0.068); border-color: var(--border-strong); }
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

  /* ---- Horizontal rows (Apple TV+ × Netflix × Paramount+ × Prime Video rails) ---- */
  .row-scroll {
    display: flex; gap: 15px; overflow-x: auto; padding: 6px 2px 14px;
    scroll-snap-type: x mandatory; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.22) transparent;
  }
  .tile {
    position: relative; overflow: hidden; isolation: isolate;
    flex: 0 0 218px; aspect-ratio: 16 / 9; border-radius: 16px;
    display: flex; flex-direction: column; align-items: flex-start; justify-content: flex-end; gap: 3px;
    padding: 16px 18px;
    font-weight: 800; font-size: 1.12rem; letter-spacing: -0.025em;
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 12px 28px rgba(0, 0, 0, 0.44);
    scroll-snap-align: start; color: #fff; text-decoration: none;
    transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.22s ease, box-shadow 0.22s ease;
  }
  .tile::before {
    content: ''; position: absolute; inset: 0; z-index: -1;
    background: radial-gradient(circle at 82% 20%, rgba(255, 255, 255, 0.18), transparent 58%);
    opacity: 0.7; transition: opacity 0.22s ease;
  }
  .tile::after {
    content: '4K · HD'; position: absolute; top: 12px; right: 13px;
    font-size: 0.61rem; font-weight: 750; letter-spacing: 0.08em;
    padding: 3px 7px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.18);
    color: rgba(255, 255, 255, 0.88);
  }
  .tile small { font-size: 0.65rem; font-weight: 660; text-transform: uppercase; letter-spacing: 0.13em; opacity: 0.72; }
  .tile:hover {
    transform: translateY(-4px) scale(1.025);
    border-color: rgba(255, 255, 255, 0.42);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 18px 38px rgba(0, 0, 0, 0.6);
    color: #fff;
  }
  .tile:hover::before { opacity: 1; }
  .tile.apple { background: linear-gradient(140deg, #0b0c10 0%, #1d2028 55%, #2f333d 100%); color: #ffffff; border-color: rgba(255,255,255,0.28); }
  .tile.netflix { background: linear-gradient(140deg, #160305 0%, #4b080e 60%, #8a0c16 100%); color: #ff525c; border-color: rgba(229, 9, 20, 0.38); }
  .tile.paramount { background: linear-gradient(140deg, #00143d 0%, #003cb3 62%, #0064ff 100%); color: #dbeafe; border-color: rgba(0, 100, 255, 0.44); }
  .tile.prime { background: linear-gradient(140deg, #001d2e 0%, #004e78 60%, #0082c8 100%); color: #5bd2ff; border-color: rgba(0, 168, 225, 0.44); }
  .tile.disney { background: linear-gradient(140deg, #06142e 0%, #12346d 60%, #1d54a8 100%); color: #dbeafe; }
  .tile.max { background: linear-gradient(140deg, #12062e 0%, #2d1274 60%, #4e22ba 100%); color: #ddd6fe; }
  .tile.crunchyroll { background: linear-gradient(140deg, #270e00 0%, #612600 60%, #993f00 100%); color: #ff9c52; }

  .poster { flex: 0 0 156px; scroll-snap-align: start; text-decoration: none; }
  .poster img {
    width: 156px; aspect-ratio: 2 / 3; object-fit: cover; border-radius: 13px;
    border: 1px solid rgba(255, 255, 255, 0.14); display: block;
    box-shadow: 0 12px 26px rgba(0, 0, 0, 0.48);
    transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .poster:hover img { transform: translateY(-4px) scale(1.035); border-color: rgba(0, 168, 225, 0.58); box-shadow: 0 16px 34px rgba(0, 0, 0, 0.65); }
  .poster .p-title {
    margin-top: 9px; font-size: 0.83rem; font-weight: 580; color: #d3dde8;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }

  /* ---- URL box / code / status ---- */
  .urlbox {
    width: 100%; padding: 13px 16px; background: rgba(10, 16, 24, 0.88);
    border: 1px solid rgba(255, 255, 255, 0.13); border-radius: 13px;
    color: #70d7ff; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.84rem; word-break: break-all;
  }
  pre {
    background: rgba(8, 13, 20, 0.92); border: 1px solid var(--border); border-radius: 14px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.8rem; line-height: 1.55; padding: 16px; overflow: auto; max-height: 360px; margin: 12px 0 0;
    color: #c8d6e5;
  }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #b5e7ff; background: rgba(0, 168, 225, 0.11); padding: 1px 6px; border-radius: 6px; font-size: 0.86em; }
  pre code { background: none; padding: 0; color: inherit; }

  /* ---- Forms ---- */
  input[type="text"], input[type="password"], input[type="url"], input[type="number"], select {
    width: 100%; padding: 11px 14px; border-radius: 12px;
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
    border-left: 3px solid var(--accent); padding: 3px 0 3px 13px; margin: 12px 0;
  }
  .note.warn { border-left-color: var(--warn); }
  .step {
    display: inline-flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; border-radius: 999px; background: var(--accent);
    color: #fff; font-weight: 700; font-size: 0.9rem; margin-right: 10px; vertical-align: middle;
  }

  footer {
    border-top: 1px solid rgba(255, 255, 255, 0.075);
    padding: 28px 24px 44px; color: var(--subtle); font-size: 0.83rem;
  }
  footer .inner { max-width: 1180px; margin: 0 auto; }
  footer a { color: var(--muted); font-weight: 600; }
  footer a:hover { color: #8ea2ff; }

  @media (max-width: 680px) {
    .nav-links { gap: 4px; }
    .nav-links a { padding: 6px 9px; font-size: 0.84rem; }
    .hero { padding: 56px 18px 40px; }
    .tile { flex-basis: 172px; }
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
        <a href="${DISCORD_URL}" target="_blank" rel="noopener">Discord</a>
      </div>
      <a class="nav-cta" href="${esc(installHref)}">Instalar</a>
    </div>
  </nav>`;
}

export function renderFooter(version) {
  return `<footer><div class="inner">
    Fanpelis${version ? ` v${esc(version)}` : ''} · Addon de Stremio · Streams directos sin API obligatoria · Catálogos opcionales vía TMDB (JustWatch).
    Este producto usa la API de TMDB de forma opcional y no está avalado ni certificado por TMDB.
    <a href="${DISCORD_URL}" target="_blank" rel="noopener">Únete a nuestro Discord</a>
  </div></footer>`;
}

/** Discord community call-to-action button (landing hero + configurator install panel). */
export function renderDiscordCta({ label = 'Únete a Discord', className = 'btn btn-discord' } = {}) {
  return `<a class="${className}" href="${DISCORD_URL}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.058a.082.082 0 0 0 .031.056 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.873-1.295 1.226-1.994a.076.076 0 0 0-.042-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .078-.011c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.007.128 12.3 12.3 0 0 1-1.873.891.077.077 0 0 0-.041.107c.36.698.772 1.363 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>${label}</a>`;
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

/** Apple TV+ × Netflix × Paramount+ × Prime Video channel tiles. */
export const PLATFORM_TILES = [
  { name: 'Apple TV+', cls: 'apple', sub: 'Originals' },
  { name: 'Netflix', cls: 'netflix', sub: 'Series & Cine' },
  { name: 'Paramount+', cls: 'paramount', sub: 'Spotlight' },
  { name: 'Prime Video', cls: 'prime', sub: 'Canales' },
  { name: 'Disney+', cls: 'disney', sub: 'Familia' },
  { name: 'Max', cls: 'max', sub: 'Estrenos' },
  { name: 'Crunchyroll', cls: 'crunchyroll', sub: 'Anime' },
];
