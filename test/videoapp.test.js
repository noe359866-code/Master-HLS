import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { resolveAllStreams } from '../src/providers/index.js';
import { resolveVideoAppStreams } from '../src/providers/videoapp.js';
import './helpers/hosts.js';

async function fixture(t, respond) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push([req.url, req.headers.referer]);
    respond(req.url, res);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

test('VideoApp resolves the supplied TMDB movie through the addon and verifies its HLS', async (t) => {
  const { base, requests } = await fixture(t, (path, res) => {
    if (path === '/e/movie/157336') return res.end('<iframe src="/player/interestelar"></iframe>');
    if (path === '/player/interestelar') return res.end('<video src="/interestelar.m3u8"></video>');
    if (path === '/interestelar.m3u8') return res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
    res.writeHead(404).end();
  });
  const config = getBaseConfig({ VIDEOAPP_BASE_URL: base, ENABLE_VIDEOAPP: '1' });
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  config.enableVideoApp = true;
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:157336'), config, { bypassCache: true });
  assert.equal(result.diagnostics.providers.VideoApp.found, 1);
  assert.equal(result.diagnostics.verifiedCandidates, 1);
  assert.equal(result.streams[0].url, `${base}/interestelar.m3u8`);
  assert.deepEqual(requests.map(([path]) => path), ['/e/movie/157336', '/player/interestelar', '/interestelar.m3u8']);
  assert.equal(requests[1][1], `${base}/e/movie/157336`);
});

test('VideoApp follows the Vimeos playback form and verifies the resulting HLS', async (t) => {
  let base = '';
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push({ method: req.method, url: req.url });
    if (req.url === '/e/movie/157336') return res.end(`<iframe src="${base}/vimeos.net/embed-abc.html?cf=fixture"></iframe>`);
    if (req.url === '/vimeos.net/embed-abc.html?cf=fixture' && req.method === 'GET') {
      return res.end(`<h1>Loading video</h1><form id="playback" action="/vimeos.net/embed-abc.html?cf=fixture" method="POST">
        <input name="op" value="playback"><input name="file_code" value="abc">
        <input name="pg_challenge" value="fixture"><input name="pg_credential" value="credential">
      </form>`);
    }
    if (req.url === '/vimeos.net/embed-abc.html?cf=fixture' && req.method === 'POST') {
      for await (const _ of req) { /* consume form */ }
      return res.end(`<script>window.VIDAPI_CF_STREAM_RESPONSE={"data":{"stream_urls":["${base}/movie/master.m3u8"]}};</script>`);
    }
    if (req.url === '/movie/master.m3u8') return res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
    res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;

  const config = getBaseConfig({ VIDEOAPP_BASE_URL: base, ENABLE_VIDEOAPP: '1' });
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  config.enableVideoApp = true;
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:157336'), config, { bypassCache: true });
  assert.equal(result.diagnostics.verifiedCandidates, 1);
  assert.equal(result.streams[0].url, `${base}/movie/master.m3u8`);
  assert.deepEqual(requests.map((r) => [r.method, r.url]), [
    ['GET', '/e/movie/157336'],
    ['GET', '/vimeos.net/embed-abc.html?cf=fixture'],
    ['POST', '/vimeos.net/embed-abc.html?cf=fixture'],
    ['GET', '/movie/master.m3u8'],
  ]);
});

test('VideoApp requests the exact season and episode, not a neighboring or default player', async (t) => {
  const { base, requests } = await fixture(t, (path, res) => {
    if (path === '/e/tv/1396/2/10') return res.end('<video src="https://fixture.test/ep10.mp4"></video>');
    res.writeHead(404).end();
  });
  const config = { videoappBaseUrl: base };
  const media = { type: 'series', tmdbId: 1396, season: 2, episode: 10 };
  const [stream] = await resolveVideoAppStreams(media, config);
  assert.equal(stream?.provider, 'VideoApp');
  assert.equal(stream?.url, 'https://fixture.test/ep10.mp4');
  assert.deepEqual(await resolveVideoAppStreams({ ...media, episode: 11 }, config), []);
  assert.deepEqual(await resolveVideoAppStreams({ ...media, episode: undefined }, config), []);
  assert.deepEqual(await resolveVideoAppStreams({ ...media, tmdbId: '../1396' }, config), []);
  assert.deepEqual(requests.map(([path]) => path), ['/e/tv/1396/2/10', '/e/tv/1396/2/11']);
});
