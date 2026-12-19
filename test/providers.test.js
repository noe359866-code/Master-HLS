import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { parseStremioId } from '../src/config.js';
import {
  decodeHtmlEntities,
  extractCuevanaServerName,
  extractJsRedirectFromHtml,
  normalizeCuevanaLanguage,
  parseCuevanaHtmlEpisodes,
  parseCuevanaHtmlSearch,
  pickCuevanaPost,
  resolveCuevana3Streams,
  selectCuevanaEmbeds,
} from '../src/providers/cuevana3.js';
import { parseCatalogCards, parseDetailPage, resolvePelis182Streams } from '../src/providers/pelis182.js';
import { extractLatanimePlayerUrls, parseLatanimeSearch, resolveLatanimeStreams } from '../src/providers/latanime.js';
import { resolveAnimeLatamStreams } from '../src/providers/animelatam.js';
import {
  normalizeSpinFlixLang,
  pickSpinFlixCandidates,
  resolveSpinFlixStreams,
} from '../src/providers/spinflix.js';
import { verifyCandidateStream } from '../src/utils/stream.js';
import './helpers/hosts.js';

test('parseStremioId handles IMDb, TMDB, and rejects unsupported prefixes', () => {
  assert.deepEqual(parseStremioId('movie', 'tt0137523.json'), {
    type: 'movie',
    rawId: 'tt0137523',
    imdbId: 'tt0137523',
    tmdbId: null,
    season: null,
    episode: null,
  });

  assert.deepEqual(parseStremioId('series', 'tt0903747:1:3.json'), {
    type: 'series',
    rawId: 'tt0903747:1:3',
    imdbId: 'tt0903747',
    tmdbId: null,
    season: 1,
    episode: 3,
  });

  assert.deepEqual(parseStremioId('movie', 'tmdb:550'), {
    type: 'movie',
    rawId: 'tmdb:550',
    imdbId: null,
    tmdbId: '550',
    season: null,
    episode: null,
  });

  assert.deepEqual(parseStremioId('series', 'tmdb:series:1396:2:4'), {
    type: 'series',
    rawId: 'tmdb:series:1396:2:4',
    imdbId: null,
    tmdbId: '1396',
    season: 2,
    episode: 4,
  });

  assert.equal(parseStremioId('movie', 'tmdb:movie:550')?.tmdbId, '550');
  assert.equal(parseStremioId('series', 'tmdb:tv:1396:0:1')?.episode, 1);
  assert.equal(parseStremioId('series', 'tt0903747'), null);
  assert.equal(parseStremioId('movie', 'kitsu:1234'), null);
  // IDs supplied by another catalog must match the requested media/episode
  // exactly. A trailing field or a partially parsed number must never play
  // a different title or a neighboring episode.
  for (const [type, id] of [
    ['movie', 'tmdb:tv:550'], ['series', 'tmdb:movie:1396:1:3'],
    ['series', 'tt0903747:1:3:4'], ['series', 'tt0903747:1:3oops'],
    ['series', 'tt0903747:1::3'], ['series', 'tmdb:1396:1:3:4'],
    ['series', 'tmdb:1396:1:0'], ['series', 'tt0903747:1:3.5'],
    ['movie', 'tt0137523:'], ['movie', 'tmdb:550::'],
    ['movie', 'tmdb:550?type=series'], ['series', 'tt0903747:1:3#wrong'],
  ]) {
    assert.equal(parseStremioId(type, id), null, `${type}/${id}`);
  }
});

