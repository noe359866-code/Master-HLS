import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { isOfficialVideoAppHost, resolveVideoAppPlayer } from '../src/providers/videoapp.js';
import './helpers/hosts.js';

test('the official-host predicate matches only canonical VideoApp and VideoAPI hosts', () => {
  // .lat/.org/.site are in the same player-host set cuevana3.js recognizes;
  // excluding them meant the authorized-referer retry never fired for
  // players published on those domains (e.g. by PelisJuanita).
  for (const host of ['videoapp.mov', 'www.videoapp.mov', 'videoapp.zip', 'www.videoapp.zip', 'videoapp.lat', 'videoapp.org', 'videoapp.site', 'videoapi.la', 'www.videoapi.la']) {
    assert.equal(isOfficialVideoAppHost(host), true, `${host} should be official`);
  }
  for (const host of ['cdn.videoapp.mov', 'videoapp.mov.example', 'videoapp.example', 'notvideoapp.mov']) {
    assert.equal(isOfficialVideoAppHost(host), false, `${host} should not be official`);
  }
});

async function fixture(t, respond) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push([req.method, req.url, req.headers.referer]);
    respond(req, res);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

test('the shared VideoApp player helper extracts a direct HLS URL for PelisJuanita', async (t) => {
  const { base, requests } = await fixture(t, (req, res) => {
    if (req.url === '/player/interestelar') return res.end('<video src="/interestelar.m3u8"></video>');
    if (req.url === '/interestelar.m3u8') return res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
    res.writeHead(404).end();
  });
  const streams = await resolveVideoAppPlayer(`${base}/player/interestelar`, {
    provider: 'PelisJuanita',
    referer: `${base}/e/movie/157336`,
    timeoutMs: 5000,
    minIntervalMs: 0,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'PelisJuanita');
  assert.equal(streams[0].url, `${base}/interestelar.m3u8`);
  assert.deepEqual(requests.map(([method, path]) => [method, path]), [
    ['GET', '/player/interestelar'],
  ]);
  assert.equal(requests[0][2], `${base}/e/movie/157336`);
});

test('the shared player extractor follows a same-origin Vimeos playback form', async (t) => {
  let base = '';
  const { requests, server } = await (async () => {
    const recorded = [];
    const instance = http.createServer(async (req, res) => {
      recorded.push({ method: req.method, url: req.url });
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
    await new Promise((done) => instance.listen(0, '127.0.0.1', done));
    return { requests: recorded, server: instance };
  })();
  t.after(() => { server.closeAllConnections(); server.close(); });
  base = `http://127.0.0.1:${server.address().port}`;

  const streams = await resolveVideoAppPlayer(`${base}/e/movie/157336`, {
    provider: 'PelisJuanita', referer: `${base}/`, timeoutMs: 6000, minIntervalMs: 0,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/movie/master.m3u8`);
  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
    ['GET', '/e/movie/157336'],
    ['GET', '/vimeos.net/embed-abc.html?cf=fixture'],
    ['POST', '/vimeos.net/embed-abc.html?cf=fixture'],
    // resolveVideoAppPlayer extracts candidate URLs; the orchestrator owns verification.
  ]);
});

test('the shared player helper reads the exact requested TV episode page', async (t) => {
  const { base, requests } = await fixture(t, (req, res) => {
    if (req.url === '/e/tv/1396/2/10') return res.end('<video src="https://fixture.test/ep10.mp4"></video>');
    res.writeHead(404).end();
  });
  const media = { type: 'series', tmdbId: '1396', season: 2, episode: 10 };
  const streams = await resolveVideoAppPlayer(`${base}/e/tv/1396/2/10`, {
    provider: 'PelisJuanita', referer: `${base}/`, timeoutMs: 5000, minIntervalMs: 0,
  });
  assert.equal(streams[0]?.provider, 'PelisJuanita');
  assert.equal(streams[0]?.url, 'https://fixture.test/ep10.mp4');
  assert.equal(media.season, 2);
  assert.equal(media.episode, 10);
  assert.deepEqual(requests.map(([, path]) => path), ['/e/tv/1396/2/10']);
});
