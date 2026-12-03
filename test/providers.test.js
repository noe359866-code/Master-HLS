import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { parseStremioId } from '../src/config.js';
import {
  extractCineHDEpisodeUrl,
  parseCineHDQuickSearch,
  parseCineHDServers,
  resolveCineHDIntermediary,
  resolveCineHDPlusStreams,
} from '../src/providers/cinehdplus.js';
import {
  decodeHtmlEntities,
  extractCuevanaServerName,
  extractJsRedirectFromHtml,
  normalizeCuevanaLanguage,
  parseCuevanaHtmlEpisodes,
  parseCuevanaHtmlSearch,
  pickCuevanaPost,
  resolveCuevana3Streams,
} from '../src/providers/cuevana3.js';
import {
  extractFlixLatamEpisodeUrl,
  extractFlixLatamPlayerIframes,
  normalizeFlixLatamPlayerUrl,
  parseFlixLatamSearch,
  resolveFlixLatamStreams,
} from '../src/providers/flixlatam.js';
import {
  extractFromMovieMasterPlayerText,
  parseMovieMasterSearch,
  resolveMovieMasterStreams,
} from '../src/providers/moviemaster.js';
import { parseCatalogCards, parseDetailPage, resolvePelis182Streams } from '../src/providers/pelis182.js';
import {
  normalizeSpinFlixLang,
  pickSpinFlixCandidates,
  resolveSpinFlixStreams,
} from '../src/providers/spinflix.js';
import { rot13 } from '../src/utils/crypto.js';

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

  assert.equal(parseStremioId('series', 'tt0903747'), null);
  assert.equal(parseStremioId('movie', 'kitsu:1234'), null);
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

