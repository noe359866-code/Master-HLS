#!/usr/bin/env node
// Verifica el contrato público del addon en Beamup (o en local con --offline):
// /health, manifiesto solo-stream, assets de marca y /configure.
// Uso:
//   node scripts/check-beamup.js --offline
//   node scripts/check-beamup.js https://<hash>-fanpelis-stremio.baby-beamup.club
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { getBaseConfig } from '../src/config.js';
import { createHandler } from '../src/server.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const TIMEOUT_MS = 8000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function getJson(origin, path) {
  const res = await fetch(`${origin}${path}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'Cache-Control': 'no-cache' },
  });
  assert(res.ok, `${path}: HTTP ${res.status}`);
  return res.json();
}

async function check(origin) {
  const health = await getJson(origin, `/health?beamup=1&_=${Date.now()}`);
  assert(health.ok === true, '/health: ok !== true');
  assert(health.addon === 'Fanpelis', `/health: addon inesperado (${health.addon})`);
  assert(health.version === version, `/health: versión ${health.version} != ${version} (¿caché de Beamup?)`);
  assert(health.streamOnly === true, '/health: streamOnly !== true');

  const manifest = await getJson(origin, '/manifest.json');
  assert(manifest.version === version, `/manifest.json: versión ${manifest.version} != ${version}`);
  assert(manifest.id === 'com.fanpelis.stremio', `/manifest.json: id inesperado (${manifest.id})`);
  assert(manifest.name === 'Fanpelis', `/manifest.json: nombre inesperado (${manifest.name})`);
  assert(
    Array.isArray(manifest.resources) && manifest.resources.length === 1 && manifest.resources[0] === 'stream',
    '/manifest.json: se esperaba exclusivamente el recurso stream',
  );
  assert(Array.isArray(manifest.catalogs) && manifest.catalogs.length === 0, '/manifest.json: catalogs debe estar vacío');

  const artwork = [
    ['logo', '/assets/logo-small.png', 'image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ['background', '/assets/hero.jpg', 'image/jpeg', [0xff, 0xd8, 0xff]],
  ];
  for (const [field, path, mime, magic] of artwork) {
    let asset;
    try {
      asset = new URL(manifest[field]);
    } catch {}
    assert(asset, `manifest.${field}: falta o no es URL válida`);
    assert(asset.origin === origin, `manifest.${field}: origen ${asset.origin} != ${origin}`);
    assert(asset.pathname === path, `manifest.${field}: ruta ${asset.pathname} != ${path}`);
    assert(asset.searchParams.get('v') === version, `manifest.${field}: ?v= debe ser ${version}`);

    const res = await fetch(`${origin}${asset.pathname}${asset.search}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    assert(res.ok, `${path}: HTTP ${res.status}`);
    assert(String(res.headers.get('content-type') || '').startsWith(mime), `${path}: content-type incorrecto`);
    assert(res.headers.get('access-control-allow-origin') === '*', `${path}: falta CORS *`);
    const body = Buffer.from(await res.arrayBuffer());
    assert(body.length > 0 && magic.every((b, i) => body[i] === b), `${path}: contenido no es ${mime}`);
  }

  const configure = await fetch(`${origin}/configure`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  assert(configure.ok && /^text\/html\b/i.test(configure.headers.get('content-type') || ''), '/configure: no devolvió HTML');
  await configure.body?.cancel().catch(() => {});

  for (const path of ['/catalog/movie/mh-netflix.json', '/meta/movie/tt0816692.json']) {
    const res = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel().catch(() => {});
    assert(res.status === 404, `${path}: se esperaba 404, llegó ${res.status}`);
  }

  const streams = await getJson(origin, '/stream/movie/invalid.json');
  assert(Array.isArray(streams.streams), '/stream/movie/invalid.json: streams debe ser un array');

  return { origin, manifestUrl: `${origin}/manifest.json`, configureUrl: `${origin}/configure`, version };
}

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes('--offline');
  const originArg = args.find((a) => !a.startsWith('--'));

  if (offline) {
    const config = { ...getBaseConfig({}), enableArchive: false, streamSources: [], verifyStreams: false };
    const server = createServer(createHandler(config));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const result = await check(`http://127.0.0.1:${port}`);
      console.log(`Beamup (offline) OK: ${result.manifestUrl}`);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    return;
  }

  const rawOrigin = originArg || process.env.BEAMUP_URL || process.env.PUBLIC_URL || '';
  if (!rawOrigin) {
    console.error('Uso: node scripts/check-beamup.js --offline');
    console.error('  o: node scripts/check-beamup.js https://<hash>-fanpelis-stremio.baby-beamup.club');
    process.exit(2);
  }
  const origin = rawOrigin.replace(/\/+$/, '');
  assert(/^https?:\/\//i.test(origin), `Origen inválido: ${origin}`);
  const result = await check(origin);
  console.log(`Beamup OK: ${result.manifestUrl}`);
  console.log(`Configurar: ${result.configureUrl}`);
}

main().catch((error) => {
  console.error(`check-beamup: ${error.message}`);
  process.exit(1);
});
