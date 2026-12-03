import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as cheerio from 'cheerio';
import { fetchText, resolveUrl } from '../src/utils/http.js';

const titlePattern = /interstellar|interestelar|inception|el[- ]origen/i;
const safe = (part) => /^[a-z0-9_.-]{1,90}$/i.test(part) ? part : '-';
function report(message) {
  console.log(`::notice::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}
function inspect(html, pageUrl) {
  const $ = cheerio.load(html || '');
  const origin = new URL(pageUrl).origin;
  const matches = new Map();
  const cardShapes = new Set();
  $('a[href]').each((_, el) => {
    const href = resolveUrl(pageUrl, $(el).attr('href'));
    if (!href) return;
    const url = new URL(href);
    if (url.origin !== origin || url.pathname === '/' || !titlePattern.test([url.pathname, $(el).text(), $(el).attr('title'), $(el).find('img').first().attr('alt')].join(' '))) return;
    matches.set(url.pathname, url.href);
    cardShapes.add($(el).closest('article, li, .item, .result-item').get(0)?.tagName || $(el).parent().get(0)?.tagName || 'a');
  });
  const hostOf = (raw) => {
    const url = resolveUrl(pageUrl, raw);
    return url ? new URL(url).hostname : '';
  };
  const frameHosts = [...new Set($('iframe').map((_, el) => hostOf($(el).attr('data-src') || $(el).attr('src'))).get().filter(Boolean))];
  const playerAttrs = [...new Set($('button, iframe, li, a').toArray().flatMap((el) => Object.keys(el.attribs || {}).filter((key) => /^data-(?:embed|player|post|type|nume|url|src|server|id|link|idp|option)[a-z0-9-]*$/i.test(key))))];
  const data = [];
  $('[data-page], script[type="application/json"]').each((_, el) => {
    const raw = $(el).attr('data-page') || $(el).text();
    if (!raw || raw.length > 2_500_000) return;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return; }
    function visit(value, path, depth) {
      if (depth > 4 || data.length >= 20 || !value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        data.push(`${path}[]:${value.length}`);
        visit(value[0], `${path}[]`, depth + 1);
        return;
      }
      const keys = Object.keys(value).slice(0, 14).map(safe);
      data.push(`${path || 'root'}:${keys.join(',')}`);
      for (const [key, child] of Object.entries(value)) if (/^[a-zA-Z0-9_]{1,40}$/.test(key)) visit(child, path ? `${path}.${key}` : key, depth + 1);
    }
    visit(parsed, '', 0);
  });
  const label = [...matches.keys()].slice(0, 2).map((path) => {
    const link = $('a[href]').filter((_, el) => {
      const href = resolveUrl(pageUrl, $(el).attr('href'));
      return href && new URL(href).pathname === path;
    });
    return link.map((_, el) => ($(el).find('img').first().attr('alt') || $(el).attr('title') || $(el).text()).replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 65)).get().filter(Boolean).slice(0, 3).join('/');
  }).join(';');
  const paths = [...matches.keys()].slice(0, 6).map((path) => path.split('/').map((part) => part ? safe(part) : '').join('/'));
  return { matches, shape: `enlaces=${$('a[href]').length}; fichas=${paths.join(',') || '-'}; tarjetas=${[...cardShapes].slice(0, 5).join(',') || '-'}; iframes=${$('iframe').length}; hosts=${frameHosts.slice(0, 5).join(',') || '-'}; atributos=${playerAttrs.slice(0, 10).join(',') || '-'}; video=${$('video,source').length}; options=${$('.dooplay_player_option, .player-option, #playeroptions').length}; scripts=${$('script[src]').length}; etiquetas=${label || '-'}; datos=${data.join(' | ') || '-'}` };
}

const juanitaSearch = 'https://pelisjuanita.org/buscar?q=Interestelar';
const juanitaHtml = await fetchText(juanitaSearch, { timeoutMs: 7000, retries: 0 });
report(`PelisJuanita HTML inicial HTTP ${juanitaHtml.status}: ${inspect(juanitaHtml.text, juanitaHtml.url || juanitaSearch).shape}`);
let cineDetail;
for (const query of ['Interstellar', 'Interestelar']) {
  const url = `https://www.cinecalidad.am/?s=${query}`;
  const search = await fetchText(url, { timeoutMs: 7500, retries: 0 });
  const observation = inspect(search.text, search.url || url);
  report(`CineCalidad HTTP: ${query} ${search.status}; ${observation.shape}`);
  const first = [...observation.matches.values()].slice(0, 2);
  for (const detail of first) {
    if (!cineDetail && /\/ver-pelicula\//.test(new URL(detail).pathname)) cineDetail = detail;
    const page = await fetchText(detail, { timeoutMs: 6500, retries: 0 });
    report(`CineCalidad ficha HTTP ${page.status} ${new URL(detail).pathname.split('/').filter(Boolean).map(safe).join('/')}; ${inspect(page.text, page.url || detail).shape}`);
  }
  if (first.length) break;
}

const require = createRequire(join(process.env.RUNNER_TEMP, 'lamovie-browser', 'package.json'));
const { chromium } = require('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const observed = new Set();
let context;
async function open(origin, provider) {
  await context?.close();
  observed.clear();
  context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await context.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if ((['fetch', 'xhr', 'script', 'document'].includes(request.resourceType())) && observed.size < 28) {
      const path = url.origin === origin ? url.pathname.split('/').slice(0, 5).map((part) => part ? safe(part) : '').join('/') : '';
      const keys = url.origin === origin ? [...url.searchParams.keys()].slice(0, 6).map(safe).join(',') : '';
      observed.add(`${provider} ${request.resourceType()} ${request.method()} ${url.host}${path}; claves=${keys || '-'}`);
    }
    return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) && !['image', 'media', 'font'].includes(request.resourceType()) ? route.continue() : route.abort();
  });
  return page;
}
async function visit(page, url) {
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 9500 }).catch(() => null);
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  return res?.status() ?? '-';
}
try {
  if (cineDetail) {
    const origin = new URL(cineDetail).origin;
    const page = await open(origin, 'CineCalidad Chromium');
    await visit(page, cineDetail);
    const option = page.locator('.dooplay_player_option[data-option], .player-option[data-option], #playeroptions [data-option]').filter({ visible: true }).first();
    const optionValue = await option.count() ? await option.getAttribute('data-option') : null;
    if (await option.count()) {
      await option.click({ timeout: 4000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
    }
    report(`CineCalidad Chromium después de seleccionar reproductor: ${inspect(await page.content(), page.url()).shape}`);
    const iframe = await page.locator('iframe[src*="/zopass/"]').first().getAttribute('src', { timeout: 3000 }).catch(() => null);
    if (iframe) {
      const player = new URL(iframe, page.url());
      const code = player.searchParams.get('zopass');
      const sn = player.searchParams.get('sn');
      const kind = (value) => /^\d+$/.test(value || '') ? 'numérico' : /^https?:/i.test(value || '') ? 'url' : /^[a-z0-9_+\/=-]+$/i.test(value || '') ? 'texto-token' : 'otro';
      report(`CineCalidad reproductor: atributos=${kind(optionValue)}, código=${kind(code)}, servidor=${kind(sn)}; option-igual-código=${Boolean(optionValue && optionValue === code)}; option-igual-servidor=${Boolean(optionValue && optionValue === sn)}`);
      if (player.origin === origin) {
        const response = await fetchText(player.href, { headers: { Referer: cineDetail }, timeoutMs: 6000, retries: 0 });
        const content = cheerio.load(response.text || '');
        const flag = /captcha|challenge|checking your browser|acceso denegado|forbidden/i.test(content('title').text());
        report(`CineCalidad HTML de iframe HTTP ${response.status}: ${inspect(response.text, response.url || player.href).shape}; desafío=${flag}`);
      }
    }
    for (const request of observed) report(request);
  }
  const origin = 'https://pelisjuanita.org';
  const page = await open(origin, 'PelisJuanita Chromium');
  const url = `${origin}/buscar?q=Interestelar`;
  const status = await visit(page, url);
  const content = await page.content();
  const info = inspect(content, page.url());
  const startup = ['__NEXT_DATA__', 'self.__next_f', '__NUXT__', 'id="root"', 'id="app"', 'data-page='].filter((marker) => content.includes(marker));
  report(`PelisJuanita Chromium búsqueda HTTP ${status}: ${info.shape}; inicio=${startup.join(',') || '-'}; texto=${(await page.locator('body').innerText()).trim().length}`);
  page.on('pageerror', (error) => report(`PelisJuanita Chromium error de frontend: ${error.name}`));
  await visit(page, `${origin}/`);
  for (const request of observed) report(request);
} finally {
  await browser.close();
}
