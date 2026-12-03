import { createRequire } from 'node:module';
import { join } from 'node:path';

const origin = 'https://pelisjuanita.org';
const frontend = 'https://videoapi.la';
const endpoints = [
  '/buscar?q=Interestelar', '/pelicula/interestelar-2014', '/serie/breaking-bad-2008',
];
const { chromium } = createRequire(join(process.env.RUNNER_TEMP, 'lamovie-browser', 'package.json'))('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const page = await context.newPage();
const pending = [];

// Execute the published frontend only for this opt-in diagnostic. Do not
// submit state, send telemetry or visit third-party players from Chromium.
await context.route('**/*', (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const kind = request.resourceType();
  const allowed = (url.origin === origin && !['image', 'media', 'font'].includes(kind)) ||
    (url.origin === frontend && kind === 'script');
  return allowed && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
});

page.on('response', (response) => {
  const url = new URL(response.url());
  if (url.origin !== origin || !/^\/api\/rest\/v1\/(?:search|content|episodes|episode-seasons)(?:\/|$)/.test(url.pathname) || pending.length >= 8) return;
  const route = url.pathname.replace(/\/content\/(movie|serie)\/.+$/, '/content/$1/{slug}');
  const keys = [...url.searchParams.keys()].filter((key) => /^[a-z0-9_]{1,40}$/i.test(key)).join(',');
  pending.push(response.json().then((data) => {
    const entries = data?.items || data?.episodes;
    let player = '-';
    try {
      const link = new URL(data?.item?.player_url || entries?.[0]?.player_url);
      if (['http:', 'https:'].includes(link.protocol)) player = link.hostname;
    } catch { /* Some responses have no player. */ }
    return `${route} HTTP ${response.status()} claves=${keys || '-'} entradas=${Array.isArray(entries) ? entries.length : '-'} host-player=${player}`;
  }).catch(() => `${route} HTTP ${response.status()} sin JSON`));
});

try {
  for (const target of endpoints) {
    pending.length = 0;
    const response = await page.goto(origin + target, { waitUntil: 'domcontentloaded', timeout: 9000 }).catch(() => null);
    if (response) await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const links = await page.locator('#root a[href]').count();
    const network = (await Promise.all(pending)).join(' | ') || '-';
    console.log(`PelisJuanita ${target.split('?')[0]} HTTP ${response?.status() || 0}: enlaces=${links}; ${network}`);
  }
} finally {
  await browser.close();
}
