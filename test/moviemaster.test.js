import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  buildMovieMasterPlayerUrl,
  buildMovieMasterServersUrl,
  buildMovieMasterVideoUrl,
  extractMovieMasterUi,
  resolveMovieMasterStreams,
  selectMovieMasterServers,
} from '../src/providers/moviemaster.js';

async function fixture(t, handler) {
  const requests = [];
  let origin;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    requests.push({ url, headers: req.headers });
    await handler(url, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests };
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

test('MovieMaster builds ID-scoped movie and episode routes and extracts PM_UI safely', () => {
  assert.equal(buildMovieMasterPlayerUrl({ type: 'movie', tmdbId: '550' }), 'https://api.moviemaster.lat/e/movie/550');
  assert.equal(buildMovieMasterPlayerUrl({ type: 'series', tmdbId: '1396', season: 0, episode: 2 }), 'https://api.moviemaster.lat/e/tv/1396/0/2');
  assert.equal(buildMovieMasterPlayerUrl({ type: 'series', tmdbId: '1396', season: 1 }), null);
  assert.equal(buildMovieMasterPlayerUrl({ type: 'movie', tmdbId: '550/../admin' }), null);
  assert.equal(extractMovieMasterUi('<script>window.PM_UI = "xyz_123";</script>'), 'xyz_123');
  assert.equal(extractMovieMasterUi('window.PM_UI = "../other-origin";'), '');
  // Reference scrapers accept any quoted token ([^"']+); real PM_UI values
  // may carry dots and padding. A token with those characters must not be
  // rejected just for its charset (it is only ever a query parameter).
  assert.equal(extractMovieMasterUi('<script>window.PM_UI="ab.CD-12_3+=";</script>'), 'ab.CD-12_3+=');
  assert.equal(buildMovieMasterServersUrl({ type: 'movie', tmdbId: '550' }, 'ab.CD-12_3+='), 'https://api.moviemaster.lat/servers?tmdb=550&type=movie&ui=ab.CD-12_3%2B%3D');
  assert.equal(extractMovieMasterUi('<script>const cfg = {"PM_UI":"json-ui-1"};</script>'), 'json-ui-1');
  assert.equal(extractMovieMasterUi('<script>const cfg = {"PM_UI":"../other-origin"};</script>'), '');

  const media = { type: 'series', tmdbId: '1396', season: 2, episode: 4 };
  assert.equal(new URL(buildMovieMasterServersUrl(media, 'ui-1')).searchParams.get('episode'), '4');
  assert.equal(new URL(buildMovieMasterVideoUrl(media, 'server:1', 'ui-1')).searchParams.get('embed'), 'server:1');
  assert.equal(buildMovieMasterVideoUrl(media, 'https://attacker.test', 'ui-1'), null);
});

test('MovieMaster ranks language servers, de-duplicates IDs, and obeys the lookup cap', () => {
  const payload = { servers: [
    { id: 'english', lang: 'ENG' },
    { id: 'cast', lang: 'CAST' },
    { id: 'latino', lang: 'LAT' },
    { id: 'latino', lang: 'LAT' },
    { id: 'bad id', lang: 'LAT' },
    { id: 'unknown' },
  ] };
  assert.deepEqual(selectMovieMasterServers(payload, { max: 3 }).map((server) => server.id), ['latino', 'cast', 'english']);
  assert.equal(selectMovieMasterServers(payload, { max: 100 }).length, 4, 'the hard ceiling is eight but only four valid unique IDs exist');
});

test('MovieMaster resolves only playable HLS, MP4 and MKV URLs with bounded sequential server lookups', async (t) => {
  const { origin, requests } = await fixture(t, (url, res) => {
    if (url.pathname === '/e/movie/550') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>window.PM_UI = "fixture-ui";</script>');
    }
    if (url.pathname === '/servers') {
      return json(res, { servers: [
        { id: 'hls', lang: 'LAT' },
        { id: 'mp4', lang: 'CAST' },
        { id: 'mkv', lang: 'SUB' },
        { id: 'html', lang: 'ENG' },
      ] });
    }
    if (url.pathname === '/video') {
      const byServer = {
        hls: { url: 'https://media.fixture.test/master.m3u8?token=one', type: 'application/vnd.apple.mpegurl', quality: '1080p' },
        mp4: { url: 'https://media.fixture.test/movie.mp4', type: 'video/mp4', quality: '720p' },
        mkv: { url: 'https://media.fixture.test/movie.mkv', type: 'video/x-matroska', quality: '2160p' },
        html: { url: 'https://media.fixture.test/watch.html', type: 'video/mp4' },
      };
      return json(res, byServer[url.searchParams.get('embed')] || {});
    }
    res.writeHead(404).end();
  });

  const observed = [];
  const streams = await resolveMovieMasterStreams(
    { type: 'movie', tmdbId: '550', title: 'Fixture' },
    {
      movieMasterDemoUrl: origin,
      movieMasterApiUrl: origin,
      movieMasterMaxServerLookups: 4,
      movieMasterMinIntervalMs: 0,
      providerTimeoutMs: 4000,
    },
    { observe: (entry) => observed.push(entry.stage) },
  );

  assert.deepEqual(streams.map(({ format, quality, language }) => ({ format, quality, language })), [
    { format: 'hls', quality: '1080p', language: 'Latino' },
    { format: 'mp4', quality: '720p', language: 'Castellano' },
    { format: 'mkv', quality: '4K', language: 'Subtitulado' },
  ]);
  assert.deepEqual(requests.map(({ url }) => url.pathname), ['/e/movie/550', '/servers', '/video', '/video', '/video', '/video']);
  assert.ok(requests.every(({ url }) => url.searchParams.get('tmdb') === '550' || url.pathname.startsWith('/e/')));
  assert.deepEqual(observed, ['player', 'servers', 'video', 'video', 'video', 'video']);
});

