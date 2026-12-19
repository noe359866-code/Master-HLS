import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { resolvePelisJuanitaStreams } from '../src/providers/pelisjuanita.js';

const api = '/api/rest/v1';
async function fixture(t, handle) {
  const requests = [];
  let origin;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, origin);
    requests.push(url);
    const data = handle(url, req.headers);
    if (data == null) return res.writeHead(404).end();
    if (typeof data === 'string') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(data);
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests, config: { pelisjuanitaBaseUrl: origin } };
}

test('PelisJuanita uses the localized API match and scoped movie player, not related entries', async (t) => {
  const movie = { title: 'Interestelar', kind: 'movie', year: 2014, slug: 'interestelar-2014', tmdb_id: 157336 };
  let playerReferer;
  const { origin, config, requests } = await fixture(t, (url, headers) => {
    if (url.pathname === `${api}/search`) return { items: url.searchParams.get('q') === 'Interestelar' ? [
      { ...movie, slug: 'interestelar-serie', kind: 'serie' },
      { ...movie, slug: 'interestelar-1990', year: 1990, tmdb_id: 999 }, movie,
    ] : [] };
    if (url.pathname === `${api}/content/movie/interestelar-2014`) return {
      item: { ...movie, imdb_id: 'tt0816692', player_url: '/e/movie/id' },
      related: [{ player_url: 'https://fixture.test/wrong.mp4' }],
      features: { player: true },
    };
    if (url.pathname === '/e/movie/id') {
      playerReferer = headers.referer;
      return '<video src="https://media.fixture.test/movie.m3u8"></video>';
    }
  });
  const trace = [];
  const streams = await resolvePelisJuanitaStreams({ type: 'movie', title: 'Interstellar', titles: ['Interestelar'], year: 2014, imdbId: 'tt0816692', tmdbId: 157336 }, config, {
    observe: ({ stage, matched }) => trace.push([stage, matched]),
  });
  assert.deepEqual(streams.map(({ provider, url }) => ({ provider, url })), [{ provider: 'PelisJuanita', url: 'https://media.fixture.test/movie.m3u8' }]);
  assert.deepEqual(trace, [['search', false], ['search', true], ['detail', true], ['player', undefined]]);
  assert.deepEqual(requests.map((url) => url.pathname), [`${api}/search`, `${api}/search`, `${api}/content/movie/interestelar-2014`, '/e/movie/id']);
  assert.equal(playerReferer, `${origin}/pelicula/interestelar-2014`);
});

test('PelisJuanita paginates the requested season and never substitutes another episode', async (t) => {
  const item = { title: 'Mar abierto', slug: 'mar-abierto', kind: 'serie', catalog_item_id: 17 };
  const { config, requests } = await fixture(t, (url) => {
    if (url.pathname === `${api}/search`) return { items: [item] };
    if (url.pathname === `${api}/content/serie/mar-abierto`) return {
      item: { ...item, player_url: 'https://fixture.test/incorrect-series.mp4' }, episodes: [],
      episode_loader: { episodes_url: `${api}/episodes?item_id=17` },
    };
    if (url.pathname === `${api}/episodes`) {
      const page = url.searchParams.get('page');
      return { item_id: 17, season: 2, episodes: page === '1' ? [
        { season: 1, episode: 1, player_url: 'https://fixture.test/s01e01.mp4' },
        { season: 2, episode: 10, player_url: 'https://fixture.test/s02e10.mp4' },
      ] : [{ season: '2', episode: '1', playable: true, player_url: '/e/s02e01' }], pagination: { has_next: page === '1' } };
    }
    if (url.pathname === '/e/s02e01') return '<video src="https://media.fixture.test/s02e01.mp4"></video>';
  });
  const media = { type: 'series', title: 'Mar abierto', season: 2, episode: 1 };
  const [stream] = await resolvePelisJuanitaStreams(media, config);
  assert.equal(stream?.provider, 'PelisJuanita');
  assert.equal(stream?.url, 'https://media.fixture.test/s02e01.mp4');
  const episodes = requests.filter((url) => url.pathname === `${api}/episodes`);
  assert.deepEqual(episodes.map((url) => [url.searchParams.get('season'), url.searchParams.get('page')]), [['2', '1'], ['2', '2']]);
  assert.deepEqual(await resolvePelisJuanitaStreams({ ...media, episode: 3 }, config), []);
});

test('PelisJuanita rejects a conflicting detail ID before fetching the player', async (t) => {
  const movie = { title: 'La señal', year: 2024, kind: 'movie', slug: 'la-senal' };
  const { config, requests } = await fixture(t, (url) => {
    if (url.pathname === `${api}/search`) return { items: [movie] };
    if (url.pathname === `${api}/content/movie/la-senal`) return { item: { ...movie, imdb_id: 'tt10000', player_url: '/e/wrong' } };
  });
  assert.deepEqual(await resolvePelisJuanitaStreams({ type: 'movie', title: 'La señal', year: 2024, imdbId: 'tt20000' }, config), []);
  assert.equal(requests.length, 2);
});

test('PelisJuanita does not treat an HTML shell at the API endpoint as playable', async (t) => {
  const { config, requests } = await fixture(t, () => '<title>Resultados</title><div id="root"></div>');
  const streams = await resolvePelisJuanitaStreams({ type: 'movie', title: 'Interestelar', year: 2014 }, config);
  assert.deepEqual(streams, []);
  assert.deepEqual(requests.map((url) => url.pathname), [`${api}/search`]);
});
