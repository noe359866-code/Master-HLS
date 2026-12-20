import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import './helpers/hosts.js';

test('Stremio addon HTTP endpoints return direct HLS/MP4 streams without proxying', async (t) => {
  let upstreamBase = '';
  const mp4Bytes = Buffer.alloc(16_384, 0x41);

  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url, upstreamBase);
    if (url.pathname === '/e/movie/550') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<script>window.PM_UI="server-ui"</script>');
      return;
    }
    if (url.pathname === '/servers') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ servers: [{ id: 'hls', lang: 'LAT' }, { id: 'mp4', lang: 'LAT' }, { id: 'dead', lang: 'LAT' }] }));
      return;
    }
    if (url.pathname === '/video') {
      const streams = {
        hls: { url: `${upstreamBase}/cdn/master.m3u8`, type: 'application/vnd.apple.mpegurl', quality: '720p', lang: 'LAT' },
        mp4: { url: `${upstreamBase}/cdn/movie.mp4`, type: 'video/mp4', lang: 'LAT' },
        dead: { url: `${upstreamBase}/cdn/dead.m3u8`, type: 'application/vnd.apple.mpegurl', lang: 'LAT' },
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(streams[url.searchParams.get('embed')] || {}));
      return;
    }
    if (url.pathname === '/cdn/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720\n720p.m3u8\n');
      return;
    }
    if (req.url === '/cdn/movie.mp4') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(mp4Bytes.length) });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(mp4Bytes.length) });
      res.end(mp4Bytes);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => upstream.close());
  upstreamBase = `http://127.0.0.1:${upstream.address().port}`;

  const baseConfig = {
    ...getBaseConfig({ NUVIO_BASE_URL: upstreamBase, CINEMETA_BASE_URL: upstreamBase }),
    tmdbApiKey: '',
    movieMasterDemoUrl: upstreamBase,
    movieMasterApiUrl: upstreamBase,
    movieMasterMaxServerLookups: 3,
    enableMovieMaster: true,
    verifyStreams: true,
  };
  // Only the fixture-backed source may run: no other source touches the network.
  for (const key of Object.keys(baseConfig)) {
    if (key.startsWith('enable') && key !== 'enableMovieMaster') baseConfig[key] = false;
  }

  const app = createApp({ baseConfig });
  const addonServer = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => addonServer.once('listening', resolve));
  t.after(() => addonServer.close());
  const addonBase = `http://127.0.0.1:${addonServer.address().port}`;

  // 1. /health
  const healthRes = await fetch(`${addonBase}/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('cache-control'), 'no-store');
  assert.equal(healthRes.headers.get('x-accel-expires'), '0');
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.directStreamsOnly, true);
  assert.equal(health.streamOnly, true);
  assert.deepEqual(health.internalMetadataSources, ['nuvio', 'cinemeta']);

  // 2. /manifest.json + CORS
  const manifestRes = await fetch(`${addonBase}/manifest.json`);
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(manifestRes.headers.get('x-accel-expires'), '60');
  const manifest = await manifestRes.json();
  assert.equal(manifest.id, 'com.fanpelis.stremio');
  assert.equal(manifest.name, 'Fanpelis');
  assert.equal(new URL(manifest.logo).pathname, '/assets/logo-small.png');
  assert.equal(new URL(manifest.background).pathname, '/assets/hero.jpg');
  // A TMDB key, if configured, must never change the public resources.
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.catalogs, []);
  assert.deepEqual(manifest.types, ['movie', 'series']);
  assert.equal(manifest.behaviorHints.configurable, true);
  assert.equal(manifest.behaviorHints.configurationRequired, false);

  // 3. /stream/movie/tmdb:550.json verifies live HLS + MP4 and returns direct URLs (no /proxy/)
  const streamRes = await fetch(`${addonBase}/stream/movie/tmdb:550.json`);
  assert.equal(streamRes.status, 200);
  assert.equal(streamRes.headers.get('cache-control'), 'no-store', 'signed streams must not be cached by a public proxy');
  const streamBody = await streamRes.json();
  assert.equal(streamBody.streams.length, 3);

  const hlsStream = streamBody.streams.find((s) => s.name.includes('HLS'));
  const mp4Stream = streamBody.streams.find((s) => s.name.includes('MP4'));
  const unverifiedStream = streamBody.streams.find((s) => s.url === `${upstreamBase}/cdn/dead.m3u8`);
  assert.ok(hlsStream);
  assert.ok(mp4Stream);
  assert.ok(unverifiedStream);
  assert.match(unverifiedStream.title, /⚠ No verificado/);
  assert.match(hlsStream.name, /720p · HD · HLS/);
  assert.equal(hlsStream.url, `${upstreamBase}/cdn/master.m3u8`);
  assert.equal(mp4Stream.url, `${upstreamBase}/cdn/movie.mp4`);
  assert.equal(hlsStream.behaviorHints.notWebReady, true);
  assert.equal(hlsStream.behaviorHints.proxyHeaders.request.Referer, `${upstreamBase}/`);

  // 4. Proxy endpoints are disabled (404)
  const proxyRes = await fetch(`${addonBase}/proxy/hls`);
  assert.equal(proxyRes.status, 404);

  // 5. Invalid ID still returns 200 { streams: [] } for Stremio stability
  const badRes = await fetch(`${addonBase}/stream/movie/kitsu:999.json`);
  assert.equal(badRes.status, 200);
  assert.deepEqual(await badRes.json(), { streams: [] });
  for (const id of ['tmdb:tv:550', 'tmdb:550:1:1', 'tmdb:550::']) {
    const response = await fetch(`${addonBase}/stream/movie/${id}.json`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { streams: [] }, `reject the mismatched catalog ID ${id}`);
  }
});

test('/health exposes limits, provider metrics and HTTP stats; landing shows scraper status', async (t) => {
  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: '', logRequests: false };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await (await fetch(`${base}/health`)).json();
  const { version } = await (await fetch(`${base}/manifest.json`)).json();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(health.version, version);
  assert.deepEqual(health.providers, {
    movieMaster: true, laMovie: true, pelisJuanita: true, cinemaOS: true,
    pelis182: true, spinFlix: true, animeFLV: true,
  });
  assert.ok(health.limits);
  assert.equal(health.limits.maxStreams, 15);
  assert.equal(health.limits.maxStreamsPerProvider, 5);
  assert.equal(health.limits.perProviderTimeoutMs, 24_000);
  assert.ok(health.metrics);
  assert.ok(health.http);
  assert.equal(typeof health.http.requests, 'number');

  const landing = await (await fetch(`${base}/`)).text();
  assert.match(landing, /Estado de los scrapers/);
  assert.match(landing, /providerStatus/);
  assert.match(landing, /loadStatus/);
  assert.match(landing, /Solo recurso stream/);
  assert.doesNotMatch(landing, /Tus plataformas, en filas|\/catalog\/movie|estrenosSection/);
  // Provider names are no longer advertised on the landing hero.
  assert.ok(!landing.includes('✓ Cuevana3'));
  assert.match(landing, /00a8e1/i);
  assert.match(landing, /class="nav"/);
});

test('only MovieMaster, LaMovie, PelisJuanita and CinemaOS are enabled by default', async (t) => {
  const defaults = getBaseConfig({});
  assert.equal(defaults.enableMovieMaster, true);
  assert.equal(defaults.enableLaMovie, true);
  assert.equal(defaults.enablePelisJuanita, true);
  const disabled = getBaseConfig({
    ENABLE_MOVIEMASTER: '0', ENABLE_LAMOVIE: '0', ENABLE_PELISJUANITA: '0', ENABLE_CINEMAOS: '0',
    ENABLE_MOVY: '1', ENABLE_7MOVIES: '1', ENABLE_TUNG_TUBE: '1',
  });
  for (const name of ['MovieMaster', 'LaMovie', 'PelisJuanita', 'CinemaOS']) {
    const flag = { MovieMaster: 'enableMovieMaster', LaMovie: 'enableLaMovie', PelisJuanita: 'enablePelisJuanita', CinemaOS: 'enableCinemaOS' }[name];
    assert.equal(disabled[flag], false);
  }
  for (const flag of ['enableMovy', 'enableSevenMovies', 'enableTungTube', 'enableCineCalidad', 'enableVideoApp']) {
    assert.equal(Object.hasOwn(defaults, flag), false, `${flag} is not part of the addon configuration`);
  }
  assert.equal(defaults.maxStreams, 15);
  assert.equal(defaults.maxStreamsPerProvider, 5);
  assert.equal(defaults.perProviderTimeoutMs, 24_000);
  assert.equal(defaults.pelisjuanitaBaseUrl, 'https://pelisjuanita.org');
  assert.equal(defaults.lamovieBaseUrl, 'https://lamovie.org');
  assert.equal(defaults.movieMasterDemoUrl, 'https://demo.moviemaster.lat');
  assert.equal(defaults.movieMasterApiUrl, 'https://api.moviemaster.lat');
  assert.equal(defaults.movieMasterMaxServerLookups, 4);

  const app = createApp({ baseConfig: { ...defaults, tmdbApiKey: '', logRequests: false } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const manifest = await (await fetch(`${base}/manifest.json`)).json();
  assert.match(manifest.description, /7 fuentes de vídeo/);
  for (const name of ['MovieMaster', 'LaMovie', 'PelisJuanita', 'Movy', '7Movies', 'TungTube']) {
    assert.ok(!manifest.description.includes(name), `manifest does not advertise source names: ${name}`);
  }
  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.streamOnly, true);
  assert.deepEqual(health.internalMetadataSources, ['nuvio', 'cinemeta']);
  assert.deepEqual(health.providers, {
    movieMaster: true, laMovie: true, pelisJuanita: true, cinemaOS: true,
    pelis182: true, spinFlix: true, animeFLV: true,
  });
  assert.equal(Object.hasOwn(health, 'optInProviders'), false);
  assert.deepEqual(health.clientApps.map((app) => app.id), ['stremio', 'nuvio', 'wuplay', 'otras']);
  assert.equal(health.clientApps[0].timeoutMs, 6_500);
  assert.equal(health.limits.responseDeadlineMs, 6_500);
  assert.equal(Object.hasOwn(health, 'p2p'), false);
});
