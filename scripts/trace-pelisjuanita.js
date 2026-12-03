import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as cheerio from 'cheerio';
import { fetchText } from '../src/utils/http.js';
import { extractMediaUrlsFromText } from '../src/extractors/hosts.js';
import { extractEmbedCandidates } from '../src/utils/embeds.js';

const origin = 'https://pelisjuanita.org';
const target = `${origin}/buscar?q=Interestelar`;
const frontendOrigin = 'https://videoapi.la';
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
const frontendScripts = new Set();
await Promise.all(targets.map(async (url) => {
  const first = await fetchText(url, { timeoutMs: 8000, retries: 0 });
  const $ = cheerio.load(first.text);
  $('script[type="module"][src]').each((_, el) => {
    try {
      const src = new URL($(el).attr('src'), url);
      if (src.origin === frontendOrigin && !src.username && !src.password) frontendScripts.add(src.href);
    } catch { /* skip bad asset links */ }
  });
  console.log(`PelisJuanita HTTP ${pathShape(new URL(url))} ${first.status}: ${inspect(first.text)}`);
}));

for (const asset of [...frontendScripts].slice(0, 2)) {
  const result = await fetchText(asset, { headers: { Origin: origin }, timeoutMs: 7000, retries: 0, maxBytes: 2_000_000, redirect: 'error' });
  const routes = [...new Set(result.text.match(/\/api\/v1\/[a-z0-9_-]+(?:\/[a-z0-9_-]+){0,3}/gi) || [])];
  console.log(`PelisJuanita módulo público HTTP ${result.status}; tipo=${result.contentType?.split(';')[0] || '-'}; bytes=${result.text.length}; rutas=${routes.slice(0, 30).join(',') || '-'}`);
}

