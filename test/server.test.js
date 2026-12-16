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
    if (req.url === '/e/movie/550') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><body>
        <video src="${upstreamBase}/cdn/master.m3u8"></video>
        <video src="${upstreamBase}/cdn/movie.mp4"></video>
        <video src="${upstreamBase}/cdn/dead.m3u8"></video>
      </body></html>`);
      return;
    }
    if (req.url === '/cdn/master.m3u8') {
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
    ...getBaseConfig({}),
    tmdbApiKey: '',
    videoappBaseUrl: upstreamBase,
    enableVideoApp: true,
    verifyStreams: true,
  };
  // Only the fixture-backed provider may run: no other source touches the network.
  for (const key of Object.keys(baseConfig)) {
    if (key.startsWith('enable') && key !== 'enableVideoApp') baseConfig[key] = false;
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
  assert.equal(streamBody.streams.length, 2);

  const hlsStream = streamBody.streams.find((s) => s.name.includes('HLS'));
  const mp4Stream = streamBody.streams.find((s) => s.name.includes('MP4'));
  assert.ok(hlsStream);
  assert.ok(mp4Stream);
  assert.match(hlsStream.name, /720p · HD · HLS/);
  assert.equal(hlsStream.url, `${upstreamBase}/cdn/master.m3u8`);
  assert.equal(mp4Stream.url, `${upstreamBase}/cdn/movie.mp4`);
  assert.equal(hlsStream.behaviorHints.notWebReady, true);
  assert.equal(hlsStream.behaviorHints.proxyHeaders.request.Referer, `${upstreamBase}/e/movie/550`);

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
  const baseConfig = {
    ...getBaseConfig({}),
    tmdbApiKey: '',
    enablePelis182: false,
    enableSpinFlix: false,
    enableCuevana3: false,
    enableFanPelis: false,
    enableCineCalidad: false,
    enablePelisJuanita: false,
    enableLaMovie: false,
    enableVideoApp: false,
    enablePelisForte: false,
    enableFlixLatam: false,
    logRequests: false,
  };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await (await fetch(`${base}/health`)).json();
  const { version } = await (await fetch(`${base}/manifest.json`)).json();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(health.version, version);
  assert.equal(health.providers.fanpelis, false);
  assert.equal(health.providers.pelisforte, false);
  assert.ok(health.limits);
  assert.equal(health.limits.maxStreams, 15);
  assert.equal(health.limits.maxStreamsPerProvider, 5);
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

test('getBaseConfig keeps the curated defaults on and the rest opt-in', async (t) => {
  const defaults = getBaseConfig({});
  for (const flag of [
    'enablePelis182',
    'enableSpinFlix',
    'enableCuevana3',
    'enableFanPelis',
    'enableFlixLatam',
    'enableAnimeAV1',
  ]) {
    assert.equal(defaults[flag], true, `${flag} should default to true`);
  }
  // Same videoapp.mov / WP-API player family: 0 streams in the live smoke and in
  // the real deployment, so they are opt-in to keep the free Render plan lean.
  for (const flag of [
    'enableCineCalidad',
    'enablePelisJuanita',
    'enableLaMovie',
    'enableVideoApp',
    'enableVideoAPI',
  ]) {
    assert.equal(defaults[flag], false, `${flag} should default to false`);
  }
  assert.equal(defaults.enableAnimeFLV, false);
  assert.equal(defaults.enablePelisForte, false);
  // Youplex and VidRift are WAF/403-blocked on datacenter egress -> off by default.
  assert.equal(defaults.enableYouplex, false);
  assert.equal(getBaseConfig({ ENABLE_YOUPLEX: '1' }).enableYouplex, true);
  assert.equal(defaults.enableVidRift, false);
  assert.equal(getBaseConfig({ ENABLE_VIDRIFT: '1' }).enableVidRift, true);
  assert.equal(getBaseConfig({ ENABLE_ANIMEFLV: '1' }).enableAnimeFLV, true);
  assert.equal(getBaseConfig({ ANIMEFLV_BASE_URL: 'https://mirror.example' }).enableAnimeFLV, true);
  assert.equal(getBaseConfig({ ENABLE_PELISFORTE: '1' }).enablePelisForte, true);
  assert.equal(getBaseConfig({ ENABLE_FLIXLATAM: '0' }).enableFlixLatam, false);
  assert.equal(defaults.fanpelisBaseUrl, 'https://fanpelis.to');
  assert.equal(defaults.pelisforteBaseUrl, 'https://www2.pelisforte.se');
  assert.equal(defaults.flixlatamBaseUrl, 'https://flixlatam.com');
  assert.equal(defaults.youplexBaseUrl, 'https://www.youplex.site');
  assert.equal(defaults.youplexApiUrl, 'https://api.youplex.site');
  assert.equal(defaults.cinecalidadBaseUrl, 'https://www.cinecalidad.am');
  assert.equal(defaults.pelisjuanitaBaseUrl, 'https://pelisjuanita.org');
  assert.equal(defaults.lamovieBaseUrl, 'https://lamovie.org');

  const app = createApp({ baseConfig: { ...defaults, tmdbApiKey: '', logRequests: false } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const manifest = await (await fetch(`${base}/manifest.json`)).json();
  // Provider names must NOT leak into the user-facing manifest description.
  for (const name of [
    'FanPelis', 'PelisForte', 'FlixLatam', 'Youplex', 'Cuevana3', 'CineCalidad',
    'PelisJuanita', 'LaMovie', 'VideoApp', 'VideoAPI', 'VidRift', 'FlixHQ',
    'GanoVideo', 'DramaFun', 'AnimeFLV', 'AnimeAV1',
  ]) {
    assert.ok(!manifest.description.includes(name), `manifest should not mention ${name}`);
  }
  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.streamOnly, true);
  assert.deepEqual(health.internalMetadataSources, ['nuvio', 'cinemeta']);
  assert.ok(!Object.hasOwn(health, 'catalogSource'));
  assert.ok(!Object.hasOwn(health, 'catalogCount'));
  assert.equal(Object.keys(health.providers).length, 18);
  assert.equal(health.providers.animeflv, false);
  assert.equal(health.providers.pelisforte, false);
  assert.equal(health.providers.flixlatam, true);
  assert.equal(health.providers.animeav1, true);
  assert.deepEqual(health.clientApps.map((app) => app.id), ['stremio', 'nuvio', 'wuplay', 'otras']);
  assert.equal(health.clientApps[0].timeoutMs, 18000);
  assert.ok(!Object.hasOwn(health, 'p2p'));
  assert.ok(!Object.hasOwn(health.providers, 'p2p'));
  assert.equal(health.providers.cinecalidad, false);
  assert.equal(health.providers.lamovie, false);
  assert.equal(health.providers.videoapp, false);
  // Keyless TMDB-keyed players are opt-in: VideoAPI shares the videoapp.mov player
  // that is failing live; VidRift answers 403 to datacenter egress.
  assert.equal(health.providers.videoapi, false);
  assert.equal(health.providers.vidrift, false);
  assert.equal(getBaseConfig({ ENABLE_VIDEOAPI: '0' }).enableVideoAPI, false);
  assert.equal(getBaseConfig({ ENABLE_VIDRIFT: '0' }).enableVidRift, false);
  // Heuristic HTML scrapers (Cloudflare mirror / "Capítulo N" numbering): off by default.
  assert.equal(health.providers.flixhq, false);
  assert.equal(health.providers.ganovideo, false);
  assert.equal(health.providers.dramafun, false);
  // Search-only sites (no TMDB-keyed player) are opt-in even with a mirror URL:
  // the websites only ever resolve streams, never list their catalog.
  assert.equal(getBaseConfig({ ENABLE_FLIXHQ: '1' }).enableFlixHQ, true);
  assert.equal(getBaseConfig({ FLIXHQ_BASE_URL: 'https://mirror.example' }).enableFlixHQ, false);
  assert.equal(getBaseConfig({ ENABLE_GANOVIDEO: '1' }).enableGanoVideo, true);
  assert.equal(getBaseConfig({ GANOVIDEO_BASE_URL: 'https://mirror.example' }).enableGanoVideo, false);
  assert.equal(getBaseConfig({ ENABLE_DRAMAFUN: '1' }).enableDramaFun, true);
  assert.equal(getBaseConfig({ DRAMAFUN_BASE_URL: 'https://mirror.example' }).enableDramaFun, false);
  // The TMDB-keyed players are opt-in: VideoAPI shares the failing videoapp.mov
  // player; VidRift answers 403 to datacenter egress.
  assert.equal(getBaseConfig({}).enableVideoAPI, false);
  assert.equal(getBaseConfig({ ENABLE_VIDEOAPI: '1' }).enableVideoAPI, true);
  assert.equal(getBaseConfig({}).enableVidRift, false);
  assert.equal(defaults.videoapiBaseUrl, 'https://videoapi.la');
  assert.equal(defaults.vidriftBaseUrl, 'https://embed.vidrift.net');
  assert.equal(defaults.flixhqBaseUrl, 'https://flixhqz.com');
  assert.equal(defaults.ganovideoBaseUrl, 'https://ganovideo.com');
  assert.equal(defaults.dramafunBaseUrl, 'https://dah.dramafuntv.com');
  assert.equal(defaults.animeflvBaseUrl, 'https://www4.animeflv.net');
  assert.equal(getBaseConfig({ ENABLE_ANIMEFLV: '0' }).enableAnimeFLV, false);
  assert.equal(defaults.videoappBaseUrl, 'https://videoapp.mov');
  assert.equal(getBaseConfig({ ENABLE_VIDEOAPP: '0' }).enableVideoApp, false);
  assert.equal(health.providers.pelisjuanita, false);
  assert.equal(getBaseConfig({ ENABLE_PELISJUANITA: '1' }).enablePelisJuanita, true);
  assert.equal(getBaseConfig({ ENABLE_PELISJUANITA: '0' }).enablePelisJuanita, false);
});
