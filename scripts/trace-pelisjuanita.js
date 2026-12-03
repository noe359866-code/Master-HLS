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
const targets = [target, `${origin}/pelicula/interestelar-2014`, `${origin}/serie/breaking-bad-2008`];
function inspect(text) {
  const $ = cheerio.load(text);
  const modules = $('script').map((_, el) => {
    const src = $(el).attr('src');
    const type = $(el).attr('type') || 'js';
    const body = $(el).html() || '';
    const keys = [...new Set(body.match(/(?:\/api\/v1\/[a-z0-9_/-]{2,50}|\/assets\/[a-z0-9_./-]+\.js|\b(?:fetch|hydrateRoot|createRoot|import|atob|JSON\.parse|defer|interestelar|breaking.bad|__INITIAL_STATE__|__NEXT_DATA__|vite|inertia|IntersectionObserver|WebAssembly|localStorage|sessionStorage)\b)/gi) || [])].slice(0, 16);
    let url;
    try { if (src) url = new URL(src, origin); } catch { /* malformed URL */ }
    return src ? `${type}:${url?.origin === origin ? pathShape(url) : url?.host || '-'}` : `${type}:inline(${body.length}b,${keys.join(',') || '-'})`;
  }).get();
  const preload = $('link[rel="modulepreload"],link[as="script"]').map((_, el) => {
    try { const url = new URL($(el).attr('href'), origin); return url.origin === origin ? pathShape(url) : url.host; } catch { return '-'; }
  }).get();
  const data = $('[data-page]').map((_, el) => {
    try { return Object.keys(JSON.parse($(el).attr('data-page'))).slice(0, 12).map(safe).join(','); } catch { return 'no-json'; }
  }).get();
  return `bytes=${text.length}; enlaces=${$('a[href]').length}; player=${$('iframe,video,[data-embed]').length}; root=${$('#root').children().length}; scripts=${modules.slice(0, 20).join(' | ')}; preload=${preload.slice(0, 12).join(',') || '-'}; data-page=${data.slice(0, 6).join(' | ') || '-'}`;
}
await Promise.all(targets.map(async (url) => {
  const first = await fetchText(url, { timeoutMs: 8000, retries: 0 });
  report(`PelisJuanita HTTP ${pathShape(new URL(url))} ${first.status}: ${inspect(first.text)}`);
}));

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
 for (const url of targets) {
  observed.clear();
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12_000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  const shape = await page.evaluate(() => ({ links: document.querySelectorAll('a[href]').length, rendered: document.body?.innerText?.trim().length || 0, root: document.querySelector('#root')?.children.length || 0 }));
  report(`PelisJuanita navegador ${pathShape(new URL(url))} HTTP ${response?.status() || 0}: enlaces=${shape.links}; texto visible=${shape.rendered}; hijos del root=${shape.root}`);
  for (const request of observed) report(`PelisJuanita navegador: ${request}`);
 }
} finally {
  await browser.close();
}
