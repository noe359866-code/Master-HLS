import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import {
  clearStreamCache,
  PROVIDER_RESOLVERS,
  getProviderMetrics,
  resetProviderMetrics,
  resolveAllStreams,
} from '../src/providers/index.js';
import { clearVerifyCache } from '../src/utils/stream.js';

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/**
 * The response has one deadline. When it expires, sources that never answered
 * must be excluded from the result — never allowed to discard the streams that
 * other providers already delivered.
 */
test('a straggling source cannot discard streams that answered inside the deadline', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();

  const metadataServer = await listen((_req, res) => res.writeHead(404).end());
  t.after(() => { metadataServer.closeAllConnections(); metadataServer.close(); });

  const fast = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const straggler = PROVIDER_RESOLVERS.find(([name]) => name === 'PelisJuanita');
  const originalFast = fast[2];
  const originalStraggler = straggler[2];
  fast[2] = async () => [{
    url: 'https://cdn.example.com/quick.mp4',
    format: 'mp4',
    provider: 'MovieMaster',
    language: 'LAT',
    audioLanguages: ['LAT'],
    quality: '1080p',
  }];
  // Never settles on its own: only the per-provider timer can end it, and that
  // timer lands on the provider-stage deadline (the slow-budget scenario).
  straggler[2] = () => new Promise(() => {});
  t.after(() => {
    fast[2] = originalFast;
    straggler[2] = originalStraggler;
    clearStreamCache();
  });

  const metadata = `http://127.0.0.1:${metadataServer.address().port}`;
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: metadata, CINEMETA_BASE_URL: metadata }),
    tmdbApiKey: '',
    verifyStreams: false,
    logRequests: false,
    providerTimeoutMs: 4000,
    enableMovieMaster: true,
    enablePelisJuanita: true,
    enableLaMovie: false,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && !['enableMovieMaster', 'enablePelisJuanita'].includes(key)) config[key] = false;
  }

  const started = Date.now();
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  const elapsed = Date.now() - started;

  // The response must land inside the reserved tail (10% of the budget), not
  // at 99% of it: strict apps give up right at the configured deadline.
  assert.equal(result.diagnostics.budgetMs, 3600, '10% of the budget is reserved for delivery');
  assert.ok(elapsed < 3750, `must answer inside the reserved budget of 3600 ms (took ${elapsed} ms)`);
  assert.equal(result.streams.length, 1, 'the source that answered in time must survive the deadline');
  assert.equal(result.diagnostics.providers.MovieMaster.found, 1);
  assert.equal(result.diagnostics.providers.PelisJuanita.timedOut, true, 'the silent source is excluded and reported');
  assert.match(result.diagnostics.providers.PelisJuanita.error, /Timeout/);
  assert.ok(getProviderMetrics().PelisJuanita.timeouts >= 1);

  // A response containing a timed-out source is never cached: the next request
  // must retry instead of pinning the partial answer.
  const again = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  assert.equal(again.diagnostics.cacheHit, false);
});

test('a source with candidates answers promptly instead of waiting for a slow source', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();

  const metadataServer = await listen((_req, res) => res.writeHead(404).end());
  t.after(() => { metadataServer.closeAllConnections(); metadataServer.close(); });

  const fast = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const slow = PROVIDER_RESOLVERS.find(([name]) => name === 'PelisJuanita');
  const originalFast = fast[2];
  const originalSlow = slow[2];
  fast[2] = async () => [{
    url: 'https://cdn.example.com/quick.mp4',
    format: 'mp4',
    provider: 'MovieMaster',
    language: 'LAT',
    audioLanguages: ['LAT'],
    quality: '1080p',
  }];
  // A cooperative slow source: it would deliver after 4 s, well inside the
  // stage deadline, but must not hold the finished answer hostage once the
  // fast source already produced a candidate (plus the grace window).
  slow[2] = async () => {
    const { getRequestContext } = await import('../src/utils/context.js');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 4000);
      getRequestContext()?.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('Aborted'));
      }, { once: true });
    });
    return [{
      url: 'https://cdn.example.com/slow.mp4',
      format: 'mp4',
      provider: 'PelisJuanita',
      language: 'CAST',
      quality: '1080p',
    }];
  };
  t.after(() => {
    fast[2] = originalFast;
    slow[2] = originalSlow;
    clearStreamCache();
  });

  const metadata = `http://127.0.0.1:${metadataServer.address().port}`;
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: metadata, CINEMETA_BASE_URL: metadata }),
    tmdbApiKey: '',
    verifyStreams: false,
    logRequests: false,
    providerTimeoutMs: 8000,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && !['enableMovieMaster', 'enablePelisJuanita'].includes(key)) config[key] = false;
  }
  config.enableMovieMaster = true;
  config.enablePelisJuanita = true;
  config.enableLaMovie = false;

  const started = Date.now();
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  const elapsed = Date.now() - started;

  assert.equal(result.streams.length, 1, 'only the fast source candidate is delivered');
  assert.match(result.streams[0].url, /quick\.mp4/);
  assert.equal(result.diagnostics.providers.PelisJuanita.timedOut, true, 'the cut-off source is excluded and reported');
  assert.ok(elapsed < 3500, `must not wait for the slow source (took ${elapsed} ms)`);
});

