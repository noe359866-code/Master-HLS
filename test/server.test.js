import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';

test('Stremio addon HTTP endpoints return direct HLS/MP4 streams without proxying', async (t) => {
  let upstreamBase = '';
  const mp4Bytes = Buffer.alloc(16_384, 0x41);

  const upstream = http.createServer((req, res) => {
    if (req.url === '/api/v1/movie/550') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          sources: [
            { server: 'CleanHLS', lang: 'latino', type: 'hls', url: `${upstreamBase}/cdn/master.m3u8` },
            { server: 'CleanMP4', lang: 'latino', type: 'mp4', url: `${upstreamBase}/cdn/movie.mp4` },
            { server: 'DeadHLS', lang: 'latino', type: 'hls', url: `${upstreamBase}/cdn/dead.m3u8` },
          ],
        }),
      );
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
    unlimplayApiKey: 'ulp_test',
    unlimplayBaseUrl: upstreamBase,
    enableFlixLatam: false,
    enablePelis182: false,
    enableCineHDPlus: false,
    enableMovieMaster: false,
    enableUltraPelisHD: false,
    enableSpinFlix: false,
    enableCuevana3: false,
    enableUnLimPlay: true,
    verifyStreams: true,
  };

  const app = createApp({ baseConfig });
  const addonServer = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => addonServer.once('listening', resolve));
  t.after(() => addonServer.close());
  const addonBase = `http://127.0.0.1:${addonServer.address().port}`;

  // 1. /health
  const healthRes = await fetch(`${addonBase}/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.directStreamsOnly, true);

  // 2. /manifest.json + CORS
  const manifestRes = await fetch(`${addonBase}/manifest.json`);
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers.get('access-control-allow-origin'), '*');
  const manifest = await manifestRes.json();
  assert.equal(manifest.id, 'com.masterhls.stremio');
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.types, ['movie', 'series']);
  assert.equal(manifest.behaviorHints.configurable, false);
  assert.equal(manifest.behaviorHints.configurationRequired, false);

  // 3. /stream/movie/tmdb:550.json verifies live HLS + MP4 and returns direct URLs (no /proxy/)
  const streamRes = await fetch(`${addonBase}/stream/movie/tmdb:550.json`);
  assert.equal(streamRes.status, 200);
  const streamBody = await streamRes.json();
  assert.equal(streamBody.streams.length, 2);

  const hlsStream = streamBody.streams.find((s) => s.name.includes('HLS'));
  const mp4Stream = streamBody.streams.find((s) => s.name.includes('MP4'));
  assert.ok(hlsStream);
  assert.ok(mp4Stream);
  assert.match(hlsStream.name, /720p · HLS/);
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
});
