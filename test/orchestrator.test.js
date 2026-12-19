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
  safeProviderError,
} from '../src/providers/index.js';
import { clearVerifyCache } from '../src/utils/stream.js';
import { resetMediaHosts } from '../src/utils/allowlist.js';
import { registerFixtureHosts } from './helpers/hosts.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function onlyMovieMaster(base, extra = {}) {
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: base, CINEMETA_BASE_URL: base }),
    tmdbApiKey: '',
    movieMasterDemoUrl: base,
    movieMasterApiUrl: base,
    verifyStreams: false,
    logRequests: false,
    providerTimeoutMs: 5000,
    ...extra,
  };
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  config.enableMovieMaster = true;
  return config;
}

function useMovieMasterResolver(t, resolver) {
  const entry = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const original = entry[2];
  entry[2] = resolver;
  t.after(() => { entry[2] = original; clearStreamCache(); });
  return entry;
}

test('provider errors redact credentials, signed queries and playback headers', () => {
  const message = safeProviderError(new Error(
    'GET https://user:pass@cdn.example/master.m3u8?token=secret&expires=1773654453&s=1700000000&e=3600 '
    + 'Authorization: Bearer private-token Cookie: session=private; X-XVS-Playback: abc123',
  ), { tmdbApiKey: 'personal-tmdb-key' });
  for (const secret of ['user:pass', 'secret', '1773654453', '1700000000', 'private-token', 'session=private', 'abc123']) {
    assert.equal(message.includes(secret), false, secret);
  }
  assert.match(message, /\[redacted\]/);
  assert.equal(safeProviderError(new Error('personal-tmdb-key'), { tmdbApiKey: 'personal-tmdb-key' }), '[redacted]');
});

test('resolveAllStreams applies per-provider and total caps and records metrics', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();

  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  useMovieMasterResolver(t, async () => Array.from({ length: 6 }, (_, i) => ({
    url: `https://cdn.example.com/${i}/master.m3u8`,
    format: 'hls',
    provider: 'MovieMaster',
    language: 'LAT',
    quality: '1080p',
    ...(i === 0 ? { subtitles: [{ url: 'https://subs.example/es.vtt', lang: 'spa' }] } : {}),
  })));

  const config = onlyMovieMaster(base, {
    maxStreams: 10,
    maxStreamsPerProvider: 2,
  });
  const target = parseStremioId('movie', 'tmdb:550');
  const result = await resolveAllStreams(target, config);

  assert.equal(result.streams.length, 2);
  assert.ok(result.streams.some((stream) => stream.subtitles?.[0]?.url === 'https://subs.example/es.vtt'),
    'subtitle policy must not mistake a VTT file for an invalid media format');
  assert.equal(result.diagnostics.rawCandidates, 6);
  assert.equal(result.diagnostics.providers.MovieMaster.found, 6);

  const metrics = getProviderMetrics();
  assert.equal(metrics.MovieMaster.calls, 1);
  assert.equal(metrics.MovieMaster.ok, 1);
  assert.ok(metrics.MovieMaster.avgMs >= 0);

  // Second call hits the stream cache (no extra provider call).
  const again = await resolveAllStreams(target, config);
  assert.equal(again.diagnostics.cacheHit, true);
  assert.equal(getProviderMetrics().MovieMaster.calls, 1);
});

