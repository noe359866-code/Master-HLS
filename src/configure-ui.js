// Scoped to the configurator: unified obsidian & Prime-blue glass aesthetic.
export const CONFIGURE_CSS = `
  .setup {
    --bg: #04060a; --navy: #0e1621; --surface: rgba(255, 255, 255, 0.038);
    --text: #f5f7fa; --muted: #93a5b8; --border: rgba(255, 255, 255, 0.1);
    --accent: #00a8e1; --accent-hover: #29beff; --subtle: #788a9d;
    background:
      radial-gradient(960px 460px at 8% -4%, rgba(0, 168, 225, 0.12), transparent 60%),
      radial-gradient(740px 400px at 95% 6%, rgba(56, 189, 248, 0.08), transparent 58%),
      var(--bg);
    color: var(--text);
  }
  .setup :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  .setup [hidden] { display: none !important; }
  .setup a, .setup button, .setup input, .setup select { -webkit-tap-highlight-color: transparent; }
  .setup button, .setup input, .setup select { font-family: inherit; }
  .setup .nav { background: rgba(6, 10, 16, 0.78); border-color: rgba(255, 255, 255, 0.08); }
  .setup .nav-inner, .setup footer .inner { max-width: 1248px; padding-inline: 28px; }
  .setup .nav-inner { min-height: 66px; }
  .setup .logo { display: flex; gap: 0; }
  .setup .logo-img { margin-right: 10px; }
  .setup .nav-links { justify-content: center; }
  .setup .nav-links a.active { color: var(--text); background: rgba(0, 168, 225, 0.14); }
  .setup .nav-cta { border: 1px solid rgba(0, 168, 225, 0.45); color: #fff; background: linear-gradient(135deg, var(--accent), #008cc2); border-radius: 999px; }
  .setup .nav-cta:hover { filter: brightness(1.08); }
  .setup-shell { max-width: 1248px; margin-inline: auto; padding: 28px 28px 68px; }
  .setup-hero {
    display: grid; align-items: center; position: relative; isolation: isolate;
    min-height: 276px; overflow: hidden; padding: clamp(30px, 3.2vw, 46px) clamp(28px, 5vw, 62px);
    border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 24px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 22px 54px rgba(0, 0, 0, 0.5);
    background:
      linear-gradient(96deg, rgba(6, 10, 16, 0.96) 6%, rgba(8, 15, 25, 0.88) 42%, rgba(10, 20, 34, 0.58) 72%, rgba(0, 168, 225, 0.12) 100%),
      url('/assets/configure-cinema.webp') right 53% / cover no-repeat, #0b131e;
  }
  .setup-hero::after { content: ''; position: absolute; z-index: -1; inset: 0; background: linear-gradient(0deg, rgba(4, 6, 10, 0.55), transparent 48%); }
  .setup-kicker { display: flex; align-items: center; gap: 9px; color: #7cdbff; margin: 0 0 14px; font-size: .72rem; font-weight: 740; letter-spacing: .16em; text-transform: uppercase; }
  .setup-kicker::before { content: ''; width: 18px; height: 2px; border-radius: 99px; background: var(--accent); box-shadow: 0 0 10px var(--accent); }
  .setup-hero h1 { max-width: 640px; margin: 0 0 13px; font-size: clamp(2.35rem, 4.8vw, 4.15rem); line-height: 1.02; letter-spacing: -.05em; text-wrap: balance; -webkit-text-fill-color: initial; background: none; color: #fff; }
  .setup-hero h1 span { color: var(--accent); }
  .setup-hero p:last-of-type { max-width: 490px; margin: 0; color: #b7c8da; font-size: 1.01rem; }
  .setup-hero .hero-mark { position: absolute; right: 26px; bottom: 20px; color: rgba(255, 255, 255, 0.55); font: 650 .66rem ui-monospace, monospace; letter-spacing: .16em; }
  .setup-path { display: flex; gap: 8px 18px; flex-wrap: wrap; margin: 22px 0; }
  .setup-path a {
    display: inline-flex; align-items: center; gap: 8px; padding: 7px 14px;
    border-radius: 999px; border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.03);
    font-size: .8rem; font-weight: 600; color: var(--muted);
    transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
  }
  .setup-path a:hover, .setup-path a:first-child { color: var(--text); border-color: rgba(0, 168, 225, 0.35); background: rgba(0, 168, 225, 0.08); }
  .setup-path span { font: 700 .7rem ui-monospace, monospace; color: var(--accent); }
  .setup-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(304px, 356px); align-items: start; gap: 22px; }
  .setup-panels { display: grid; gap: 18px; min-width: 0; }
  .setup-panel {
    scroll-margin-top: 86px; padding: clamp(20px, 3vw, 28px);
    border: 1px solid var(--border); border-radius: 20px;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.048), rgba(255, 255, 255, 0.022));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 12px 32px rgba(0, 0, 0, 0.28);
    backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
  }
  .setup-panel h2 { margin: 0; font-size: clamp(1.24rem, 2.8vw, 1.5rem); letter-spacing: -.03em; line-height: 1.2; color: var(--text); }
  .setup-panel p { font-size: .89rem; color: var(--muted); }
  .setup-panel .section-copy { margin: 4px 0 0; }
  .setup-heading { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 20px; }
  .setup-index {
    display: inline-grid; place-items: center; flex: 0 0 38px; height: 38px; width: 38px;
    border: 1px solid rgba(0, 168, 225, 0.34); background: rgba(0, 168, 225, 0.12);
    color: #7cdbff; border-radius: 11px; font: 700 .76rem ui-monospace, monospace;
  }
  .setup-icon { width: 19px; height: 19px; flex: 0 0 auto; }
  .setup label.field { color: #dce6f0; font-size: .83rem; font-weight: 630; padding: 0; margin: 0 0 8px; }

  .setup .form-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); gap: 12px; }
  .setup .checks { grid-template-columns: repeat(auto-fit, minmax(min(100%, 176px), 1fr)); gap: 8px; }
  .setup input:is([type=password], [type=url], [type=number]), .setup select {
    min-width: 0; border-color: rgba(255, 255, 255, 0.13); background: rgba(10, 16, 24, 0.9); min-height: 43px;
  }
  .setup input[type=checkbox] { accent-color: var(--accent); margin: 0; }
  .setup .divider { margin: 16px 0; }
  .limits-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; margin-top: 13px; }
  .limit-tile {
    display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 6px 10px;
    padding: 12px 14px; border-radius: 13px;
    background: rgba(10, 16, 24, 0.72); border: 1px solid rgba(255, 255, 255, 0.09);
  }
  .limit-tile .field { margin: 0 !important; }
  .limit-tile small { display: block; margin-top: 2px; color: var(--subtle); font-size: .73rem; }
  .limit-stepper {
    display: flex; height: 36px; border: 1px solid rgba(255, 255, 255, 0.15);
    border-radius: 10px; background: rgba(255, 255, 255, 0.04); overflow: hidden;
  }
  .limit-stepper button { border: 0; background: none; color: var(--text); font-size: 1.05rem; cursor: pointer; min-width: 34px; transition: background 0.14s ease; }
  .limit-stepper button[aria-disabled="true"] { color: rgba(255, 255, 255, 0.25); cursor: default; }
  .limit-stepper button:not([aria-disabled="true"]):hover { background: rgba(0, 168, 225, 0.2); }
  .setup .limit-stepper input { width: 3.3em; min-height: 34px; padding: 0; border: 0; border-radius: 0; appearance: textfield; background: none; text-align: center; font-variant-numeric: tabular-nums; font-weight: 650; }
  .limit-stepper input::-webkit-inner-spin-button, .limit-stepper input::-webkit-outer-spin-button { appearance: none; margin: 0; }
  .setup-help { margin: 11px 0 0; color: var(--subtle); }
  .quality-block { margin-top: 22px; padding-top: 20px; border-top: 1px solid var(--border); }
  .quality-block > .field { margin-bottom: 12px; }
  .setup .preview-row { background: rgba(10, 16, 24, 0.72); border-color: rgba(255, 255, 255, 0.09); }
  .setup .preview-row .pv-name { color: var(--text); }
  .setup .preview-caption, .setup .preview-legend { color: var(--muted); }
  .setup .preview-legend b { color: #7cdbff; }

  .setup .check {
    padding: 9px 11px; min-height: 41px; border: 1px solid rgba(255, 255, 255, 0.1);
    background: rgba(10, 16, 24, 0.68); border-radius: 11px; font-size: .85rem;
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .setup .check:hover { border-color: rgba(255, 255, 255, 0.2); }
  .setup .check:has(input:checked) { border-color: rgba(0, 168, 225, 0.45); background: rgba(0, 168, 225, 0.07); }
  .setup .note { border-color: var(--accent); color: #b8c9d9; }
  .setup .note.warn { border-color: #f59e0b; color: #fde68a; }
  .catalog-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 216px), 1fr)); gap: 14px 18px; margin: 0 0 17px; }
  .catalog-controls .field { margin: 0 0 7px; font-size: .79rem; color: #d6e2ee; }
  .setup .catalog-types { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
  .catalog-presets {
    display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; padding: 3px;
    border: 1px solid rgba(255, 255, 255, 0.11); border-radius: 11px; background: rgba(10, 16, 24, 0.85);
  }
  .catalog-presets button {
    min-width: 0; min-height: 36px; padding: 4px; color: var(--muted); background: transparent;
    border: 1px solid transparent; border-radius: 8px; font-size: .76rem; font-weight: 650; cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .catalog-presets button:hover { background: rgba(255, 255, 255, 0.06); color: var(--text); }
  .catalog-presets button[aria-pressed="true"] { border-color: rgba(0, 168, 225, 0.45); color: #fff; background: rgba(0, 168, 225, 0.2); }
  .catalog-fold { background: rgba(10, 16, 24, 0.65); border: 1px solid var(--border); border-radius: 14px; margin-top: 9px; overflow: hidden; }
  .catalog-fold > summary { display: grid; grid-template-columns: minmax(0, 1fr) auto 12px; align-items: center; gap: 10px; list-style: none; cursor: pointer; padding: 13px 15px; }
  .catalog-fold > summary::-webkit-details-marker { display: none; }
  .catalog-fold > summary::after { content: ''; width: 6px; height: 6px; border-right: 1.5px solid var(--subtle); border-bottom: 1.5px solid var(--subtle); transform: rotate(-45deg); transition: transform 0.16s ease; }
  .catalog-fold[open] > summary::after { transform: rotate(45deg); }
  .catalog-fold > summary:hover .catalog-group-label strong { color: var(--accent); }
  .catalog-group-label strong, .catalog-group-label small { display: block; }
  .catalog-group-label strong { font-size: .91rem; font-weight: 680; transition: color 0.14s ease; }
  .catalog-group-label small { margin-top: 3px; font-size: .76rem; color: var(--subtle); }
  .catalog-fold .group-count {
    border: 1px solid rgba(0, 168, 225, 0.3); border-radius: 99px;
    background: rgba(0, 168, 225, 0.1); color: #7cdbff;
    padding: 2px 9px; font-size: .73rem; font-weight: 650; font-variant-numeric: tabular-nums;
  }
  .catalog-fold .catalog-body { padding: 0 14px 11px; }
  .catalog-body .check small { display: block; color: var(--subtle); font-size: .71rem; }
  .catalog-body .check:has(input:disabled) { opacity: .55; cursor: default; border-color: rgba(255, 255, 255, 0.07); }
  .catalog-fold .mini-actions { display: flex; gap: 14px; justify-content: flex-end; padding-top: 7px; }
  .catalog-text-btn { min-height: 32px; border: 0; padding: 0 2px; background: none; color: var(--accent); font-size: .76rem; font-weight: 600; cursor: pointer; }
  .catalog-text-btn:hover { text-decoration: underline; }
  .setup-install {
    position: sticky; top: 88px; min-width: 0;
    background: linear-gradient(158deg, rgba(0, 168, 225, 0.13) 0%, rgba(12, 20, 31, 0.92) 48%, rgba(8, 12, 18, 0.96) 100%);
    border-color: rgba(0, 168, 225, 0.34);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1), 0 18px 46px rgba(0, 0, 0, 0.48);
  }
  .setup-install .setup-kicker { margin-bottom: 9px; font-size: .7rem; letter-spacing: .14em; }
  .setup-install h2 { margin: 0 0 6px; font-size: 1.46rem; }
  .setup-summary { display: grid; gap: 10px; padding: 14px 0; margin: 15px 0; border-block: 1px solid rgba(255, 255, 255, 0.1); }
  .setup-summary > div { display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; }
  .setup-summary dt { color: #b7c7d8; font-size: .82rem; display: flex; align-items: center; gap: 8px; }
  .setup-summary .setup-icon { color: var(--accent); width: 15px; height: 15px; }
  .setup-summary dd { margin: 0; text-align: right; color: var(--text); font-weight: 660; font-size: .82rem; }
  .setup-install .field, .setup-help > a { display: inline-flex; gap: 6px; align-items: center; }
  .setup-install .field .setup-icon, .setup-help .setup-icon { width: 14px; height: 14px; }
  .setup-install .urlbox {
    display: block; width: 100%; min-height: 40px; padding: 10px 12px;
    font: .76rem ui-monospace, monospace; background: rgba(4, 7, 12, 0.9);
    color: #7cdbff; border: 1px solid rgba(0, 168, 225, 0.25); border-radius: 10px; text-overflow: ellipsis;
  }
  .setup-install .btn { min-height: 42px; border-radius: 11px; padding: 9px 14px; font-size: .86rem; font-weight: 680; }
  .setup-install .btn-primary { width: 100%; margin: 12px 0 8px; background: linear-gradient(135deg, var(--accent), #008cc2); color: #fff; }
  .setup-install .btn-primary:hover { background: linear-gradient(135deg, var(--accent-hover), var(--accent)); }
  .install-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .setup-install .btn-glass { background: rgba(255, 255, 255, 0.06); border-color: rgba(255, 255, 255, 0.14); }
  .setup-install .btn-glass:hover { background: rgba(255, 255, 255, 0.12); border-color: rgba(255, 255, 255, 0.24); }
  .setup-install .install-help { font-size: .77rem; color: var(--muted); margin: 12px 0 0; }
  .setup-noscript { padding: 12px; color: #7cdbff; }
  .setup footer { padding: 24px 0; }
  @media (max-width: 960px) {
    .setup-layout { grid-template-columns: minmax(0, 1fr) minmax(250px, 300px); }
    .limit-tile { grid-template-columns: 1fr; }
    .limit-stepper { justify-self: start; }
  }
  @media (max-width: 740px) {
    .setup .nav-inner, .setup footer .inner { padding-inline: 16px; }
    .setup .nav-inner { justify-content: space-between; min-height: 58px; gap: 12px; }
    .setup .nav-links { display: none; }
    .setup-shell { padding: 16px 14px 42px; }
    .setup-hero { min-height: 228px; border-radius: 18px; background-position: center, 64% center; }
    .setup-hero h1 { max-width: 400px; }
    .setup-hero .hero-mark { display: none; }
    .setup-layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
    .setup-install { position: static; }
    .setup-panel { scroll-margin-top: 72px; }
  }
  @media (max-width: 420px) {
    .setup-path { gap: 4px 10px; margin-block: 14px; }
    .setup-hero { padding: 24px 20px; }
    .setup #metadatos .form-grid { grid-template-columns: 1fr; }
  }
  @media (prefers-reduced-motion: reduce) {
    html:has(.setup) { scroll-behavior: auto; }
    .setup *, .setup *::before, .setup *::after { transition: none !important; }
  }
`;
