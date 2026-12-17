import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { mapFlystreamResponse, buildFlystreamApiUrl } from '../src/providers/flystream.js';
import { mapSevenMoviesResponse, resolveSevenMoviesStreams } from '../src/providers/sevenmovies.js';
import { toStremioStream } from '../src/utils/stream.js';
import './helpers/hosts.js';

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

test('7Movies maps only direct playable VidLink URLs and carries the source headers', () => {
  const streams = mapSevenMoviesResponse({ stream: { qualities: {
    1080: { url: 'https://cdn.example.org/movie-1080p.m3u8', headers: { Referer: 'https://media.example.org/watch', Cookie: 'not-forwarded' } },
    720: { url: 'javascript:alert(1)' },
  } } }, { title: 'Sample' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, '7Movies');
  assert.equal(streams[0].language, 'Audio original');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].quality, '1080p');
  assert.equal(streams[0].headers.Origin, 'https://vidlink.pro');
  assert.equal(streams[0].headers['User-Agent'], 'okhttp/4.12.0');
  assert.equal(streams[0].headers.Referer, 'https://media.example.org/watch');
  assert.equal(Object.hasOwn(streams[0].headers, 'Cookie'), false);
});

test('7Movies resolves a TMDB movie through the encrypt and VidLink API endpoints', async (t) => {
  const paths = [];
  const base = await listen(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    paths.push(`${url.pathname}${url.search}`);
    if (url.pathname === '/encrypt') return json(res, { result: 'encoded-movie-key' });
    if (url.pathname === '/api/b/movie/encoded-movie-key') return json(res, {
      stream: { qualities: { 1080: { url: 'https://media.example.org/title-1080p.mp4' } } },
    });
    res.writeHead(404).end();
  });
  const streams = await resolveSevenMoviesStreams({ type: 'movie', tmdbId: '157336', title: 'Interstellar' }, {
    sevenMoviesBaseUrl: base,
    sevenMoviesEncryptUrl: `${base}/encrypt`,
    sevenMoviesVidlinkApi: `${base}/api/b`,
    providerTimeoutMs: 5000,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, '7Movies');
  assert.equal(streams[0].url, 'https://media.example.org/title-1080p.mp4');
  assert.ok(paths.includes('/encrypt?text=157336'));
  assert.ok(paths.includes('/api/b/movie/encoded-movie-key'));
});

test('7Movies uses exact season and episode and rejects invalid media IDs', async (t) => {
  const paths = [];
  const base = await listen(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    paths.push(`${url.pathname}${url.search}`);
    if (url.pathname === '/encrypt') return json(res, { result: 'series-hash' });
    if (url.pathname === '/api/b/tv/series-hash/2/4') return json(res, {
      stream: { qualities: { 720: { url: 'https://media.example.org/episode-720p.m3u8' } } },
    });
    res.writeHead(404).end();
  });
  const config = {
    sevenMoviesBaseUrl: base,
    sevenMoviesEncryptUrl: `${base}/encrypt`,
    sevenMoviesVidlinkApi: `${base}/api/b`,
    providerTimeoutMs: 5000,
  };
  assert.deepEqual(await resolveSevenMoviesStreams({ type: 'movie', tmdbId: '0' }, config), []);
  assert.deepEqual(await resolveSevenMoviesStreams({ type: 'series', tmdbId: '1396', season: 2, episode: 4 }, config)
    .then((streams) => streams.map(({ url }) => url)), ['https://media.example.org/episode-720p.m3u8']);
  assert.ok(paths.includes('/api/b/tv/series-hash/2/4'));
  assert.equal(paths.length, 2, 'invalid IDs must not make upstream requests');
});

