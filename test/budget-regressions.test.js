import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { clearStreamCache, PROVIDER_RESOLVERS, resolveAllStreams } from '../src/providers/index.js';
import { clearVerifyCache } from '../src/utils/stream.js';
import './helpers/hosts.js';

test('a single deadline covers metadata, provider work and verification', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  const upstream = http.createServer((req, res) => {
    if (req.url === '/e/movie/930') {
      setTimeout(() => {
        if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'text/html' })
          .end(`<video src="http://127.0.0.1:${upstream.address().port}/signed.m3u8"></video>`);
      }, 300);
    } else if (req.url === '/signed.m3u8') {
      const timer = setTimeout(() => {
        if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
          .end('#EXTM3U\n#EXTINF:10,\nsegment.ts\n');
      }, 2100);
      res.on('close', () => clearTimeout(timer));
    } else res.writeHead(404).end();
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });

  // The TMDB reply consumes ~200 ms before the provider even starts. The
  // provider then spends ~300 ms; verification would take another 2100 ms.
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.themoviedb.org/')) return previousFetch(url, options);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return new Response(JSON.stringify({ id: 930, title: 'Budget fixture' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  t.after(() => { globalThis.fetch = previousFetch; });

  const entry = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const originalResolver = entry[2];
  entry[2] = async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return [{
      url: `http://127.0.0.1:${upstream.address().port}/signed.m3u8`,
      format: 'hls',
      provider: 'MovieMaster',
      language: 'LAT',
    }];
  };
  t.after(() => { entry[2] = originalResolver; clearStreamCache(); });
  const base = `http://127.0.0.1:${upstream.address().port}`;
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: base, CINEMETA_BASE_URL: base }),
    tmdbApiKey: 'budget-test-key',
    verifyStreams: true,
    providerTimeoutMs: 1300,
    logRequests: false,
  };
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  config.enableMovieMaster = true;
  const target = parseStremioId('movie', 'tmdb:930');
  const started = Date.now();
  const response = await resolveAllStreams(target, config);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1650, `request must fit the 1300 ms budget (actual ${elapsed} ms)`);
  assert.equal(response.diagnostics.providers.MovieMaster.found, 1);
  assert.equal(response.diagnostics.verifiedCandidates, 0);
  assert.equal(response.streams.length, 1, 'a timed-out probe leaves the allowlisted candidate visible');
  assert.match(response.streams[0].title, /⚠ No verificado/);
  assert.equal(response.candidates[0].verified, false);

  // A timed-out verification is not a negative cache hit. A retry must still
  // attempt the upstream provider instead of reusing the incomplete result.
  const again = await resolveAllStreams(target, config);
  assert.equal(again.diagnostics.cacheHit, false);
});
