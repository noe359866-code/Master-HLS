import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { coverageStatus, describePage, probe, selectSmokeProviders } from '../scripts/smoke-providers.js';
import { resolveCineCalidadStreams } from '../src/providers/spanish-catalogs.js';
import { clearVerifyCache } from '../src/utils/stream.js';

const origin = 'https://provider.example';
const request = `${origin}/?s=fixture`;

test('general live diagnostics explicitly include all providers, including disabled ones', () => {
  const disabled = selectSmokeProviders({ general: true, config: {} });
  assert.equal(disabled.length, 16);
  assert.ok(disabled.some(([name]) => name === 'AnimeFLV'));
  assert.ok(disabled.some(([name]) => name === 'VideoApp'));
  assert.deepEqual(selectSmokeProviders({ config: {} }), []);
  assert.deepEqual(selectSmokeProviders().map(([name]) => name).sort(), ['AnimeAV1', 'Pelis182']);
});

test('coverage labels distinguish full, partial and empty sample results', () => {
  const movieAndSeries = (movieHls, seriesHls) => [
    { provider: 'Pelis182', media: { type: 'movie' }, hls: movieHls },
    { provider: 'Pelis182', media: { type: 'series' }, hls: seriesHls },
  ];
  assert.equal(coverageStatus(movieAndSeries(1, 0)), 'cobertura parcial');
  assert.equal(coverageStatus(movieAndSeries(0, 0)), 'sin HLS verificado');
  assert.equal(coverageStatus(movieAndSeries(1, 1)), 'HLS verificado');
  assert.equal(coverageStatus([
    { provider: 'AnimeAV1', media: { type: 'series' }, hls: 2 },
  ]), 'HLS verificado');
  assert.equal(coverageStatus([
    { provider: 'DramaFun', media: { type: 'series' }, hls: 1 },
  ]), 'HLS verificado');
});

test('a structural HTTP diagnosis does not treat a challenge page as a successful search', () => {
  const response = { ok: true, status: 200, url: request, text: '<title>Just a moment...</title><form id="challenge-form"></form>' };
  assert.equal(describePage(response, request).kind, 'acceso-restringido');
  assert.equal(describePage({ ok: false, status: 403 }, request).kind, 'acceso-restringido');
  assert.equal(describePage({ ok: false, status: 0, error: 'HTTP timeout' }, request).kind, 'timeout');
});

test('page diagnosis captures only same-origin search form method/action, never query secrets', () => {
  const response = {
    ok: true, status: 200, url: request,
    text: '<form action="/search?token=secret" method="get"><input name="q"></form>' +
      '<form action="https://evil.example/steal" method="post"><input name="search"></form>',
  };
  const info = describePage(response, request);
  assert.deepEqual(info.fields, ['q', 'search']);
  assert.deepEqual(info.formRoutes, ['get:/search']);
  assert.doesNotMatch(JSON.stringify(info), /secret|evil\.example|steal/);
});

test('the live probe tests the actual HLS response, not just search or extraction', async (t) => {
  let valid = true;
  let base;
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, base).pathname;
    if (path === '/' || path === '/buscar') return res.end('<title>Catálogo</title><a href="/pelicula/fixture/">Fixture (2024)</a>');
    if (path === '/pelicula/fixture/') return res.end(`<video src="${base}/index.m3u8?secret=not-in-summary"></video>`);
    if (path === '/index.m3u8') return res.end(valid ? '#EXTM3U\n#EXTINF:3,\nsegment.ts' : '<html>Bloqueado</html>');
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;
  const media = { type: 'movie', title: 'Fixture', year: 2024 };
  const config = { cinecalidadBaseUrl: base };
  const first = await probe(resolveCineCalidadStreams, media, config);
  assert.equal(first.reason, 'hls-verificado');
  assert.equal(first.verified, 1);
  assert.equal(first.hls, 1);
  assert.equal(first.trace[0].matched, true);
  assert.doesNotMatch(JSON.stringify(first), /not-in-summary/);

  valid = false;
  clearVerifyCache();
  const second = await probe(resolveCineCalidadStreams, media, config);
  assert.equal(second.reason, 'enlaces-no-verificados');
  assert.equal(second.found, 1);
  assert.equal(second.verified, 0);
  const missed = await probe(resolveCineCalidadStreams, { ...media, title: 'No está' }, config);
  assert.equal(missed.reason, 'sin-coincidencia-en-busqueda');
  assert.ok(missed.trace.every((entry) => !entry.matched));
});
