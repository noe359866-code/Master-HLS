import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { encodeUserConfig } from '../src/userconfig.js';

async function start(t, env = {}) {
  const server = createApp({ baseConfig: getBaseConfig(env) }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

function manifestWithHost(base, host) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}/manifest.json`, { headers: { Host: host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
    });
    req.on('error', reject);
    req.end();
  });
}

const manifestPaths = ['/manifest.json', `/${encodeUserConfig({ maxStreams: 3 })}/manifest.json`];
const files = [
  ['logo', '/assets/logo-small.png', 'image/png', '89504e470d0a1a0a'],
  ['background', '/assets/hero.jpg', 'image/jpeg', 'ffd8ff'],
];
const origin = 'https://web.stremio.com';

test('default and personal manifests expose downloadable artwork with the correct CORS and image formats', async (t) => {
  const base = process.env.BRANDING_BASE_URL || await start(t);
  for (const path of manifestPaths) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    const manifest = await response.json();
    for (const [field, pathname, type, signature] of files) {
      const url = new URL(manifest[field]);
      assert.equal(url.origin, base);
      assert.equal(url.pathname, pathname);
      assert.equal(url.searchParams.get('v'), manifest.version);
      const image = await fetch(url, { headers: { Origin: origin } });
      assert.equal(image.status, 200);
      assert.equal(image.headers.get('content-type'), type);
      assert.equal(image.headers.get('access-control-allow-origin'), '*');
      const body = Buffer.from(await image.arrayBuffer());
      assert.ok(body.length > 1024);
      assert.equal(body.subarray(0, signature.length / 2).toString('hex'), signature);
    }
  }
});

test('artwork points to the external HTTPS origin behind a proxy or with PUBLIC_URL', async (t) => {
  const proxied = process.env.BRANDING_BASE_URL || await start(t);
  const canonical = await start(t, { PUBLIC_URL: 'https://fanpelis.example/' });
  const headers = { 'X-Forwarded-Host': 'preview.example', 'X-Forwarded-Proto': 'https' };
  for (const [base, expected] of [[proxied, 'https://preview.example'], [canonical, 'https://fanpelis.example']]) {
    for (const path of manifestPaths) {
      const manifest = await (await fetch(base + path, { headers })).json();
      for (const [field, pathname] of files) {
        const asset = new URL(manifest[field]);
        assert.equal(asset.origin, expected);
        assert.equal(asset.pathname, pathname);
      }
    }
  }
});

test('Beamup internal upstream hosts produce public HTTPS artwork and explicit PUBLIC_URL still wins', async (t) => {
  const base = await start(t);
  const canonical = await start(t, { PUBLIC_URL: 'https://fanpelis.example/' });
  const slug = 'a1b2c3d4e5f6-fanpelis-stremio-docker';
  const publicHost = `${slug}.baby-beamup.club`;
  const manifests = [
    await manifestWithHost(base, slug),
    await manifestWithHost(base, `${slug}:8123`),
    await (await fetch(`${base}/manifest.json`, { headers: { 'X-Forwarded-Host': slug, 'X-Forwarded-Proto': 'http' } })).json(),
    await (await fetch(`${base}/manifest.json`, { headers: { 'X-Forwarded-Host': `${publicHost}:443`, 'X-Forwarded-Proto': 'http' } })).json(),
  ];
  for (const manifest of manifests) {
    for (const [field, pathname] of files) {
      const asset = new URL(manifest[field]);
      assert.equal(asset.origin, `https://${publicHost}`);
      assert.equal(asset.pathname, pathname);
    }
  }
  const manifest = await (await fetch(`${canonical}/manifest.json`, { headers: { 'X-Forwarded-Host': slug } })).json();
  assert.equal(new URL(manifest.logo).origin, 'https://fanpelis.example');
  const generic = await (await fetch(`${base}/manifest.json`, { headers: { 'X-Forwarded-Host': 'internal' } })).json();
  assert.equal(new URL(generic.logo).origin, 'http://internal');
});