test('MovieMaster falls back to the API player once, but stops immediately on 429', async (t) => {
  const demo = await fixture(t, (_url, res) => res.writeHead(404).end());
  const api = await fixture(t, (url, res) => {
    if (url.pathname === '/e/movie/123') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>PM_UI="api-ui"</script>');
    }
    if (url.pathname === '/servers') return json(res, { servers: [] });
    res.writeHead(404).end();
  });
  const result = await resolveMovieMasterStreams({ type: 'movie', tmdbId: '123' }, {
    movieMasterDemoUrl: demo.origin,
    movieMasterApiUrl: api.origin,
    movieMasterMinIntervalMs: 0,
    providerTimeoutMs: 3000,
  });
  assert.deepEqual(result, []);
  assert.deepEqual(demo.requests.map(({ url }) => url.pathname), ['/e/movie/123']);
  assert.deepEqual(api.requests.map(({ url }) => url.pathname), ['/e/movie/123', '/servers']);

  const rateLimited = await fixture(t, (url, res) => {
    if (url.pathname === '/e/movie/123') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>PM_UI="api-ui"</script>');
    }
    if (url.pathname === '/servers') return json(res, { error: 'slow down' }, 429);
    res.writeHead(404).end();
  });
  assert.deepEqual(await resolveMovieMasterStreams({ type: 'movie', tmdbId: '123' }, {
    movieMasterDemoUrl: rateLimited.origin,
    movieMasterApiUrl: rateLimited.origin,
    movieMasterMinIntervalMs: 0,
    providerTimeoutMs: 3000,
  }), []);
  assert.deepEqual(rateLimited.requests.map(({ url }) => url.pathname), ['/e/movie/123', '/servers'], 'HTTP 429 must not fan out to any server');
});

