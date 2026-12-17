import { createRequire } from 'node:module';
import { join } from 'node:path';

// Candidate URLs and route shapes are taken from the MIT-licensed source adapters
// in itsjnz007/Stremonster at 78b048aee9060c32ca1e8d355270cdca4d4bac46.
const samples = [
  { label: 'Interstellar', type: 'movie', id: '157336' },
  { label: 'Breaking Bad S1E1', type: 'series', id: '1396', season: '1', episode: '1' },
];
const providers = [
  {
    name: 'Movy (Stremonster MIT)',
    origin: 'https://www.movy.sx',
    url: (media) => media.type === 'movie'
      ? `https://www.movy.sx/movie/${media.id}?play=true`
      : `https://www.movy.sx/tv/${media.id}/${media.season}/${media.episode}?play=true`,
  },
  {
    name: '7Movies (Stremonster MIT)',
    origin: 'https://7movies.ac',
    url: (media) => media.type === 'movie'
      ? `https://7movies.ac/movie/${media.id}/watch`
      : `https://7movies.ac/tv/${media.id}/watch?season=${media.season}&episode=${media.episode}`,
  },
  {
    name: 'CineJoy (Stremonster MIT)',
    origin: 'https://cinejoy.pk',
    url: (media) => media.type === 'movie'
      ? `https://cinejoy.pk/watch/movie/${media.id}`
      : `https://cinejoy.pk/watch/tv/${media.id}/${media.season}/${media.episode}`,
  },
];

function annotate(message) {
  console.log(message);
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::notice::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  }
}

const { chromium } = createRequire(join(process.env.RUNNER_TEMP, 'provider-browser', 'package.json'))('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const results = [];

// Read-only probes: only public HTTP(S) GET/HEAD requests are allowed; do not
// submit forms, download media bodies, or log signed URLs/query values.
await context.route('**/*', (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const blockedHost = /^(?:localhost|.*\.localhost|.*\.local)$/i.test(url.hostname) ||
    /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname);
  const allow = ['http:', 'https:'].includes(url.protocol) && !blockedHost &&
    ['GET', 'HEAD'].includes(request.method());
  return allow ? route.continue() : route.abort();
});

try {
  for (const provider of providers) {
    for (const media of samples) {
      const candidates = new Map();
      const page = await context.newPage();
      page.on('response', async (response) => {
        try {
          const url = new URL(response.url());
          const headers = await response.allHeaders();
          const type = String(headers['content-type'] || '').toLowerCase();
          const looksHls = /\.m3u8(?:$|[?#])/i.test(url.href) || /mpegurl/.test(type);
          const looksMp4 = /\.mp4(?:$|[?#])/i.test(url.href) || /video\/mp4|application\/mp4/.test(type);
          if (!response.ok() || (!looksHls && !looksMp4)) return;
          let verified = false;
          if (looksHls) {
            const body = await response.text().catch(() => '');
            verified = body.slice(0, 262144).includes('#EXTM3U');
          } else {
            verified = [200, 206].includes(response.status()) &&
              (/video\/mp4|application\/mp4/.test(type) || Boolean(headers['content-range']));
          }
          const key = `${url.hostname}|${looksHls ? 'HLS' : 'MP4'}|${verified ? 'verified' : 'candidate'}`;
          candidates.set(key, { host: url.hostname, format: looksHls ? 'HLS' : 'MP4', verified });
        } catch { /* A failed media probe is recorded as no candidate. */ }
      });
      const response = await page.goto(provider.url(media), {
        waitUntil: 'domcontentloaded', timeout: 15000,
      }).catch(() => null);
      await page.waitForTimeout(6500).catch(() => {});
      const title = (await page.title().catch(() => ''))
        .replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 50);
      results.push({
        provider: provider.name,
        sample: media.label,
        pageStatus: response?.status() || 0,
        title: title || '-',
        candidates: [...candidates.values()],
      });
      await page.close();
    }
  }
} finally {
  await browser.close();
}

for (const result of results) {
  const verified = result.candidates.filter((candidate) => candidate.verified);
  const formats = [...new Set(result.candidates.map((candidate) => candidate.format))].join(',') || '-';
  const hosts = [...new Set(result.candidates.map((candidate) => candidate.host))].join(',') || '-';
  annotate(`${result.provider} | ${result.sample} | page=${result.pageStatus} | candidates=${result.candidates.length} | verified=${verified.length} (${verified.map((candidate) => candidate.format).join(',') || '-'}) | hosts=${hosts} | title=${result.title}`);
}