test('AnimeLatam requests the exact IMDb episode and returns direct streams with playback headers only', async (t) => {
  let seen = '';
  const server = http.createServer((req, res) => {
    seen = req.url;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ streams: [
      { url: 'https://cdn.example/anime.m3u8', name: 'AnimeLatam · Voe · DUB', behaviorHints: { proxyHeaders: { request: { Referer: 'https://player.example/' } } } },
      { externalUrl: 'https://embed.example/player', name: 'External only' },
    ] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const streams = await resolveAnimeLatamStreams({
    type: 'series', imdbId: 'tt1234567', title: 'Anime Example', season: 2, episode: 4,
  }, { animeLatamBaseUrl: base });
  assert.equal(seen, '/stream/series/tt1234567%3A2%3A4.json');
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'AnimeLatam');
  assert.equal(streams[0].language, 'LAT');
  assert.deepEqual(streams[0].headers, { Referer: 'https://player.example/' });
  assert.equal(streams[0].url, 'https://cdn.example/anime.m3u8');
});

test('Latanime matches Spanish anime titles and decodes only valid player URLs', () => {
  const media = { type: 'series', title: 'Dan Da Dan', titles: ['Dan Da Dan', 'Dandadan'] };
  const found = parseLatanimeSearch(`
    <a href="/anime/dan-da-dan"><img alt="Dan Da Dan"></a>
    <a href="/anime/dan-da-other"><img alt="Other Series"></a>
  `, 'https://latanime.org/animes?q=Dan', media);
  assert.equal(found.length, 1);
  assert.equal(found[0].slug, 'dan-da-dan');
  const player = Buffer.from('https://video.example/episode.m3u8').toString('base64');
  assert.deepEqual(extractLatanimePlayerUrls(`<a data-player="${player}">LAT</a><a data-player="bad">x</a>`, 'https://latanime.org/ver/x'), [
    { url: 'https://video.example/episode.m3u8', host: 'LAT' },
  ]);
});

test('Latanime resolves a series episode through its Spanish catalog and player selector', async (t) => {
  let base = '';
  const player = Buffer.from('https://cdn.example/dandadan-s1e2.m3u8').toString('base64');
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/animes?q=')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<a href="${base}/anime/dan-da-dan"><img alt="Dan Da Dan"></a>`);
      return;
    }
    if (req.url === '/ver/dan-da-dan-episodio-2') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<a data-player="${player}">Latino</a>`);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;
  const streams = await resolveLatanimeStreams({ type: 'series', title: 'Dan Da Dan', titles: ['Dan Da Dan'], season: 1, episode: 2 }, { latanimeBaseUrl: base });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'Latanime');
  assert.equal(streams[0].language, 'LAT');
  assert.equal(streams[0].url, 'https://cdn.example/dandadan-s1e2.m3u8');
});

test('Pelis182 catalog and detail parsers handle movies and multi-season series', () => {
  const searchHtml = `
    <section class="catalog-shell">
      <article class="p182-card">
        <a href="https://pelis182.net/the-boys-temporada-5/">
          <span class="p182-card__badge">SERIE</span>
          <h3>The Boys – Temporada 5</h3>
          <div class="p182-card__meta"><span>2026</span><span>8.4</span></div>
        </a>
      </article>
    </section>
  `;
  const cards = parseCatalogCards(searchHtml, 'https://pelis182.net');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].isSeries, true);
  assert.equal(cards[0].seasonNum, 5);
  assert.equal(cards[0].year, 2026);

  const detailHtml = `
    <article class="watch-page">
      <p class="watch-kicker">SERIE</p>
      <h1 class="watch-title">The Boys</h1>
      <p class="watch-season">Temporada 5</p>
      <section id="p182-theater">
        <div class="server-row episode-row">
          <button class="server-button" data-iframe='&lt;iframe src="https://paulinito.com/player/ep1/"&gt;&lt;/iframe&gt;'>T5X1</button>
          <button class="server-button" data-iframe='&lt;iframe src="https://paulinito.com/player/ep2/"&gt;&lt;/iframe&gt;'>T5X2</button>
        </div>
      </section>
    </article>
  `;
  const detail = parseDetailPage(detailHtml, 'https://pelis182.net/the-boys-temporada-5/');
  assert.equal(detail.isSeries, true);
  assert.equal(detail.seasonNumber, 5);
  assert.equal(detail.episodes.length, 2);
  assert.equal(detail.episodes[1].season, 5);
  assert.equal(detail.episodes[1].episode, 2);
  assert.equal(detail.episodes[1].url, 'https://paulinito.com/player/ep2/');
});

test('Pelis182 uses the episode label attribute, not the mirror button text or pending entries', () => {
  // Ignore pending episodes even when the source marks their label and player.
  const detail = parseDetailPage(`
    <article class="watch-page"><p class="watch-kicker">SERIE</p>
      <h1 class="watch-title">Mi Serie - Temporada 2</h1>
      <section id="p182-theater">
        <button data-episode-label="T2X3" data-iframe='&lt;iframe src="https://paulinito.com/player/ep3/"&gt;&lt;/iframe&gt;'>Opción 1</button>
        <button data-episode-label="T2X3" data-iframe='&lt;iframe src="https://paulinito.com/player/ep3-b/"&gt;&lt;/iframe&gt;'>Opción 2</button>
        <button data-episode-label="T2X4" data-pending="true" data-iframe='&lt;iframe src="https://paulinito.com/player/ep4/"&gt;&lt;/iframe&gt;'>Opción 3</button>
      </section>
    </article>
  `, 'https://pelis182.net/mi-serie-temporada-2/');
  assert.deepEqual(detail.episodes.map(({ season, episode, url }) => [season, episode, url]), [
    [2, 3, 'https://paulinito.com/player/ep3/'],
    [2, 3, 'https://paulinito.com/player/ep3-b/'],
  ]);
});

test('resolvePelis182Streams extracts HLS stream from mock Pelis182 + embed server', async (t) => {
  let baseUrl = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/?s=')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <section class="catalog-shell">
          <article class="p182-card">
            <a href="${baseUrl}/el-club-de-la-pelea/">
              <h3>El club de la pelea</h3>
              <div class="p182-card__meta"><span>1999</span></div>
            </a>
          </article>
        </section>
      `);
      return;
    }
    if (req.url === '/el-club-de-la-pelea/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <article class="watch-page">
          <p class="watch-kicker">PELÍCULA</p>
          <h1 class="watch-title">El club de la pelea</h1>
          <section id="p182-theater">
            <iframe data-uvpi-src="${baseUrl}/player/abc123/" src="about:blank"></iframe>
          </section>
        </article>
      `);
      return;
    }
    if (req.url === '/player/abc123/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<script>sources: [{"file":"https://cdn.9bg.net/fight/video.m3u8","label":"1080p","type":"application/x-mpegURL"}]</script>`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const streams = await resolvePelis182Streams(
    { type: 'movie', titles: ['El club de la pelea', 'Fight Club'], year: 1999 },
    { pelis182BaseUrl: baseUrl, providerTimeoutMs: 5000 },
  );

  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'Pelis182');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.9bg.net/fight/video.m3u8');
});

