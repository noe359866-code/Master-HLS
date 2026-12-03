import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import {
  clearStreamCache,
  getProviderMetrics,
  resetProviderMetrics,
  resolveAllStreams,
} from '../src/providers/index.js';
import { clearVerifyCache } from '../src/utils/stream.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function onlyUnLimPlay(base, extra = {}) {
  return {
    ...getBaseConfig({}),
    tmdbApiKey: '',
    unlimplayBaseUrl: base,
    enableUnLimPlay: true,
    enableFlixLatam: false,
    enablePelis182: false,
    enableCineHDPlus: false,
    enableMovieMaster: false,
    enableSpinFlix: false,
    enableCuevana3: false,
    enableFanPelis: false,
    enableCineCalidad: false,
    enablePelisJuanita: false,
    enableLaMovie: false,
    enableVideoApp: false,
    enableFrikiSerie: false,
    enablePelisForte: false,
    enableAreaDocumental: false,
    enableDocumaniaTV: false,
    enableMovienerds: false,
    verifyStreams: false,
    logRequests: false,
    providerTimeoutMs: 5000,
    ...extra,
  };
}

test('resolveAllStreams applies per-provider and total caps and records metrics', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();

  const server = http.createServer((req, res) => {
    if (req.url === '/api/v1/movie/550') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          sources: Array.from({ length: 6 }, (_, i) => ({
            server: `S${i}`,
            lang: 'latino',
            type: 'hls',
            url: `https://cdn.example.com/${i}/master.m3u8`,
          })),
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => server.close());

  const config = onlyUnLimPlay(`http://127.0.0.1:${port}`, {
    unlimplayApiKey: 'k',
    maxStreams: 10,
    maxStreamsPerProvider: 2,
  });
  const target = parseStremioId('movie', 'tmdb:550');
  const result = await resolveAllStreams(target, config);

  assert.equal(result.streams.length, 2);
  assert.equal(result.diagnostics.rawCandidates, 6);
  assert.equal(result.diagnostics.providers.UnLimPlay.found, 6);

  const metrics = getProviderMetrics();
  assert.equal(metrics.UnLimPlay.calls, 1);
  assert.equal(metrics.UnLimPlay.ok, 1);
  assert.ok(metrics.UnLimPlay.avgMs >= 0);

  // Second call hits the stream cache (no extra provider call).
  const again = await resolveAllStreams(target, config);
  assert.equal(again.diagnostics.cacheHit, true);
  assert.equal(getProviderMetrics().UnLimPlay.calls, 1);
});

test('provider timeout cancels pending work and is reported in diagnostics', async (t) => {
  clearStreamCache();
  resetProviderMetrics();

  const server = http.createServer((req, res) => {
    const timer = setTimeout(() => {
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>too late</html>');
      }
    }, 2000);
    res.on('close', () => clearTimeout(timer));
  });
  const port = await listen(server);
  t.after(() => server.close());

  const config = onlyUnLimPlay(`http://127.0.0.1:${port}`, { providerTimeoutMs: 300 });
  const target = parseStremioId('movie', 'tmdb:999');

  const started = Date.now();
  const result = await resolveAllStreams(target, config);
  const elapsed = Date.now() - started;

  assert.deepEqual(result.streams, []);
  assert.equal(result.diagnostics.providers.UnLimPlay.timedOut, true);
  assert.match(result.diagnostics.providers.UnLimPlay.error, /Timeout/);
  assert.ok(elapsed < 1500, `provider timeout should bound the request, took ${elapsed}ms`);

  const metrics = getProviderMetrics();
  assert.equal(metrics.UnLimPlay.timeouts, 1);
});
