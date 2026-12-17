import { createRequire } from 'node:module';
import { join } from 'node:path';

const origin = 'https://flixhqz.com';
const { chromium } = createRequire(join(process.env.RUNNER_TEMP, 'lamovie-browser', 'package.json'))('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const page = await context.newPage();
const observed = new Map();

// Read-only public-site diagnosis: same-origin GET resources only; block all
// third-party requests, media, forms and any non-GET request.
await context.route('**/*', (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const allowed = url.origin === origin && !['image', 'media', 'font'].includes(request.resourceType());
  return allowed && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
});
page.on('request', (request) => {
  const url = new URL(request.url());
  if (url.origin !== origin) return;
  const keys = [...url.searchParams.keys()].filter((key) => /^[a-z0-9_]{1,40}$/i.test(key)).sort().join(',') || '-';
  const route = `${request.method()} ${url.pathname} params=${keys}`;
  observed.set(route, { route, status: 0 });
});
page.on('response', (response) => {
  const url = new URL(response.url());
  if (url.origin !== origin) return;
  const keys = [...url.searchParams.keys()].filter((key) => /^[a-z0-9_]{1,40}$/i.test(key)).sort().join(',') || '-';
  const route = `${response.request().method()} ${url.pathname} params=${keys}`;
  observed.set(route, { route, status: response.status() });
});

try {
  const response = await page.goto(`${origin}/search/?q=Interstellar`, {
    waitUntil: 'domcontentloaded', timeout: 12000,
  }).catch(() => null);
  await page.waitForTimeout(2500);
  const details = await page.locator('a[href]').evaluateAll((anchors) => anchors
    .map((anchor) => anchor.getAttribute('href') || '')
    .filter((href) => /\/(?:movie|tv)\/[^/]+-\d+\/?/i.test(href)).length);
  const title = (await page.title()).replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const result = `FlixHQ browser GET /search/ HTTP ${response?.status() || 0} title=${title || '-'} detail-links=${details} requests=${JSON.stringify([...observed.values()])}`;
  console.log(result);
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::notice::${result.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  }
} finally {
  await browser.close();
}
