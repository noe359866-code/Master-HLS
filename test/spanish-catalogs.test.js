import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { resolveAllStreams } from '../src/providers/index.js';
import { resolveCineCalidadStreams } from '../src/providers/spanish-catalogs.js';
import { resolveLaMovieStreams } from '../src/providers/lamovie.js';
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

test('CineCalidad selects the right movie by year and resolves a lazy iframe', async (t) => {
  let referer;
  const { origin, requests } = await fixture(t, (url, headers) => {
    if (url.pathname === '/' && url.searchParams.get('s') === 'La señal') return `
      <a href="/serie/la-senal/">La señal (2024)</a>
      <article><a href="/ver-pelicula/la-senal-2014/">La señal (2014)</a></article>
      <article><a href="/ver-pelicula/la-senal-2024/"><div>La señal</div><div>Una sinopsis larga en el mismo enlace</div></a><span class="year">2024</span></article>`;
    if (url.pathname === '/ver-pelicula/la-senal-2024/') return '<iframe src="about:blank" data-src="/player/cc"></iframe>';
    if (url.pathname === '/player/cc') {
      referer = headers.referer;
      return '<video src="https://media.fixture.test/cc/master.m3u8"></video>';
    }
  });
  const streams = await resolveCineCalidadStreams({ type: 'movie', title: 'La señal', year: 2024 }, { cinecalidadBaseUrl: origin });
  assert.deepEqual(streams.map(({ provider, format, url }) => ({ provider, format, url })), [
    { provider: 'CineCalidad', format: 'hls', url: 'https://media.fixture.test/cc/master.m3u8' },
  ]);
  assert.deepEqual(requests, ['/', '/ver-pelicula/la-senal-2024/', '/player/cc']);
  assert.equal(referer, `${origin}/ver-pelicula/la-senal-2024/`);
});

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

test('new sources can be disabled independently and require real search metadata', async (t) => {
  const config = getBaseConfig({ ENABLE_CINECALIDAD: '0', ENABLE_LAMOVIE: '0', ENABLE_PELISJUANITA: '1', PELISJUANITA_BASE_URL: 'https://fixture.test/' });
  assert.equal(config.enableCineCalidad, false);
  assert.equal(config.enableLaMovie, false);
  assert.equal(config.enablePelisJuanita, true);
  // Providers without live-verified HLS remain individually re-enableable.
  assert.equal(getBaseConfig({}).enablePelisJuanita, false);
  assert.equal(getBaseConfig({ ENABLE_PELISJUANITA: '1' }).enablePelisJuanita, true);
  assert.equal(getBaseConfig({ ENABLE_PELISJUANITA: '0' }).enablePelisJuanita, false);
  assert.equal(config.pelisjuanitaBaseUrl, 'https://fixture.test');
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request'); });
  assert.deepEqual(await resolveLaMovieStreams({ type: 'movie', title: 'TMDB 123' }, config), []);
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

test('CineCalidad resolves via wp-api/v1 when configured and falls back to /ver-serie/ HTML', async (t) => {
  const { origin, requests } = await fixture(t, (url) => {
    if (url.pathname === '/wp-api/v1/search') {
      return JSON.stringify({
        data: {
          posts: [
            {
              _id: '77',
              title: 'Interestelar (2014)',
              original_title: 'Interstellar',
              type: 'movies',
              release_date: '2014-11-05',
            },
          ],
        },
      });
    }
    if (url.pathname === '/wp-api/v1/player' && url.searchParams.get('postId') === '77') {
      return JSON.stringify({
        data: { embeds: [{ url: 'https://media.fixture.test/cc-api.m3u8', language: 'Latino' }] },
      });
    }
    if (url.pathname === '/' && url.searchParams.get('s') === 'Serie CC') {
      return '<article><a href="/ver-serie/serie-cc/"><div>Serie CC</div><div>Sinopsis</div></a><span class="year">2024</span></article>';
    }
    if (url.pathname === '/ver-serie/serie-cc/') {
      return '<a href="/episodios/serie-cc-1x2/">1x2</a>';
    }
    if (url.pathname === '/episodios/serie-cc-1x2/') {
      return '<video src="https://media.fixture.test/cc-s1e2.mp4"></video>';
    }
    return null;
  });

  const apiMovie = await resolveCineCalidadStreams(
    { type: 'movie', title: 'Interstellar', year: 2014 },
    { cinecalidadBaseUrl: origin, cinecalidadApiUrl: `${origin}/wp-api/v1` },
  );
  assert.equal(apiMovie.length, 1);
  assert.equal(apiMovie[0].url, 'https://media.fixture.test/cc-api.m3u8');

  requests.length = 0;
  const htmlSeries = await resolveCineCalidadStreams(
    { type: 'series', title: 'Serie CC', year: 2024, season: 1, episode: 2 },
    { cinecalidadBaseUrl: origin },
  );
  assert.equal(htmlSeries.length, 1);
  assert.equal(htmlSeries[0].url, 'https://media.fixture.test/cc-s1e2.mp4');
  assert.deepEqual(requests, ['/', '/ver-serie/serie-cc/', '/episodios/serie-cc-1x2/']);
});