test('resolveFlixLatamStreams resolves Embed69 dot-base64 link to MP4', async (t) => {
  let baseUrl = '';
  const server = http.createServer((req, res) => {
    if (req.url === '/vidurl/tt0137523/') {
      const payload = Buffer.from(JSON.stringify({ link: `${baseUrl}/embed/mix1` })).toString('base64url');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <script>
          const dataLink = [{"video_language":"LAT","sortedEmbeds":[{"servername":"mixdrop","link":"a.${payload}.c"}]}];
        </script>
      `);
      return;
    }
    if (req.url === '/embed/mix1') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<script>var MDCore = {}; MDCore.wurl = "https://cdn.mixdrop.example/movie.mp4";</script>`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const streams = await resolveFlixLatamStreams(
    { type: 'movie', imdbId: 'tt0137523', titles: ['Fight Club'] },
    { flixlatamBaseUrl: baseUrl, providerTimeoutMs: 5000 },
  );

  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'FlixLatam');
  assert.equal(streams[0].format, 'mp4');
  assert.equal(streams[0].url, 'https://cdn.mixdrop.example/movie.mp4');
});

test('CineHDPlus parsers handle quick-search JSON, episodes, and server tabs', () => {
  const quick = parseCineHDQuickSearch(
    [
      {
        id: 1,
        title: 'El Club de la Pelea',
        permalink: '/pelicula-123/el-club-de-la-pelea/',
        type: 'pelicula',
        meta: { date: '1999-10-15', imdb: 'tt0137523' },
      },
    ],
    'https://cinehdplus.org',
  );
  assert.equal(quick.length, 1);
  assert.equal(quick[0].imdbId, 'tt0137523');
  assert.equal(quick[0].year, 1999);
  assert.equal(quick[0].permalink, 'https://cinehdplus.org/pelicula-123/el-club-de-la-pelea/');

  const seriesHtml = `
    <div class="season-pane" id="season-content-2">
      <a href="/episodio-breaking-bad-2x03/">Episodio 3</a>
      <a href="/episodio-breaking-bad-2x04/">Episodio 4</a>
    </div>
  `;
  assert.equal(
    extractCineHDEpisodeUrl(seriesHtml, 2, 4, 'https://cinehdplus.org'),
    'https://cinehdplus.org/episodio-breaking-bad-2x04/',
  );

  const epHtml = `
    <button class="player-tab" data-type="server" data-url="//api.cinehdplus.org/ir/player.php?h=abc" data-domain="voe.sx" data-lang="Latino" data-quality="1080p">VOE</button>
    <button class="player-tab" data-type="server" data-url="https://mega.nz/file/ignored" data-domain="mega.nz" data-lang="Latino">Mega</button>
  `;
  const servers = parseCineHDServers(epHtml, 'https://cinehdplus.org');
  assert.equal(servers.length, 1);
  assert.equal(servers[0].url, 'https://api.cinehdplus.org/ir/player.php?h=abc');
  assert.equal(servers[0].language.code, 'LAT');
  assert.equal(servers[0].quality, '1080p');
});

test('resolveCineHDIntermediary decodes vid payload and resolveCineHDPlusStreams resolves HLS', async (t) => {
  let baseUrl = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/wp-json/api_v1/buscar/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            title: 'Fight Club',
            permalink: `${baseUrl}/pelicula-550/fight-club/`,
            meta: { date: '1999', imdb: 'tt0137523' },
          },
        ]),
      );
      return;
    }
    if (req.url === '/pelicula-550/fight-club/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <script type="application/ld+json">{"sameAs":"https://www.imdb.com/title/tt0137523/"}</script>
        <button class="player-tab" data-type="server" data-url="${baseUrl}/ir/player.php?h=xyz" data-domain="mixdrop.top" data-lang="Latino" data-quality="720p">Mixdrop</button>
      `);
      return;
    }
    if (req.url.startsWith('/ir/goto.php') || req.url.startsWith('/ir/player.php')) {
      const vid = Buffer.from(rot13(`${baseUrl}/ext/mixdrop/abc`), 'utf8').toString('base64');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<form><input type="hidden" name="vid" value="${vid}" /></form>`);
      return;
    }
    if (req.url === '/ext/mixdrop/abc') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<script>var hls = "https://cdn.cinehd.example/fight/720p.m3u8";</script>`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const decodedDirect = await resolveCineHDIntermediary(`${baseUrl}/ir/player.php?h=xyz`, {
    referer: `${baseUrl}/`,
    timeoutMs: 3000,
  });
  assert.equal(decodedDirect, `${baseUrl}/ext/mixdrop/abc`);

  const streams = await resolveCineHDPlusStreams(
    { type: 'movie', imdbId: 'tt0137523', title: 'Fight Club', year: 1999 },
    { cinehdBaseUrl: baseUrl, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'CineHDPlus');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.cinehd.example/fight/720p.m3u8');
});

test('MovieMaster resolves official iframe player API and catalog search fallback', async (t) => {
  let baseUrl = '';
  let sawIframeHeader = false;

  const server = http.createServer((req, res) => {
    if (req.url === '/e/movie/603') {
      sawIframeHeader =
        req.headers['sec-fetch-dest'] === 'iframe' &&
        String(req.headers.referer || '').startsWith(baseUrl);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <script>
          const sources = [
            {"lang":"LAT","quality":"1080p","url":"https://cdn.moviemaster.example/matrix/lat.m3u8"},
            {"lang":"SUB","quality":"720p","url":"https://cdn.moviemaster.example/matrix/sub.mp4"}
          ];
        </script>
      `);
      return;
    }
    if (req.url.startsWith('/search?q=')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <div class="grid">
          <a href="/series/attack-on-titan">
            <h3>Attack on Titan</h3>
            <span>2013</span>
          </a>
        </div>
      `);
      return;
    }
    if (req.url === '/series/attack-on-titan/season/1/episode/2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<iframe src="${baseUrl}/e/tv/1429/1/2"></iframe>`);
      return;
    }
    if (req.url === '/e/tv/1429/1/2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<script>fetch("/api/sources/1429/1/2");</script>`);
      return;
    }
    if (req.url === '/api/sources/1429/1/2') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ streams: [{ lang: 'ESP', url: 'https://cdn.moviemaster.example/aot/s1e2.m3u8' }] }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Unit helper checks
  const parsedSearch = parseMovieMasterSearch('<a href="/movie/matrix-1999"><h3>The Matrix</h3></a>', baseUrl);
  assert.equal(parsedSearch.length, 1);
  assert.equal(parsedSearch[0].year, 1999);

  const playerText = extractFromMovieMasterPlayerText(
    '<video><source src="https://cdn.example/video.mp4" label="LAT" size="1080" /></video>',
    `${baseUrl}/e/movie/1`,
  );
  assert.equal(playerText.directStreams.length, 1);
  assert.equal(playerText.directStreams[0].format, 'mp4');

  // 1. Direct TMDB player endpoint (/e/movie/603)
  const movieStreams = await resolveMovieMasterStreams(
    { type: 'movie', tmdbId: '603', title: 'The Matrix', year: 1999 },
    { moviemasterBaseUrl: baseUrl, moviemasterApiUrl: baseUrl, providerTimeoutMs: 5000 },
  );
  assert.equal(sawIframeHeader, true);
  assert.equal(movieStreams.length, 2);
  assert.equal(movieStreams[0].provider, 'MovieMaster');
  assert.equal(movieStreams[0].format, 'hls');
  assert.equal(movieStreams[1].format, 'mp4');

  // 2. Catalog search fallback without tmdbId -> episode page -> iframe -> /api/sources/...
  const seriesStreams = await resolveMovieMasterStreams(
    { type: 'series', title: 'Attack on Titan', season: 1, episode: 2, year: 2013 },
    { moviemasterBaseUrl: baseUrl, moviemasterApiUrl: baseUrl, providerTimeoutMs: 5000 },
  );
  assert.equal(seriesStreams.length, 1);
  assert.equal(seriesStreams[0].provider, 'MovieMaster');
  assert.equal(seriesStreams[0].url, 'https://cdn.moviemaster.example/aot/s1e2.m3u8');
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

  const streams = await resolveSpinFlixStreams(
    { type: 'movie', imdbId: 'tt0137523', title: 'Fight Club', year: 1999 },
    { spinflixApiUrl: apiBase, providerTimeoutMs: 5000 },
  );

  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'SpinFlix');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.vimeos.example/live/master.m3u8');
  assert.equal(streams[0].headers.Referer, 'https://vimeos.net/');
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

  const streams = await resolveCuevana3Streams(
    { type: 'movie', title: 'Deadpool & Wolverine', year: 2024 },
    { cuevana3BaseUrl: baseUrl, cuevana3ApiUrl: `${baseUrl}/wp-api/v1`, providerTimeoutMs: 5000 },
  );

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

