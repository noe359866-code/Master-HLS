import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { checkBeamup, normalizeBeamupOrigin } from '../scripts/check-beamup.js';

const origin = 'https://a1b2c3d4e5f6-fanpelis-stremio.baby-beamup.club';
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

test('Beamup accepts only a public HTTPS deployment origin, not install links or credentials', () => {
  assert.equal(normalizeBeamupOrigin(`${origin}/`), origin);
  for (const value of [
    '', origin.replace('https:', 'http:'), 'https://localhost', 'https://127.0.0.1',
    'https://a1b2c3d4e5f6-fanpelis-stremio.baby-beamup.club.evil.test',
    origin.replace('https://', 'https://user:secret@'), `${origin}:8443`,
    `${origin}/manifest.json`, `${origin}/?cfg=token`, `${origin}/#secret`,
  ]) {
    assert.throws(() => normalizeBeamupOrigin(value), /origen HTTPS de Beamup/);
  }
});

test('Beamup check validates the running addon, HTTPS artwork and install URL via proxy headers', async (t) => {
  const config = getBaseConfig({ PORT: '7412' });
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
  assert.equal(result.tmdbConfigured, false);
  assert.equal(result.catalogSource, 'nuvio-cinemeta');
  assert.equal(result.catalogCount, 18);
  assert.deepEqual(requests, [
    'GET /health', 'GET /manifest.json', 'HEAD /assets/logo-small.png',
    'HEAD /assets/hero.jpg', 'GET /configure',
  ]);
});

test('Beamup check refuses to announce keyless catalogs missing from the manifest', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    calls.push(path);
    const json = path === '/health'
      ? { ok: true, addon: 'Fanpelis', version: VERSION, catalogSource: 'nuvio-cinemeta', catalogCount: 18 }
      : { id: 'com.fanpelis.stremio', version: VERSION, resources: ['stream'], catalogs: [] };
    return new Response(JSON.stringify(json), { headers: { 'Content-Type': 'application/json' } });
  };
  await assert.rejects(checkBeamup(origin, { fetchImpl }), /catálogos ausentes/);
  assert.deepEqual(calls, ['/health', '/manifest.json']);
});

test('Beamup check refuses to announce a link when the manifest points to foreign artwork', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(`${options.method} ${new URL(url).pathname}`);
    const path = new URL(url).pathname;
    const json = path === '/health'
      ? { ok: true, addon: 'Fanpelis', version: VERSION, catalogSource: 'nuvio-cinemeta', catalogCount: 18 }
      : { id: 'com.fanpelis.stremio', version: VERSION, resources: ['stream', 'catalog', 'meta'],
        catalogs: Array.from({ length: 18 }),
        logo: 'https://elsewhere.example/logo.png', background: `${origin}/assets/hero.jpg` };
    return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  await assert.rejects(checkBeamup(origin, { fetchImpl, version: VERSION }), /logo.*HTTPS.*Beamup/);
  assert.deepEqual(calls, ['GET /health', 'GET /manifest.json']);
});