test('7Movies direct-download fallback resolves a token but rejects non-media URLs', async (t) => {
  const base = await listen(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/encrypt') return json(res, { result: 'missing' });
    if (url.pathname === '/api/b/movie/missing') return json(res, {});
    if (url.pathname === '/api/downloads') return json(res, { rows: [{ token: 'short-lived-token', quality: '1080p' }] });
    if (url.pathname === '/api/downloads/file') return json(res, { url: 'https://files.example.org/fallback.mp4' });
    res.writeHead(404).end();
  });
  const streams = await resolveSevenMoviesStreams({ type: 'movie', tmdbId: '1234', title: 'Fallback' }, {
    sevenMoviesBaseUrl: base,
    sevenMoviesEncryptUrl: `${base}/encrypt`,
    sevenMoviesVidlinkApi: `${base}/api/b`,
    providerTimeoutMs: 5000,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://files.example.org/fallback.mp4');
});

test('FlyStream builds the documented movie and episode API queries', () => {
  const movieUrl = new URL(buildFlystreamApiUrl({
    type: 'movie', title: 'Interstellar', tmdbId: '157336', imdbId: 'tt0816692', year: 2014,
  }, 'https://flystream.net', 'viewer-test'));
  assert.equal(movieUrl.pathname, '/api/streams');
  assert.equal(movieUrl.searchParams.get('type'), 'movie');
  assert.equal(movieUrl.searchParams.get('viewerId'), 'viewer-test');
  assert.equal(movieUrl.searchParams.get('imdb'), 'tt0816692');
  const episode = new URL(buildFlystreamApiUrl({ type: 'series', title: 'Breaking Bad', tmdbId: '1396', season: 1, episode: 1 },
    'https://flystream.net', 'viewer-test'));
  assert.equal(episode.searchParams.get('type'), 'tv');
  assert.equal(episode.searchParams.get('season'), '1');
  assert.equal(episode.searchParams.get('episode'), '1');
  assert.equal(buildFlystreamApiUrl({ type: 'series', title: 'Broken', season: 1 }, 'https://flystream.net'), null);
});

test('FlyStream requires a session and accepts only FlyStream-hosted HLS or MP4 URLs', () => {
  const media = { type: 'movie', title: 'Sample' };
  assert.deepEqual(mapFlystreamResponse({ streams: [{ url: 'https://flystream.net/source-hls/abc/index.m3u8' }] }, media), []);
  const streams = mapFlystreamResponse({ streams: [
    { url: '/source-hls/abc/index.m3u8', quality: '1080p', sourceBucket: 'S2' },
    { url: 'https://attacker.example/collect.m3u8', quality: '2160p' },
    { url: 'https://flystream.net/movie.mp4', quality: '720p' },
  ] }, media, { cookie: 'challenge=session-value', userAgent: 'test-agent' });
  assert.equal(streams.length, 2);
  assert.equal(streams[0].provider, 'FlyStream');
  assert.equal(streams[0].language, 'Audio original');
  assert.equal(streams[0].headers.Cookie, 'challenge=session-value');
  assert.equal(streams[0].headers['User-Agent'], 'test-agent');
  assert.equal(streams[0].title, 'FlyStream S2 1080p');
  assert.equal(streams[1].format, 'mp4');
});

test('only FlyStream output forwards its challenge cookie to the playback client', () => {
  const fly = toStremioStream({
    url: 'https://flystream.net/source-hls/id/index.m3u8',
    provider: 'FlyStream',
    format: 'hls',
    quality: '1080p',
    language: 'No identificado',
    headers: { Cookie: 'challenge=private', Referer: 'https://flystream.net/' },
  });
  const other = toStremioStream({
    url: 'https://cdn.example.org/video.m3u8',
    provider: '7Movies',
    format: 'hls',
    quality: '1080p',
    language: 'No identificado',
    headers: { Cookie: 'must-not-leak', Referer: 'https://vidlink.pro/' },
  });
  assert.equal(fly.behaviorHints.proxyHeaders.request.Cookie, 'challenge=private');
  assert.equal(Object.hasOwn(other.behaviorHints.proxyHeaders.request, 'Cookie'), false);
});
