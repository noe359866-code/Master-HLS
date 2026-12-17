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
      const apiCalls = new Map();
      const playerCode = new Set();
      const page = await context.newPage();
      page.on('request', (request) => {
        if (!['fetch', 'xhr'].includes(request.resourceType()) || apiCalls.size >= 12) return;
        try {
          const url = new URL(request.url());
          const path = url.pathname.split('/').map((segment) => {
            if (/^\d+$/.test(segment)) return '{id}';
            if (segment.length >= 24 && /^[A-Za-z0-9_-]+$/.test(segment)) return '{token}';
            return segment;
          }).join('/');
          const keys = [...url.searchParams.keys()].filter((key) => /^[a-z0-9_]{1,40}$/i.test(key)).sort().join(',') || '-';
          apiCalls.set(request.url(), { path: `${request.method()} ${path} params=${keys}`, status: 0, type: '-', mediaRefs: 0 });
        } catch { /* Ignore malformed or non-HTTP request URLs. */ }
      });
      page.on('response', async (response) => {
        try {
          const contentType = String(response.headers()['content-type'] || '');
          if (/javascript/i.test(contentType) && playerCode.size < 6) {
            const script = await response.text().catch(() => '');
            for (const term of ['b35ebba4', 'STREAM_API_URL', 'c=async', 'async c=']) {
              const at = script.indexOf(term);
              if (at < 0) continue;
              const raw = script.slice(Math.max(0, at - 300), Math.min(script.length, at + 700));
              const safe = raw.replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
                .replace(/[A-Za-z0-9+/_=-]{16,}/g, '[opaque]')
                .replace(/\s+/g, ' ').slice(0, 850);
              playerCode.add(`${term}: ${safe}`);
            }
          }
        } catch { /* Ignore script inspection failures. */ }
        try {
          const request = response.request();
          const call = apiCalls.get(request.url());
          if (call) {
            call.status = response.status();
            const headers = await response.allHeaders();
            call.type = String(headers['content-type'] || '').split(';')[0].slice(0, 40) || '-';
            const body = /json|text\/plain/i.test(call.type)
              ? await response.text().catch(() => '') : '';
            const data = (() => { try { return JSON.parse(body); } catch { return null; } })();
            const mediaHosts = new Set();
            const schema = new Set();
            const inspect = (value, prefix = '', depth = 0) => {
              if (depth > 6 || value == null) return;
              if (typeof value === 'string') {
                if (/^https?:\/\//i.test(value)) {
                  try {
                    const url = new URL(value);
                    if (/m3u8|mp4|stream|source/i.test(`${url.pathname} ${url.searchParams.keys().toString()}`)) {
                      mediaHosts.add(url.hostname);
                      schema.add(`${prefix || 'value'}:url`);
                    }
                  } catch { /* Ignore malformed URLs. */ }
                } else if (prefix && value.length > 0) schema.add(`${prefix}:${value.length > 200 ? 'long-string' : 'string'}`);
                return;
              }
              if (Array.isArray(value)) { value.slice(0, 10).forEach((item) => inspect(item, `${prefix}[]`, depth + 1)); return; }
              if (typeof value === 'object') {
                Object.entries(value).slice(0, 30).forEach(([key, item]) => {
                  if (/^[a-z0-9_-]{1,40}$/i.test(key)) inspect(item, prefix ? `${prefix}.${key}` : key, depth + 1);
                });
              }
            };
            inspect(data);
            if (!data && body) {
              const urls = body.match(/https?:\/\/[^\s"'<>]+/gi) || [];
              for (const candidate of urls) {
                try { mediaHosts.add(new URL(candidate).hostname); } catch { /* Ignore malformed URLs. */ }
              }
              call.bodyKind = /^\s*</.test(body) ? 'html' : 'text';
              call.bodyLength = body.length;
              if (urls.length) schema.add(`urls:${urls.length}`);
              if (new URL(request.url()).pathname === '/miami/sources') {
                call.preview = body
                  .replace(/https?:\/\/[^\s"'<>]+/gi, (raw) => { try { return `${new URL(raw).origin}/{url}`; } catch { return '[url]'; } })
                  .replace(/[A-Za-z0-9+/_=-]{20,}/g, '[opaque]')
                  .replace(/\s+/g, ' ').slice(0, 180);
              }
            } else if (data) {
              call.bodyKind = Array.isArray(data) ? 'array' : typeof data;
              call.bodyLength = body.length;
            }
            call.mediaHosts = [...mediaHosts].slice(0, 8);
            call.schema = [...schema].slice(0, 20);
          }
        } catch { /* Keep the request entry without parsed body details. */ }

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
        apiCalls: [...apiCalls.values()],
        playerCode: [...playerCode],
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
  const api = result.apiCalls.map((call) => `${call.status} ${call.path} type=${call.type}${call.bodyKind ? ` body=${call.bodyKind}/${call.bodyLength}` : ''}${call.mediaHosts?.length ? ` mediaHosts=${call.mediaHosts.join(',')}` : ''}${call.schema?.length ? ` schema=${call.schema.join(',')}` : ''}${call.keys ? ` keys=${call.keys}` : ''}${call.preview ? ` preview=${call.preview}` : ''}`).join(' ~ ') || '-';
  annotate(`${result.provider} | ${result.sample} | page=${result.pageStatus} | candidates=${result.candidates.length} | verified=${verified.length} (${verified.map((candidate) => candidate.format).join(',') || '-'}) | hosts=${hosts} | api=${api} | playerCode=${result.playerCode.join(' || ') || '-'} | title=${result.title}`);
}