test('FlixLatam title fallback follows the link for the exact season and episode', async (t) => {
  const requests = [];
  let playerReferer;
  const base = await withFixture(t, (req, res) => {
    const { pathname } = new URL(req.url, 'http://fixture.test');
    requests.push(pathname);
    if (pathname === '/') {
      return res.writeHead(302, { Location: '/buscar/' }).end();
    }
    if (pathname === '/buscar/') {
      return res.end('<a href="../serie/serie-de-prueba/">\n<img alt="Serie de prueba">\n</a>');
    }
    if (pathname === '/serie/serie-de-prueba/temporada/2/capitulo/1') {
      return res.end(`<a href="/vidurl/tt0199999-1x01/">Otra temporada</a>
        <a href="/vidurl/tt0199999-2x10/">Otro episodio</a>
        <a href="/vidurl/tt0199999/">Ficha</a>
        <iframe src="/vidurl/tt0199999-2x01/"></iframe>`);
    }
    if (pathname === '/vidurl/tt0199999-2x01/') {
      playerReferer = req.headers.referer;
      return res.end('<video src="https://cdn.fixture.test/s02e01.mp4"></video>');
    }
    res.writeHead(404).end();
  });
  const streams = await resolveFlixLatamStreams(
    { type: 'series', title: 'Serie de prueba', season: 2, episode: 1 },
    { flixlatamBaseUrl: `${base}/`, providerTimeoutMs: 5000 },
  );
  assert.deepEqual(streams.map((stream) => stream.url), ['https://cdn.fixture.test/s02e01.mp4']);
  assert.deepEqual(requests, ['/search', '/', '/buscar/', '/serie/serie-de-prueba/temporada/2/capitulo/1', '/vidurl/tt0199999-2x01/']);
  assert.equal(playerReferer, `${base}/serie/serie-de-prueba/temporada/2/capitulo/1`);
});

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

