import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  cleanCardTitle,
  extractMovieMasterPageData,
  extractPmUiToken,
  findMovieMasterEpisode,
  movieMasterEpisodeUrl,
  parseMovieMasterSearch,
  parseMovieMasterSuggest,
  resolveMovieMasterStreams,
  scoreSearchCandidate,
  searchMovieMasterCatalog,
  slugToTitle,
  titleSimilarity,
} from '../src/providers/moviemaster.js';

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };
function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function origin(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

/* --------------------------- parsing helpers --------------------------- */

test('slugToTitle recovers a clean title from movie/series slugs', () => {
  assert.equal(slugToTitle('https://demo.moviemaster.lat/movie/matrix-recargado-2003'), 'matrix recargado');
  assert.equal(slugToTitle('https://demo.moviemaster.lat/series/el-amor-es-como-el-chachacha'), 'el amor es como el chachacha');
  // A year that is part of the title is preserved; only the release-year suffix is dropped.
  assert.equal(slugToTitle('https://demo.moviemaster.lat/movie/blade-runner-2049-2017'), 'blade runner 2049');
});

test('cleanCardTitle strips rating, type badge and glued year/duration', () => {
  assert.equal(cleanCardTitle('Matrix83% 19992h 11m'), 'Matrix');
  assert.equal(cleanCardTitle('SerieEl amor es como el chachachá82% 20211 temporada'), 'El amor es como el chachachá');
  assert.equal(cleanCardTitle('Family Guy El mejor Santa Claus202624m'), 'Family Guy El mejor Santa Claus');
  assert.equal(cleanCardTitle('', 'fallback title'), 'fallback title');
});

test('parseMovieMasterSearch reads real polluted cards (movie + series)', () => {
  const html = `
    <a href="/movie/matrix-1999"><img src="p.jpg">Matrix<strong>83%</strong> 19992h 11m</a>
    <a href="/series/el-amor-es-como-el-chachacha"><img>SerieEl amor es como el chachachá<strong>82%</strong> 20211 temporada</a>
    <a href="/series/attack-on-titan/season/4/episode/1">episode should be skipped</a>`;
  const cards = parseMovieMasterSearch(html, 'https://demo.moviemaster.lat');
  assert.equal(cards.length, 2);

  const movie = cards.find((c) => c.type === 'movie');
  assert.equal(movie.title, 'Matrix');
  assert.equal(movie.slugTitle, 'matrix');
  assert.equal(movie.year, 1999);

  const series = cards.find((c) => c.type === 'series');
  assert.equal(series.title, 'El amor es como el chachachá');
  assert.equal(series.slugTitle, 'el amor es como el chachacha');
  assert.equal(series.year, 2021);
});

/* ----------------------------- similarity ----------------------------- */

test('titleSimilarity: exact, containment ratio, Jaccard, short-title guard', () => {
  assert.equal(titleSimilarity('matrix', 'matrix'), 100);
  assert.equal(titleSimilarity('comando', 'matrix'), 0);
  assert.ok(titleSimilarity('the matrix', 'matrix') >= 50);
  // Short titles must not strongly match a longer unrelated title.
  assert.ok(titleSimilarity('up', 'up close') < 50);
});

test('scoreSearchCandidate never qualifies on type/year alone (anti false-positive)', () => {
  const media = { type: 'movie', title: 'Matrix', year: 1999 };
  const right = scoreSearchCandidate({ title: 'Matrix', slugTitle: 'matrix', year: 1999, type: 'movie' }, media);
  assert.equal(right.titleScore, 100);
  assert.ok(right.score >= 150);

  const wrong = scoreSearchCandidate({ title: 'Comando', slugTitle: 'comando', year: 1985, type: 'movie' }, media);
  assert.equal(wrong.titleScore, 0);
  assert.ok(wrong.score < 55);

  // Year disambiguation: same title, wrong year, scores lower than the exact year.
  const wrongYear = scoreSearchCandidate({ title: 'Matrix', slugTitle: 'matrix', year: 2003, type: 'movie' }, media);
  assert.ok(wrongYear.score < right.score);
});

/* --------------------------- catalog search --------------------------- */

test('searchMovieMasterCatalog picks the right title among unrelated recommendations', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search')) {
      res.writeHead(200, HTML);
      res.end(`
        <a href="${base}/movie/matrix-1999"><img>Matrix<strong>83%</strong> 19992h 11m</a>
        <a href="${base}/movie/matrix-recargado-2003"><img>Matrix recargado<strong>71%</strong> 20032h 18m</a>
        <a href="${base}/movie/comando-1985"><img>Comando<strong>68%</strong> 19851h 30m</a>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const results = await searchMovieMasterCatalog(
    { type: 'movie', title: 'Matrix', year: 1999 },
    { catalogBaseUrl: base, timeoutMs: 4000 },
  );
  assert.ok(results.length >= 1);
  assert.equal(results[0].url, `${base}/movie/matrix-1999`);
  // Unrelated "Comando" must be filtered out entirely.
  assert.ok(!results.some((r) => /comando/.test(r.url)));
});

test('searchMovieMasterCatalog returns [] when only unrelated titles come back', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, HTML);
    res.end(`
      <a href="/movie/comando-1985"><img>Comando<strong>68%</strong> 19851h 30m</a>
      <a href="/movie/s-o-s-1987"><img>S.O.S<strong>69%</strong> 19871h 36m</a>`);
  });
  await listen(server);
  t.after(() => server.close());
  const results = await searchMovieMasterCatalog(
    { type: 'movie', title: 'Matrix', year: 1999 },
    { catalogBaseUrl: origin(server), timeoutMs: 4000 },
  );
  assert.deepEqual(results, []);
});

test('searchMovieMasterCatalog falls back to the original title when the localized one misses', async (t) => {
  let base = '';
  const queriesSeen = [];
  const server = http.createServer((req, res) => {
    const q = decodeURIComponent((req.url.split('q=')[1] || '').replace(/\+/g, ' '));
    queriesSeen.push(q);
    res.writeHead(200, HTML);
    if (/fight club/i.test(q)) {
      res.end(`<a href="${base}/movie/fight-club-1999"><img>Fight Club<strong>88%</strong> 19992h 19m</a>`);
    } else {
      res.end('<div>sin resultados</div>');
    }
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const results = await searchMovieMasterCatalog(
    { type: 'movie', title: 'El club de la pelea', originalTitle: 'Fight Club', year: 1999 },
    { catalogBaseUrl: base, timeoutMs: 4000 },
  );
  assert.ok(queriesSeen.length >= 2, 'should try more than one title');
  assert.equal(results[0].url, `${base}/movie/fight-club-1999`);
});

/* ----------------------- end-to-end catalog resolve ---------------------- */

test('resolveMovieMasterStreams catalog fallback resolves the correct movie among noise', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search')) {
      res.writeHead(200, HTML);
      res.end(`
        <a href="${base}/movie/matrix-1999"><img>Matrix<strong>83%</strong> 19992h 11m</a>
        <a href="${base}/movie/comando-1985"><img>Comando<strong>68%</strong> 19851h 30m</a>`);
      return;
    }
    if (req.url === '/movie/matrix-1999') {
      res.writeHead(200, HTML);
      res.end(`<script>var hls="https://cdn.mm.example/matrix/master.m3u8";</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveMovieMasterStreams(
    { type: 'movie', title: 'Matrix', year: 1999 },
    { moviemasterBaseUrl: base, moviemasterApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'MovieMaster');
  assert.equal(streams[0].url, 'https://cdn.mm.example/matrix/master.m3u8');
});

test('resolveMovieMasterStreams tries the next candidate when the first page has no player', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search')) {
      res.writeHead(200, HTML);
      res.end(`
        <a href="${base}/movie/some-movie-2020"><img>Some Movie<strong>80%</strong> 20201h 40m</a>
        <a href="${base}/movie/some-movie-especial-2020"><img>Some Movie Especial<strong>70%</strong> 20201h 50m</a>`);
      return;
    }
    if (req.url === '/movie/some-movie-2020') {
      res.writeHead(200, HTML);
      res.end('<html><body>no player here</body></html>');
      return;
    }
    if (req.url === '/movie/some-movie-especial-2020') {
      res.writeHead(200, HTML);
      res.end(`<script>var hls="https://cdn.mm.example/some-especial/master.m3u8";</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveMovieMasterStreams(
    { type: 'movie', title: 'Some Movie', year: 2020 },
    { moviemasterBaseUrl: base, moviemasterApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.mm.example/some-especial/master.m3u8');
});

/* --------------------- series season/episode navigation -------------------- */

test('findMovieMasterEpisode matches the exact episode (1 never matches 10)', () => {
  const base = 'https://demo.moviemaster.lat';
  const html = `
    <a href="/series/show/season/1/episode/1">1</a>
    <a href="/series/show/season/1/episode/2">2</a>
    <a href="/series/show/season/1/episode/10">10</a>
    <a href="/series/show/season/2/episode/2">S2E2</a>`;
  assert.equal(findMovieMasterEpisode(html, base, 1, 2), `${base}/series/show/season/1/episode/2`);
  assert.equal(findMovieMasterEpisode(html, base, 1, 1), `${base}/series/show/season/1/episode/1`);
  assert.equal(findMovieMasterEpisode(html, base, 2, 2), `${base}/series/show/season/2/episode/2`);
  assert.equal(findMovieMasterEpisode(html, base, 3, 1), null);
  assert.equal(movieMasterEpisodeUrl(`${base}/series/show/`, 1, 2), `${base}/series/show/season/1/episode/2`);
});

test('resolveMovieMasterStreams navigates the series page to the canonical episode link', async (t) => {
  let base = '';
  let episodeHit = false;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/series/show"><h3>Show</h3><span>2020</span></a>`);
      return;
    }
    if (req.url === '/series/show') {
      res.writeHead(200, HTML);
      res.end(`
        <a href="${base}/series/show/season/1/episode/1">1</a>
        <a href="${base}/series/show/season/1/episode/2">2</a>
        <a href="${base}/series/show/season/1/episode/10">10</a>`);
      return;
    }
    if (req.url === '/series/show/season/1/episode/2') {
      episodeHit = true;
      res.writeHead(200, HTML);
      res.end(`<script>var hls="https://cdn.mm.example/show/s1e2.m3u8";</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveMovieMasterStreams(
    { type: 'series', title: 'Show', season: 1, episode: 2, year: 2020 },
    { moviemasterBaseUrl: base, moviemasterApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(episodeHit, true);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.mm.example/show/s1e2.m3u8');
});

test('resolveMovieMasterStreams resolves window.PM_UI -> /servers -> /video handshake for movies and series', async (t) => {
  assert.equal(extractPmUiToken('<script>window.PM_UI = "tok_abc123";</script>'), 'tok_abc123');
  assert.equal(extractPmUiToken('<html>no token</html>'), '');

  let base = '';
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push(req.url);
    const u = new URL(req.url, base);

    if (u.pathname === '/e/movie/603') {
      assert.equal(req.headers['sec-fetch-dest'], 'iframe');
      res.writeHead(200, HTML);
      res.end('<html><script>window.PM_UI = "ui_matrix_token";</script></html>');
      return;
    }
    if (u.pathname === '/servers' && u.searchParams.get('tmdb') === '603') {
      assert.equal(u.searchParams.get('type'), 'movie');
      assert.equal(u.searchParams.get('ui'), 'ui_matrix_token');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          servers: [
            { id: 'srv_sub', lang: 'SUB', type: 'hls' },
            { id: 'srv_lat', lang: 'LAT', type: 'hls' },
            { id: 'srv_esp', lang: 'ESP', type: 'hls' },
          ],
        }),
      );
      return;
    }
    if (u.pathname === '/video' && u.searchParams.get('tmdb') === '603') {
      const embed = u.searchParams.get('embed');
      assert.equal(u.searchParams.get('noiframe'), '1');
      assert.equal(u.searchParams.get('r'), '1');
      const map = {
        srv_lat: 'https://cdn.mm.example/603/lat-1080p.m3u8',
        srv_esp: 'https://cdn.mm.example/603/esp-1080p.m3u8',
        srv_sub: 'https://cdn.mm.example/603/sub-1080p.m3u8',
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: map[embed] || '' }));
      return;
    }

    if (u.pathname === '/e/tv/66732/1/2') {
      res.writeHead(200, HTML);
      res.end('<html><script>window.PM_UI="ui_tv_token";</script></html>');
      return;
    }
    if (u.pathname === '/servers' && u.searchParams.get('tmdb') === '66732') {
      assert.equal(u.searchParams.get('type'), 'tv');
      assert.equal(u.searchParams.get('season'), '1');
      assert.equal(u.searchParams.get('episode'), '2');
      assert.equal(u.searchParams.get('ui'), 'ui_tv_token');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ servers: [{ id: 'tv_lat_1', lang: 'LAT', type: 'hls' }] }));
      return;
    }
    if (u.pathname === '/video' && u.searchParams.get('tmdb') === '66732') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: 'https://cdn.mm.example/66732/s1e2.m3u8' }));
      return;
    }

    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const movieStreams = await resolveMovieMasterStreams(
    { type: 'movie', tmdbId: '603', title: 'Matrix', year: 1999 },
    { moviemasterBaseUrl: base, moviemasterApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(movieStreams.length, 3);
  assert.deepEqual(
    movieStreams.map((s) => s.language),
    ['Latino', 'Castellano', 'Subtitulado'],
  );
  assert.equal(movieStreams[0].url, 'https://cdn.mm.example/603/lat-1080p.m3u8');
  assert.equal(movieStreams[0].headers.Referer, `${base}/`);
  assert.ok(movieStreams[0].headers['User-Agent']);

  const tvStreams = await resolveMovieMasterStreams(
    { type: 'series', tmdbId: '66732', title: 'Stranger Things', season: 1, episode: 2, year: 2016 },
    { moviemasterBaseUrl: base, moviemasterApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(tvStreams.length, 1);
  assert.equal(tvStreams[0].url, 'https://cdn.mm.example/66732/s1e2.m3u8');
  assert.equal(tvStreams[0].language, 'Latino');

  // Non-numeric tmdbId (e.g. an IMDb tt... mistakenly passed) never hits /e/movie/...
  const invalidIdStreams = await resolveMovieMasterStreams(
    { type: 'movie', tmdbId: 'tt0133093', title: 'NoSuchCatalogTitleXYZ', year: 1999 },
    { moviemasterBaseUrl: base, moviemasterApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.deepEqual(invalidIdStreams, []);
});

test('MovieMaster v0.9.55: /api/suggest JSON, ES/EN cognates, #watch CTA dedupe and localized URL words', async (t) => {
  // ES/EN cognates and compound titles ("Interstellar" <-> "Interestelar", "Spider-Man" <-> "Spiderman")
  assert.ok(titleSimilarity('Interstellar', 'Interestelar') >= 70);
  assert.ok(titleSimilarity('Gladiator', 'Gladiador') >= 65);
  assert.ok(titleSimilarity('Spider-Man', 'Spiderman') >= 95);

  // Suggest JSON parser
  const suggested = parseMovieMasterSuggest(
    {
      titles: [
        {
          title: 'Interestelar',
          url: '/movie/interestelar-2014#watch',
          year: 2014,
          type: 'movie',
          rating: 8.5,
        },
      ],
    },
    'https://demo.moviemaster.lat',
  );
  assert.equal(suggested.length, 1);
  assert.equal(suggested[0].url, 'https://demo.moviemaster.lat/movie/interestelar-2014');
  assert.equal(suggested[0].title, 'Interestelar');
  assert.equal(suggested[0].year, 2014);

  // Search parser deduplicates #watch CTA links and upgrades to the real card title, plus localized paths
  const searchHtml = `
    <a href="/movie/interestelar-2014#watch" class="btn">Reproducir</a>
    <a href="/movie/interestelar-2014"><img src="p.jpg">Interestelar<strong>85%</strong> 20142h 49m</a>
    <a href="/serie/ataque-a-los-titanes"><img src="s.jpg">SerieAtaque a los Titanes<strong>87%</strong> 20134 temporadas</a>
    <a href="/serie/ataque-a-los-titanes/temporada/1/capitulo/1">cap 1</a>`;
  const parsed = parseMovieMasterSearch(searchHtml, 'https://demo.moviemaster.lat');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].url, 'https://demo.moviemaster.lat/movie/interestelar-2014');
  assert.equal(parsed[0].title, 'Interestelar');
  assert.equal(parsed[1].url, 'https://demo.moviemaster.lat/serie/ataque-a-los-titanes');
  assert.equal(parsed[1].type, 'series');

  // Localized episode finder (/temporada/1/capitulo/2-key) without matching episode 20
  const epHtml = `
    <a href="/serie/ataque-a-los-titanes/temporada/1/capitulo/20-final">20</a>
    <a href="/serie/ataque-a-los-titanes/temporada/1/capitulo/2-aquel-dia#watch">2</a>`;
  assert.equal(
    findMovieMasterEpisode(epHtml, 'https://demo.moviemaster.lat', 1, 2),
    'https://demo.moviemaster.lat/serie/ataque-a-los-titanes/temporada/1/capitulo/2-aquel-dia',
  );
  assert.equal(
    movieMasterEpisodeUrl('https://demo.moviemaster.lat/serie/ataque-a-los-titanes', 1, 3),
    'https://demo.moviemaster.lat/serie/ataque-a-los-titanes/temporada/1/capitulo/3',
  );

  // Fast /api/suggest short-circuits HTML /search?q= when a confident match is returned
  let htmlSearchHit = false;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/suggest?q=')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          titles: [{ title: 'Interestelar', url: '/movie/interestelar-2014', year: 2014, type: 'movie' }],
          people: [],
          genres: [],
        }),
      );
      return;
    }
    if (req.url.startsWith('/search?q=')) {
      htmlSearchHit = true;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  const base = origin(server);

  const hits = await searchMovieMasterCatalog(
    { type: 'movie', title: 'Interstellar', year: 2014 },
    { catalogBaseUrl: base, timeoutMs: 4000 },
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, `${base}/movie/interestelar-2014`);
  assert.equal(htmlSearchHit, false, '/api/suggest hit should avoid downloading /search HTML');
});

test('MovieMaster v0.9.55 + Money Player 2.9: resolves site-signed data-pass, renew=1 and pendiente polling', async (t) => {
  let catalogBase = '';
  let apiBase = '';
  let passCalls = 0;
  let serversCalls = 0;

  const catalogServer = http.createServer((req, res) => {
    const u = new URL(req.url, catalogBase);
    if (u.pathname === '/api/suggest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          titles: [
            { title: 'Interestelar (Corto)', url: '/movie/interestelar-corto-2014', year: 2014, type: 'movie' },
            { title: 'Interestelar', url: '/movie/interestelar-2014', year: 2014, type: 'movie' },
          ],
        }),
      );
      return;
    }
    // Wrong-TMDB remake/short: must be skipped when media.tmdbId === '157336'
    if (u.pathname === '/movie/interestelar-corto-2014') {
      res.writeHead(200, HTML);
      res.end(`
        <div id="watch">
          <div class="player" data-player>
            <div class="facade" data-embed="&lt;iframe src=&quot;${apiBase}/embed/movie/999999?lang=LAT&quot; data-pass=&quot;/api/pass/99&quot;&gt;&lt;/iframe&gt;"></div>
          </div>
        </div>`);
      return;
    }
    if (u.pathname === '/movie/interestelar-2014') {
      res.writeHead(200, HTML);
      res.end(`
        <script type="application/json" id="mp-config">${JSON.stringify({
          papi: apiBase,
          api: '/api/money-player/resolve/',
          hosts: ['streamwish.com'],
        })}</script>
        <div id="watch">
          <div class="player" data-player>
            <div class="pl-bar">
              <button type="button" class="dd-o lng" data-panel="pl-lat" aria-pressed="true"><span class="lng-c">LAT</span> Latino</button>
              <button type="button" class="dd-o lng" data-panel="pl-esp" aria-pressed="false"><span class="lng-c">ESP</span> Castellano</button>
              <button type="button" class="dd-o lng" data-panel="pl-sub" aria-pressed="false"><span class="lng-c">SUB</span> Subtitulado</button>
              <details class="dd dd-s" id="pl-lat">
                <button type="button" class="dd-o srv" data-source="0" data-kind="api"
                  data-embed="&lt;iframe src=&quot;${apiBase}/embed/movie/157336?lang=LAT&quot; data-pass=&quot;/api/pass/42&quot;&gt;&lt;/iframe&gt;">1 Automático</button>
              </details>
              <details class="dd dd-s" id="pl-esp">
                <button type="button" class="dd-o srv" data-source="0" data-kind="api"
                  data-embed="&lt;iframe src=&quot;${apiBase}/embed/movie/157336?lang=ESP&quot; data-pass=&quot;/api/pass/42&quot;&gt;&lt;/iframe&gt;">1 Automático</button>
              </details>
              <details class="dd dd-s" id="pl-sub">
                <button type="button" class="dd-o srv" data-source="0" data-kind="api"
                  data-embed="&lt;iframe src=&quot;${apiBase}/embed/movie/157336?lang=SUB&quot; data-pass=&quot;/api/pass/42&quot;&gt;&lt;/iframe&gt;">1 Automático</button>
              </details>
            </div>
            <div class="facade" data-source="0" data-kind="api"
              data-embed="&lt;iframe src=&quot;${apiBase}/embed/movie/157336?lang=LAT&quot; data-pass=&quot;/api/pass/42&quot;&gt;&lt;/iframe&gt;"></div>
          </div>
        </div>`);
      return;
    }
    if (u.pathname === '/api/pass/42') {
      passCalls++;
      const isRenew = u.searchParams.get('renew') === '1';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ pass: isRenew ? 'fresh_signed_pass' : 'stale_pass', ttl: 300 }));
      return;
    }
    res.writeHead(404).end();
  });

  const apiServer = http.createServer((req, res) => {
    const u = new URL(req.url, apiBase);
    // Unauthenticated direct /e/movie/157336 without pass returns 403 (real production behavior)
    if (u.pathname === '/e/movie/157336' && !u.searchParams.get('pass')) {
      res.writeHead(403).end('Forbidden: missing site pass');
      return;
    }
    if (u.pathname === '/servers' && u.searchParams.get('tmdb') === '157336') {
      serversCalls++;
      const pass = u.searchParams.get('pass');
      if (pass !== 'fresh_signed_pass') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'expired_pass' }));
        return;
      }
      // First call with valid pass simulates cold cache (`pendiente: true`)
      if (serversCalls === 2) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ pendiente: true, servers: [] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          pendiente: false,
          servers: [
            { id: 'mm_lat_proxy', k: 'k1', lang: 'LAT', type: 'hls', mode: 'proxy' },
            { id: 'mm_lat_fast', k: 'k2', lang: 'LAT', type: 'hls' },
            { id: 'mm_esp_fast', k: 'k3', lang: 'ESP', type: 'hls' },
            { id: 'mm_sub_fast', k: 'k4', lang: 'SUB', type: 'mp4' },
          ],
        }),
      );
      return;
    }
    if (u.pathname === '/video' && u.searchParams.get('tmdb') === '157336') {
      const id = u.searchParams.get('embed');
      const map = {
        mm_lat_fast: { type: 'hls', url: 'https://cdn.mm.example/157336/lat-fast-1080p.m3u8' },
        mm_lat_proxy: { type: 'hls', url: 'https://cdn.mm.example/157336/lat-proxy-720p.m3u8' },
        mm_esp_fast: { type: 'hls', url: 'https://cdn.mm.example/157336/esp-1080p.m3u8' },
        mm_sub_fast: { type: 'mp4', url: 'https://cdn.mm.example/157336/sub-1080p.mp4' },
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(map[id] || {}));
      return;
    }
    res.writeHead(404).end();
  });

  await listen(catalogServer);
  await listen(apiServer);
  t.after(() => {
    catalogServer.close();
    apiServer.close();
  });
  catalogBase = origin(catalogServer);
  apiBase = origin(apiServer);

  const streams = await resolveMovieMasterStreams(
    { type: 'movie', tmdbId: '157336', title: 'Interstellar', year: 2014 },
    { moviemasterBaseUrl: catalogBase, moviemasterApiUrl: apiBase, providerTimeoutMs: 8000 },
  );

  assert.equal(passCalls, 2, 'should request initial pass and renew=1 once after 401');
  assert.equal(serversCalls, 3, '1 rejected + 1 pendiente + 1 ready (not 3x per language tab)');
  assert.equal(streams.length, 4);
  // Direct fast LAT option must sort ahead of proxy LAT option
  assert.equal(streams[0].url, 'https://cdn.mm.example/157336/lat-fast-1080p.m3u8');
  assert.equal(streams[0].language, 'Latino');
  assert.equal(streams[1].url, 'https://cdn.mm.example/157336/lat-proxy-720p.m3u8');
  assert.equal(streams[2].language, 'Castellano');
  assert.equal(streams[3].language, 'Subtitulado');
  assert.equal(streams[3].format, 'mp4');
});

test('MovieMaster resolves local Money Player cfg.api sources and direct <video> facade embeds with panel languages', async (t) => {
  let base = '';
  const watchHtml = () => `
    <script type="application/json" id="mp-config">${JSON.stringify({
      api: '/api/money-player/source/',
      hosts: ['mycdn.example'],
    })}</script>
    <div id="watch">
      <div class="player" data-player>
        <button type="button" class="dd-o lng" data-panel="p-lat" aria-pressed="true"><span class="lng-c">LAT</span> Latino</button>
        <button type="button" class="dd-o lng" data-panel="p-esp"><span class="lng-c">ESP</span> Castellano</button>
        <button type="button" class="dd-o lng" data-panel="p-sub"><span class="lng-c">SUB</span> Subtitulado</button>
        <div class="dd-s" id="p-lat">
          <button type="button" class="srv" data-source="101" data-kind="hls" data-host="mycdn.example"
            data-embed="&lt;iframe src=&quot;https://mycdn.example/e/abc&quot;&gt;&lt;/iframe&gt;">1 Opción 1</button>
        </div>
        <div class="dd-s" id="p-esp">
          <button type="button" class="srv" data-source="102" data-kind="mp4" data-host=""
            data-embed="">1 Opción 1</button>
        </div>
        <div class="dd-s" id="p-sub">
          <button type="button" class="srv" data-source="" data-kind="direct"
            data-embed="&lt;video controls src=&quot;https://direct.mm.example/dune/sub-1080p.mp4&quot;&gt;&lt;/video&gt;">1 Directo</button>
        </div>
        <div class="facade" data-source="101" data-kind="hls" data-host="mycdn.example"
          data-embed="&lt;iframe src=&quot;https://mycdn.example/e/abc&quot;&gt;&lt;/iframe&gt;"></div>
      </div>
    </div>`;

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/suggest')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ titles: [{ title: 'Duna', url: '/movie/duna-2021', year: 2021, type: 'movie' }] }));
      return;
    }
    if (req.url === '/movie/duna-2021') {
      res.writeHead(200, HTML);
      res.end(watchHtml());
      return;
    }
    if (req.url === '/api/money-player/source/101') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, hls: 'https://cdn.mm.example/dune/lat-master.m3u8' }));
      return;
    }
    if (req.url === '/api/money-player/source/102') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          mp4: {
            '720p': 'https://cdn.mm.example/dune/esp-720p.mp4',
            '1080p': 'https://cdn.mm.example/dune/esp-1080p.mp4',
          },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const pageData = extractMovieMasterPageData(watchHtml(), `${base}/movie/duna-2021`, base);
  assert.equal(pageData.moneyPlayerSources.length, 2);
  assert.equal(pageData.directStreams.length, 1);
  assert.equal(pageData.directStreams[0].language, 'Subtitulado');

  const streams = await resolveMovieMasterStreams(
    { type: 'movie', title: 'Duna', originalTitle: 'Dune', year: 2021 },
    { moviemasterBaseUrl: base, moviemasterApiUrl: base, providerTimeoutMs: 5000 },
  );

  assert.equal(streams.length, 4);
  assert.ok(streams.some((s) => s.url === 'https://cdn.mm.example/dune/lat-master.m3u8' && s.language === 'Latino'));
  assert.ok(streams.some((s) => s.url === 'https://cdn.mm.example/dune/esp-1080p.mp4' && s.language === 'Castellano' && s.quality === '1080p'));
  assert.ok(streams.some((s) => s.url === 'https://cdn.mm.example/dune/esp-720p.mp4' && s.language === 'Castellano' && s.quality === '720p'));
  assert.ok(streams.some((s) => s.url === 'https://direct.mm.example/dune/sub-1080p.mp4' && s.language === 'Subtitulado'));
});

