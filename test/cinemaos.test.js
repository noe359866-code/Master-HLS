import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  buildCinemaOSMappingUrl,
  decryptCinemaOSEnc,
  resolveCinemaOSStreams,
} from '../src/providers/cinemaos.js';
import { PROVIDER_RESOLVERS } from '../src/providers/index.js';
import { getBaseConfig } from '../src/config.js';

const KEY = Buffer.alloc(32);
Buffer.from('i?LMTAx0Q6,:}50U', 'utf8').copy(KEY);
const IV = Buffer.from("W0;27ToaUpl_P%'c", 'utf8');

function encryptPayload(value) {
  const cipher = createCipheriv('aes-256-cbc', KEY, IV);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return body.toString('base64url');
}

async function fixture(t, handler) {
  let origin;
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    requests.push(url);
    await handler(req, res, url);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests };
}

function json(res, value) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

test('CinemaOS builds ARM mapping URLs only for validated TMDB and anime ids', () => {
  const arm = 'https://arm.haglund.dev/api/v2';
  assert.equal(buildCinemaOSMappingUrl({ type: 'series', tmdbId: '1429', season: 1, episode: 1 }, arm),
    'https://arm.haglund.dev/api/v2/themoviedb?id=1429');
  assert.equal(buildCinemaOSMappingUrl({ type: 'series', tmdbId: 'mal:16498', episode: 2 }, arm),
    'https://arm.haglund.dev/api/v2/ids?source=myanimelist&id=16498');
  assert.equal(buildCinemaOSMappingUrl({ type: 'movie', tmdbId: '../../admin' }, arm), null);
  assert.equal(buildCinemaOSMappingUrl({ type: 'movie', tmdbId: '550' }, 'https://user:pw@arm.example'), null);
});

test('CinemaOS decrypts MegaPlay enc payloads locally and rejects malformed ones', () => {
  const payload = { sources: { file: 'https://cdn.example/master.m3u8' } };
  assert.deepEqual(decryptCinemaOSEnc(encryptPayload(payload)), payload);
  assert.equal(decryptCinemaOSEnc('not-base64-of-a-valid-block'), null);
  assert.equal(decryptCinemaOSEnc(encryptPayload(['not', 'an', 'object'])), null);
});

test('CinemaOS is registered as an enabled, individually configurable provider', () => {
  assert.ok(PROVIDER_RESOLVERS.some(([name, flag]) => name === 'CinemaOS' && flag === 'enableCinemaOS'));
  assert.equal(getBaseConfig({}).enableCinemaOS, true);
  assert.equal(getBaseConfig({ ENABLE_CINEMAOS: '0' }).enableCinemaOS, false);
  // Upstream pacing like every other provider (previously unthrottled).
  assert.equal(getBaseConfig({}).cinemaOsMinIntervalMs, 500);
  assert.equal(getBaseConfig({ CINEMAOS_MIN_INTERVAL_MS: '1200' }).cinemaOsMinIntervalMs, 1200);
});

test('CinemaOS resolves MegaPlay SUB and DUB through the allowlisted fixture and keeps only direct HLS', async (t) => {
  const { origin, requests } = await fixture(t, (req, res, url) => {
    if (url.pathname === '/api/v2/themoviedb') {
      return json(res, [{ media: 'TV', 'themoviedb-season': 1, myanimelist: 16498, anilist: 100 }]);
    }
    if (url.pathname === '/stream/mal/16498/3/sub' || url.pathname === '/stream/mal/16498/3/dub') {
      const category = url.pathname.endsWith('/sub') ? 'sub' : 'dub';
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<title>File ${category === 'sub' ? 111 : 222} - MegaPlay</title>`);
    }
    if (url.pathname === '/stream/getSources' && url.searchParams.get('id') === '111') {
      return json(res, { enc: encryptPayload({ sources: { file: `${origin}/media/sub/index.m3u8` } }) });
    }
    if (url.pathname === '/stream/getSources' && url.searchParams.get('id') === '222') {
      return json(res, { file: `${origin}/media/dub/index.m3u8` });
    }
    res.writeHead(404).end();
  });

  const streams = await resolveCinemaOSStreams({ type: 'series', tmdbId: '1429', season: 1, episode: 3 }, {
    cinemaOsArmBaseUrl: `${origin}/api/v2`,
    cinemaOsMegaPlayBaseUrl: origin,
    providerTimeoutMs: 4000,
  });

  assert.deepEqual(streams.map((stream) => stream.language).sort(), ['ENG', 'JPN']);
  assert.ok(streams.every((stream) => stream.provider === 'CinemaOS' && stream.format === 'hls'));
  assert.ok(streams.every((stream) => stream.headers.Referer === `${origin}/`));
  assert.ok(requests.some((url) => url.pathname === '/api/v2/themoviedb'));
});

test('CinemaOS skips the ARM mapping call entirely for known non-animation genres', async (t) => {
  const { origin, requests } = await fixture(t, (_req, res) => res.writeHead(404).end());
  const config = {
    cinemaOsArmBaseUrl: `${origin}/api/v2`,
    cinemaOsMegaPlayBaseUrl: origin,
  };
  // Conclusive live-action metadata: no mapping request may be burned.
  assert.deepEqual(await resolveCinemaOSStreams(
    { type: 'movie', tmdbId: '550', genres: ['Drama', 'Thriller'] }, config,
  ), []);
  assert.equal(requests.length, 0);
  // Fail-open: unknown genres still run the mapping lookup exactly as before.
  assert.deepEqual(await resolveCinemaOSStreams({ type: 'movie', tmdbId: '550' }, config), []);
  assert.equal(requests.length, 1);
  // Spanish genre name for animation also passes the gate.
  assert.deepEqual(await resolveCinemaOSStreams(
    { type: 'movie', tmdbId: '550', genres: ['Animación'] }, config,
  ), []);
  assert.equal(requests.length, 2);
});

test('CinemaOS returns nothing for ids it cannot map and never forwards non-HLS or unsafe media', async (t) => {
  const { origin } = await fixture(t, (req, res, url) => {
    if (url.pathname === '/api/v2/themoviedb') return json(res, []);
    res.writeHead(404).end();
  });
  assert.deepEqual(await resolveCinemaOSStreams({ type: 'movie', tmdbId: '550' }, {
    cinemaOsArmBaseUrl: `${origin}/api/v2`,
    cinemaOsMegaPlayBaseUrl: origin,
  }), []);
});
