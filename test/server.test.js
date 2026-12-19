import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { getBaseConfig } from '../src/config.js';
import { createHandler } from '../src/server.js';
import { encodeUserConfig } from '../src/userconfig.js';

let server;
let base;

before(async () => {
  const config = { ...getBaseConfig({}), enableArchive: false, streamSources: [], verifyStreams: false };
  server = createServer(createHandler(config));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});

async function getJson(path) {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
}

test('/health anuncia Fanpelis solo-stream', async () => {
  const { status, body } = await getJson('/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.addon, 'Fanpelis');
  assert.equal(body.streamOnly, true);
  assert.ok(body.mediaFormats.includes('hls'));
  assert.ok(body.mediaFormats.includes('mp4'));
});

test('/manifest.json: mismo id y nombre, solo recurso stream', async () => {
  const { status, body } = await getJson('/manifest.json');
  assert.equal(status, 200);
  assert.equal(body.id, 'com.fanpelis.stremio');
  assert.equal(body.name, 'Fanpelis');
  assert.deepEqual(body.resources, ['stream']);
  assert.deepEqual(body.catalogs, []);
  assert.match(body.logo, /\/assets\/logo-small\.png\?v=/);
  assert.match(body.background, /\/assets\/hero\.jpg\?v=/);
});

test('manifiesto con config respeta formatos elegidos', async () => {
  const encoded = encodeUserConfig({ formats: ['hls'], maxStreams: 3, verify: true });
  const { body } = await getJson(`/${encoded}/manifest.json`);
  assert.equal(body.id, 'com.fanpelis.stremio');
  assert.deepEqual(body.resources, ['stream']);
  assert.match(body.description, /HLS/);
  assert.doesNotMatch(body.description, /MP4/);
});

test('catalog y meta devuelven 404', async () => {
  assert.equal((await getJson('/catalog/movie/top.json')).status, 404);
  assert.equal((await getJson('/meta/movie/tt0816692.json')).status, 404);
});

test('stream con ID inválido devuelve lista vacía, no error', async () => {
  const { status, body } = await getJson('/stream/movie/invalid.json');
  assert.equal(status, 200);
  assert.deepEqual(body.streams, []);
});

test('/configure y landing son HTML con los formatos', async () => {
  const configure = await (await fetch(`${base}/configure`)).text();
  assert.match(configure, /HLS/);
  assert.match(configure, /MP4/);
  const landing = await (await fetch(`${base}/`)).text();
  assert.match(landing, /Fanpelis/);
  assert.match(landing, /manifest\.json/);
});

test('assets de marca se sirven con CORS', async () => {
  const res = await fetch(`${base}/assets/logo-small.png`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const body = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...body.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('/debug sin token devuelve 404', async () => {
  assert.equal((await getJson('/debug/movie/tt0137523.json')).status, 404);
});
