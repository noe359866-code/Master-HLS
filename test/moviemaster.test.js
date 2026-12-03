import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  cleanCardTitle,
  findMovieMasterEpisode,
  movieMasterEpisodeUrl,
  parseMovieMasterSearch,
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
