import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { enabledProviderNames, resolveAllStreams } from '../src/providers/index.js';
import { resolveLaMovieStreams } from '../src/providers/lamovie.js';
import { toStremioStream, verifyCandidateStream } from '../src/utils/stream.js';
import './helpers/hosts.js';

async function fixture(t, page) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, origin);
    requests.push(url.pathname);
    const html = page(url, req.headers);
    if (html == null) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
  });
  let origin;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests };
}

test('LaMovie is registered and ignores related titles when extracting its player', async (t) => {
  const { origin, requests } = await fixture(t, (url) => {
    if (url.pathname === '/') return '<a href="/pelicula/horizonte/">Horizonte</a>';
    if (url.pathname === '/pelicula/horizonte/') return `
      <a href="${url.origin}/pelicula/lamovie-relacionada/">Otro título</a>
      <button data-embed="/player/lm">Reproducir</button>`;
    if (url.pathname === '/player/lm') return '<script>var player = { file: "https://media.fixture.test/lm/master.m3u8" };</script>';
    if (url.pathname === '/pelicula/lamovie-relacionada/') return '<video src="https://media.fixture.test/lm/wrong.mp4"></video>';
  });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = new URL(input);
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/movie/98201') {
      return Promise.resolve(Response.json({ id: 98201, title: 'Horizonte' }));
    }
    assert.equal(url.origin, origin);
    return realFetch(input, options);
  });
  const config = getBaseConfig({});
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  Object.assign(config, { enableLaMovie: true, lamovieBaseUrl: origin, tmdbApiKey: 'local-fixture', verifyStreams: false });
  const result = await resolveAllStreams({ type: 'movie', rawId: 'tmdb:98201', tmdbId: '98201' }, config, { bypassCache: true });
  assert.equal(result.diagnostics.providers.LaMovie.found, 1);
  assert.equal(result.streams[0]?.url, 'https://media.fixture.test/lm/master.m3u8');
  assert.deepEqual(requests, ['/wp-api/v1/search', '/', '/pelicula/horizonte/', '/player/lm']);
});