test('MovieMaster does not abandon the API player when the demo player denies the request', async (t) => {
  // In production the demo origin commonly answers 403 to datacenter IPs;
  // returning [] there (without trying the API origin) made the whole
  // provider report zero streams on every request.
  const demo = await fixture(t, (_url, res) => res.writeHead(403).end('denied'));
  const api = await fixture(t, (url, res) => {
    if (url.pathname === '/e/movie/123') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>PM_UI="api-ui"</script>');
    }
    if (url.pathname === '/servers') return json(res, { servers: [{ id: 'one', lang: 'LAT' }] });
    if (url.pathname === '/video') return json(res, { url: 'https://media.fixture.test/movie.mp4', type: 'video/mp4', lang: 'LAT' });
    res.writeHead(404).end();
  });
  const streams = await resolveMovieMasterStreams({ type: 'movie', tmdbId: '123' }, {
    movieMasterDemoUrl: demo.origin,
    movieMasterApiUrl: api.origin,
    movieMasterMinIntervalMs: 0,
    providerTimeoutMs: 3000,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].format, 'mp4');
  assert.deepEqual(demo.requests.map(({ url }) => url.pathname), ['/e/movie/123']);
  assert.deepEqual(api.requests.map(({ url }) => url.pathname), ['/e/movie/123', '/servers', '/video']);
});

test('MovieMaster queries /servers on the origin that issued PM_UI, then falls back to the API origin', async (t) => {
  // PM_UI is issued per player origin. The demo origin serves the page but
  // not /servers; the API origin does. Previously /servers was only ever
  // called on the API origin with a demo-issued token and could return
  // nothing; reference scrapers stay on the issuing origin first.
  const demo = await fixture(t, (url, res) => {
    if (url.pathname === '/e/movie/123') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>PM_UI="demo-ui"</script>');
    }
    res.writeHead(404).end();
  });
  const api = await fixture(t, (url, res) => {
    if (url.pathname === '/servers') return json(res, { servers: [{ id: 'one', lang: 'LAT' }] });
    if (url.pathname === '/video') return json(res, { url: 'https://media.fixture.test/movie.mp4', type: 'video/mp4', lang: 'LAT' });
    res.writeHead(404).end();
  });
  const streams = await resolveMovieMasterStreams({ type: 'movie', tmdbId: '123' }, {
    movieMasterDemoUrl: demo.origin,
    movieMasterApiUrl: api.origin,
    movieMasterMinIntervalMs: 0,
    providerTimeoutMs: 3000,
  });
  assert.equal(streams.length, 1);
  assert.deepEqual(demo.requests.map(({ url }) => url.pathname), ['/e/movie/123', '/servers'],
    'the issuing origin is tried for /servers first');
  assert.deepEqual(api.requests.map(({ url }) => url.pathname), ['/servers', '/video'],
    'the API origin is the one fallback, and never serves the player page here');
  assert.equal(api.requests[0].url.searchParams.get('ui'), 'demo-ui');
});

test('MovieMaster returns the exact requested series episode in its API parameters', async (t) => {
  const { origin, requests } = await fixture(t, (url, res) => {
    if (url.pathname === '/e/tv/1396/2/7') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>PM_UI="series-ui"</script>');
    }
    if (url.pathname === '/servers') return json(res, { servers: [{ id: 'one', lang: 'LAT' }] });
    if (url.pathname === '/video') return json(res, { url: 'https://media.fixture.test/s02e07.mkv', type: 'video/x-matroska' });
    res.writeHead(404).end();
  });
  const [stream] = await resolveMovieMasterStreams({ type: 'series', tmdbId: '1396', season: 2, episode: 7 }, {
    movieMasterDemoUrl: origin,
    movieMasterApiUrl: origin,
    movieMasterMinIntervalMs: 0,
    providerTimeoutMs: 3000,
  });
  assert.equal(stream?.format, 'mkv');
  const servers = requests.find(({ url }) => url.pathname === '/servers').url;
  assert.equal(servers.searchParams.get('season'), '2');
  assert.equal(servers.searchParams.get('episode'), '7');
  assert.equal(servers.searchParams.get('type'), 'tv');
});
