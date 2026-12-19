import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { coverageStatus, describePage, probe, selectSmokeProviders } from '../scripts/smoke-providers.js';
import { resolveMovieMasterStreams } from '../src/providers/moviemaster.js';
import { clearVerifyCache } from '../src/utils/stream.js';

const origin = 'https://provider.example';
const request = `${origin}/?s=fixture`;

test('live diagnostics select only the three requested sources, enabled by default', () => {
  const providers = selectSmokeProviders({ general: true, config: {} });
  assert.deepEqual(providers.map(([name]) => name), ['MovieMaster', 'LaMovie', 'PelisJuanita']);
  assert.deepEqual(selectSmokeProviders({ config: {} }), []);
  assert.deepEqual(selectSmokeProviders().map(([name]) => name), ['MovieMaster', 'LaMovie', 'PelisJuanita']);
  assert.deepEqual(selectSmokeProviders({ config: { enableMovieMaster: false, enableLaMovie: true, enablePelisJuanita: true } }).map(([name]) => name), ['LaMovie', 'PelisJuanita']);
});

test('coverage labels count verified HLS and MP4 for movies and series', () => {
  const movieAndSeries = (movie, series) => [
    { provider: 'MovieMaster', media: { type: 'movie' }, ...movie },
    { provider: 'MovieMaster', media: { type: 'series' }, ...series },
  ];
  assert.equal(coverageStatus(movieAndSeries({ hls: 1 }, { verified: 0 })), 'cobertura parcial');
  assert.equal(coverageStatus(movieAndSeries({ verified: 0 }, { verified: 0 })), 'sin streams verificados');
  assert.equal(coverageStatus(movieAndSeries({ verified: 1 }, { verified: 1 })), 'streams verificados');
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

test('the live probe tests MovieMaster final HLS, not only its player or API response', async (t) => {
  let valid = true;
  let base;
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, base).pathname;
    if (path === '/e/movie/123') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>window.PM_UI="smoke-ui"</script>');
    }
    if (path === '/servers') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ servers: [{ id: 'one', lang: 'LAT' }] }));
    }
    if (path === '/video') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ url: `${base}/index.m3u8?secret=not-in-summary`, type: 'application/vnd.apple.mpegurl' }));
    }
    if (path === '/index.m3u8') {
      return res.end(valid ? '#EXTM3U\n#EXTINF:3,\nsegment.ts' : '<html>Bloqueado</html>');
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  base = `http://127.0.0.1:${server.address().port}`;
  const media = { type: 'movie', title: 'Fixture', year: 2024, tmdbId: '123' };
  const config = {
    movieMasterDemoUrl: base,
    movieMasterApiUrl: base,
    movieMasterMinIntervalMs: 1000,
    movieMasterMaxServerLookups: 1,
    providerTimeoutMs: 12_000,
  };
  const first = await probe(resolveMovieMasterStreams, media, config);
  assert.equal(first.reason, 'hls-verificado');
  assert.equal(first.verified, 1);
  assert.equal(first.hls, 1);
  assert.equal(first.trace[0].matched, true);
  assert.doesNotMatch(JSON.stringify(first), /not-in-summary/);

  valid = false;
  clearVerifyCache();
  const second = await probe(resolveMovieMasterStreams, media, config);
  assert.equal(second.reason, 'enlaces-no-verificados');
  assert.equal(second.found, 1);
  assert.equal(second.verified, 0);
  const missing = await probe(resolveMovieMasterStreams, { ...media, tmdbId: '' }, config);
  assert.equal(missing.reason, 'sin-candidatos');
  assert.equal(missing.trace.length, 0, 'missing TMDB IDs are rejected before upstream requests');
});