test('candidate and Stremio boundaries apply the same subtitle policy for every provider', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetMediaHosts();
  t.after(registerFixtureHosts);
  const entry = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const originalResolver = entry[2];
  entry[2] = async () => [{
    url: 'https://cdn.example.com/movie.mp4',
    format: 'mp4',
    provider: 'MovieMaster',
    language: 'ENG',
    audioLanguages: ['ENG'],
    quality: '1080p',
    subtitles: [
      { url: 'https://subs.fixture.test/es.vtt', lang: 'spa' },
      { url: 'https://attacker.example/stolen.vtt', lang: 'eng' },
    ],
  }];
  t.after(() => { entry[2] = originalResolver; clearStreamCache(); });

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/movie/550')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 550, title: 'Fixture', original_title: 'Fixture', release_date: '2024-01-01' }));
      return;
    }
    res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => String(url) === 'https://cdn.example.com/movie.mp4'
    ? Promise.resolve(new Response(null, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '24000' } }))
    : previousFetch(url, options);
  t.after(() => { globalThis.fetch = previousFetch; });

  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), onlyMovieMaster(base, {
    tmdbApiKey: 'fixture-key',
    tmdbApiBase: base,
    strictMediaHostAllowlist: true,
    mediaHostAllowlist: 'cdn.example.com:video,subs.fixture.test:subtitle',
    verifyStreams: true,
  }));
  assert.equal(result.streams.length, 1);
  assert.deepEqual(result.streams[0].subtitles.map((subtitle) => subtitle.url), ['https://subs.fixture.test/es.vtt']);
  assert.deepEqual(result.candidates[0].subtitles.map((subtitle) => subtitle.url), ['https://subs.fixture.test/es.vtt'],
    'internal candidates must not bypass the policy applied to serialized streams');
});

test('audio filtering precedes result caps and is isolated in the stream cache', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();
  const entry = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const originalResolver = entry[2];
  let calls = 0;
  entry[2] = async () => {
    calls += 1;
    return [
      { url: 'https://cdn.example.com/english-1.mp4', format: 'mp4', provider: 'MovieMaster', language: 'ENG', audioLanguages: ['ENG'], quality: '1080p' },
      { url: 'https://cdn.example.com/english-2.mp4', format: 'mp4', provider: 'MovieMaster', language: 'ENG', audioLanguages: ['ENG'], quality: '1080p' },
      { url: 'https://cdn.example.com/turkish.mp4', format: 'mp4', provider: 'MovieMaster', language: 'TUR', audioLanguages: ['TUR'], quality: '1080p' },
    ];
  };
  t.after(() => { entry[2] = originalResolver; clearStreamCache(); });

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/movie/550')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 550,
        title: 'Fixture',
        original_title: 'Fixture',
        release_date: '2024-01-01',
        external_ids: { imdb_id: 'tt0133093' },
        translations: { translations: [] },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const target = parseStremioId('movie', 'tmdb:550');
  const config = onlyMovieMaster(base, {
    tmdbApiKey: 'fixture-key',
    tmdbApiBase: base,
    maxStreams: 1,
    maxStreamsPerProvider: 1,
    audioLanguage: 'tur',
  });
  const turkish = await resolveAllStreams(target, config);
  assert.equal(turkish.streams.length, 1);
  assert.match(turkish.streams[0].title, /Turco/);
  assert.equal(turkish.diagnostics.rawCandidates, 1);
  assert.equal(calls, 1);

  const english = await resolveAllStreams(target, { ...config, audioLanguage: 'eng' });
  assert.equal(english.streams.length, 1);
  assert.match(english.streams[0].title, /Inglés/);
  assert.equal(english.diagnostics.cacheHit, false);
  assert.equal(calls, 2, 'a different audio filter must not reuse the Turkish cache entry');
});

