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

  const fast = PROVIDER_RESOLVERS.find(([name]) => name === 'VideoApp');
  const straggler = PROVIDER_RESOLVERS.find(([name]) => name === 'AnimeFLV');
  const originalFast = fast[2];
  const originalStraggler = straggler[2];
  fast[2] = async () => [{
    url: 'https://cdn.example.com/quick.mp4',
    format: 'mp4',
    provider: 'VideoApp',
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
    enableVideoApp: true,
    enableAnimeFLV: true,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && key !== 'enableVideoApp' && key !== 'enableAnimeFLV') config[key] = false;
  }

  const started = Date.now();
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  const elapsed = Date.now() - started;

  // The response must land inside the reserved tail (10% of the budget), not
  // at 99% of it: strict apps give up right at the configured deadline.
  assert.equal(result.diagnostics.budgetMs, 3600, '10% of the budget is reserved for delivery');
  assert.ok(elapsed < 3750, `must answer inside the reserved budget of 3600 ms (took ${elapsed} ms)`);
  assert.equal(result.streams.length, 1, 'the source that answered in time must survive the deadline');
  assert.equal(result.diagnostics.providers.VideoApp.found, 1);
  assert.equal(result.diagnostics.providers.AnimeFLV.timedOut, true, 'the silent source is excluded and reported');
  assert.match(result.diagnostics.providers.AnimeFLV.error, /Timeout/);
  assert.ok(getProviderMetrics().AnimeFLV.timeouts >= 1);

  // A response containing a timed-out source is never cached: the next request
  // must retry instead of pinning the partial answer.
  const again = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  assert.equal(again.diagnostics.cacheHit, false);
});