test('FlixLatam solves Anubis challenge, decrypts LINK_CHALLENGE+LINK_SALT and matches /search?s= anime/hash slugs', async (t) => {
  const linkChallenge = 'flx_chal';
  const linkSalt = 'flx_salt';
  const aesKey = crypto.createHash('sha256').update(`${linkChallenge}${linkSalt}`, 'utf8').digest();

  let base = '';
  let passedAnubis = false;
  base = await withFixture(t, (req, res) => {
    const u = new URL(req.url, base || 'http://127.0.0.1');

    if (u.pathname === '/.within.website/x/cmd/anubis/api/pass-challenge') {
      passedAnubis = true;
      res.writeHead(302, {
        'Set-Cookie': 'within.website-x-cmd-anubis-auth=ok_token; Path=/',
        Location: u.searchParams.get('redir') || '/',
      });
      return res.end();
    }

    if (u.pathname === '/vidurl/tt9419884/') {
      const cookie = String(req.headers.cookie || '');
      if (!cookie.includes('within.website-x-cmd-anubis-auth=ok_token')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(
          `<script id="anubis_challenge">{"challenge":{"id":"anb1","randomData":"flixseed","difficulty":1}}</script>`,
        );
      }
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipheriv('aes-256-cbc', aesKey, iv);
      const enc = Buffer.concat([iv, cipher.update(`${base}/mivalyo/embed/str`, 'utf8'), cipher.final()]).toString('base64');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <script>
          const LINK_CHALLENGE = '${linkChallenge}';
          const LINK_SALT = '${linkSalt}';
          let dataLink = [{"video_language":"LAT","sortedEmbeds":[{"servername":"vidhide","link":"${enc}"}]}];
        </script>
      `);
    }

    if (u.pathname === '/mivalyo/embed/str') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>var links = {"hls4":"${base}/cdn/drstrange.m3u8"};</script>`);
    }

    if (u.pathname === '/search' && u.searchParams.get('s') === 'Charlotte') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <article class="item">
          <div class="poster"><a href="${base}/anime/charlotte-lpTgwO#s1-e1"><img alt="Ver Charlotte online"></a></div>
          <div class="data"><h2><a href="${base}/anime/charlotte-lpTgwO#s1-e1">Charlotte</a></h2><span>2015</span></div>
        </article>
      `);
    }

    if (u.pathname === '/anime/charlotte-lpTgwO/temporada/1/capitulo/2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<iframe src="${base}/vidurl/tt4742882-1x02/"></iframe>`);
    }

    if (u.pathname === '/vidurl/tt4742882-1x02/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<video src="${base}/cdn/charlotte-1x02.mp4"></video>`);
    }

    res.writeHead(404).end();
  });

  assert.equal(
    normalizeFlixLatamPlayerUrl('https://xupalace.org/embed.php?customid=tt1234567-1x01', base),
    'https://embed69.org/f/tt1234567-1x01/',
  );
  const parsed = parseFlixLatamSearch(
    `<article class="item"><h2><a href="${base}/anime/charlotte-lpTgwO#s1-e1">Charlotte</a></h2><span>2015</span></article>`,
    base,
    'series',
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].url, `${base}/anime/charlotte-lpTgwO`);
  assert.equal(parsed[0].year, 2015);

  // 1. Movie via /vidurl/tt9419884/ protected by Anubis + LINK_CHALLENGE/LINK_SALT
  const movieStreams = await resolveFlixLatamStreams(
    { type: 'movie', imdbId: 'tt9419884', title: 'Doctor Strange en el multiverso de la locura', year: 2022 },
    { flixlatamBaseUrl: base, providerTimeoutMs: 6000 },
  );
  assert.equal(passedAnubis, true);
  assert.equal(movieStreams.length, 1);
  assert.equal(movieStreams[0].url, `${base}/cdn/drstrange.m3u8`);
  assert.equal(movieStreams[0].host, 'VidHide');

  // 2. Anime/series fallback via /search?s=Charlotte -> /anime/charlotte-lpTgwO/temporada/1/capitulo/2
  const animeStreams = await resolveFlixLatamStreams(
    { type: 'series', title: 'Charlotte', year: 2015, season: 1, episode: 2 },
    { flixlatamBaseUrl: base, providerTimeoutMs: 6000 },
  );
  assert.equal(animeStreams.length, 1);
  assert.equal(animeStreams[0].url, `${base}/cdn/charlotte-1x02.mp4`);
});

