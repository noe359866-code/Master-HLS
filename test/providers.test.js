import assert from 'node:assert/strict';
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
  normalizeCuevanaLanguage,
  pickCuevanaPost,
  resolveCuevana3Streams,
} from '../src/providers/cuevana3.js';
import { resolveFlixLatamStreams } from '../src/providers/flixlatam.js';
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
import { formatCookieHeader, resolveUltraPelisHDStreams } from '../src/providers/ultrapelishd.js';
import { resolveUnLimPlayStreams } from '../src/providers/unlimplay.js';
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

test('resolveUnLimPlayStreams supports API v1 JSON and public embed fallback', async (t) => {
  let baseUrl = '';
  const server = http.createServer((req, res) => {
    if (req.url === '/api/v1/movie/550' && req.headers['x-api-key'] === 'ulp_demo') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          sources: [
            { server: 'StreamWish', lang: 'latino', type: 'hls', url: 'https://cdn.unlim.example/550/master.m3u8' },
            { server: 'IframeOnly', lang: 'latino', type: 'iframe', url: 'https://example.com/embed.html' },
          ],
        }),
      );
      return;
    }
    if (req.url === '/f/embed/movie/550') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<script>var hls = "https://cdn.unlim.example/public/index.m3u8";</script>`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // With API Key
  const apiStreams = await resolveUnLimPlayStreams(
    { type: 'movie', tmdbId: '550', imdbId: 'tt0137523' },
    { unlimplayBaseUrl: baseUrl, unlimplayApiKey: 'ulp_demo', providerTimeoutMs: 5000 },
  );
  assert.equal(apiStreams.length, 1);
  assert.equal(apiStreams[0].url, 'https://cdn.unlim.example/550/master.m3u8');

  // Public embed fallback
  const pubStreams = await resolveUnLimPlayStreams(
    { type: 'movie', tmdbId: '550' },
    { unlimplayBaseUrl: baseUrl, unlimplayApiKey: '', providerTimeoutMs: 5000 },
  );
  assert.equal(pubStreams.length, 1);
  assert.equal(pubStreams[0].url, 'https://cdn.unlim.example/public/index.m3u8');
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

test('MovieMaster resolves official iframe player API and demo catalog fallback', async (t) => {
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
    { moviemasterDemoUrl: baseUrl, moviemasterApiUrl: baseUrl, providerTimeoutMs: 5000 },
  );
  assert.equal(sawIframeHeader, true);
  assert.equal(movieStreams.length, 2);
  assert.equal(movieStreams[0].provider, 'MovieMaster');
  assert.equal(movieStreams[0].format, 'hls');
  assert.equal(movieStreams[1].format, 'mp4');

  // 2. Demo catalog fallback without tmdbId -> episode page -> iframe -> /api/sources/...
  const seriesStreams = await resolveMovieMasterStreams(
    { type: 'series', title: 'Attack on Titan', season: 1, episode: 2, year: 2013 },
    { moviemasterDemoUrl: baseUrl, moviemasterApiUrl: baseUrl, providerTimeoutMs: 5000 },
  );
  assert.equal(seriesStreams.length, 1);
  assert.equal(seriesStreams[0].provider, 'MovieMaster');
  assert.equal(seriesStreams[0].url, 'https://cdn.moviemaster.example/aot/s1e2.m3u8');
});

test('UltraPelisHD sends member cookies only to site pages and extracts HLS/MP4 streams', async (t) => {
  let siteBase = '';
  let extBase = '';
  let siteCookieSeen = '';
  let extCookieSeen = '';

  const siteServer = http.createServer((req, res) => {
    siteCookieSeen = req.headers.cookie || '';
    if (!siteCookieSeen.includes('mm_member=')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2>Crea tu cuenta para ver este título</h2>');
      return;
    }
    if (req.url.startsWith('/search?q=')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<a href="/movie/fight-club-1999"><h3>Fight Club</h3><span>1999</span></a>`);
      return;
    }
    if (req.url === '/movie/fight-club-1999') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<iframe src="${extBase}/embed/voe1"></iframe>`);
      return;
    }
    res.writeHead(404).end();
  });

  const extServer = http.createServer((req, res) => {
    extCookieSeen = req.headers.cookie || '';
    if (req.url === '/embed/voe1') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<script>var hls = "https://cdn.ultrapelis.example/fight/master.m3u8";</script>`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => siteServer.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => extServer.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    siteServer.close();
    extServer.close();
  });

  siteBase = `http://127.0.0.1:${siteServer.address().port}`;
  extBase = `http://127.0.0.1:${extServer.address().port}`;

  const defaultCookie = formatCookieHeader();
  assert.match(defaultCookie, /mm_mk=044109deae459b51144f6108a625787a/);
  assert.match(defaultCookie, /mm_in=1/);
  assert.match(defaultCookie, /mm_member=9ca026a29af11039f9e4585af6cc7f53c8090b54efce24b7fcd14b6d1765e131/);
  assert.match(defaultCookie, /mmz_g_other=1/);

  const streams = await resolveUltraPelisHDStreams(
    { type: 'movie', title: 'Fight Club', year: 1999 },
    { ultrapelisBaseUrl: siteBase, providerTimeoutMs: 5000 },
  );

  assert.match(siteCookieSeen, /mm_member=/);
  assert.equal(extCookieSeen, '');
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'UltraPelisHD');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.ultrapelis.example/fight/master.m3u8');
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