test('SpinFlix resolves movie and series HLS streams via LaMovieBot API', async (t) => {
  let apiBase = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search?q=')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          results: [
            {
              url: '/pelicula/el-club-de-la-pelea-1999',
              slug: 'el-club-de-la-pelea-1999',
              type: 'movies',
              title: 'Fight Club',
              imdb_id: 'tt0137523',
              year: '1999',
            },
          ],
        }),
      );
      return;
    }
    if (req.url === '/pelicula/el-club-de-la-pelea-1999') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          imdb_id: 'tt0137523',
          type: 'movies',
          embeds: {
            video: [
              {
                language: 'Latino',
                quality: '1080p',
                link: 'https://vimeos.net/embed-abc123.html',
                stream_url: 'https://cdn.vimeos.example/fallback.m3u8',
              },
            ],
          },
        }),
      );
      return;
    }
    if (req.url.startsWith('/streamurl?url=')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          videos: {
            hls: ['https://cdn.vimeos.example/live/master.m3u8'],
            hls_status: [],
          },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  apiBase = `http://127.0.0.1:${server.address().port}`;

  assert.equal(normalizeSpinFlixLang('japonés - subtítulos latino'), 'Subtitulado');
  assert.equal(normalizeSpinFlixLang('Latino'), 'Latino');
  const picked = pickSpinFlixCandidates(
    [{ url: '/serie/power-rangers-1993', title: 'Power Rangers', tmdb_id: 2328, year: 1993 }],
    { type: 'series', tmdbId: '2328', title: 'Power Rangers', year: 1993 },
  );
  assert.equal(picked.length, 1);

  const observed = [];
  const streams = await resolveSpinFlixStreams(
    { type: 'movie', imdbId: 'tt0137523', title: 'Fight Club', year: 1999 },
    { spinflixApiUrl: apiBase, providerTimeoutMs: 5000 },
    { observe: (event) => observed.push(event) },
  );

  assert.deepEqual(observed.map(({ stage, response }) => [stage, response.status]),
    [['search', 200], ['detail', 200], ['player', 404], ['player', 200]]);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'SpinFlix');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.vimeos.example/live/master.m3u8');
  assert.equal(streams[0].headers.Referer, 'https://vimeos.net/');
});

test('SpinFlix accepts LaMovieBot /streamurl?embed_url when the legacy url parameter is unavailable', async (t) => {
  let apiBase = '';
  const requests = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, apiBase || 'http://127.0.0.1');
    requests.push(u);
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/search') return res.end(JSON.stringify({ results: [
      { slug: 'prueba', title: 'Prueba', url: '/pelicula/prueba', type: 'movies', imdb_id: 'tt0123456' },
    ] }));
    if (u.pathname === '/pelicula/prueba') return res.end(JSON.stringify({
      title: 'Prueba', type: 'movies', imdb_id: 'tt0123456', embeds: {
        video: [{ language: 'Latino', link: `${apiBase}/embed/prueba` }],
      },
    }));
    if (u.pathname === '/streamurl' && u.searchParams.get('embed_url') === `${apiBase}/embed/prueba`) {
      return res.end(JSON.stringify({ videos: { hls: ['https://cdn.example.com/prueba/master.m3u8'] } }));
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  apiBase = `http://127.0.0.1:${server.address().port}`;

  const streams = await resolveSpinFlixStreams(
    { type: 'movie', imdbId: 'tt0123456', title: 'Prueba' },
    { spinflixApiUrl: apiBase, providerTimeoutMs: 5000 },
  );
  assert.deepEqual(streams.map((s) => s.url), ['https://cdn.example.com/prueba/master.m3u8']);
  assert.equal(requests.find((u) => u.pathname === '/streamurl')?.searchParams.has('embed_url'), true);
});