test('Pelis182 matches "- Todas las Temporadas", CineHDPlus follows 302 bridge blogs, and Cuevana3 resolves inline player.php', async (t) => {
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

    // CineHDPlus 302 -> non-embed bridge blog article -> vid payload -> real embed
    if (u.pathname === '/ir/goto.php') {
      res.writeHead(302, { Location: `${base}/que-es-una-hipoteca/` });
      return res.end();
    }
    if (u.pathname === '/que-es-una-hipoteca/') {
      const vid = Buffer.from(rot13(`${base}/voe/e/realvid`), 'utf8').toString('base64');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<form><input type="hidden" name="vid" value="${vid}"></form>`);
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

  const bridged = await resolveCineHDIntermediary(`${base}/ir/goto.php?h=abc`, {
    referer: `${base}/pelicula-1/test/`,
    timeoutMs: 3000,
  });
  assert.equal(bridged, `${base}/voe/e/realvid`);

  const cuevanaInline = await resolveCuevana3Streams(
    { type: 'movie', title: 'Interstellar', year: 2014 },
    { cuevana3BaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(cuevanaInline.length, 1);
  assert.equal(cuevanaInline[0].url, 'https://cdn.cuevana.example/interstellar/master.m3u8');
});

test('FlixLatam supports div.pframe Moe/.ODDIV players, direct child iframes, /series/ prefix, and DooPlay #seasons episode links', async (t) => {
  let base = '';
  base = await withFixture(t, (req, res) => {
    const u = new URL(req.url, base || 'http://127.0.0.1');

    // Search returns /series/ prefix
    if (u.pathname === '/search' && u.searchParams.get('s') === 'Serie Moe') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <div class="result-item">
          <article>
            <div class="title"><a href="${base}/series/serie-moe">Serie Moe</a></div>
            <span class="year">2024</span>
          </article>
        </div>
      `);
    }

    // /temporada/1/capitulo/3 returns 404 -> triggers DooPlay #seasons .se-c fallback on /series/serie-moe
    if (u.pathname === '/series/serie-moe') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <div id="seasons">
          <div class="se-c">
            <div class="se-q"><span class="se-t">1</span></div>
            <div class="se-a">
              <ul class="episodios">
                <li>
                  <div class="numerando">1 - 1</div>
                  <div class="episodiotitle"><a href="${base}/series/serie-moe#s1-e1">Ep 1 anchor</a></div>
                </li>
                <li>
                  <div class="numerando">1 - 3</div>
                  <div class="episodiotitle"><a href="${base}/episodio/serie-moe-1x3">Ep 3 custom</a></div>
                </li>
              </ul>
            </div>
          </div>
        </div>
      `);
    }

    // Custom episode page has two div.pframe iframes:
    //  1) Primary /vidurl/ fails (500)
    //  2) Secondary Moe player uses .ODDIV + go_to_playerVast (vox VOE alias)
    //  3) Tertiary wrapper uses a direct child <iframe> (StreamWish)
    if (u.pathname === '/episodio/serie-moe-1x3') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <iframe src="https://www.youtube.com/embed/trailer123"></iframe>
        <div class="pframe"><iframe src="${base}/vidurl/tt7654321-1x03/"></iframe></div>
        <div class="pframe"><iframe data-src="${base}/moe-player/1x03"></iframe></div>
        <div class="pframe"><iframe src="${base}/direct-wrapper/1x03"></iframe></div>
      `);
    }

    if (u.pathname === '/vidurl/tt7654321-1x03/') {
      res.writeHead(500).end('upstream error');
      return;
    }

    if (u.pathname === '/moe-player/1x03') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <div class="ODDIV">
          <div class="OD_1">
            <li onclick="go_to_playerVast('/vox-host/e/ep103', 1)"><span>vox</span></li>
            <li onclick="go_to_playerVast('https://1fichier.com/?skip', 1)"><span>1fichier</span></li>
          </div>
        </div>
      `);
    }

    if (u.pathname === '/vox-host/e/ep103') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>var sources = { "hls": "https://cdn.vox.example/moe/1x03.m3u8" };</script>`);
    }

    if (u.pathname === '/direct-wrapper/1x03') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<iframe src="${base}/streamwish/e/sw103"></iframe>`);
    }

    if (u.pathname === '/streamwish/e/sw103') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>jwplayer("v").setup({sources:[{file:"https://cdn.sw.example/moe/1x03-sw.m3u8"}]});</script>`);
    }

    res.writeHead(404).end();
  });

  // Unit checks for player iframe extraction & DooPlay episode URL extraction
  const iframes = extractFlixLatamPlayerIframes(
    `<iframe src="https://www.youtube.com/embed/abc"></iframe>
     <div class="pframe"><iframe src="/moe-player/1x03"></iframe></div>
     <div id="single_relacionados"><iframe src="/vidurl/tt0000001/"></iframe></div>`,
    `${base}/episodio/serie-moe-1x3`,
  );
  assert.deepEqual(iframes, [`${base}/moe-player/1x03`]);

  const seriesHtml = `
    <div id="seasons"><div class="se-c">
      <div class="se-q"><span class="se-t">1</span></div>
      <div class="se-a"><ul class="episodios">
        <li><div class="numerando">1 - 1</div><div class="episodiotitle"><a href="${base}/series/serie-moe#s1-e1">Anchor</a></div></li>
        <li><div class="numerando">1 - 3</div><div class="episodiotitle"><a href="${base}/episodio/serie-moe-1x3">Real</a></div></li>
      </ul></div>
    </div></div>`;
  assert.equal(extractFlixLatamEpisodeUrl(seriesHtml, `${base}/series/serie-moe`, 1, 1), null);
  assert.equal(
    extractFlixLatamEpisodeUrl(seriesHtml, `${base}/series/serie-moe`, 1, 3),
    `${base}/episodio/serie-moe-1x3`,
  );

  const parsedSeries = parseFlixLatamSearch(
    `<article class="item"><div class="title"><a href="${base}/series/serie-moe">Serie Moe</a></div><span>2024</span></article>`,
    base,
    'series',
  );
  assert.equal(parsedSeries.length, 1);
  assert.equal(parsedSeries[0].url, `${base}/series/serie-moe`);

  // End-to-end resolution
  const streams = await resolveFlixLatamStreams(
    { type: 'series', title: 'Serie Moe', year: 2024, season: 1, episode: 3 },
    { flixlatamBaseUrl: base, providerTimeoutMs: 6000 },
  );
  assert.deepEqual(
    streams.map((s) => ({ url: s.url, host: s.host })),
    [
      { url: 'https://cdn.vox.example/moe/1x03.m3u8', host: 'VOE' },
      { url: 'https://cdn.sw.example/moe/1x03-sw.m3u8', host: 'StreamWish' },
    ],
  );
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
    { cuevana3BaseUrl: wpBase, providerTimeoutMs: 6000 },
  );
  assert.equal(sawNonce, 'nonce_abc_123');
  assert.equal(ryuStreams.length, 1);
  assert.equal(ryuStreams[0].provider, 'Cuevana3');
  assert.equal(ryuStreams[0].host, 'VOE');
  assert.equal(ryuStreams[0].url, 'https://cdn.ryusaki.example/ddd/1x02.m3u8');
});


