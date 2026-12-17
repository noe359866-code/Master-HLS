import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import {
  parseDramaFunChapters,
  parseDramaFunSeries,
  parseDramaFunTitle,
  pickDramaFunChapter,
  resolveDramaFunStreams,
} from '../src/providers/dramafun.js';
import {
  flixHQOrigins,
  parseFlixHQCards,
  parseFlixHQServers,
  resolveFlixHQStreams,
} from '../src/providers/flixhq.js';
import {
  parseGanoVideoCards,
  parseGanoVideoSources,
  pickGanoVideoEpisode,
  resolveGanoVideoStreams,
} from '../src/providers/ganovideo.js';
import { resolveVideoAPIStreams, buildVideoApiUrl } from '../src/providers/videoapi.js';
import {
  buildVidRiftEmbedUrl,
  parseVidRiftEmbedMeta,
  readBalancedObject,
  resolveVidRiftStreams,
  vidRiftCandidates,
} from '../src/providers/vidrift.js';
import { clearStreamCache, resolveAllStreams } from '../src/providers/index.js';
import { clearVerifyCache, toStremioStream, verifyCandidateStream } from '../src/utils/stream.js';
import './helpers/hosts.js';

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

/*
 * These fixtures run on 127.0.0.1, which is not on the public media-host
 * allowlist. Registering the loopback origin as an explicit allowlisted rule is
 * exactly what MEDIA_HOST_ALLOWLIST does for a self-hosted mirror, so the tests
 * exercise the same path an operator would use.
 */
const LOOPBACK_RULE = {
  id: 'fixture',
  hosts: [
    { host: '127.0.0.1', roles: ['catalog', 'player', 'api', 'video'], subdomains: false },
    { host: 'cdnhls.example', roles: ['video'], subdomains: true },
    { host: 'cdn.example', roles: ['video'], subdomains: true },
  ],
};
const allowHost = (origin) => origin.replace(/^https?:\/\//, '').split(':')[0];
const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function fixture(t, handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, referer: req.headers.referer, origin: req.headers.origin });
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

/* ------------------------------- VideoAPI ------------------------------- */

test('buildVideoApiUrl follows the documented TMDB player routes', () => {
  assert.equal(buildVideoApiUrl({ type: 'movie', tmdbId: 550 }, 'https://videoapi.la'), 'https://videoapi.la/e/movie/550');
  assert.equal(
    buildVideoApiUrl({ type: 'series', tmdbId: 1399, season: 2, episode: 5 }, 'https://videoapi.la'),
    'https://videoapi.la/e/tv/1399/2/5',
  );
  // Specials (season 0) are part of the public contract.
  assert.equal(
    buildVideoApiUrl({ type: 'series', tmdbId: 1399, season: 0, episode: 3 }, 'https://videoapi.la'),
    'https://videoapi.la/e/tv/1399/0/3',
  );
  assert.equal(buildVideoApiUrl({ type: 'movie' }, 'https://videoapi.la'), null);
  assert.equal(buildVideoApiUrl({ type: 'series', tmdbId: 1399 }, 'https://videoapi.la'), null);
});

