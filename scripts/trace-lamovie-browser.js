import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(join(process.env.RUNNER_TEMP, 'lamovie-browser', 'package.json'));
const { chromium } = require('playwright-core');
const origin = 'https://lamovie.org';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const page = await context.newPage();
const observed = new Set();
const emitted = new Set();
const safePart = (value) => /^[a-z0-9_.-]{1,90}$/i.test(value) ? value : '<segmento>';
function report(message) {
  if (emitted.has(message)) return;
  emitted.add(message);
  console.log(`::notice::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}
await context.route('**/*', (route) => {
  const req = route.request();
  const url = new URL(req.url());
  if (['fetch', 'xhr'].includes(req.resourceType()) && observed.size < 20) {
    const keys = [...new Set(url.searchParams.keys())].slice(0, 6).map(safePart).join(',');
    observed.add(`${req.method()} ${url.host}${url.pathname.split('/').slice(0, 5).map((part) => part ? safePart(part) : '').join('/')} claves=${keys || '-'}`);
  }
  // Do not send credentials, submit forms or follow third-party requests.
  return url.origin === origin && ['GET', 'HEAD'].includes(req.method()) ? route.continue() : route.abort();
});
try {
  for (const path of ['/', '/search?q=Interstellar']) {
    await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 14_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 7000 }).catch(() => {});
    const finalPath = new URL(page.url()).pathname.split('/').map((part) => part ? safePart(part) : '').join('/');
    const count = await page.locator('a[href]').count();
    report(`LaMovie Chromium: entrada=${path === '/' ? 'portada' : 'búsqueda'} ruta=${finalPath}; enlaces=${count}`);
  }
  const field = page.locator('input[type="search"], input[placeholder*="busca" i], input[name="search"]').filter({ visible: true }).first();
  const hasSearch = await field.count();
  report(`LaMovie Chromium: campo de búsqueda visible=${Boolean(hasSearch)}`);
  if (hasSearch) {
    await field.fill('Interstellar', { timeout: 3500 });
    await field.press('Enter', { timeout: 3500 });
    await page.waitForLoadState('networkidle', { timeout: 6500 }).catch(() => {});
  }
  for (const req of observed) report(`LaMovie Chromium: ${req}`);
} finally {
  await browser.close();
}
