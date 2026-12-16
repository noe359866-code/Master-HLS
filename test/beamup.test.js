import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { checkBeamup, normalizeBeamupOrigin } from '../scripts/check-beamup.js';

const origin = 'https://a1b2c3d4e5f6-fanpelis-stremio-docker.baby-beamup.club';
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const manifest = {
  id: 'com.fanpelis.stremio', version: VERSION, resources: ['stream'], catalogs: [],
  logo: `${origin}/assets/logo-small.png?v=${VERSION}`,
  background: `${origin}/assets/hero.jpg?v=${VERSION}`,
};
const health = { ok: true, addon: 'Fanpelis', version: VERSION, streamOnly: true };

test('Beamup accepts only a public HTTPS deployment origin, not install links or credentials', () => {
  assert.equal(normalizeBeamupOrigin(`${origin}/`), origin);
  for (const value of [
    '', origin.replace('https:', 'http:'), 'https://localhost', 'https://127.0.0.1',
    'https://a1b2c3d4e5f6-fanpelis-stremio-docker.baby-beamup.club.evil.test',
    origin.replace('https://', 'https://user:secret@'), `${origin}:8443`,
    `${origin}/manifest.json`, `${origin}/?cfg=token`, `${origin}/#secret`,
  ]) {
    assert.throws(() => normalizeBeamupOrigin(value), /origen HTTPS de Beamup/);
  }
});

test('Beamup check validates the stream-only addon, HTTPS artwork and absent public catalog/meta routes', async (t) => {
  const config = getBaseConfig({ PORT: '7412', TMDB_API_KEY: 'server-key', ENABLE_CATALOGS: '1' });
  assert.equal(config.port, 7412); // Beamup supplies PORT; the app must honor it.
  const server = createApp({ baseConfig: config }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const local = `http://127.0.0.1:${server.address().port}`;
  const requests = [];
  const fetchImpl = (url, options) => {
    const parsed = new URL(url);
    requests.push(`${options.method} ${parsed.pathname}`);
    assert.equal(parsed.origin, origin); // Never probe some other host.
    return fetch(`${local}${parsed.pathname}${parsed.search}`, {
      ...options,
      headers: {
        ...options.headers,
        'X-Forwarded-Host': new URL(origin).host,
        'X-Forwarded-Proto': 'https',
      },
    });
  };
  const result = await checkBeamup(origin, { fetchImpl });
  assert.equal(result.manifestUrl, `${origin}/manifest.json`);
  assert.equal(result.configureUrl, `${origin}/configure`);
  assert.equal(result.streamOnly, true);
  assert.deepEqual(requests, [
    'GET /health', 'GET /manifest.json', 'HEAD /assets/logo-small.png',
    'HEAD /assets/hero.jpg', 'GET /configure', 'GET /catalog/movie/mh-netflix.json',
    'GET /meta/movie/tt0816692.json',
  ]);
});

test('Beamup check rejects any catalog or meta announced, even if stream is present', async () => {
  for (const advertised of [
    { ...manifest, resources: ['stream', 'catalog'] },
    { ...manifest, resources: ['stream', 'meta'] },
    { ...manifest, catalogs: [{ type: 'movie', id: 'mh-netflix' }] },
    { ...manifest, resources: [] },
  ]) {
    const calls = [];
    const fetchImpl = async (url) => {
      const path = new URL(url).pathname;
      calls.push(path);
      return Response.json(path === '/health' ? health : advertised);
    };
    await assert.rejects(checkBeamup(origin, { fetchImpl }), /exclusivamente stream/);
    assert.deepEqual(calls, ['/health', '/manifest.json']);
  }
});

test('Beamup check refuses to announce a link when the manifest points to foreign artwork', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(`${options.method} ${new URL(url).pathname}`);
    const path = new URL(url).pathname;
    return Response.json(path === '/health' ? health : { ...manifest, logo: 'https://elsewhere.example/logo.png' });
  };
  await assert.rejects(checkBeamup(origin, { fetchImpl }), /logo.*HTTPS.*Beamup/);
  assert.deepEqual(calls, ['GET /health', 'GET /manifest.json']);
});

test('Beamup check rejects undisclosed live catalog/meta routes', async () => {
  for (const exposed of ['/catalog/movie/mh-netflix.json', '/meta/movie/tt0816692.json']) {
    const calls = [];
    const fetchImpl = async (url, options) => {
      const path = new URL(url).pathname;
      calls.push(`${options.method} ${path}`);
      if (path === '/health') return Response.json(health);
      if (path === '/manifest.json') return Response.json(manifest);
      if (path === '/configure') return new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
      if (path.startsWith('/assets/')) {
        return new Response(null, { headers: {
          'Content-Type': path.endsWith('.png') ? 'image/png' : 'image/jpeg',
          'Access-Control-Allow-Origin': '*', 'Content-Length': '100',
        } });
      }
      return Response.json({ error: 'Not found' }, { status: path === exposed ? 200 : 404 });
    };
    await assert.rejects(checkBeamup(origin, { fetchImpl }), /se esperaba HTTP 404, llegó 200/);
    assert.equal(calls.at(-1), `GET ${exposed}`);
  }
});