test('SpinFlix tries a fresh Vimeos playback challenge before an unverified catalog fallback', async (t) => {
  let apiBase = '';
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, apiBase || 'http://127.0.0.1');
    requests.push(`${req.method} ${u.pathname}`);
    if (u.pathname === '/search') return res.end(JSON.stringify({ results: [
      { slug: 'prueba', title: 'Prueba', url: '/pelicula/prueba', type: 'movies', imdb_id: 'tt0123456' },
    ] }));
    if (u.pathname === '/pelicula/prueba') return res.end(JSON.stringify({
      title: 'Prueba', type: 'movies', imdb_id: 'tt0123456', embeds: { video: [{
        language: 'Latino', link: `${apiBase}/vimeos.net/embed-abc.html`,
        stream_url: 'https://cdn.example.com/expired/master.m3u8',
      }] },
    }));
    if (u.pathname === '/streamurl') return res.end(JSON.stringify({ videos: { hls: [] } }));
    if (u.pathname === '/fresh/master.m3u8') return res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
    if (u.pathname === '/vimeos.net/embed-abc.html' && req.method === 'GET') {
      return res.end(`<form id="playback" method="post" action="/vimeos.net/embed-abc.html">
        <input name="op" value="playback"><input name="file_code" value="abc">
        <input name="pg_challenge" value="challenge"><input name="pg_credential" value="credential">
      </form>`);
    }
    if (u.pathname === '/vimeos.net/embed-abc.html' && req.method === 'POST') {
      for await (const _ of req) { /* consume form */ }
      return res.end(`<script>window.VIDAPI_CF_STREAM_RESPONSE={"stream_urls":["${apiBase}/fresh/master.m3u8"]}</script>`);
    }
    res.writeHead(404).end('');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  apiBase = `http://127.0.0.1:${server.address().port}`;

  const streams = await resolveSpinFlixStreams(
    { type: 'movie', imdbId: 'tt0123456', title: 'Prueba' },
    { spinflixApiUrl: apiBase, providerTimeoutMs: 5000 },
  );
  assert.deepEqual(streams.map((s) => s.url), [`${apiBase}/fresh/master.m3u8`]);
  assert.equal((await verifyCandidateStream(streams[0], 2000, { bypassCache: true }))?.verified, true);
  assert.deepEqual(requests.filter((r) => r.endsWith('/vimeos.net/embed-abc.html')),
    ['GET /vimeos.net/embed-abc.html', 'POST /vimeos.net/embed-abc.html']);
});

test('Cuevana3 resolves movies and series via wp-api/v1 + intermediary player', async (t) => {
  let baseUrl = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/wp-api/v1/search?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: {
            posts: [
              {
                _id: '42',
                title: 'Deadpool &amp; Wolverine (2024)',
                type: 'movies',
                release_date: '2024-07-26',
              },
            ],
          },
        }),
      );
      return;
    }
    if (req.url === '/wp-api/v1/player?postId=42') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: {
            embeds: [
              {
                server: 'Vimeos',
                language: 'Latino - Inglés',
                quality: '1080p',
                url: `${baseUrl}/jump/player.php?h=999`,
              },
            ],
          },
        }),
      );
      return;
    }
    if (req.url === '/jump/player.php?h=999') {
      res.writeHead(302, { Location: '/jump/frame-999' }).end('redirect');
      return;
    }
    if (req.url === '/jump/frame-999') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<iframe src="${baseUrl}/embed/host99"></iframe>`);
      return;
    }
    if (req.url === '/embed/host99') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<script>var file = "https://cdn.cuevana.example/dpw/master.m3u8";</script>`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  assert.equal(decodeHtmlEntities('Deadpool &amp; Wolverine'), 'Deadpool & Wolverine');
  assert.equal(normalizeCuevanaLanguage({ language: 'Latino - Inglés' }), 'Latino');
  assert.ok(
    pickCuevanaPost(
      [{ _id: '1', title: 'Deadpool &amp; Wolverine (2024)', type: 'movies', release_date: '2024-07-26' }],
      { type: 'movie', title: 'Deadpool & Wolverine', year: 2024 },
    ),
  );

  const observed = [];
  const streams = await resolveCuevana3Streams(
    { type: 'movie', title: 'Deadpool & Wolverine', year: 2024 },
    { cuevana3BaseUrl: baseUrl, cuevana3ApiUrl: `${baseUrl}/wp-api/v1`, providerTimeoutMs: 5000 },
    { observe: (event) => observed.push(event) },
  );

  assert.deepEqual(observed.map(({ stage, response }) => [stage, response.status]),
    [['search', 200], ['player', 200]]);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'Cuevana3');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.cuevana.example/dpw/master.m3u8');
});

