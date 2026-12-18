import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { getDefaultBeamupProject } from './beamup-project.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const beamupHost = `000000000000-${getDefaultBeamupProject()}.baby-beamup.club`;

async function freePort() {
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function manifestWithHost(origin, host) {
  return new Promise((resolve, reject) => {
    const request = http.get(`${origin}/manifest.json`, { headers: { Host: host } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
  });
}

const port = Number(process.env.HTTP_SMOKE_PORT) || await freePort();
const origin = `http://127.0.0.1:${port}`;
const env = {
  ...process.env, PORT: String(port), LOG_REQUESTS: '0', TRUST_PROXY_HOPS: '0',
  PUBLIC_URL: '', TMDB_API_KEY: '', CONFIG_SECRET: '', DEBUG_TOKEN: '',
};
const child = spawn(process.execPath, ['src/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
let exited = null;
const exit = new Promise((resolve) => {
  child.once('exit', (code, signal) => { exited = { code, signal }; resolve(exited); });
  child.once('error', (error) => { exited = { error }; resolve(exited); });
});
child.stdout.on('data', (chunk) => { logs += chunk.toString(); });
child.stderr.on('data', (chunk) => { logs += chunk.toString(); });

try {
  let ready = false;
  for (let attempt = 0; attempt < 50 && !exited; attempt++) {
    try {
      const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(500) });
      await response.body?.cancel();
      if (response.ok) { ready = true; break; }
    } catch { /* Wait for the direct Node process. */ }
    await delay(100);
  }
  assert.ok(ready, `El servidor no arrancó en ${origin}: ${logs}`);
  assert.match(logs, /listening on http:\/\/0\.0\.0\.0:/);

  const health = await fetch(`${origin}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.equal(health.headers.get('x-accel-expires'), '0');
  assert.match(health.headers.get('keep-alive') || '', /timeout=65/);
  const healthData = await health.json();
  assert.equal(healthData.ok, true);
  assert.equal(healthData.addon, 'Fanpelis');
  assert.equal(healthData.version, version);
  assert.equal(healthData.streamOnly, true);

  const manifestResponse = await fetch(`${origin}/manifest.json`);
  assert.equal(manifestResponse.status, 200);
  assert.equal(manifestResponse.headers.get('access-control-allow-origin'), '*');
  assert.equal(manifestResponse.headers.get('x-accel-expires'), '60');
  const manifest = await manifestResponse.json();
  assert.equal(manifest.id, 'com.fanpelis.stremio');
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.catalogs, []);
  assert.equal(manifest.behaviorHints.configurable, true);
  for (const [field, pathname, mime] of [
    ['logo', '/assets/logo-small.png', 'image/png'], ['background', '/assets/hero.jpg', 'image/jpeg'],
  ]) {
    const artwork = new URL(manifest[field]);
    assert.equal(artwork.origin, origin);
    assert.equal(artwork.pathname, pathname);
    assert.equal(artwork.searchParams.get('v'), version);
    const asset = await fetch(artwork);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), mime);
    assert.equal(asset.headers.get('access-control-allow-origin'), '*');
    assert.ok((await asset.arrayBuffer()).byteLength > 0, 'artwork must download, not only stat');
  }

  const proxied = await manifestWithHost(origin, beamupHost.split('.')[0]);
  assert.equal(proxied.status, 200);
  assert.equal(new URL(proxied.body.logo).origin, `https://${beamupHost}`);
  const configure = await fetch(`${origin}/configure`);
  assert.equal(configure.status, 200);
  assert.match(configure.headers.get('content-type'), /text\/html/);
  assert.equal(configure.headers.get('x-accel-expires'), '0');
  assert.match(await configure.text(), /Fanpelis/);

  const preflight = await fetch(`${origin}/config-link`, { method: 'OPTIONS', headers: {
    Origin: 'https://web.stremio.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
  const config = await fetch(`${origin}/config-link`, { method: 'POST', headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ lang: 'es-MX', maxStreams: 3 }) });
  assert.equal(config.status, 200);
  assert.equal(config.headers.get('x-accel-expires'), '0');
  const personal = new URL((await config.json()).url);
  assert.equal(personal.origin, origin);
  assert.equal((await fetch(personal)).status, 200);

  const invalid = await fetch(`${origin}/stream/movie/invalid.json`);
  assert.equal(invalid.status, 200);
  assert.equal(invalid.headers.get('x-accel-expires'), '0');
  assert.deepEqual(await invalid.json(), { streams: [] });
  for (const path of ['/catalog/movie/mh-netflix.json', '/meta/movie/tt0816692.json']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('x-accel-expires'), '0');
    await response.body?.cancel();
  }

  child.kill('SIGTERM');
  const result = await Promise.race([exit, delay(2000).then(() => null)]);
  assert.deepEqual(result, { code: 0, signal: null }, `SIGTERM no cerró el servidor: ${logs}`);
  assert.match(logs, /SIGTERM received, closing server/);
  console.log(`Smoke HTTP correcto: salud, manifiesto, imágenes, configuración, CORS, 404 y SIGTERM (v${version}).`);
} finally {
  if (!exited) {
    child.kill('SIGTERM');
    await Promise.race([exit, delay(2000)]);
    if (!exited) child.kill('SIGKILL');
  }
}
