// Scoped to the stream-only configurator.
export const CONFIGURE_CSS = `
  .setup {
    --bg: #040508; --navy: #0e1621; --surface: rgba(255, 255, 255, 0.04);
    --text: #f5f7fa; --muted: #93a5b8; --border: rgba(255, 255, 255, 0.1);
    --accent: #00a8e1; --accent-cobalt: #0064ff; --accent-hover: #29beff; --subtle: #788a9d;
    background:
      radial-gradient(1040px 500px at 8% -4%, rgba(0, 100, 255, 0.14), transparent 60%),
      radial-gradient(760px 420px at 95% 4%, rgba(0, 168, 225, 0.1), transparent 58%),
      radial-gradient(560px 320px at 50% 14%, rgba(229, 9, 20, 0.05), transparent 64%),
      var(--bg);
    color: var(--text);
  }
  .setup :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  .setup [hidden] { display: none !important; }
  .setup a, .setup button, .setup input, .setup select { -webkit-tap-highlight-color: transparent; }
  .setup button, .setup input, .setup select { font-family: inherit; }
  .setup .nav { background: rgba(5, 7, 12, 0.78); border-color: rgba(255, 255, 255, 0.085); }
  .setup .nav-inner, .setup footer .inner { max-width: 1248px; padding-inline: 28px; }
  .setup .nav-inner { min-height: 66px; }
  .setup .logo { display: flex; gap: 0; }
  .setup .logo-img { margin-right: 10px; }
  .setup .nav-links { justify-content: center; }
  .setup .nav-links a.active { color: var(--text); background: rgba(255, 255, 255, 0.11); }
  .setup .nav-cta { border: 0; color: #05070c; background: #ffffff; border-radius: 999px; font-weight: 700; }
  .setup .nav-cta:hover { background: #eaf7ff; color: #05070c; }
  .setup-shell { max-width: 1248px; margin-inline: auto; padding: 28px 28px 72px; }
  .setup-hero {
    display: grid; align-items: center; position: relative; isolation: isolate;
    min-height: 284px; overflow: hidden; padding: clamp(32px, 3.4vw, 48px) clamp(28px, 5vw, 64px);
    border: 1px solid rgba(255, 255, 255, 0.13); border-radius: 26px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1), 0 26px 60px rgba(0, 0, 0, 0.56);
    background:
      linear-gradient(96deg, rgba(4, 6, 10, 0.96) 8%, rgba(7, 13, 24, 0.86) 44%, rgba(10, 20, 38, 0.55) 74%, rgba(0, 100, 255, 0.16) 100%),
      radial-gradient(640px 320px at 84% 18%, rgba(0, 168, 225, 0.18), transparent 60%),
      url('/assets/configure-cinema.webp') right 53% / cover no-repeat, #0b131e;
  }
  .setup-hero::after { content: ''; position: absolute; z-index: -1; inset: 0; background: linear-gradient(0deg, rgba(4, 5, 8, 0.62), transparent 50%); }
  .setup-kicker { display: flex; align-items: center; gap: 9px; color: #8be0ff; margin: 0 0 14px; font-size: .72rem; font-weight: 750; letter-spacing: .16em; text-transform: uppercase; }
  .setup-kicker::before { content: ''; width: 18px; height: 2px; border-radius: 99px; background: var(--accent); box-shadow: 0 0 10px var(--accent); }
  .setup-hero h1 { max-width: 650px; margin: 0 0 13px; font-size: clamp(2.4rem, 4.9vw, 4.25rem); line-height: 1.02; letter-spacing: -.05em; text-wrap: balance; -webkit-text-fill-color: initial; background: none; color: #fff; }
  .setup-hero h1 span { color: var(--accent); }
  .setup-hero p:last-of-type { max-width: 520px; margin: 0; color: #b8c9db; font-size: 1.01rem; }
  .setup-hero .hero-mark { position: absolute; right: 28px; bottom: 22px; color: rgba(255, 255, 255, 0.56); font: 650 .66rem ui-monospace, monospace; letter-spacing: .16em; }
  .setup-path { display: flex; gap: 8px 14px; flex-wrap: wrap; margin: 22px 0; }
  .setup-path a {
    display: inline-flex; align-items: center; gap: 8px; padding: 7px 15px;
    border-radius: 999px; border: 1px solid rgba(255, 255, 255, 0.09);
    background: rgba(255, 255, 255, 0.035);
    font-size: .8rem; font-weight: 600; color: var(--muted);
    transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
  }
  .setup-path a:hover, .setup-path a:first-child { color: var(--text); border-color: rgba(0, 168, 225, 0.38); background: rgba(0, 168, 225, 0.1); }
  .setup-path span { font: 700 .7rem ui-monospace, monospace; color: var(--accent); }
  .setup-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(310px, 366px); align-items: start; gap: 22px; }
  .setup-panels { display: grid; gap: 18px; min-width: 0; }
  .setup-panel {
    scroll-margin-top: 86px; padding: clamp(20px, 3vw, 28px);
    border: 1px solid var(--border); border-radius: 22px;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.022));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.075), 0 14px 36px rgba(0, 0, 0, 0.32);
    backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
  }
  .setup-panel h2 { margin: 0; font-size: clamp(1.24rem, 2.8vw, 1.52rem); letter-spacing: -.03em; line-height: 1.2; color: var(--text); display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .setup-panel p { font-size: .89rem; color: var(--muted); }
  .setup-panel .section-copy { margin: 5px 0 0; }
  .setup-heading { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 20px; }
  .setup-index {
    display: inline-grid; place-items: center; flex: 0 0 38px; height: 38px; width: 38px;
    border: 1px solid rgba(0, 168, 225, 0.36); background: linear-gradient(135deg, rgba(0, 168, 225, 0.16), rgba(0, 100, 255, 0.12));
    color: #8be0ff; border-radius: 12px; font: 700 .76rem ui-monospace, monospace;
  }
  .setup-icon { width: 19px; height: 19px; flex: 0 0 auto; }
  .optional-pill {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 3px 10px; border-radius: 999px;
    background: rgba(0, 168, 225, 0.12); border: 1px solid rgba(0, 168, 225, 0.32);
    color: #8be0ff; font-size: .68rem; font-weight: 720; letter-spacing: .06em; text-transform: uppercase;
  }
  .metadata-banner {
    display: flex; align-items: flex-start; gap: 12px;
    padding: 14px 16px; border-radius: 14px; margin-bottom: 16px;
    background: linear-gradient(135deg, rgba(34, 197, 94, 0.1), rgba(0, 168, 225, 0.08));
    border: 1px solid rgba(34, 197, 94, 0.28);
  }
  .metadata-banner strong { display: block; font-size: .9rem; color: #f0fdf4; margin-bottom: 2px; }
  .metadata-banner span { display: block; font-size: .82rem; color: #b7d2c4; line-height: 1.45; }
  .setup label.field { color: #dce6f0; font-size: .83rem; font-weight: 630; padding: 0; margin: 0 0 8px; }

  .setup .form-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); gap: 12px; }
  .setup input[type=number], .setup select {
    min-width: 0; border-color: rgba(255, 255, 255, 0.13); background: rgba(10, 16, 24, 0.92); min-height: 43px;
  }
  .limits-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; margin-top: 13px; }
  .limit-tile {
    display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 6px 10px;
    padding: 13px 15px; border-radius: 14px;
    background: rgba(10, 16, 24, 0.72); border: 1px solid rgba(255, 255, 255, 0.095);
  }
  .limit-tile .field { margin: 0 !important; }
  .limit-tile small { display: block; margin-top: 2px; color: var(--subtle); font-size: .73rem; }
  .limit-stepper {
    display: flex; height: 36px; border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 10px; background: rgba(255, 255, 255, 0.04); overflow: hidden;
  }
  .limit-stepper button { border: 0; background: none; color: var(--text); font-size: 1.05rem; cursor: pointer; min-width: 34px; transition: background 0.14s ease; }
  .limit-stepper button[aria-disabled="true"] { color: rgba(255, 255, 255, 0.25); cursor: default; }
  .limit-stepper button:not([aria-disabled="true"]):hover { background: rgba(0, 168, 225, 0.2); }
  .setup .limit-stepper input { width: 3.3em; min-height: 34px; padding: 0; border: 0; border-radius: 0; appearance: textfield; background: none; text-align: center; font-variant-numeric: tabular-nums; font-weight: 650; }
  .limit-stepper input::-webkit-inner-spin-button, .limit-stepper input::-webkit-outer-spin-button { appearance: none; margin: 0; }
  .setup-help { margin: 11px 0 0; color: var(--subtle); }
  .app-block { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--border); }
  .app-block > .field { margin-bottom: 9px; }
  .app-picker { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 158px), 1fr)); gap: 9px; }
  .app-option {
    display: flex; align-items: center; gap: 9px; min-height: 52px; padding: 10px 12px;
    border: 1px solid rgba(255, 255, 255, 0.095); border-radius: 13px;
    background: rgba(10, 16, 24, 0.72); cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease;
  }
  .app-option:hover { border-color: rgba(255, 255, 255, 0.22); }
  .app-option:has(input:checked) { border-color: rgba(0, 168, 225, 0.55); background: rgba(0, 168, 225, 0.12); }
  .app-option input {
    appearance: none; flex: 0 0 auto; width: 15px; height: 15px; min-height: 0; margin: 0;
    border: 1px solid rgba(255, 255, 255, 0.38); border-radius: 50%; background: transparent;
  }
  .app-option input:checked {
    border-color: var(--accent);
    background: radial-gradient(circle, var(--accent) 0 46%, transparent 47%);
  }
  .app-copy { display: flex; flex-direction: column; gap: 2px; line-height: 1.15; }
  .app-copy strong { font-size: .87rem; font-weight: 650; }
  .app-copy small { color: var(--subtle); font-size: .68rem; }
  .app-option em {
    margin-left: auto; font-style: normal; font-size: .74rem; color: var(--subtle);
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .app-option:has(input:checked) em { color: var(--accent-hover); }
  .app-block .limits-grid { margin-top: 10px; grid-template-columns: minmax(0, 1fr); }
  .limit-unit { display: flex; align-items: center; padding-right: 9px; color: var(--subtle); font-size: .78rem; }
  .quality-block { margin-top: 22px; padding-top: 20px; border-top: 1px solid var(--border); }
  .quality-block > .field { margin-bottom: 12px; }
  .setup .preview-row { background: rgba(10, 16, 24, 0.72); border-color: rgba(255, 255, 255, 0.09); }
  .setup .preview-row .pv-name { color: var(--text); }
  .setup .preview-caption, .setup .preview-legend { color: var(--muted); }
  .setup .preview-legend b { color: #8be0ff; }

  .setup-install {
    position: sticky; top: 88px; min-width: 0;
    background: linear-gradient(156deg, rgba(0, 100, 255, 0.15) 0%, rgba(10, 18, 30, 0.94) 48%, rgba(6, 9, 15, 0.98) 100%);
    border-color: rgba(0, 168, 225, 0.38);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 22px 52px rgba(0, 0, 0, 0.52);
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
    font: .76rem ui-monospace, monospace; background: rgba(4, 7, 12, 0.92);
    color: #8be0ff; border: 1px solid rgba(0, 168, 225, 0.28); border-radius: 11px; text-overflow: ellipsis;
  }
  .setup-install .btn { min-height: 44px; border-radius: 12px; padding: 10px 16px; font-size: .87rem; font-weight: 700; }
  .setup-install .btn-primary { width: 100%; margin: 12px 0 8px; background: linear-gradient(135deg, #00a8e1 0%, #0064ff 100%); color: #fff; }
  .setup-install .btn-primary:hover { background: linear-gradient(135deg, #22bcff 0%, #1677ff 100%); }
  .setup-install .btn-discord { width: 100%; margin-top: 8px; }
  .install-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .setup-install .btn-glass { background: rgba(255, 255, 255, 0.065); border-color: rgba(255, 255, 255, 0.15); }
  .setup-install .btn-glass:hover { background: rgba(255, 255, 255, 0.13); border-color: rgba(255, 255, 255, 0.26); }
  .setup-install .install-help { font-size: .77rem; color: var(--muted); margin: 12px 0 0; }
  .setup-noscript { padding: 12px; color: #8be0ff; }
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
    .setup #identificacion .form-grid { grid-template-columns: 1fr; }
  }
  @media (prefers-reduced-motion: reduce) {
    html:has(.setup) { scroll-behavior: auto; }
    .setup *, .setup *::before, .setup *::after { transition: none !important; }
  }
`;