async function withFixture(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('Cuevana3 only rejects explicit conflicting episode hints on the episode player', async (t) => {
  const base = await withFixture(t, (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://fixture.test');
    const json = (data) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
    if (pathname === '/wp-api/v1/search') return json({ posts: [{ _id: 'show', type: 'tvshows', title: 'Serie local' }] });
    if (pathname === '/wp-api/v1/single/episodes/list' && searchParams.get('season') === '2') {
      return json({ posts: [
        { _id: 'wrong', season_number: 2, episode_number: 10 },
        { _id: 'exact', season_number: '2', episode_number: '1' },
      ] });
    }
    if (pathname === '/wp-api/v1/player' && searchParams.get('postId') === 'exact') {
      return json({ embeds: [
        { url: 'https://cdn.fixture.test/season-only.m3u8', season: 2 },
        { url: 'https://cdn.fixture.test/episode-only.m3u8', episode: '1' },
        { url: 'https://cdn.fixture.test/wrong-season.m3u8', season: 1 },
        { url: 'https://cdn.fixture.test/wrong-episode.m3u8', episode: 10 },
      ] });
    }
    res.writeHead(404).end();
  });
  const streams = await resolveCuevana3Streams(
    { type: 'series', title: 'Serie local', season: 2, episode: 1 },
    { cuevana3BaseUrl: base },
  );
  assert.deepEqual(streams.map((stream) => stream.url), [
    'https://cdn.fixture.test/season-only.m3u8',
    'https://cdn.fixture.test/episode-only.m3u8',
  ]);
});

test('pickCuevanaPost rejects weak look-alike titles instead of delivering the wrong post', () => {
  // Token overlap 2/3 scores ~43: previously any score > 0 was accepted, so
  // a catalog without the requested title could still yield a same-year
  // look-alike whose embeds would be delivered as the requested movie.
  assert.equal(pickCuevanaPost(
    [{ _id: '9', title: 'Alpha Bravo Delta', type: 'movies', release_date: '2020-01-01' }],
    { type: 'movie', title: 'Alpha Bravo Charlie', year: 2020 },
  ), null);
  // A substring/exact match (score >= 60) still wins, year or not.
  assert.ok(pickCuevanaPost(
    [{ _id: '10', title: 'Alpha Bravo Charlie Returns', type: 'movies', release_date: '2020-01-01' }],
    { type: 'movie', title: 'Alpha Bravo Charlie', year: 2020 },
  ));
});

test('WP-API episode scan continues past a short first page (server-capped page size)', async (t) => {
  // The API may cap its page size far below the requested postsPerPage
  // (LaMovie requests 80). The requested episode lives on page 2; a short
  // page 1 must not end the scan.
  const base = await withFixture(t, (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://fixture.test');
    const json = (data) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
    if (pathname === '/wp-api/v1/search') return json({ posts: [{ _id: 'show', type: 'tvshows', title: 'Serie Pagina' }] });
    if (pathname === '/wp-api/v1/single/episodes/list') {
      if (searchParams.get('page') === '1') {
        return json({ posts: [
          { _id: 'e5', season_number: 1, episode_number: 5 },
          { _id: 'e6', season_number: 1, episode_number: 6 },
        ] });
      }
      return json({ posts: [{ _id: 'exact', season_number: '1', episode_number: '1' }] });
    }
    if (pathname === '/wp-api/v1/player' && searchParams.get('postId') === 'exact') {
      return json({ embeds: [{ url: 'https://cdn.fixture.test/ep1.m3u8', language: 'Latino' }] });
    }
    res.writeHead(404).end();
  });
  const streams = await resolveCuevana3Streams(
    { type: 'series', title: 'Serie Pagina', season: 1, episode: 1 },
    { cuevana3BaseUrl: base },
  );
  assert.deepEqual(streams.map((stream) => stream.url), ['https://cdn.fixture.test/ep1.m3u8']);
});

test('embed selection round-robins across languages instead of slicing by host rank only', () => {
  const embeds = [
    { url: 'https://a.test/eng1', language: 'Inglés' },
    { url: 'https://a.test/eng2', language: 'Inglés' },
    { url: 'https://a.test/eng3', language: 'Inglés' },
    { url: 'https://a.test/lat1', language: 'Latino' },
    { url: 'https://a.test/lat2', language: 'Latino' },
  ];
  assert.deepEqual(
    selectCuevanaEmbeds(embeds, 3).map((e) => e.url),
    ['https://a.test/eng1', 'https://a.test/lat1', 'https://a.test/eng2'],
    'the Latino embed must be resolved within the cap, not sliced out by three English ones',
  );
  assert.equal(selectCuevanaEmbeds(embeds, 10).length, 5);
});

test('SpinFlix does not return blocked URLs through either fallback', async (t) => {
  const expired = 'https://cdn.fixture.test/expired.m3u8';
  const good = 'https://cdn.fixture.test/good.mp4';
  let fallbackHits = 0;
  const base = await withFixture(t, (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://fixture.test');
    const json = (payload) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
    if (pathname === '/search') return json({ results: [{ url: '/pelicula/prueba', title: 'Prueba', type: 'movies' }] });
    if (pathname === '/pelicula/prueba') {
      return json({ title: 'Prueba', type: 'movies', embeds: { video: [
        { language: 'Latino', link: 'https://embed.fixture.test/player', stream_url: expired },
        { language: 'Latino', link: `${base}/embed/local`, stream_url: expired },
      ] } });
    }
    if (pathname === '/streamurl') {
      const hasGood = searchParams.get('url') === 'https://embed.fixture.test/player';
      return json({
        videos: { hls: [expired], hls_status: [{ url: expired, status: '403 Forbidden' }] },
        qualities: hasGood ? [{ url: good }, { url: expired }] : [{ url: expired }],
      });
    }
    if (pathname === '/embed/local') {
      fallbackHits++;
      return res.end(`<script>var config = { file: "${expired}" };</script>`);
    }
    res.writeHead(404).end();
  });
  const streams = await resolveSpinFlixStreams({ type: 'movie', title: 'Prueba' }, { spinflixApiUrl: base });
  assert.deepEqual(streams.map((stream) => stream.url), [good]);
  assert.equal(fallbackHits, 1);
});

test('Pelis182 matches "- Todas las Temporadas" and Cuevana3 resolves inline player.php', async (t) => {
  // 1. Pelis182 complete-series suffix ("Breaking Bad - Todas las Temporadas")
  const p182Cards = parseCatalogCards(
    `<section class="catalog-shell">
      <article class="p182-card">
        <a href="https://pelis182.net/breaking-bad-todas-las-temporadas/">
          <span class="p182-card__badge">SERIE</span>
          <h3>Breaking Bad - Todas las Temporadas</h3>
          <div class="p182-card__meta"><span>0</span></div>
        </a>
      </article>
    </section>`,
    'https://pelis182.net',
  );
  assert.equal(p182Cards.length, 1);
  assert.equal(p182Cards[0].isSeries, true);
  assert.equal(p182Cards[0].seasonNum, null);

  let base = '';
  base = await withFixture(t, (req, res) => {
    const u = new URL(req.url, base || 'http://127.0.0.1');
    // Pelis182 complete series
    if (u.pathname === '/' && u.searchParams.get('s')?.toLowerCase().includes('breaking bad')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<section class="catalog-shell"><article class="p182-card"><a href="${base}/breaking-bad-todas-las-temporadas/"><span class="p182-card__badge">SERIE</span><h3>Breaking Bad - Todas las Temporadas</h3></a></article></section>`);
    }
    if (u.pathname === '/breaking-bad-todas-las-temporadas/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<article class="watch-page"><h1 class="watch-title">Breaking Bad - Todas las Temporadas</h1><section id="p182-theater"><div class="server-row episode-row"><button class="server-button" data-iframe='&lt;iframe src="${base}/paulinito/bb-2x03"&gt;&lt;/iframe&gt;'>T2X3</button></div></section></article>`);
    }
    if (u.pathname === '/paulinito/bb-2x03') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>sources: [{"file":"https://cdn.9bg.net/bb/2x03.m3u8","type":"application/x-mpegURL"}]</script>`);
    }

    // Cuevana3 inline player.php (no child <iframe>) + original_title match
    if (u.pathname === '/wp-api/v1/search') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          data: {
            posts: [
              {
                _id: '27675',
                title: 'Interestelar (2014)',
                original_title: 'Interstellar',
                type: 'movies',
                release_date: '2014-11-05',
              },
            ],
          },
        }),
      );
    }
    if (u.pathname === '/wp-api/v1/player' && u.searchParams.get('postId') === '27675') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          data: {
            embeds: [{ server: 'vimeos', language: 'Latino', url: `${base}/player.php?t=tok&server=vimeos` }],
          },
        }),
      );
    }
    if (u.pathname === '/player.php') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>jwplayer("p").setup({file:"https://cdn.cuevana.example/interstellar/master.m3u8"});</script>`);
    }

    res.writeHead(404).end();
  });

  const bbStreams = await resolvePelis182Streams(
    { type: 'series', titles: ['Breaking Bad'], season: 2, episode: 3 },
    { pelis182BaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(bbStreams.length, 1);
  assert.equal(bbStreams[0].url, 'https://cdn.9bg.net/bb/2x03.m3u8');

  const cuevanaInline = await resolveCuevana3Streams(
    { type: 'movie', title: 'Interstellar', year: 2014 },
    { cuevana3BaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(cuevanaInline.length, 1);
  assert.equal(cuevanaInline[0].url, 'https://cdn.cuevana.example/interstellar/master.m3u8');
});

test('Cuevana3 handles ?server= host labels, 0-placeholder episode hints, mysync JS redirects, and WP/Ryusaki HTML fallback', async (t) => {
  // 1. Unit checks on live FastAPI server naming + JS redirect extraction + HTML parsers
  assert.equal(
    extractCuevanaServerName(
      { server: 'Online', url: 'https://cuevanas3.pro/player.php?t=abc&server=vimeos' },
      'https://cuevanas3.pro',
    ),
    'Vimeos',
  );
  assert.equal(
    extractCuevanaServerName(
      { server: 'Online', url: 'https://cuevanas3.pro/player.php?t=abc&server=videoapp' },
      'https://cuevanas3.pro',
    ),
    'VideoApp',
  );
  assert.equal(
    extractJsRedirectFromHtml(
      `<script>window.location.replace("https://voe.sx/e/mysync123");</script>`,
      'https://app.mysync.mov/stream/abc',
    ),
    'https://voe.sx/e/mysync123',
  );
  assert.equal(
    parseCuevanaHtmlSearch(
      `<article class="tooltip-content"><h2><a href="https://cuevana.test/animes/solo-leveling">Solo Leveling</a></h2><span>2024</span></article>`,
      'https://cuevana.test',
    )[0]?.type,
    'animes',
  );
  assert.equal(
    parseCuevanaHtmlEpisodes(
      `<div class="se-c"><div class="se-q"><span class="se-t">2</span></div><ul><li class="episodio"><span class="numerando">2x4</span><a href="/episodio/solo-leveling-2x4/">Ep 4</a></li></ul></div>`,
      'https://cuevana.test/animes/solo-leveling',
      2,
    )[0]?.episode,
    4,
  );

  // 2. FastAPI episode with `season: 0, episode: 0` placeholder + `?server=vimeos`
  const fastBase = await withFixture(t, (req, res) => {
    const u = new URL(req.url, 'http://fixture.test');
    const json = (data) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
    if (u.pathname === '/wp-api/v1/search') {
      return json({ posts: [{ _id: 73, title: 'Breaking Bad (2008)', type: 'tvshows', years: [279] }] });
    }
    if (u.pathname === '/wp-api/v1/single/episodes/list') {
      return json({ posts: [{ _id: 76, season_number: 1, episode_number: 1 }] });
    }
    if (u.pathname === '/wp-api/v1/player') {
      return json({
        embeds: [
          {
            server: 'Online',
            quality: 'Full HD',
            lang: 'latino',
            season: 0,
            episode: 0,
            url: `${fastBase}/player.php?t=tok1&server=vimeos`,
          },
        ],
      });
    }
    if (u.pathname === '/player.php') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>jwplayer("p").setup({file:"https://cdn.vimeos.example/bb/1x01.m3u8"});</script>`);
    }
    res.writeHead(404).end();
  });

  const fastStreams = await resolveCuevana3Streams(
    { type: 'series', title: 'Breaking Bad', year: 2008, season: 1, episode: 1 },
    { cuevana3BaseUrl: fastBase, providerTimeoutMs: 5000 },
  );
  assert.equal(fastStreams.length, 1);
  assert.equal(fastStreams[0].host, 'Vimeos');
  assert.equal(fastStreams[0].quality, '1080p');
  assert.equal(fastStreams[0].url, 'https://cdn.vimeos.example/bb/1x01.m3u8');

  // 3. WordPress + Ryusaki Sync + app.mysync.mov JS-redirect fallback when /wp-api/v1 returns 404
  let wpBase = '';
  let sawNonce = '';
  wpBase = await withFixture(t, async (req, res) => {
    const u = new URL(req.url, wpBase || 'http://127.0.0.1');
    if (u.pathname.startsWith('/wp-api/v1/')) {
      return res.writeHead(404).end();
    }
    if (u.pathname === '/' && u.searchParams.get('s') === 'Dandadan') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <article class="tooltip-content">
          <h2><a href="${wpBase}/animes/dandadan/">Dandadan</a></h2>
          <span>2024</span>
        </article>
      `);
    }
    if (u.pathname === '/animes/dandadan/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <div id="season-wrapper" data-post-id="901"></div>
        <div id="player-wrapper" data-id="240411"></div>
        <script>window.wpApiSettings = {"root":"/wp-json/","nonce":"nonce_abc_123"};</script>
      `);
    }
    if (u.pathname === '/wp-json/cuevana/v1/get-season-episodes') {
      sawNonce = String(req.headers['x-wp-nonce'] || '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ season: 1, episodes: [{ snum: 1, enum: 2, name: 'Ep 2' }] }));
    }
    if (u.pathname === '/animes/dandadan/temporada-1/episodio-2/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <div id="player-wrapper" data-id="240411"></div>
        <button data-server-id="srv-voe" data-server-name="voe" data-lang="Subtitulado">VOE</button>
        <script>window.wpApiSettings = {"nonce":"nonce_ep_456"};</script>
      `);
    }
    if (u.pathname === '/wp-json/ryusaki-sync/v1/request-stream' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, streamUrl: `${wpBase}/app.mysync.mov/stream/tok99` }));
    }
    if (u.pathname === '/app.mysync.mov/stream/tok99') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>window.location.replace("${wpBase}/voe-host/e/ddd1x02");</script>`);
    }
    if (u.pathname === '/voe-host/e/ddd1x02') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>var sources = {"hls": "https://cdn.ryusaki.example/ddd/1x02.m3u8"};</script>`);
    }
    res.writeHead(404).end();
  });

  const ryuStreams = await resolveCuevana3Streams(
    { type: 'series', title: 'Dandadan', year: 2024, season: 1, episode: 2 },
    { cuevana3BaseUrl: wpBase, cuevana3ApiUrl: 'https://cuevanas3.pro/wp-api/v1', providerTimeoutMs: 6000 },
  );
  assert.equal(sawNonce, 'nonce_abc_123');
  assert.equal(ryuStreams.length, 1);
  assert.equal(ryuStreams[0].provider, 'Cuevana3');
  assert.equal(ryuStreams[0].host, 'VOE');
  assert.equal(ryuStreams[0].url, 'https://cdn.ryusaki.example/ddd/1x02.m3u8');
});

