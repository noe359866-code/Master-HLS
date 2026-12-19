import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { clearPublicAddonCaches } from '../src/public-addons.js';
import { clearStreamCache, PROVIDER_RESOLVERS, resolveAllStreams } from '../src/providers/index.js';
import { createApp } from '../src/server.js';
import { resolveMediaMetadata } from '../src/tmdb.js';
import './helpers/hosts.js';

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

function movieMasterOnly(metadataBase, providerBase = 'http://provider.fixture.test') {
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: metadataBase, CINEMETA_BASE_URL: metadataBase }),
    movieMasterDemoUrl: providerBase,
    movieMasterApiUrl: providerBase,
    verifyStreams: false,
    logRequests: false,
    tmdbApiKey: '',
  };
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  config.enableMovieMaster = true;
  return config;
}

function mockMovieMaster(t, resolver) {
  const entry = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const previous = entry[2];
  entry[2] = resolver;
  t.after(() => { entry[2] = previous; clearStreamCache(); });
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

test('an internal metadata outage cannot pin a partial title for six hours', async (t) => {
  clearPublicAddonCaches();
  let nuvioAvailable = false;
  let nuvioHits = 0;
  const base = await listen(t, (req, res) => {
    if (req.url.includes('/meta/movie/tt0816692.json') && req.url.startsWith('/%7B')) {
      nuvioHits++;
      return json(res, nuvioAvailable ? 200 : 503, {
        meta: { id: 'tt0816692', type: 'movie', name: 'Interestelar' },
      });
    }
    if (req.url === '/meta/movie/tt0816692.json') {
      return json(res, 200, { meta: { id: 'tt0816692', type: 'movie', name: 'Interstellar' } });
    }
    res.writeHead(404).end();
  });
  const config = movieMasterOnly(base, base);
  const target = parseStremioId('movie', 'tt0816692');
  const now = Date.now;
  let offset = 0;
  t.mock.method(Date, 'now', () => now() + offset);

  const first = await resolveMediaMetadata(target, '', config.tmdbApiBase, config);
  assert.deepEqual(first.titles, ['Interstellar']);
  assert.equal(first.metadataIncomplete, true);
  nuvioAvailable = true;
  const burst = await resolveMediaMetadata(target, '', config.tmdbApiBase, config);
  assert.deepEqual(burst.titles, ['Interstellar']);
  assert.equal(nuvioHits, 1, 'a brief partial cache prevents retry storms');

  offset = 31_000;
  const recovered = await resolveMediaMetadata(target, '', config.tmdbApiBase, config);
  assert.deepEqual(recovered.titles, ['Interestelar', 'Interstellar']);
  assert.equal(recovered.metadataIncomplete, false);
  assert.equal(nuvioHits, 2);
});

test('a missing metadata source cannot negative-cache streams from another addon', async (t) => {
  clearStreamCache();
  clearPublicAddonCaches();
  const metadata = await listen(t, (_req, res) => json(res, 503, {}));
  let providerHits = 0;
  let ready = false;
  const provider = await listen(t, (_req, res) => res.writeHead(404).end());
  mockMovieMaster(t, async () => {
    providerHits++;
    return ready ? [{ url: 'https://cdn.example.com/recovered.mp4', format: 'mp4', provider: 'MovieMaster' }] : [];
  });
  const config = movieMasterOnly(metadata, provider);
  const addon = await listen(t, createApp({ baseConfig: config }));

  // Stremio received a TMDB ID from a different catalog. The metadata lookup
  // fails, but a direct-ID provider may still recover on the next request.
  const url = `${addon}/stream/movie/tmdb:6888.json`;
  assert.deepEqual(await (await fetch(url)).json(), { streams: [] });
  ready = true;
  const recovered = await (await fetch(url)).json();
  assert.equal(recovered.streams.length, 1);
  assert.equal(recovered.streams[0].url, 'https://cdn.example.com/recovered.mp4');
  assert.equal(providerHits, 2, 'an upstream failure must not create a two-minute empty cache');
  assert.equal((await fetch(`${addon}/meta/movie/tmdb:6888.json`)).status, 404);
});

test('an unexpected internal metadata error cannot prevent a direct-ID provider from answering', async (t) => {
  clearStreamCache();
  const provider = await listen(t, (_req, res) => res.writeHead(404).end());
  mockMovieMaster(t, async () => [{
    url: 'https://cdn.example.com/direct-id.mp4', format: 'mp4', provider: 'MovieMaster',
  }]);
  const config = movieMasterOnly(provider, provider);
  config.tmdbApiKey = 'legacy-personal-key';
  config.tmdbApiBase = 'invalid-api-base'; // fails inside the optional metadata lookup
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:6890'), config);
  assert.equal(result.streams[0].url, 'https://cdn.example.com/direct-id.mp4');
  assert.equal(result.diagnostics.metadataError, 'error');
  assert.equal(result.diagnostics.metadataIncomplete, true);
  assert.doesNotMatch(JSON.stringify(result.diagnostics), /legacy-personal-key/);
});

test('positive but unverified links never remain in the stream cache for thirty minutes', async (t) => {
  clearStreamCache();
  clearPublicAddonCaches();
  const metadata = await listen(t, (req, res) => {
    if (req.url.includes('/meta/movie/tmdb%3A6970.json')) {
      return json(res, 200, { meta: { id: 'tmdb:6970', type: 'movie', name: 'Direct ID fixture' } });
    }
    res.writeHead(404).end();
  });
  let providerHits = 0;
  const provider = await listen(t, (_req, res) => res.writeHead(404).end());
  mockMovieMaster(t, async () => {
    providerHits++;
    return [{ url: 'https://cdn.example.com/unverified.mp4', format: 'mp4', provider: 'MovieMaster' }];
  });
  const config = movieMasterOnly(metadata, provider);
  const target = parseStremioId('movie', 'tmdb:6970');
  const now = Date.now;
  let offset = 0;
  t.mock.method(Date, 'now', () => now() + offset);
  const first = await resolveAllStreams(target, config);
  assert.equal(first.meta.metadataIncomplete, false);
  assert.equal(first.streams.length, 1);
  assert.equal((await resolveAllStreams(target, config)).diagnostics.cacheHit, true);
  offset = 31_000;
  assert.equal((await resolveAllStreams(target, config)).diagnostics.cacheHit, false);
  assert.equal(providerHits, 2);
});

test('partial positive stream results expire quickly so localized titles can recover', async (t) => {
  clearStreamCache();
  clearPublicAddonCaches();
  let nuvioAvailable = false;
  let nuvioHits = 0;
  const metadata = await listen(t, (req, res) => {
    if (req.url.includes('/meta/movie/tt1234567.json') && req.url.startsWith('/%7B')) {
      nuvioHits++;
      return json(res, nuvioAvailable ? 200 : 503, {
        meta: { id: 'tt1234567', type: 'movie', name: 'Título localizado' },
      });
    }
    if (req.url === '/meta/movie/tt1234567.json') {
      return json(res, 200, { meta: {
        id: 'tt1234567', type: 'movie', name: 'Original title', moviedb_id: 6889,
      } });
    }
    res.writeHead(404).end();
  });
  let providerHits = 0;
  const provider = await listen(t, (_req, res) => res.writeHead(404).end());
  mockMovieMaster(t, async () => {
    providerHits++;
    return [{ url: 'https://cdn.example.com/partial-result.mp4', format: 'mp4', provider: 'MovieMaster' }];
  });
  const config = movieMasterOnly(metadata, provider);
  const target = parseStremioId('movie', 'tt1234567');
  const now = Date.now;
  let offset = 0;
  t.mock.method(Date, 'now', () => now() + offset);

  const first = await resolveAllStreams(target, config);
  assert.equal(first.meta.title, 'Original title');
  assert.equal(first.meta.metadataIncomplete, true);
  assert.equal(first.streams.length, 1);
  assert.equal((await resolveAllStreams(target, config)).diagnostics.cacheHit, true);
  nuvioAvailable = true;
  offset = 31_000;
  const updated = await resolveAllStreams(target, config);
  assert.equal(updated.diagnostics.cacheHit, false);
  assert.equal(updated.meta.title, 'Título localizado');
  assert.equal(updated.meta.metadataIncomplete, false);
  assert.equal(updated.streams.length, 1);
  assert.equal(providerHits, 2);
  assert.equal(nuvioHits, 2);
});
