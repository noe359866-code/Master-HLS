// Scoped to the configurator; the landing page keeps its existing theme.
export const CONFIGURE_CSS = `
  .setup {
    --bg: #101011; --navy: #141315; --surface: #191719;
    --text: #fbf4ef; --muted: #bfb3b0; --border: #383034;
    --accent: #ff9078; --accent-hover: #ffb19f; --subtle: #a79a98;
    background: var(--bg); color: var(--text);
  }
  .setup :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  .setup [hidden] { display: none !important; }
  .setup a, .setup button, .setup input, .setup select { -webkit-tap-highlight-color: transparent; }
  .setup button, .setup input, .setup select { font-family: inherit; }
  .setup .nav { background: #101011e8; border-color: #292327; }
  .setup .nav-inner, .setup footer .inner { max-width: 1248px; padding-inline: 28px; }
  .setup .nav-inner { min-height: 68px; }
  .setup .logo { display: flex; gap: 0; }
  .setup .logo-img { margin-right: 9px; }
  .setup .nav-links { justify-content: center; }
  .setup .nav-links a.active { color: var(--accent); }
  .setup .nav-cta { border: 1px solid #60423d; color: var(--accent); background: #271d21; border-radius: 9px; }
  .setup .nav-cta:hover { background: #3b292b; }
  .setup-shell { max-width: 1248px; margin-inline: auto; padding: 28px 28px 60px; }
  .setup-hero {
    display: grid; align-items: center; position: relative; isolation: isolate;
    min-height: 284px; overflow: hidden; padding: clamp(29px, 3vw, 43px) clamp(28px, 5vw, 62px);
    border: 1px solid #523337; border-radius: 22px;
    background: linear-gradient(90deg, #1d1418 4%, #211519f2 31%, #2a161994 54%, #341f2233 100%),
      url('/assets/configure-cinema.webp') right 53% / cover no-repeat, #26181c;
  }
  .setup-hero::after { content: ''; position: absolute; z-index: -1; inset: 0; background: linear-gradient(0deg, #160e136e, transparent 45%); }
  .setup-kicker { display: flex; align-items: center; gap: 9px; color: #ffc0af; margin: 0 0 14px; font-size: .72rem; font-weight: 750; letter-spacing: .16em; text-transform: uppercase; }
  .setup-kicker::before { content: ''; width: 17px; height: 2px; background: var(--accent); }
  .setup-hero h1 { max-width: 620px; margin: 0 0 13px; font-size: clamp(2.45rem, 5vw, 4.35rem); line-height: 1.01; letter-spacing: -.067em; text-wrap: balance; }
  .setup-hero h1 span { color: var(--accent); }
  .setup-hero p:last-of-type { max-width: 470px; margin: 0; color: #e3c9c1; font-size: 1rem; }
  .setup-hero .hero-mark { position: absolute; right: 26px; bottom: 19px; color: #f3bfb0; font: 650 .66rem ui-monospace, monospace; letter-spacing: .15em; }
  .setup-path { display: flex; gap: 7px 22px; flex-wrap: wrap; margin: 20px 0; }
  .setup-path a { display: inline-flex; align-items: center; gap: 7px; padding: 5px 0; font-size: .79rem; font-weight: 620; color: var(--muted); }
  .setup-path a:hover, .setup-path a:first-child { color: var(--text); }
  .setup-path span { font: 650 .7rem ui-monospace, monospace; color: var(--accent); }
  .setup-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(292px, 340px); align-items: start; gap: 20px; }
  .setup-panels { display: grid; gap: 16px; min-width: 0; }
  .setup-panel { scroll-margin-top: 84px; padding: clamp(18px, 3vw, 27px); border: 1px solid var(--border); border-radius: 17px; background: var(--surface); }
  .setup-panel h2 { margin: 0; font-size: clamp(1.25rem, 3vw, 1.53rem); letter-spacing: -.035em; line-height: 1.2; }
  .setup-panel p { font-size: .88rem; }
  .setup-panel .section-copy { margin: 4px 0 0; }
  .setup-heading { display: flex; gap: 13px; align-items: flex-start; margin-bottom: 20px; }
  .setup-index { display: inline-grid; place-items: center; flex: 0 0 37px; height: 37px; width: 37px; border: 1px solid #523539; background: #302127; color: var(--accent); border-radius: 9px; font: 700 .75rem ui-monospace, monospace; }
  .setup-icon { width: 19px; height: 19px; flex: 0 0 auto; }
  .setup label.field { color: #e8ddda; font-size: .83rem; font-weight: 650; padding: 0; margin: 0 0 9px; }

  .setup .form-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); gap: 12px; }
  .setup .checks { grid-template-columns: repeat(auto-fit, minmax(min(100%, 176px), 1fr)); gap: 8px; }
  .setup input:is([type=password], [type=url], [type=number]), .setup select { min-width: 0; border-color: #43383c; min-height: 42px; }
  .setup input[type=checkbox] { accent-color: var(--accent); margin: 0; }
  .setup .divider { margin: 16px 0; }
  .limits-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 13px; }
  .limit-tile { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 6px 10px; padding: 11px 12px; border-radius: 10px; background: #161416; border: 1px solid #352e32; }
  .limit-tile .field { margin: 0 !important; }
  .limit-tile small { display: block; margin-top: 2px; color: var(--subtle); font-size: .72rem; }
  .limit-stepper { display: flex; height: 34px; border: 1px solid #4b3b40; border-radius: 8px; background: #241e22; }
  .limit-stepper button { border: 0; background: none; color: var(--text); font-size: 1.04rem; cursor: pointer; min-width: 32px; }
  .limit-stepper button[aria-disabled="true"] { color: #a18d90; cursor: default; }
  .limit-stepper button:not([aria-disabled="true"]):hover { background: #492c30; }
  .setup .limit-stepper input { width: 3.4em; min-height: 32px; padding: 0; border: 0; border-radius: 0; appearance: textfield; background: none; text-align: center; font-variant-numeric: tabular-nums; }
  .limit-stepper input::-webkit-inner-spin-button, .limit-stepper input::-webkit-outer-spin-button { appearance: none; margin: 0; }
  .setup-help { margin: 10px 0 0; color: var(--subtle); }
  .quality-block { margin-top: 20px; padding-top: 18px; border-top: 1px solid var(--border); }
  .quality-block > .field { margin-bottom: 12px; }
  .setup .preview-row { background: #161416; border-color: #352e32; }
  .setup .preview-row .pv-name { color: var(--text); }
  .setup .preview-caption, .setup .preview-legend { color: var(--subtle); }
  .setup .preview-legend b { color: #ffc0af; }

  .setup .check { padding: 9px 10px; min-height: 40px; border: 1px solid #3c3337; background: #201d20; border-radius: 9px; font-size: .85rem; }
  .setup .check:has(input:checked) { border-color: #654746; }
  .setup .note { border-color: #d58371; color: #cbbab9; }
  .setup .note.warn { border-color: #f0ae71; }
  .catalog-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 216px), 1fr)); gap: 14px 18px; margin: 0 0 17px; }
  .catalog-controls .field { margin: 0 0 7px; font-size: .79rem; color: #decfcb; }
  .setup .catalog-types { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .catalog-presets { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; padding: 3px; border: 1px solid #3c3337; border-radius: 9px; background: #151315; }
  .catalog-presets button { min-width: 0; min-height: 36px; padding: 4px; color: #d6c9c6; background: transparent; border: 1px solid transparent; border-radius: 6px; font-size: .75rem; font-weight: 650; cursor: pointer; }
  .catalog-presets button:hover { background: #2b2428; }
  .catalog-presets button[aria-pressed="true"] { border-color: #704842; color: #ffd0c4; background: #382527; }
  .catalog-fold { background: #151315; border: 1px solid var(--border); border-radius: 11px; margin-top: 8px; }
  .catalog-fold > summary { display: grid; grid-template-columns: minmax(0, 1fr) auto 12px; align-items: center; gap: 10px; list-style: none; cursor: pointer; padding: 12px; }
  .catalog-fold > summary::-webkit-details-marker { display: none; }
  .catalog-fold > summary::after { content: ''; width: 6px; height: 6px; border-right: 1.5px solid var(--subtle); border-bottom: 1.5px solid var(--subtle); transform: rotate(-45deg); }
  .catalog-fold[open] > summary::after { transform: rotate(45deg); }
  .catalog-fold > summary:hover .catalog-group-label strong { color: var(--accent); }
  .catalog-group-label strong, .catalog-group-label small { display: block; }
  .catalog-group-label strong { font-size: .9rem; font-weight: 680; }
  .catalog-group-label small { margin-top: 3px; font-size: .75rem; color: var(--subtle); }
  .catalog-fold .group-count { border: 1px solid #483a3e; border-radius: 99px; background: #261f23; color: #e1c7c0; padding: 2px 7px; font-size: .73rem; font-variant-numeric: tabular-nums; }
  .catalog-fold .catalog-body { padding: 0 12px 9px; }
  .catalog-body .check small { display: block; color: var(--subtle); font-size: .71rem; }
  .catalog-body .check:has(input:disabled) { opacity: .6; cursor: default; border-color: #3c3337; }
  .catalog-fold .mini-actions { display: flex; gap: 14px; justify-content: flex-end; padding-top: 5px; }
  .catalog-text-btn { min-height: 32px; border: 0; padding: 0 2px; background: none; color: var(--accent); font-size: .75rem; cursor: pointer; }
  .catalog-text-btn:hover { text-decoration: underline; }
  .setup-install { position: sticky; top: 87px; min-width: 0; background: linear-gradient(152deg, #302126 0%, #20191d 46%, #191719 100%); border-color: #63413f; }
  .setup-install .setup-kicker { margin-bottom: 9px; font-size: .7rem; letter-spacing: .14em; }
  .setup-install h2 { margin: 0 0 7px; font-size: 1.49rem; }
  .setup-summary { display: grid; gap: 10px; padding: 13px 0; margin: 15px 0; border-block: 1px solid #594043; }
  .setup-summary > div { display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; }
  .setup-summary dt { color: #cdbab8; font-size: .82rem; display: flex; align-items: center; gap: 8px; }
  .setup-summary .setup-icon { color: #df9c91; width: 15px; height: 15px; }
  .setup-summary dd { margin: 0; text-align: right; color: var(--text); font-weight: 650; font-size: .82rem; }
  .setup-install .field, .setup-help > a { display: inline-flex; gap: 6px; align-items: center; }
  .setup-install .field .setup-icon, .setup-help .setup-icon { width: 14px; height: 14px; }
  .setup-install .urlbox { display: block; width: 100%; min-height: 39px; padding: 10px; font: .76rem ui-monospace, monospace; background: #151315; color: #e8bcb5; border-color: #574148; border-radius: 8px; text-overflow: ellipsis; }
  .setup-install .btn { min-height: 41px; border-radius: 9px; padding: 9px 12px; font-size: .86rem; font-weight: 700; }
  .setup-install .btn-primary { width: 100%; margin: 12px 0 8px; background: var(--accent); color: #271314; }
  .setup-install .btn-primary:hover { background: var(--accent-hover); }
  .install-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .setup-install .btn-glass { background: #2a2227; border-color: #58434a; }
  .setup-install .btn-glass:hover { background: #3a2b31; }
  .setup-install .install-help { font-size: .77rem; color: #bdb0b0; margin: 11px 0 0; }
  .setup-noscript { padding: 12px; color: #ffc0af; }
  .setup footer { padding: 22px 0; }
  @media (max-width: 960px) {
    .setup-layout { grid-template-columns: minmax(0, 1fr) minmax(250px, 300px); }
    .limit-tile { grid-template-columns: 1fr; }
    .limit-stepper { justify-self: start; }
  }
  @media (max-width: 740px) {
    .setup .nav-inner, .setup footer .inner { padding-inline: 16px; }
    .setup .nav-inner { justify-content: space-between; min-height: 56px; gap: 12px; }
    .setup .nav-links { display: none; }
    .setup-shell { padding: 16px 14px 40px; }
    .setup-hero { min-height: 236px; border-radius: 16px; background-position: center, 64% center; }
    .setup-hero h1 { max-width: 400px; }
    .setup-hero .hero-mark { display: none; }
    .setup-layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
    .setup-install { position: static; }
    .setup-panel { scroll-margin-top: 70px; }
  }
  @media (max-width: 420px) {
    .setup-path { gap: 4px 12px; margin-block: 13px; }
    .setup-hero { padding: 24px 21px; }
    .setup #metadatos .form-grid { grid-template-columns: 1fr; }
  }
  @media (prefers-reduced-motion: reduce) {
    html:has(.setup) { scroll-behavior: auto; }
    .setup *, .setup *::before, .setup *::after { transition: none !important; }
  }
`;