test('Cuevana3 preserves known embed language when extractor returns No identificado and Pelis182 keeps multi-mirror episodes', async (t) => {
  let base = '';
  base = await withFixture(t, (req, res) => {
    const u = new URL(req.url, base || 'http://127.0.0.1');
    if (u.pathname === '/wp-api/v1/search') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: { posts: [{ _id: 'm1', type: 'movies', title: 'Test Movie', release_date: '2024-01-01' }] } }));
    }
    if (u.pathname === '/wp-api/v1/player') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: { embeds: [{ server: 'voe', language: 'Latino', url: `${base}/embed/m1` }] } }));
    }
    if (u.pathname === '/embed/m1') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<script>var src = "https://cdn.example/m1/master.m3u8";</script>');
    }
    res.writeHead(404).end();
  });

  const c3Streams = await resolveCuevana3Streams(
    { type: 'movie', title: 'Test Movie', year: 2024 },
    { cuevana3BaseUrl: base, cuevana3ApiUrl: `${base}/wp-api/v1`, providerTimeoutMs: 5000 },
  );
  assert.equal(c3Streams.length, 1);
  assert.equal(c3Streams[0].language, 'Latino');

  const p182Detail = parseDetailPage(
    `<article class="watch-page">
      <div class="watch-kicker">Serie</div>
      <h1 class="watch-title">Mi Serie - Temporada 1</h1>
      <div id="p182-theater">
        <div class="server-row episode-row">
          <button class="server-button" data-iframe="https://embed.one/e/1">1x01 Opción 1</button>
          <button class="server-button" data-iframe="https://embed.two/e/1">1x01 Opción 2</button>
        </div>
      </div>
    </article>`,
    'https://pelis182.net/mi-serie-temporada-1/',
  );
  assert.equal(p182Detail.episodes.length, 2);
});