test('VideoAPI sends the player origin as Referer/Origin and returns the inline HLS', async (t) => {
  const { base, requests } = await fixture(t, (req, res) => {
    if (req.url === '/e/movie/550') {
      res.writeHead(200, HTML);
      res.end('<script>jwplayer("v").setup({file:"/hls/550/master.m3u8",type:"application/x-mpegURL"});</script>');
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveVideoAPIStreams({ type: 'movie', tmdbId: 550 }, { videoapiBaseUrl: base });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/hls/550/master.m3u8`);
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].provider, 'VideoAPI');
  assert.equal(streams[0].language, 'No identificado');
  assert.equal(requests[0].url, '/e/movie/550');
  assert.equal(requests[0].origin, base);
});

test('VideoAPI retries with the bare origin referer when the player rejects the first one', async (t) => {
  const { base, requests } = await fixture(t, (req, res) => {
    if (req.url === '/e/tv/1396/1/1') {
      if (req.headers.referer !== `${base}/`) {
        res.writeHead(403, HTML);
        res.end('<html>forbidden</html>');
        return;
      }
      res.writeHead(200, HTML);
      res.end('<video src="/vod/bb-s1e1.mp4"></video>');
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveVideoAPIStreams({ type: 'series', tmdbId: 1396, season: 1, episode: 1 }, { videoapiBaseUrl: base });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/vod/bb-s1e1.mp4`);
  assert.equal(streams[0].format, 'mp4');
  assert.deepEqual(requests.map((r) => r.referer), [`${base}/e/tv/1396/1/1`, `${base}/`]);
});

test('VideoAPI unwraps a Vimeos playback form and leaves playlist verification to the verifier', async (t) => {
  let base = '';
  const methods = [];
  const fixtureServer = await fixture(t, (req, res) => {
    methods.push(req.method);
    if (req.url === '/e/movie/550') return res.end(`<iframe src="${base}/vimeos.net/embed-abc.html?cf=fixture"></iframe>`);
    if (req.url === '/vimeos.net/embed-abc.html?cf=fixture' && req.method === 'GET') {
      return res.end(`<form method="POST" action="/vimeos.net/embed-abc.html?cf=fixture" id="playback">
        <input value="playback" name="op"><input value="abc" name="file_code">
        <input value="challenge" name="pg_challenge"><input value="credential" name="pg_credential">
      </form>`);
    }
    if (req.url === '/vimeos.net/embed-abc.html?cf=fixture' && req.method === 'POST') {
      return res.end(`<script>window.VIDAPI_CF_STREAM_RESPONSE={"data":{"stream_urls":["${base}/film/master.m3u8"]}};</script>`);
    }
    if (req.url === '/film/master.m3u8') return res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
    res.writeHead(404).end();
  });
  base = fixtureServer.base;

  const [candidate] = await resolveVideoAPIStreams({ type: 'movie', tmdbId: 550 }, { videoapiBaseUrl: base });
  assert.equal(candidate?.url, `${base}/film/master.m3u8`);
  assert.equal(candidate?.provider, 'VideoAPI');
  assert.equal(candidate?.host, 'Vimeos');
  assert.ok(methods.includes('POST'));
  assert.equal((await verifyCandidateStream(candidate, 2000, { bypassCache: true }))?.verified, true);
});

/* -------------------------------- VidRift -------------------------------- */

const VIDRIFT_META = {
  playbackToken: 'tok-123',
  orionStreams: [
    { url: '/api/orion/abc123/master.m3u8', name: 'Orion 1080p', rungs: [{ height: 1080 }, { height: 480 }], subtitleListUrl: '/api/subs/abc123' },
    { url: 'https://cdn.vidrift.net/relay/xyz/master.m3u8', name: 'Orion 720p', rungs: [{ height: 720 }] },
  ],
  evionUrl: 'https://vs.example/evion/master.m3u8',
};

test('readBalancedObject / parseVidRiftEmbedMeta read the embed payload safely', () => {
  const text = '<script>var embedMeta = {"a":{"b":"}"},"c":1}; var other = 2;</script>';
  assert.equal(readBalancedObject(text, text.indexOf('{')), '{"a":{"b":"}"},"c":1}');
  assert.equal(readBalancedObject('{"a":', 0), '');

  const meta = parseVidRiftEmbedMeta(`<script>var embedMeta = ${JSON.stringify(VIDRIFT_META)};</script>`);
  assert.equal(meta.playbackToken, 'tok-123');
  assert.equal(meta.orionStreams.length, 2);
  assert.equal(parseVidRiftEmbedMeta('<html>nothing here</html>'), null);
  assert.equal(parseVidRiftEmbedMeta('var embedMeta = {broken'), null);
});

test('buildVidRiftEmbedUrl uses the documented movie/tv shapes', () => {
  assert.equal(
    buildVidRiftEmbedUrl({ type: 'movie', tmdbId: 438631 }, 'https://embed.vidrift.net'),
    'https://embed.vidrift.net/embed/movie/438631',
  );
  assert.equal(
    buildVidRiftEmbedUrl({ type: 'series', tmdbId: 1399, season: 1, episode: 1 }, 'https://embed.vidrift.net'),
    'https://embed.vidrift.net/embed/tv/1399/1/1',
  );
  assert.equal(buildVidRiftEmbedUrl({ type: 'series', tmdbId: 1399, season: 0, episode: 1 }), null);
});

test('vidRiftCandidates prefers orion streams and keeps provider heights as estimates', () => {
  const streams = vidRiftCandidates(VIDRIFT_META, { baseUrl: 'https://embed.vidrift.net' });
  assert.equal(streams.length, 2);
  assert.equal(streams[0].url, 'https://embed.vidrift.net/api/orion/abc123/master.m3u8');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].detectedHeight, undefined);
  assert.equal(streams[0].quality, '1080p');
  assert.match(toStremioStream(streams[0]).name, /~1080p/);
  assert.equal(streams[1].detectedHeight, undefined);
  assert.equal(streams[1].quality, '720p');
  assert.equal(streams[0].headers.Referer, 'https://embed.vidrift.net/');

  // Mirrors are only used when Orion has nothing pre-warmed.
  const mirrors = vidRiftCandidates({ evionUrl: '/relay/evion/master.m3u8' }, { baseUrl: 'https://embed.vidrift.net' });
  assert.equal(mirrors.length, 1);
  assert.equal(mirrors[0].url, 'https://embed.vidrift.net/relay/evion/master.m3u8');
  const invalid = vidRiftCandidates({ orionStreams: [{ url: '/invalid/master.m3u8', rungs: [{ height: -1 }, { height: 90000 }] }] });
  assert.equal(invalid[0].quality, '');
  const claimed = vidRiftCandidates({ orionStreams: [{ url: '/invalid/master.m3u8', rungs: [{ height: 2160 }] }] });
  assert.equal(claimed[0].detectedHeight, undefined);
  assert.match(toStremioStream(claimed[0]).name, /~4K/);
});