test('same CDN URL with distinct playback headers survives deduplication and verification', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();
  const requests = [];
  const handler = (req, res) => {
    if (req.url === '/e/movie/551') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<video src="https://cdn.example.com/shared/master.m3u8"></video>');
    }
    res.writeHead(404).end();
  };
  const appServer = http.createServer(handler);
  const apiServer = http.createServer(handler);
  const appPort = await listen(appServer);
  const apiPort = await listen(apiServer);
  t.after(() => { appServer.close(); apiServer.close(); });
  const appBase = `http://127.0.0.1:${appPort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;
  useMovieMasterResolver(t, async () => [
    { url: 'https://cdn.example.com/shared/master.m3u8', format: 'hls', provider: 'MovieMaster', headers: { Referer: `${appBase}/e/movie/551` } },
    { url: 'https://cdn.example.com/shared/master.m3u8', format: 'hls', provider: 'MovieMaster', headers: { Referer: `${apiBase}/e/movie/551` } },
  ]);
  const config = onlyMovieMaster(appBase, { verifyStreams: true });
  // The same CDN URL can require different referers; candidate identity and
  // verification must preserve those independent playback grants.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    if (String(url) === 'https://cdn.example.com/shared/master.m3u8') {
      requests.push(options.headers.get?.('referer') || options.headers.Referer || options.headers.referer);
      if (requests.at(-1) === `${apiBase}/e/movie/551`) {
        return Promise.resolve(new Response('#EXTM3U\n#EXTINF:10,\nsegment.ts\n', { status: 200 }));
      }
      return Promise.resolve(new Response(null, { status: 403 }));
    }
    return originalFetch(url, options);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const target = parseStremioId('movie', 'tmdb:551');
  const result = await resolveAllStreams(target, config, { bypassCache: true });
  assert.equal(result.diagnostics.rawCandidates, 2);
  assert.equal(result.streams.length, 2, 'verified and unverified candidates are both returned');
  assert.equal(result.streams[0].behaviorHints.proxyHeaders.request.Referer, `${apiBase}/e/movie/551`);
  assert.match(result.streams[0].title, /✓ Verificado/);
  assert.match(result.streams[1].title, /⚠ No verificado/);
  assert.equal(result.candidates.filter((candidate) => candidate.verified).length, 1);
  assert.deepEqual(requests.sort(), [`${appBase}/e/movie/551`, `${apiBase}/e/movie/551`].sort());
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

  const config = onlyMovieMaster(`http://127.0.0.1:${port}`, {
    providerTimeoutMs: 5000,
    perProviderTimeoutMs: 300,
  });
  const target = parseStremioId('movie', 'tmdb:999');

  const started = Date.now();
  const result = await resolveAllStreams(target, config);
  const elapsed = Date.now() - started;

  assert.deepEqual(result.streams, []);
  assert.equal(result.diagnostics.providers.MovieMaster.timedOut, true);
  assert.match(result.diagnostics.providers.MovieMaster.error, /Timeout/);
  assert.ok(elapsed < 1500, `provider timeout should bound the request, took ${elapsed}ms`);

  const metrics = getProviderMetrics();
  assert.equal(metrics.MovieMaster.timeouts, 1);
});

test('resolveAllStreams resolves rotating CDN hosts by default and enforces strictMediaHostAllowlist when enabled', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  resetProviderMetrics();
  resetMediaHosts();
  t.after(() => registerFixtureHosts());

  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const port = await listen(server);
  t.after(() => server.close());
  useMovieMasterResolver(t, async () => [
    { url: 'https://cdn.strwish.com/hls2/01/550/master.m3u8', format: 'hls', provider: 'MovieMaster' },
    { url: 'https://cdn.vimeos.net/relay/550/master.m3u8', format: 'hls', provider: 'MovieMaster' },
  ]);

  const target = parseStremioId('movie', 'tmdb:550');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => String(url).startsWith('https://cdn.vimeos.net/')
    ? Promise.resolve(new Response('#EXTM3U\n#EXTINF:10,\nsegment.ts\n', {
      status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
    }))
    : originalFetch(url, options);
  t.after(() => { globalThis.fetch = originalFetch; });

  // Default mode accepts safe rotating CDN hosts, even when not pre-listed.
  const defaultRes = await resolveAllStreams(
    target,
    onlyMovieMaster(`http://127.0.0.1:${port}`),
  );
  assert.equal(defaultRes.streams.length, 2);
  assert.equal(defaultRes.diagnostics.providers.MovieMaster.found, 2);

  // Opt-in strict mode: only MEDIA_HOST_RULES / MEDIA_HOST_ALLOWLIST hosts pass.
  const strictRes = await resolveAllStreams(
    target,
    onlyMovieMaster(`http://127.0.0.1:${port}`, { strictMediaHostAllowlist: true }),
  );
  assert.equal(strictRes.streams.length, 1);
  assert.equal(strictRes.candidates[0].verified, true, 'strict mode must verify redirects even when VERIFY_STREAMS=0');
  assert.equal(strictRes.streams[0].url, 'https://cdn.vimeos.net/relay/550/master.m3u8');
  assert.equal(strictRes.diagnostics.providers.MovieMaster.rejectedHosts, 1);
});
