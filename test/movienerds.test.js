import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { movienerdsWatchUrl, resolveMovienerdsStreams } from '../src/providers/movienerds.js';

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };
function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function origin(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

test('movienerdsWatchUrl builds TMDB-keyed movie and series URLs', () => {
  assert.equal(movienerdsWatchUrl({ type: 'movie', tmdbId: '550' }, 'https://movienerds.site'), 'https://movienerds.site/watch/movie/550');
  assert.equal(
    movienerdsWatchUrl({ type: 'series', tmdbId: '1396', season: 1, episode: 2 }, 'https://movienerds.site'),
    'https://movienerds.site/watch/tv/1396?season=1&episode=2',
  );
  // No TMDB id -> cannot resolve (no server-side title search).
  assert.equal(movienerdsWatchUrl({ type: 'movie', title: 'Fight Club' }), null);
  // Series without season/episode -> null.
  assert.equal(movienerdsWatchUrl({ type: 'series', tmdbId: '1396' }), null);
  // Non-numeric id is rejected.
  assert.equal(movienerdsWatchUrl({ type: 'movie', tmdbId: 'tt0137523' }), null);
});

test('resolveMovienerdsStreams resolves a movie player and tags original audio (SUB)', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url === '/watch/movie/550') {
      res.writeHead(200, HTML);
      res.end(`<div class="player"><iframe src="${base}/embed/cinemaedge"></iframe></div>`);
      return;
    }
    if (req.url === '/embed/cinemaedge') {
      res.writeHead(200, HTML);
      res.end(`<script>jwplayer("p").setup({sources:[{file:"https://cdn.nerds.example/fight/master.m3u8",label:"1080p"}]});</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveMovienerdsStreams(
    { type: 'movie', tmdbId: '550' },
    { movienerdsBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'Movienerds');
  assert.equal(streams[0].language, 'SUB');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.nerds.example/fight/master.m3u8');
});

test('resolveMovienerdsStreams resolves a series episode via the query-param watch URL', async (t) => {
  let base = '';
  let sawSeriesQuery = false;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/watch/tv/1396')) {
      sawSeriesQuery = req.url.includes('season=1') && req.url.includes('episode=2');
      res.writeHead(200, HTML);
      res.end(`<iframe src="${base}/embed/ep"></iframe>`);
      return;
    }
    if (req.url === '/embed/ep') {
      res.writeHead(200, HTML);
      res.end(`<script>var file="https://cdn.nerds.example/bb/s1e2.mp4";</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveMovienerdsStreams(
    { type: 'series', tmdbId: '1396', season: 1, episode: 2 },
    { movienerdsBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(sawSeriesQuery, true);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.nerds.example/bb/s1e2.mp4');
  assert.equal(streams[0].language, 'SUB');
});

test('resolveMovienerdsStreams returns [] without a TMDB id', async () => {
  const streams = await resolveMovienerdsStreams({ type: 'movie', title: 'Fight Club', year: 1999 }, {});
  assert.deepEqual(streams, []);
});