const require = createRequire(join(process.env.RUNNER_TEMP, 'lamovie-browser', 'package.json'));
const { chromium } = require('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const page = await context.newPage();
const observed = new Set();
const jsonReports = [];
let samplePlayer;
function jsonShape(data) {
  const seen = new Set();
  function visit(value, path, depth) {
    if (seen.size > 20 || depth > 4 || value == null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      seen.add(`${path}[](${value.length})`);
      visit(value[0], `${path}[]`, depth + 1);
      return;
    }
    const keys = Object.keys(value).slice(0, 28);
    seen.add(`${path || 'raíz'}:{${keys.map(safe).join(',')}}`);
    for (const key of [...keys].sort((a, b) => Number(/embed|player|video|stream|source|season|episode/i.test(b)) - Number(/embed|player|video|stream|source|season|episode/i.test(a)))) {
      visit(value[key], path ? `${path}.${safe(key)}` : safe(key), depth + 1);
    }
  }
  visit(data, '', 0);
  return [...seen].join(' ');
}
page.on('pageerror', (error) => {
  const category = /failed to fetch|network|module/i.test(error.message) ? 'red/módulo' : error.name;
  observed.add(`JS: ${safe(category)}`);
});
page.on('response', (response) => {
  const url = new URL(response.url());
  const request = response.request();
  if (url.origin === origin && url.pathname.startsWith('/api/rest/v1/') && jsonReports.length < 8 && !/\/(cast|home|listing)$/.test(url.pathname)) {
    const query = [...url.searchParams].map(([key, value]) => `${safe(key)}${/^(?:q|s|slug|type|kind|page|limit|season|episode|season_number|episode_number|id|tmdb_id)$/i.test(key) && /^[a-z0-9 -]{1,55}$/i.test(value) ? `=${value}` : ''}`).join(',');
    const task = response.json().then((data) => {
      const summary = [];
      if (!samplePlayer && url.pathname.startsWith('/api/rest/v1/content/movie/') && typeof data.item?.player_url === 'string') {
        try {
          const player = new URL(data.item.player_url);
          if (player.origin === 'https://videoapp.mov' && !player.username && !player.password) samplePlayer = player;
        } catch { /* malformed player */ }
      }
      function linkShape(value) {
        if (typeof value !== 'string' || !value) return typeof value;
        try {
          const link = new URL(value, origin);
          const first = link.pathname.split('/').filter(Boolean).slice(0, 4).map((part) => /^(api|rest|v1|watch|embed|play|player|reproducir|ver|episodes|episode-seasons|pelicula|serie|e|v|f)$/i.test(part) ? part : '_');
          return `${link.host}/${first.join('/')}; claves=${[...link.searchParams.keys()].map(safe).join(',') || '-'}; extensión=${/\.(m3u8|mp4)$/i.exec(link.pathname)?.[1] || '-'}`;
        } catch { return 'sin URL'; }
      }
      for (const [label, value] of Object.entries({
        'item.player_url': data.item?.player_url,
        'episode_loader.episodes_url': data.episode_loader?.episodes_url,
        'episode_loader.seasons_url': data.episode_loader?.seasons_url,
        'episode.player_url': (data.items?.[0] || data.episodes?.[0])?.player_url,
      })) if (value !== undefined) summary.push(`${label}=${linkShape(value)}`);
      if (data.features?.player !== undefined) summary.push(`player=${typeof data.features.player === 'boolean' ? data.features.player : jsonShape(data.features.player) || typeof data.features.player}`);
      const route = url.pathname.replace(/\/content\/(movie|serie)\/.+$/, '/content/$1/{slug}');
      return `PelisJuanita API ${route} HTTP ${response.status()} claves=${query || '-'} ${summary.join(' | ')} ${jsonShape(data).slice(0, 950)}`;
    }).catch(() => `PelisJuanita API ${pathShape(url)} HTTP ${response.status()} claves=${query || '-'} sin JSON`);
    jsonReports.push(task);
  }
  if (['fetch', 'xhr', 'script'].includes(request.resourceType()) && observed.size < 24) {
    observed.add(`${request.resourceType()} ${request.method()} ${url.host}${url.origin === origin ? pathShape(url) : ''} HTTP ${response.status()}`);
  }
});
await context.route('**/*', (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const kind = request.resourceType();
  const permitted = ['GET', 'HEAD'].includes(request.method()) && (
    (url.origin === origin && !['image', 'media', 'font'].includes(kind)) ||
    (kind === 'script' && url.origin === frontendOrigin && (frontendScripts.has(url.href) || /\.(?:m?js)$/i.test(url.pathname)))
  );
  if (!permitted && request.method() === 'POST' && url.origin === origin && url.pathname === '/api/state' && jsonReports.length < 8) {
    try { jsonReports.push(Promise.resolve(`PelisJuanita POST omitido /api/state campos=${jsonShape(request.postDataJSON())}`)); } catch { /* non-JSON */ }
  }
  if (!permitted && ['fetch', 'xhr', 'script', 'document'].includes(kind) && observed.size < 24) {
    observed.add(`omitido ${kind} ${request.method()} ${url.host}${url.origin === origin ? pathShape(url) : ''}`);
  }
  return permitted ? route.continue() : route.abort();
});
async function readShape() {
  return page.evaluate(() => {
    const root = document.querySelector('#root');
    const options = [...(root?.querySelectorAll('button') || [])].filter((el) => /reproducir|^ver episodio|^interestelar$|principio del fin/i.test(el.textContent?.trim() || ''));
    const attrs = [...new Set(options.flatMap((el) => el.getAttributeNames().filter((name) => name.startsWith('data-'))))].slice(0, 8).join(',');
    return `enlaces=${document.querySelectorAll('a[href]').length}; texto=${document.body?.innerText?.trim().length || 0}; root=${root?.children.length || 0}; acciones=${options.length}; atributos=${attrs || '-'}; reproductores=${root?.querySelectorAll('iframe,video').length || 0}`;
  });
}
try {
  for (const url of targets) {
    observed.clear();
    jsonReports.length = 0;
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 9000 }).catch(() => null);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const path = pathShape(new URL(url));
    const shape = await readShape();
    if (path.startsWith('/pelicula/') || path.startsWith('/serie/')) {
      const button = page.getByRole('button', { name: /^(reproducir|ver episodio)$/i }).first();
      if (await button.isVisible().catch(() => false)) {
        await button.click({ timeout: 2500 }).catch(() => {});
        await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
        console.log(`PelisJuanita acción ${path}: ${await readShape()}`);
      }
    }
    for (const message of await Promise.all(jsonReports)) {
      if (message.includes(' POST omitido ')) console.log(message);
      else report(message);
    }
    console.log(`PelisJuanita navegador ${path} HTTP ${response?.status() || 0}: ${shape}; red=${[...observed].slice(0, 12).join(' | ') || '-'}`);
  }
  if (samplePlayer) {
    const result = await fetchText(samplePlayer.href, { headers: { Referer: `${origin}/` }, timeoutMs: 7000, retries: 0 });
    const $ = cheerio.load(result.text);
    const hints = /\b(?:fetch|axios|atob|btoa|JSON\.parse|CryptoJS|videojs|jwplayer|Playerjs|iframe|postMessage|servers|sources|stream|token|playlist|m3u8|hls|embed|xhr|xmlhttprequest|hmac|aes|localStorage|sessionStorage)\b/gi;
    const assets = [];
    const shapes = $('script').map((_, el) => {
      const src = $(el).attr('src');
      const text = $(el).html() || '';
      if (!src) return `${$(el).attr('type') || 'inline'}(${text.length},${[...new Set(text.match(hints) || [])].slice(0, 18).join(',')})`;
      try {
        const asset = new URL(src, samplePlayer);
        if (asset.origin === samplePlayer.origin && !asset.username && !asset.password) assets.push(asset);
        return `${asset.host}${asset.origin === samplePlayer.origin ? pathShape(asset) : ''}`;
      } catch { return '-'; }
    }).get();
    const attrs = [...new Set($('iframe,video,source').toArray().flatMap((el) => Object.keys(el.attribs || {}).map((key) => `${el.tagName}.${safe(key)}`)))];
    const frameSrcs = $('iframe').map((_, el) => {
      const src = $(el).attr('src');
      if (!src) return 'vacío';
      if (/^(?:about|data|blob):/i.test(src)) return src.split(':')[0];
      try { return new URL(src, samplePlayer).host; } catch { return 'inválido'; }
    }).get();
    const inline = $('script:not([src])').map((_, el) => $(el).html() || '').get().join('\n');
    const literals = /(["'`])(?:\\.|(?!\1)[^\\])*?\1/g;
    const snippets = [...inline.matchAll(/\batob\(|\.src\s*=|\bJSON\.parse\(/g)].slice(0, 12).map((match) => {
      const start = inline.lastIndexOf('\n', match.index) + 1;
      const end = inline.indexOf('\n', match.index);
      return inline.slice(start, end === -1 ? undefined : end).replace(literals, '<str>').replace(/[a-zA-Z0-9_+/-]{45,}/g, '<omitido>').trim().slice(0, 210);
    });
    console.log('Player code shape:', snippets);
    const routes = [...new Set(result.text.match(/\/api\/(?:[a-z0-9_-]+\/){0,3}[a-z0-9_-]+/gi) || [])];
    report(`PelisJuanita videoapp HTTP ${result.status} bytes=${result.text.length}; scripts=${shapes.slice(0, 15).join(' | ')}; iframes=${frameSrcs.join(',') || '-'}; attrs=${attrs.join(',')}; rutas=${routes.slice(0, 15).join(',') || '-'}`);
    for (const asset of [...new Map(assets.map((entry) => [entry.href, entry])).values()].slice(0, 3)) {
      const js = await fetchText(asset.href, { headers: { Referer: samplePlayer.href }, timeoutMs: 5000, retries: 0, maxBytes: 1_500_000 });
      const paths = [...new Set(js.text.match(/\/api\/(?:[a-z0-9_-]+\/){0,3}[a-z0-9_-]+/gi) || [])];
      report(`PelisJuanita videoapp JS ${pathShape(asset)} HTTP ${js.status}; rutas=${paths.slice(0, 18).join(',') || '-'}; pistas=${[...new Set(js.text.match(hints) || [])].slice(0, 18).join(',')}`);
    }
    const staticFrames = extractEmbedCandidates(result.text, samplePlayer.href, { scanSameOrigin: false });
    const staticVimeos = staticFrames.find((link) => new URL(link).hostname === 'vimeos.net');
    function frameShape(text, url) {
      const $ = cheerio.load(text);
      const script = $('script:not([src])').map((_, el) => $(el).html() || '').get().join('\n');
      const refs = [...new Set(script.match(/\/api\/(?:[a-z0-9_-]+\/){0,3}[a-z0-9_-]+/gi) || [])];
      const config = [...script.matchAll(/\batob\(|\bm3u8\b|\bJSON\.parse\(|\bfetch\(|\.loadSource\(|\.src\s*=/gi)].slice(0, 18).map((match) => {
        const i = match.index;
        return script.slice(Math.max(0, i - 50), i + 85).replace(literals, '<str>').replace(/[A-Za-z0-9_+/-]{35,}/g, '<omitido>').replace(/\s+/g, ' ').trim();
      });
      const attr = [...new Set($('video, video source, video track').toArray().flatMap((el) => Object.keys(el.attribs || {}).map(safe)))];
      return `bytes=${text.length}; streams=${extractMediaUrlsFromText(text, url).length}; videoAttrs=${attr.join(',') || '-'}; rutas=${refs.slice(0, 9).join(',') || '-'}; JS=${config.join(' | ').slice(0, 2100) || '-'}`;
    }
    if (staticVimeos) {
      const direct = await fetchText(staticVimeos, { headers: { Referer: samplePlayer.href }, timeoutMs: 7000, retries: 0 });
      report(`PelisJuanita Vimeos desde Node HTTP ${direct.status}: ${frameShape(direct.text, staticVimeos)}`);
    } else report(`PelisJuanita Vimeos desde Node: iframe filtrado; candidatos=${staticFrames.length}`);
    const playerContext = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const embedded = await playerContext.newPage();
      const log = new Set();
      const playerFrames = [];
      embedded.on('response', (response) => {
        const frameUrl = new URL(response.url());
        if (frameUrl.origin !== 'https://vimeos.net' || response.request().resourceType() !== 'document' || playerFrames.length >= 2) return;
        playerFrames.push(response.text().then((text) => {
          return `HTTP ${response.status()} igual-estático=${response.url() === staticVimeos}; ${frameShape(text, response.url())}`;
        }).catch(() => `HTTP ${response.status()}, sin cuerpo`));
      });
      await playerContext.route('**/*', (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const type = request.resourceType();
        if (log.size < 25 && ['fetch', 'xhr', 'script', 'document'].includes(type)) {
          const path = type !== 'document' && url.origin === samplePlayer.origin ? pathShape(url) : '';
          log.add(`${type} ${request.method()} ${url.host}${path} [${[...url.searchParams.keys()].map(safe).join(',') || '-'}]`);
        }
        const allowed = (url.origin === samplePlayer.origin && !['image', 'media', 'font'].includes(type)) || (url.origin === 'https://vimeos.net' && type === 'document');
        return allowed && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
      });
      await embedded.goto(samplePlayer.href, { referer: `${origin}/`, waitUntil: 'domcontentloaded', timeout: 9000 }).catch(() => {});
      await embedded.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      const liveFrame = await embedded.locator('iframe').first().getAttribute('src', { timeout: 1500 }).catch(() => null);
      const liveHost = liveFrame ? new URL(liveFrame, samplePlayer).host : '-';
      report(`PelisJuanita videoapp navegador: iframe=${liveHost}; ${[...log].join(' | ') || '-'}`);
      report(`PelisJuanita videoapp Vimeos: ${(await Promise.all(playerFrames)).join(' | ') || '-'}; código=${snippets.join(' | ').slice(0, 740) || '-'}`);
    } finally {
      await playerContext.close();
    }
  }
} finally {
  await browser.close();
}
