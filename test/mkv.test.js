import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { clearVerifyCache, verifyCandidateStream } from '../src/utils/stream.js';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { clearStreamCache, PROVIDER_RESOLVERS, resolveAllStreams } from '../src/providers/index.js';
import { candidateFromMovyUrl } from '../src/providers/movy.js';
import { mapSevenMoviesResponse } from '../src/providers/sevenmovies.js';
import { mapFlystreamResponse } from '../src/providers/flystream.js';
import { parseRgShowsPayload, parseVidZeePayload } from '../src/providers/direct-providers.js';
import { extractFrameUrlsFromHtml } from '../src/providers/cuevana3.js';
import { toCandidates } from '../src/providers/animeflv.js';
import { mapYouplexSources } from '../src/providers/youplex.js';
import { mediaCandidate } from '../src/providers/media-candidate.js';
import { allowlistCandidate } from '../src/providers/index.js';
import './helpers/hosts.js';

const allowAll = () => true;
const EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

test('MKV survives the shared candidate and orchestrator allowlist policies', () => {
  const candidate = mediaCandidate('https://cdn.example.com/stream', {
    provider: 'Fixture',
    format: 'video/x-matroska',
    allowUrl: allowAll,
  });
  assert.equal(candidate.format, 'mkv');

  const decision = allowlistCandidate({ url: 'https://cdn.example.com/movie.mkv' }, { strictHosts: true });
  assert.equal(decision.ok, true);
  assert.equal(decision.format, 'mkv');
  assert.deepEqual(allowlistCandidate({ url: 'https://evil.example/movie.mkv' }, { strictHosts: true }), {
    ok: false,
    reason: 'host',
  });
  assert.equal(mediaCandidate('https://cdn.example.com/movie.avi', {
    provider: 'Fixture', format: 'video/x-matroska', allowUrl: allowAll,
  }), null, 'MKV support must not open the gate to other containers');
});

test('MKV verification rejects HEAD attachments and cross-container redirects', async (t) => {
  clearVerifyCache();
  const prefix = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const server = http.createServer((req, res) => {
    if (req.url === '/change.mkv') {
      res.writeHead(302, { Location: '/final.mp4' });
      res.end();
      return;
    }
    if (req.url === '/attachment.mkv' || req.url === '/final.mp4') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': 'video/x-matroska',
          'Content-Length': '2000000',
          ...(req.url === '/attachment.mkv' ? { 'Content-Disposition': 'attachment; filename="movie.mkv"' } : {}),
        });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': 'video/x-matroska',
        'Content-Length': String(prefix.length),
        'Content-Range': `bytes 0-${prefix.length - 1}/2000000`,
      });
      res.end(prefix);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.equal(await verifyCandidateStream({ url: `${base}/attachment.mkv` }, 3000, {
    bypassCache: true, allowPrivate: true,
  }), null, 'an attachment header on HEAD must not be hidden by a valid Range response');
  assert.equal(await verifyCandidateStream({ url: `${base}/change.mkv` }, 3000, {
    bypassCache: true, allowPrivate: true,
  }), null, 'EBML bytes at an MP4 final URL must not be labeled as a verified MKV redirect');
});