test('only the seven registered providers are configurable addon providers', async (t) => {
  const defaults = getBaseConfig({});
  assert.deepEqual(enabledProviderNames(defaults),
    ['MovieMaster', 'LaMovie', 'PelisJuanita', 'CinemaOS', 'Pelis182', 'SpinFlix', 'AnimeFLV']);
  assert.deepEqual(enabledProviderNames(getBaseConfig({
    ENABLE_MOVIEMASTER: '0', ENABLE_LAMOVIE: '0', ENABLE_PELISJUANITA: '0', ENABLE_CINEMAOS: '0',
    ENABLE_PELIS182: '0', ENABLE_SPINFLIX: '0', ENABLE_ANIMEFLV: '0',
    ENABLE_CINECALIDAD: '1', ENABLE_MOVY: '1', ENABLE_TUNG_TUBE: '1',
  })), []);
  assert.equal(Object.hasOwn(defaults, 'enableCineCalidad'), false);
  assert.equal(Object.hasOwn(defaults, 'enableMovy'), false);
  assert.equal(Object.hasOwn(defaults, 'enableTungTube'), false);
  assert.equal(defaults.enablePelis182, true);
  assert.equal(defaults.enableSpinFlix, true);
  assert.equal(defaults.enableAnimeFLV, true);
  assert.equal(getBaseConfig({ ENABLE_PELIS182: '0' }).enablePelis182, false);
  assert.equal(getBaseConfig({ ENABLE_SPINFLIX: '0' }).enableSpinFlix, false);
  assert.equal(getBaseConfig({ ENABLE_ANIMEFLV: '0' }).enableAnimeFLV, false);
  assert.equal(defaults.pelisjuanitaBaseUrl, 'https://pelisjuanita.org');
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request'); });
  assert.deepEqual(await resolveLaMovieStreams({ type: 'movie', title: 'TMDB 123' }, defaults), []);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('LaMovie uses its own JSON API for movies and the exact requested episode', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://fixture.test');
    requests.push(pathname);
    const json = (data) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
    if (pathname === '/wp-api/v1/search') {
      return json({ posts: searchParams.get('q') === 'Sample Movie'
        ? [{ _id: 'movie', title: 'Sample Movie', type: 'movies' }]
        : [{ _id: 'show', title: 'Sample Show', type: 'tvshows' }] });
    }
    if (pathname === '/wp-api/v1/single/episodes/list' && searchParams.get('_id') === 'show' && searchParams.get('season') === '2') {
      return json({ posts: [
        { _id: 'wrong', season_number: 2, episode_number: 10 },
        { _id: 'exact', season_number: 2, episode_number: 1 },
      ] });
    }
    if (pathname === '/wp-api/v1/player') {
      if (searchParams.get('postId') === 'movie') {
        return json({ embeds: [{ url: 'https://media.fixture.test/film.m3u8', language: 'Castellano' }] });
      }
      if (searchParams.get('postId') === 'exact') {
        return json({ embeds: [
          { url: 'https://media.fixture.test/ep10.mp4', episode: '10' },
          { url: 'https://media.fixture.test/ep01.mp4', episode: '1', language: 'Latino' },
        ] });
      }
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const config = { lamovieBaseUrl: `http://127.0.0.1:${server.address().port}` };
  const observations = [];
  const observe = (entry) => observations.push([entry.stage, entry.format]);
  const movie = await resolveLaMovieStreams({ type: 'movie', title: 'Sample Movie' }, config, { observe });
  const episode = await resolveLaMovieStreams({ type: 'series', title: 'Sample Show', season: 2, episode: 1 }, config, { observe });
  assert.deepEqual([...movie, ...episode].map(({ provider, url }) => ({ provider, url })), [
    { provider: 'LaMovie', url: 'https://media.fixture.test/film.m3u8' },
    { provider: 'LaMovie', url: 'https://media.fixture.test/ep01.mp4' },
  ]);
  assert.deepEqual(observations, [
    ['search', 'json'], ['player', 'json'], ['search', 'json'], ['episode', 'json'], ['player', 'json'],
  ]);
  assert.deepEqual(requests, [
    '/wp-api/v1/search', '/wp-api/v1/player', '/wp-api/v1/search', '/wp-api/v1/single/episodes/list', '/wp-api/v1/player',
  ]);
});

test('LaMovie resolves a MovieZone Vimeos grant and preserves its playback credential', async (t) => {
  const credential = 'b2'.repeat(32);
  const requests = [];
  let base = '';
  let postedBody = '';
  let postCookie = '';
  let manifestCredential = '';
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture.test');
    requests.push(`${req.method} ${url.pathname}`);
    const json = (data) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    if (url.pathname === '/wp-api/v1/search') {
      return json({ posts: [{ _id: 'movie', title: 'Sample Movie', type: 'movies' }] });
    }
    if (url.pathname === '/wp-api/v1/player' && url.searchParams.get('postId') === 'movie') {
      return json({ embeds: [{
        url: `${base}/vimeos.net/embed-abc`, server: 'vimeos', language: 'Latino',
      }] });
    }
    if (url.pathname === '/vimeos.net/embed-abc' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'pg_session=fixture; Path=/; HttpOnly' });
      return res.end(`<form id="playback" method="post" action="/vimeos.net/embed-abc">
        <input name="pg_challenge" value="challenge"><input name="pg_credential" value="credential">
        <input name="pg_retry_ticket" value="retry-1">
      </form>`);
    }
    if (url.pathname === '/vimeos.net/embed-abc' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      postedBody = Buffer.concat(chunks).toString();
      postCookie = req.headers.cookie || '';
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<script>XVSPlaybackGuard.create(${JSON.stringify({
        url: `${base}/hls/master.m3u8?sig=film`, credential,
      })});</script>`);
    }
    if (url.pathname === '/hls/master.m3u8') {
      manifestCredential = req.headers['x-xvs-playback'] || '';
      if (manifestCredential !== credential) return res.writeHead(403).end();
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nsegment.ts\n#EXT-X-ENDLIST\n');
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;

  const streams = await resolveLaMovieStreams(
    { type: 'movie', title: 'Sample Movie' },
    { lamovieBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'LaMovie');
  assert.equal(streams[0].host, 'Vimeos');
  assert.equal(streams[0].headers['X-XVS-Playback'], credential);
  assert.equal(new URLSearchParams(postedBody).get('pg_retry_ticket'), 'retry-1');
  assert.equal(postCookie, 'pg_session=fixture');

  const verified = await verifyCandidateStream(streams[0], 2000, { bypassCache: true });
  assert.equal(verified?.verified, true);
  assert.equal(manifestCredential, credential);
  const output = toStremioStream(verified);
  assert.equal(output.behaviorHints.proxyHeaders.request['X-XVS-Playback'], credential);
  assert.deepEqual(requests, [
    'GET /wp-api/v1/search',
    'GET /wp-api/v1/player',
    'GET /vimeos.net/embed-abc',
    'POST /vimeos.net/embed-abc',
    'GET /hls/master.m3u8',
  ]);
});