test('an ad-CDN playlist is dropped outright, unlike a merely unverified candidate', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();

  const adMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n'
    + '#EXTINF:6.0,\nhttps://v16m-default.tiktokcdn.com/ad/seg1.ts\n#EXT-X-ENDLIST\n';
  const goodMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n';
  const mediaServer = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    res.end(req.url === '/ad.m3u8' ? adMedia : goodMedia);
  });
  t.after(() => { mediaServer.closeAllConnections(); mediaServer.close(); });
  const metadataServer = await listen((_req, res) => res.writeHead(404).end());
  t.after(() => { metadataServer.closeAllConnections(); metadataServer.close(); });
  const mediaBase = `http://127.0.0.1:${mediaServer.address().port}`;

  const provider = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const original = provider[2];
  provider[2] = async () => [
    { url: `${mediaBase}/ad.m3u8`, format: 'hls', provider: 'MovieMaster', language: 'LAT', quality: '1080p' },
    { url: `${mediaBase}/good.m3u8`, format: 'hls', provider: 'MovieMaster', language: 'CAST', quality: '1080p' },
  ];
  t.after(() => {
    provider[2] = original;
    clearStreamCache();
  });

  const metadata = `http://127.0.0.1:${metadataServer.address().port}`;
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: metadata, CINEMETA_BASE_URL: metadata }),
    tmdbApiKey: '',
    verifyStreams: true,
    logRequests: false,
    providerTimeoutMs: 8000,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && key !== 'enableMovieMaster') config[key] = false;
  }

  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  assert.equal(result.candidates.length, 1, 'the ad playlist must not survive as an unverified candidate');
  assert.match(result.candidates[0].url, /good\.m3u8/);
  assert.equal(result.candidates[0].verified, true);
});

/**
 * Hard response cap: even with a huge provider budget, the answer lands
 * inside RESPONSE_DEADLINE_MS and only carries content resolved in time.
 */
test('the 6.5s response cap wins over a larger provider budget', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();

  const metadataServer = await listen((_req, res) => res.writeHead(404).end());
  t.after(() => { metadataServer.closeAllConnections(); metadataServer.close(); });

  const fast = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const slow = PROVIDER_RESOLVERS.find(([name]) => name === 'PelisJuanita');
  const originalFast = fast[2];
  const originalSlow = slow[2];
  let slowTimer = null;
  fast[2] = async () => [{
    url: 'https://cdn.example.com/quick.mp4',
    format: 'mp4',
    provider: 'MovieMaster',
    language: 'LAT',
    audioLanguages: ['LAT'],
    quality: '1080p',
  }];
  // Would deliver a valid stream, but only after the response cap expires.
  slow[2] = () => new Promise((resolve) => {
    slowTimer = setTimeout(() => resolve([{
      url: 'https://cdn.example.com/late.mp4',
      format: 'mp4',
      provider: 'PelisJuanita',
      language: 'LAT',
      audioLanguages: ['LAT'],
      quality: '1080p',
    }]), 2000);
  });
  t.after(() => {
    fast[2] = originalFast;
    slow[2] = originalSlow;
    if (slowTimer) clearTimeout(slowTimer);
    clearStreamCache();
  });

  const metadata = `http://127.0.0.1:${metadataServer.address().port}`;
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: metadata, CINEMETA_BASE_URL: metadata }),
    tmdbApiKey: '',
    verifyStreams: false,
    logRequests: false,
    providerTimeoutMs: 30_000,
    responseDeadlineMs: 1500,
    enableMovieMaster: true,
    enablePelisJuanita: true,
    enableLaMovie: false,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && !['enableMovieMaster', 'enablePelisJuanita'].includes(key)) config[key] = false;
  }

  const started = Date.now();
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  const elapsed = Date.now() - started;

  assert.equal(result.diagnostics.budgetMs, 1250, '1500 ms cap minus the 250 ms delivery reserve');
  assert.ok(elapsed < 1500, `must answer inside the response cap (took ${elapsed} ms)`);
  assert.equal(result.streams.length, 1, 'only content resolved inside the cap is returned');
  assert.equal(result.streams[0].url, 'https://cdn.example.com/quick.mp4');
  assert.equal(result.diagnostics.providers.MovieMaster.found, 1);
  assert.equal(result.diagnostics.providers.PelisJuanita.timedOut, true, 'the late source is excluded and reported');
});