test('resolveVidRiftStreams reads pre-warmed streams plus subtitle tracks from the embed page', async (t) => {
  const { base } = await fixture(t, (req, res) => {
    if (req.url === '/embed/movie/438631') {
      res.writeHead(200, HTML);
      res.end(`<html><script>var embedMeta = ${JSON.stringify(VIDRIFT_META)};</script></html>`);
      return;
    }
    if (req.url === '/api/subs/abc123') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ tracks: [{ url: '/subs/abc/es.vtt', lang: 'es' }, { url: '/subs/abc/en.vtt', label: 'English' }] }));
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveVidRiftStreams(
    { type: 'movie', tmdbId: 438631 },
    { vidriftBaseUrl: base },
  );
  assert.equal(streams.length, 2);
  assert.equal(streams[0].url, `${base}/api/orion/abc123/master.m3u8`);
  assert.equal(streams[0].language, 'ENG');
  assert.equal(streams[0].subtitles.length, 2);
  assert.equal(streams[0].subtitles[0].url, `${base}/subs/abc/es.vtt`);
  assert.equal(streams[0].subtitles[0].lang, 'es');
  assert.equal(streams[1].subtitles.length, 0);
});

test('resolveVidRiftStreams falls back to /api/boot and then the token-gated /api/source', async (t) => {
  const seen = [];
  const { base } = await fixture(t, (req, res) => {
    seen.push(req.url);
    const url = new URL(req.url, 'http://fixture');

    if (url.pathname === '/embed/tv/1399/1/1') {
      res.writeHead(200, HTML);
      res.end('<html><div id="root">loading video</div></html>');
      return;
    }
    if (url.pathname === '/api/boot/tv/1399/1/1') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ meta: { playbackToken: 'boot-token', orionStreams: [] } }));
      return;
    }
    if (url.pathname === '/api/source/tv/1399/1/1') {
      assert.equal(url.searchParams.get('token'), 'boot-token');
      if (url.searchParams.get('provider') === 'orion') {
        res.writeHead(200, JSON_HEADERS);
        res.end(JSON.stringify({ maxRes: 4, streams: [{ url: '/relay/got/master.m3u8', name: 'English' }] }));
        return;
      }
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ streams: [] }));
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveVidRiftStreams({ type: 'series', tmdbId: 1399, season: 1, episode: 1 }, { vidriftBaseUrl: base });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/relay/got/master.m3u8`);
  assert.equal(streams[0].detectedHeight, undefined); // maxRes 4 → 4 × 240 is only a provider claim
  assert.equal(streams[0].quality, '960p');
  assert.match(toStremioStream(streams[0]).name, /~960p/);
  assert.ok(seen.includes('/api/boot/tv/1399/1/1?type=series&id=1399&source=0&provider=&shell=1&season=1&episode=1'));
  assert.ok(seen.some((path) => path.startsWith('/api/source/tv/1399/1/1?')));
});

/* --------------------------------- FlixHQ -------------------------------- */

test('FlixHQ rejects invalid media coordinates before making upstream requests', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error('unexpected network request'); };
  try {
    assert.deepEqual(await resolveFlixHQStreams({ type: 'series', title: 'Example', season: -1, episode: 1 }), []);
    assert.deepEqual(await resolveFlixHQStreams({ type: 'series', title: 'Example', season: 1, episode: 0 }), []);
    assert.deepEqual(await resolveFlixHQStreams({ type: 'bad-type', title: 'Example' }), []);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GanoVideo rejects invalid media coordinates before making upstream requests', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error('unexpected network request'); };
  try {
    assert.deepEqual(await resolveGanoVideoStreams({ type: 'series', title: 'Example', season: -1, episode: 1 }), []);
    assert.deepEqual(await resolveGanoVideoStreams({ type: 'series', title: 'Example', season: 1, episode: 0 }), []);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('FlixHQ discovers allowlisted mirror hosts using the provider rule id', () => {
  const origins = flixHQOrigins();
  assert.ok(origins.includes('https://flixhqz.com'));
  assert.ok(origins.includes('https://flixhq.to'));
  assert.ok(origins.includes('https://flixhq.ru'));
  assert.ok(origins.includes('https://flixhq.click'));
});

test('parseFlixHQCards reads movie and TV cards with their ids', () => {
  const html = `
    <a href="https://flixhqz.com/movie/the-hide-8037/" title="The Hide"><img alt="The Hide-HD"></a>
    <h3><a href="https://flixhqz.com/movie/the-hide-8037/">The Hide</a></h3>
    <h3><a href="https://flixhqz.com/tv/elsbeth-season-4-2694/" title="Elsbeth">Elsbeth - Season 4</a></h3>
  `;
  const cards = parseFlixHQCards(html, 'https://flixhqz.com');
  assert.equal(cards.length, 2);
  assert.deepEqual(
    cards.map((card) => [card.id, card.type]),
    [['8037', 'movie'], ['2694', 'series']],
  );
  assert.equal(cards[0].year, 2008 === 2008 ? cards[0].year : null); // cards carry no year
  assert.equal(cards[0].year, null);
});

test('parseFlixHQServers keeps server ids and names from an ajax fragment', () => {
  const html = `
    <li class="nav-item"><a class="nav-link" data-id="4835173" href="#">UpCloud</a></li>
    <li class="nav-item"><a class="nav-link" data-id="4835174" href="#">VidCloud</a></li>
    <li class="nav-item"><a class="nav-link" data-id="4835174" href="#">VidCloud</a></li>
  `;
  const servers = parseFlixHQServers(html);
  assert.deepEqual(servers, [
    { id: '4835173', name: 'UpCloud' },
    { id: '4835174', name: 'VidCloud' },
  ]);
});

test('resolveFlixHQStreams follows the live q search form, lists servers and resolves the embed link', async (t) => {
  const requests = [];
  const { base } = await fixture(t, (req, res) => {
    requests.push(req.url);
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/' || url.pathname === '/search/') {
      res.writeHead(200, HTML);
      res.end('<h3><a href="/movie/the-hide-8037/">The Hide</a></h3>');
      return;
    }
    if (url.pathname === '/ajax/movie/episodes/8037') {
      res.writeHead(200, HTML);
      res.end('<li><a data-id="111" href="#">UpCloud</a></li><li><a data-id="222" href="#">VidCloud</a></li>');
      return;
    }
    if (url.pathname === '/ajax/get_link/111') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ link: `${base}/embed/upcloud/the-hide` }));
      return;
    }
    if (url.pathname === '/ajax/get_link/222') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ link: '' }));
      return;
    }
    if (url.pathname === '/embed/upcloud/the-hide') {
      res.writeHead(200, HTML);
      res.end('<script>var player = {file:"https://cdn.example/the-hide/master.m3u8"};</script>');
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveFlixHQStreams(
    { type: 'movie', title: 'The Hide', year: 2008 },
    { flixhqBaseUrl: base, mediaHostAllowlist: '127.0.0.1:catalog|player|api|video' },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/the-hide/master.m3u8');
  assert.equal(streams[0].provider, 'FlixHQ');
  assert.equal(streams[0].language, 'ENG');
  assert.ok(requests[0].startsWith('/search/?q='), 'match the current live form before trying legacy ?s= mirrors');
});

test('FlixHQ falls back to the slug search route used by independent clients', async (t) => {
  const requests = [];
  const { base } = await fixture(t, (req, res) => {
    requests.push(req.url);
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/search/') {
      res.writeHead(200, HTML);
      res.end('<title>Search</title><form action="/search/" method="get"><input name="q"></form>');
      return;
    }
    if (url.pathname.toLowerCase() === '/search/the-hide') {
      res.writeHead(200, HTML);
      res.end('<h3><a href="/movie/the-hide-8037/">The Hide</a></h3>');
      return;
    }
    res.writeHead(404).end();
  });

  await resolveFlixHQStreams(
    { type: 'movie', title: 'The Hide', year: 2008 },
    { flixhqBaseUrl: base },
  );
  assert.ok(requests.some((request) => new URL(request, base).pathname.toLowerCase() === '/search/the-hide'));
});

test('resolveFlixHQStreams picks the requested season and episode for a series', async (t) => {
  const requested = [];
  const { base } = await fixture(t, (req, res) => {
    requested.push(req.url);
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/' || url.pathname === '/search/') {
      res.writeHead(200, HTML);
      res.end('<h3><a href="/tv/breaking-bad-39444/">Breaking Bad</a></h3>');
      return;
    }
    if (url.pathname === '/ajax/v2/tv/seasons/39444') {
      res.writeHead(200, HTML);
      res.end('<a data-id="100" href="#">Season 1</a><a data-id="200" href="#">Season 2</a>');
      return;
    }
    if (url.pathname === '/ajax/v2/season/episodes/200') {
      res.writeHead(200, HTML);
      res.end('<a data-id="501" href="#">E1</a><a data-id="502" href="#">E2</a><a data-id="503" href="#">E3</a>');
      return;
    }
    if (url.pathname === '/ajax/v2/episode/servers/502') {
      res.writeHead(200, HTML);
      res.end('<a data-id="900" href="#">VidCloud</a>');
      return;
    }
    if (url.pathname === '/ajax/get_link/900') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ link: `${base}/player/s2e2` }));
      return;
    }
    if (url.pathname === '/player/s2e2') {
      res.writeHead(200, HTML);
      res.end('<video src="https://cdn.example/bb/s02e02.m3u8"></video>');
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveFlixHQStreams(
    { type: 'series', title: 'Breaking Bad', year: 2008, season: 2, episode: 2 },
    { flixhqBaseUrl: base, mediaHostAllowlist: '127.0.0.1:catalog|player|api|video' },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/bb/s02e02.m3u8');
  assert.ok(requested.includes('/ajax/v2/tv/seasons/39444'));
  assert.ok(requested.includes('/ajax/v2/season/episodes/200'));
  assert.ok(requested.includes('/ajax/v2/episode/servers/502'));
});

/* -------------------------------- GanoVideo ------------------------------ */

test('parseGanoVideoCards / parseGanoVideoSources read the Spanish catalog', () => {
  const html = `
    <a href="https://ganovideo.com/peliculas/la-odisea-2026/"><img alt="La Odisea"><h3>La Odisea 2026 Película</h3></a>
    <a href="https://ganovideo.com/series/visionquest/"><h3>VisionQuest 2026 SERIE</h3></a>
  `;
  const cards = parseGanoVideoCards(html, 'https://ganovideo.com');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].title, 'La Odisea');
  assert.equal(cards[0].year, 2026);
  assert.equal(cards[0].type, 'movie');
  assert.equal(cards[1].type, 'series');

  const sources = parseGanoVideoSources(
    '<a href="/play/la-odisea-2026/opcion-1/">Pelicula (opcion 1)</a><a href="/play/la-odisea-2026/opcion-1/">dup</a>',
    'https://ganovideo.com',
  );
  assert.deepEqual(sources, ['https://ganovideo.com/play/la-odisea-2026/opcion-1/']);
});

test('pickGanoVideoEpisode matches "temporada N capitulo M" links', () => {
  const html = `
    <a href="/series/duna/temporada-1-cap-1/">Temporada 1 Capitulo 1</a>
    <a href="/series/duna/temporada-2-cap-4/">Temporada 2 Capitulo 4</a>
  `;
  const picked = pickGanoVideoEpisode(html, { season: 2, episode: 4 }, 'https://ganovideo.com');
  assert.equal(picked, 'https://ganovideo.com/series/duna/temporada-2-cap-4/');
  assert.equal(pickGanoVideoEpisode(html, { season: 3, episode: 1 }, 'https://ganovideo.com'), '');
});

test('resolveGanoVideoStreams follows the /play hop and resolves the player', async (t) => {
  const { base } = await fixture(t, (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/') {
      res.writeHead(200, HTML);
      res.end('<a href="/peliculas/la-odisea-2026/"><h3>La Odisea 2026 Película</h3></a>');
      return;
    }
    if (url.pathname === '/peliculas/la-odisea-2026/') {
      res.writeHead(200, HTML);
      res.end('<h1>La Odisea</h1><a href="/play/la-odisea-2026/opcion-1/">Pelicula (opcion 1)</a>');
      return;
    }
    if (url.pathname === '/play/la-odisea-2026/opcion-1/') {
      res.writeHead(200, HTML);
      res.end('<iframe src="/embed/abc123"></iframe>');
      return;
    }
    if (url.pathname === '/embed/abc123') {
      res.writeHead(200, HTML);
      res.end('<script>var hlsUrl = "https://cdn.example/odisea/master.m3u8";</script>');
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveGanoVideoStreams(
    { type: 'movie', title: 'La Odisea', year: 2026 },
    { ganovideoBaseUrl: base, mediaHostAllowlist: '127.0.0.1:catalog|player|api|video' },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/odisea/master.m3u8');
  assert.equal(streams[0].provider, 'GanoVideo');
});

test('GanoVideo fetches the series episode page before resolving /play sources and rejects unseasoned S1 links for S2', async (t) => {
  assert.equal(
    pickGanoVideoEpisode('<a href="/series/duna/cap-1/">Capitulo 1</a>', { season: 2, episode: 1 }, 'https://ganovideo.com'),
    '',
  );

  const { base } = await fixture(t, (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/') {
      res.writeHead(200, HTML);
      return res.end('<a href="/series/duna/"><h3>Duna 2024 SERIE</h3></a>');
    }
    if (url.pathname === '/series/duna/') {
      res.writeHead(200, HTML);
      return res.end('<a href="/series/duna/temporada-2-cap-3/">Temporada 2 Capitulo 3</a>');
    }
    if (url.pathname === '/series/duna/temporada-2-cap-3/') {
      res.writeHead(200, HTML);
      return res.end('<a href="/play/duna-s2e3/opcion-1/">Ver</a>');
    }
    if (url.pathname === '/play/duna-s2e3/opcion-1/') {
      res.writeHead(200, HTML);
      return res.end('<video src="https://cdn.example/duna/s2e3.m3u8"></video>');
    }
    res.writeHead(404).end();
  });

  const streams = await resolveGanoVideoStreams(
    { type: 'series', title: 'Duna', year: 2024, season: 2, episode: 3 },
    { ganovideoBaseUrl: base, mediaHostAllowlist: '127.0.0.1:catalog|player|api|video' },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/duna/s2e3.m3u8');
});

/* -------------------------------- DramaFun ------------------------------- */

const DRAMAFUN_SERIES = `
  <a href="https://dah.dramafuntv.com/view-serie.php?name=uzak-sehir-ciudad-lejana-en-espanol" title="Uzak Sehir (Ciudad Lejana) - En Español">
    <img alt="Uzak Sehir (Ciudad Lejana) - En Español">
  </a>
  <a href="https://dah.dramafuntv.com/view-serie.php?name=tuzlu-kahve-cafe-salado-en-espanol" title="Tuzlu Kahve (Cafe Salado)">
    <img alt="Tuzlu Kahve (Cafe Salado)">
  </a>
