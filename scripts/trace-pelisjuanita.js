import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as cheerio from 'cheerio';
import { fetchText } from '../src/utils/http.js';

const origin = 'https://pelisjuanita.org';
const target = `${origin}/buscar?q=Interestelar`;
const safe = (part) => /^[a-z0-9_.-]{1,80}$/i.test(part) ? part : '-';
const pathShape = (url) => url.pathname.split('/').slice(0, 6).map((part) => part ? safe(part) : '').join('/');
function report(message) {
  console.log(`::notice::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}
const first = await fetchText(target, { timeoutMs: 8000, retries: 0 });
const $ = cheerio.load(first.text || '');
const scripts = $('script[src]').map((_, el) => $(el).attr('src')).get().map((src) => new URL(src, target));
report(`PelisJuanita scripts públicos: ${scripts.map((url) => `${url.host}${url.origin === origin ? pathShape(url) : ''}`).join(', ') || '-'}`);
for (const url of scripts.filter((url) => url.origin === origin).slice(0, 4)) {
  const response = await fetchText(url.href, { timeoutMs: 6000, retries: 0, maxBytes: 2_000_000 });
  const paths = [...new Set(response.text.match(/\/api\/v1\/[a-z0-9_/-]{2,70}/gi) || [])].slice(0, 25);
  const hints = ['/buscar', '/search', '/pelicula/', '/serie/', '/embed/', 'initialState', 'import('].filter((key) => response.text.includes(key));
  report(`PelisJuanita JS ${pathShape(url)} HTTP ${response.status} bytes=${response.text.length}; rutas=${paths.join(',') || '-'}; pistas=${hints.join(',') || '-'}`);
}

const require = createRequire(join(process.env.RUNNER_TEMP, 'lamovie-browser', 'package.json'));
const { chromium } = require('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const page = await context.newPage();
const observed = new Set();
page.on('pageerror', (error) => {
  const category = /failed to fetch|network|module/i.test(error.message) ? 'red/módulo' : error.name;
  observed.add(`JS: ${safe(category)}`);
});
page.on('response', (response) => {
  const url = new URL(response.url());
  const request = response.request();
  if (['fetch', 'xhr', 'script'].includes(request.resourceType()) && observed.size < 24) {
    observed.add(`${request.resourceType()} ${request.method()} ${url.host}${url.origin === origin ? pathShape(url) : ''} HTTP ${response.status()}`);
  }
});
await context.route('**/*', (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (['fetch', 'xhr', 'script'].includes(request.resourceType()) && observed.size < 24 && (url.origin !== origin || request.method() !== 'GET')) {
    observed.add(`no consultado: ${request.resourceType()} ${request.method()} ${url.host}${url.origin === origin ? pathShape(url) : ''}`);
  }
  return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) && !['image', 'media', 'font'].includes(request.resourceType()) ? route.continue() : route.abort();
});
try {
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 12_000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  const shape = await page.evaluate(() => ({ links: document.querySelectorAll('a[href]').length, rendered: document.body?.innerText?.trim().length || 0, root: document.querySelector('#root')?.children.length || 0 }));
  report(`PelisJuanita navegador: enlaces=${shape.links}; texto visible=${shape.rendered}; hijos del root=${shape.root}`);
  for (const request of observed) report(`PelisJuanita navegador: ${request}`);
} finally {
  await browser.close();
}