test('provider-specific format gates retain direct MKV candidates', () => {
  assert.equal(candidateFromMovyUrl('https://moon.goldenkite.top/movie.mkv').format, 'mkv');

  const sevenMovies = mapSevenMoviesResponse({
    stream: { qualities: { '1080p': { url: 'https://cdn.example.com/movie.mkv' } } },
  }, { title: 'Fixture' });
  assert.equal(sevenMovies.length, 1);
  assert.equal(sevenMovies[0].format, 'mkv');
  const sevenMoviesExtensionless = mapSevenMoviesResponse({
    stream: { qualities: { '1080p': { url: 'https://cdn.example.com/stream', format: 'video/x-matroska' } } },
  }, { title: 'Fixture' });
  assert.equal(sevenMoviesExtensionless[0]?.format, 'mkv');
  const sevenMoviesContradictoryMime = mapSevenMoviesResponse({
    stream: { qualities: { '1080p': { url: 'https://cdn.example.com/movie.mp4', format: 'video/x-matroska' } } },
  }, { title: 'Fixture' });
  assert.equal(sevenMoviesContradictoryMime[0]?.format, 'mp4');

  const flystream = mapFlystreamResponse({
    streams: [{ url: 'https://cdn.flystream.net/movie.mkv', quality: '1080p' }],
  }, {}, { cookie: 'session=fixture' }, 'https://flystream.net');
  assert.equal(flystream.length, 1);
  assert.equal(flystream[0].format, 'mkv');
  assert.equal(flystream[0].cookieDomain, 'flystream.net');
  const flystreamExtensionless = mapFlystreamResponse({
    streams: [{ url: 'https://cdn.flystream.net/stream', format: 'video/x-matroska', quality: '1080p' }],
  }, {}, { cookie: 'session=fixture' }, 'https://flystream.net');
  assert.equal(flystreamExtensionless[0]?.format, 'mkv');

  const rgshows = parseRgShowsPayload({
    stream: { url: 'https://cdn.example.com/stream', format: 'video/x-matroska' },
  }, { allowUrl: allowAll });
  assert.equal(rgshows[0]?.format, 'mkv');

  const vidzee = parseVidZeePayload({
    url: [{ link: 'https://cdn.example.com/stream', format: 'video/x-matroska' }],
  }, { allowUrl: allowAll });
  assert.equal(vidzee.length, 1);
  assert.equal(vidzee[0].format, 'mkv');

  assert.deepEqual(extractFrameUrlsFromHtml(
    '<script>var x = "https://cdn.example.com/movie.mkv";</script>',
    'https://cuevana3.example/',
  ), ['https://cdn.example.com/movie.mkv']);

  const anime = toCandidates([{ url: 'https://cdn.example.com/anime.mkv', format: 'mkv' }]);
  assert.equal(anime.length, 1);
  assert.equal(anime[0].format, 'mkv');

  const youplex = mapYouplexSources({ sources: [
    { url: 'https://cdn.example.com/movie-4k.mkv', type: 'video/x-matroska', quality: '4K' },
    { url: 'https://cdn.example.com/movie-720p.mkv', type: 'video/x-matroska', quality: '720p' },
  ] });
  assert.equal(youplex.length, 1, 'YouPlex keeps its intentional 4K-only policy');
  assert.equal(youplex[0].format, 'mkv');
  assert.equal(youplex[0].quality, '4K');
});

test('orchestrator verifies MKV and serializes a direct Stremio stream', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  const entry = PROVIDER_RESOLVERS.find(([name]) => name === 'MovieMaster');
  const originalResolver = entry[2];
  entry[2] = async () => [{
    url: 'https://cdn.example.com/movie.mkv',
    format: 'mkv',
    provider: 'MovieMaster',
    language: 'LAT',
  }];
  t.after(() => { entry[2] = originalResolver; clearStreamCache(); });

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/movie/550')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 550, title: 'Fixture', original_title: 'Fixture', release_date: '2024-01-01' }));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;
  let ebmlReads = 0;
  globalThis.fetch = (url, options = {}) => {
    if (String(url) !== 'https://cdn.example.com/movie.mkv') return originalFetch(url, options);
    if (String(options.method || 'GET').toUpperCase() === 'HEAD') {
      return Promise.resolve(new Response(null, {
        status: 200,
        headers: { 'Content-Type': 'video/x-matroska', 'Content-Length': '32' },
      }));
    }
    ebmlReads += 1;
    return Promise.resolve(new Response(EBML, {
      status: 206,
      headers: { 'Content-Type': 'video/x-matroska', 'Content-Range': 'bytes 0-15/32' },
    }));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const config = {
    ...getBaseConfig({}),
    tmdbApiKey: 'fixture-key',
    tmdbApiBase: base,
    movieMasterDemoUrl: base,
    movieMasterApiUrl: base,
    enableMovieMaster: true,
    verifyStreams: true,
    providerTimeoutMs: 5000,
    logRequests: false,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && key !== 'enableMovieMaster') config[key] = false;
  }
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  assert.equal(result.streams.length, 1);
  assert.equal(ebmlReads, 1, 'the EBML probe must actually run');
  assert.equal(result.candidates[0].format, 'mkv');
  assert.equal(result.candidates[0].verified, true);
  assert.equal(result.streams[0].url, 'https://cdn.example.com/movie.mkv');
  assert.equal(result.streams[0].name, '⚪ Auto · MKV');
  assert.match(result.streams[0].title, /✓ Verificado/);
  assert.equal(result.streams[0].behaviorHints.bingeGroup, 'fanpelis-lat-mkv');
  assert.equal(result.streams[0].infoHash, undefined);
  assert.equal(result.streams[0].sources, undefined);
});