`;

test('parseDramaFunSeries + parseDramaFunTitle read the novelas index', () => {
  const series = parseDramaFunSeries(DRAMAFUN_SERIES, 'https://dah.dramafuntv.com');
  assert.equal(series.length, 2);
  assert.equal(series[0].slug, 'uzak-sehir-ciudad-lejana-en-espanol');
  assert.match(series[0].title, /Uzak Sehir/);

  assert.deepEqual(parseDramaFunTitle('Uzak Sehir Capítulo 71 (en Español)'), {
    title: 'Uzak Sehir',
    chapter: 71,
    alternates: [],
  });
  assert.deepEqual(parseDramaFunTitle('Sevdam Karadeniz Capitulo 4 (en Español)'), {
    title: 'Sevdam Karadeniz',
    chapter: 4,
    alternates: [],
  });
  // The parenthesised translation is the useful half for matching Spanish titles.
  assert.deepEqual(parseDramaFunTitle('Uzak Sehir (Ciudad Lejana) - En Español'), {
    title: 'Uzak Sehir',
    chapter: null,
    alternates: ['Ciudad Lejana'],
  });
  assert.deepEqual(parseDramaFunTitle('Sin capitulo'), { title: 'Sin capitulo', chapter: null, alternates: [] });
});

test('DramaFun refuses season numbers it cannot distinguish', () => {
  const chapters = [{ vid: 'ep1', url: 'https://dramafun.example/watch.php?vid=ep1', label: 'Example Capítulo 1' }];
  assert.equal(pickDramaFunChapter(chapters, { season: 1, episode: 1 })?.vid, 'ep1');
  assert.equal(pickDramaFunChapter(chapters, { season: 2, episode: 1 }), null);
  assert.equal(pickDramaFunChapter(chapters, { season: 0, episode: 1 }), null);
  assert.equal(pickDramaFunChapter(chapters, { season: 1.5, episode: 1 }), null);
});

test('parseDramaFunChapters + pickDramaFunChapter land on the requested chapter', () => {
  const html = `
    <a href="https://dah.dramafuntv.com/watch.php?vid=aaa111" title="Uzak Sehir Capítulo 1 (en Español)"><img></a>
    <a href="https://dah.dramafuntv.com/watch.php?vid=bbb222" title="Uzak Sehir Capítulo 2 (en Español)"><img></a>
    <a href="https://dah.dramafuntv.com/watch.php?vid=ccc333" title="Uzak Sehir Capítulo 71 (en Español)"><img></a>
  `;
  const chapters = parseDramaFunChapters(html, 'https://dah.dramafuntv.com');
  assert.equal(chapters.length, 3);
  assert.equal(chapters[0].vid, 'aaa111');
  assert.equal(pickDramaFunChapter(chapters, { episode: 71 }).vid, 'ccc333');
  assert.equal(pickDramaFunChapter(chapters, { episode: 2 }).vid, 'bbb222');
  assert.equal(pickDramaFunChapter(chapters, { episode: 9 }), null);
});

test('resolveDramaFunStreams matches the series, picks the chapter and resolves the player', async (t) => {
  const { base } = await fixture(t, (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/moslslat.php') {
      res.writeHead(200, HTML);
      res.end(DRAMAFUN_SERIES.replaceAll('https://dah.dramafuntv.com', base));
      return;
    }
    if (url.pathname === '/view-serie.php') {
      res.writeHead(200, HTML);
      res.end(`
        <a href="${base}/watch.php?vid=aaa111" title="Uzak Sehir Capítulo 1 (en Español)">1</a>
        <a href="${base}/watch.php?vid=bbb222" title="Uzak Sehir Capítulo 2 (en Español)">2</a>
      `);
      return;
    }
    if (url.pathname === '/watch.php' && url.searchParams.get('vid') === 'bbb222') {
      res.writeHead(200, HTML);
      res.end('<script>jwplayer("v").setup({file:"https://cdn.example/uzak/2/master.m3u8"});</script>');
      return;
    }
    res.writeHead(404).end();
  });

  const streams = await resolveDramaFunStreams(
    { type: 'series', title: 'Uzak Sehir', episode: 2 },
    { dramafunBaseUrl: base, mediaHostAllowlist: '127.0.0.1:catalog|player|api|video' },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example/uzak/2/master.m3u8');
  assert.equal(streams[0].provider, 'DramaFun');
});

/* ------------------------------ orchestration ----------------------------- */

test('the orchestrator runs VideoAPI and VidRift and records metrics', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  const { base } = await fixture(t, (req, res) => {
    if (req.url === '/e/movie/550') {
      res.writeHead(200, HTML);
      res.end('<video src="/hls/550/master.m3u8"></video>');
      return;
    }
    if (req.url === '/embed/movie/550') {
      res.writeHead(200, HTML);
      res.end(`<script>var embedMeta = ${JSON.stringify(VIDRIFT_META)};</script>`);
      return;
    }
    res.writeHead(404).end();
  });

  const config = {
    ...getBaseConfig({}),
    tmdbApiKey: '',
    enableVideoAPI: true,
    enableVidRift: true,
    videoapiBaseUrl: base,
    vidriftBaseUrl: base,
    mediaHostAllowlist: '127.0.0.1:catalog|player|api|video',
    verifyStreams: false,
    logRequests: false,
    providerTimeoutMs: 5000,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && !['enableVideoAPI', 'enableVidRift'].includes(key)) config[key] = false;
  }

  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config, { bypassCache: true });
  assert.equal(result.diagnostics.providers.VideoAPI.found, 1);
  assert.equal(result.diagnostics.providers.VidRift.found, 2);
  assert.ok(result.streams.length >= 3);
  assert.ok(result.streams.some((stream) => stream.url.startsWith(`${base}/hls/550/`)));
});
