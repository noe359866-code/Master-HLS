import assert from 'node:assert/strict';
import http from 'node:http';
import test, { beforeEach } from 'node:test';
import {
  clearCatalogCaches,
  getCatalogManifest,
  getCatalogOptions,
  parseCatalogExtra,
  resolveCatalog,
  resolveTmdbMeta,
} from '../src/catalog.js';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { encodeUserConfig } from '../src/userconfig.js';

beforeEach(() => clearCatalogCaches());

async function startTmdb(t, router) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://tmdb.local');
    const params = Object.fromEntries(u.searchParams.entries());
    requests.push({ path: u.pathname, params, authorization: req.headers.authorization || '' });
    const data = router(u.pathname, params) ?? { results: [] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

function cfg(base, extra = {}) {
  return { tmdbApiKey: 'test', tmdbApiBase: base, enableCatalogs: true, catalogLanguage: 'es-MX', catalogRegion: 'US', ...extra };
}

const MOVIE_ITEM = { id: 550, title: 'Fight Club', poster_path: '/fc.jpg', backdrop_path: '/fcb.jpg', overview: 'Un oficinista insomne.', release_date: '1999-10-15', vote_average: 8.4, genre_ids: [18, 28] };
const TV_ITEM = { id: 1396, name: 'Breaking Bad', poster_path: '/bb.jpg', first_air_date: '2008-01-20', vote_average: 9.0, genre_ids: [18] };

/* ------------------------------ manifest ------------------------------ */

test('getCatalogManifest exposes platform/genre/release catalogs per type', () => {
  const c = getCatalogManifest({ tmdbApiKey: 'test' });
  assert.equal(c.length, 27);
  const ids = c.map((x) => `${x.type}:${x.id}`);
  assert.ok(ids.includes('movie:mh-netflix'));
  assert.ok(ids.includes('series:mh-netflix'));
  assert.ok(ids.includes('movie:mh-en-cines'));
  assert.ok(!ids.includes('series:mh-en-cines')); // in-theaters is movies only
  assert.ok(ids.includes('movie:mh-crunchyroll'));
  const search = c.find((x) => x.id === 'mh-buscar' && x.type === 'movie');
  assert.ok(search.extra.some((e) => e.name === 'search' && e.isRequired));
  assert.equal(c[0].pageSize, 20);
});

test('catalogs follow editorial order for both types without changing their IDs', () => {
  const movies = [
    ['estrenos', 'Estrenos'], ['en-cines', 'En cines'], ['tendencia', 'Tendencias'], ['populares', 'Populares'],
    ['apple', 'Apple TV+'], ['crunchyroll', 'Crunchyroll'], ['disney', 'Disney+'], ['max', 'Max'],
    ['netflix', 'Netflix'], ['paramount', 'Paramount+'], ['prime', 'Prime Video'],
    ['accion', 'Acción'], ['drama', 'Drama'], ['buscar', 'Buscar'],
  ];
  const manifest = getCatalogManifest({ tmdbApiKey: 'test' });
  const pairs = (type) => manifest.filter((entry) => entry.type === type).map(({ id, name }) => [id, name]);
  assert.deepEqual(pairs('movie'), movies.map(([key, name]) => [`mh-${key}`, name]));
  assert.deepEqual(pairs('series'), movies.filter(([key]) => key !== 'en-cines')
    .map(([key, name]) => [`mh-${key}`, key === 'accion' ? 'Acción y aventura' : name]));
  const groups = getCatalogOptions();
  assert.deepEqual(groups.map(({ label }) => label), ['Descubrir', 'Plataformas', 'Géneros', 'Búsqueda']);
  assert.deepEqual(groups.flatMap(({ items }) => items.map(({ key }) => key)), movies.map(([key]) => key));
  const essentials = groups.flatMap(({ items }) => items.filter((item) => item.essential).map(({ key }) => key));
  assert.deepEqual(getCatalogManifest({ tmdbApiKey: 'test', catalogKeys: essentials, catalogTypes: ['series'] }).map(({ id }) => id), ['mh-estrenos', 'mh-tendencia', 'mh-buscar']);
  assert.deepEqual(getCatalogManifest({ tmdbApiKey: 'test', catalogKeys: ['buscar', 'drama', 'netflix'] }).filter(({ type }) => type === 'movie').map(({ id }) => id), ['mh-netflix', 'mh-drama', 'mh-buscar']);
});

test('parseCatalogExtra decodes skip and search', () => {
  assert.deepEqual(parseCatalogExtra('skip=20&search=matrix%20reload'), { skip: '20', search: 'matrix reload' });
  assert.deepEqual(parseCatalogExtra('search=Mr. & Mrs. Smith&skip=20'), { search: 'Mr. & Mrs. Smith', skip: '20' });
  assert.deepEqual(parseCatalogExtra('search=100% Wolf'), { search: '100% Wolf' });
  assert.deepEqual(parseCatalogExtra(''), {});
});

/* ------------------------------ catalogs ------------------------------ */

test('resolveCatalog Netflix uses the correct US watch-provider query', async (t) => {
  const { base, requests } = await startTmdb(t, (path) => (path === '/discover/movie' ? { results: [MOVIE_ITEM] } : null));
  const { metas } = await resolveCatalog({ type: 'movie', id: 'mh-netflix', extra: {} }, cfg(base));
  assert.equal(metas.length, 1);
  assert.equal(metas[0].id, 'tmdb:550');
  assert.equal(metas[0].name, 'Fight Club');
  assert.equal(metas[0].poster, 'https://image.tmdb.org/t/p/w500/fc.jpg');
  assert.equal(metas[0].releaseInfo, '1999');
  assert.equal(metas[0].imdbRating, '8.4');
  assert.deepEqual(metas[0].genres, ['Drama', 'Acción']);
  const q = requests.find((r) => r.path === '/discover/movie').params;
  assert.equal(q.with_watch_providers, '8|1796');
  assert.equal(q.watch_region, 'US');
  assert.equal(q.with_watch_monetization_types, 'flatrate');
  assert.equal(q.language, 'es-MX');
});

test('catalog pages keep upstream ranking and show each valid title once', async (t) => {
  const { base } = await startTmdb(t, () => ({ results: [
    { ...MOVIE_ITEM, title: ' Fight Club ' }, { ...MOVIE_ITEM, title: 'Duplicado' },
    { ...MOVIE_ITEM, id: 2, adult: true }, { id: 3, title: '   ' }, null,
    { id: 4, title: ' ', original_title: 'Título original' },
  ] }));
  const { metas } = await resolveCatalog({ type: 'movie', id: 'mh-populares' }, cfg(base));
  assert.deepEqual(metas.map(({ id, name }) => [id, name]), [['tmdb:550', 'Fight Club'], ['tmdb:4', 'Título original']]);
});

test('resolveCatalog Acción filters by genre 28 and Drama by 18', async (t) => {
  const { base, requests } = await startTmdb(t, (path) => (path === '/discover/movie' ? { results: [MOVIE_ITEM] } : null));
  await resolveCatalog({ type: 'movie', id: 'mh-accion', extra: {} }, cfg(base));
  assert.equal(requests.at(-1).params.with_genres, '28');
  clearCatalogCaches();
  await resolveCatalog({ type: 'movie', id: 'mh-drama', extra: {} }, cfg(base));
  assert.equal(requests.at(-1).params.with_genres, '18');
});

test('resolveCatalog En cines hits now_playing with region', async (t) => {
  const { base, requests } = await startTmdb(t, (path) => (path === '/movie/now_playing' ? { results: [MOVIE_ITEM] } : null));
  const { metas } = await resolveCatalog({ type: 'movie', id: 'mh-en-cines', extra: {} }, cfg(base));
  assert.equal(metas.length, 1);
  assert.equal(requests[0].path, '/movie/now_playing');
  assert.equal(requests[0].params.region, 'US');
});

test('resolveCatalog Estrenos uses recent release-date window', async (t) => {
  const { base, requests } = await startTmdb(t, (path) => (path === '/discover/movie' ? { results: [MOVIE_ITEM] } : null));
  await resolveCatalog({ type: 'movie', id: 'mh-estrenos', extra: {} }, cfg(base));
  const q = requests[0].params;
  assert.equal(q.sort_by, 'primary_release_date.desc');
  assert.match(q['primary_release_date.gte'], /^\d{4}-\d{2}-\d{2}$/);
  assert.match(q['primary_release_date.lte'], /^\d{4}-\d{2}-\d{2}$/);
});

test('resolveCatalog search and skip pagination map to TMDB query/page', async (t) => {
  const { base, requests } = await startTmdb(t, (path) => (path === '/search/movie' ? { results: [MOVIE_ITEM] } : null));
  await resolveCatalog({ type: 'movie', id: 'mh-buscar', extra: { search: 'fight club', skip: '20' } }, cfg(base));
  assert.equal(requests[0].path, '/search/movie');
  assert.equal(requests[0].params.query, 'fight club');
  assert.equal(requests[0].params.page, '2');
  // Search catalog with no query returns nothing.
  const empty = await resolveCatalog({ type: 'movie', id: 'mh-buscar', extra: {} }, cfg(base));
  assert.deepEqual(empty.metas, []);
});

test('resolveCatalog returns [] without key or when disabled', async () => {
  assert.deepEqual((await resolveCatalog({ type: 'movie', id: 'mh-netflix', extra: {} }, { tmdbApiKey: '' })).metas, []);
  assert.deepEqual((await resolveCatalog({ type: 'movie', id: 'mh-netflix', extra: {} }, { tmdbApiKey: 'x', enableCatalogs: false })).metas, []);
});

/* -------------------------------- meta -------------------------------- */

const MOVIE_DETAIL = {
  id: 550, title: 'Fight Club', overview: 'Un oficinista insomne.', poster_path: '/fc.jpg', backdrop_path: '/fcb.jpg',
  release_date: '1999-10-15', vote_average: 8.4, runtime: 139, genres: [{ id: 18, name: 'Drama' }],
  production_countries: [{ iso_3166_1: 'US' }], original_language: 'en', external_ids: { imdb_id: 'tt0137523' },
  credits: { cast: [{ name: 'Brad Pitt' }, { name: 'Edward Norton' }], crew: [{ job: 'Director', name: 'David Fincher' }] },
  images: { logos: [{ iso_639_1: 'en', file_path: '/logo.png' }] },
  videos: { results: [{ site: 'YouTube', type: 'Trailer', key: 'abc', name: 'Tráiler' }] },
};

test('resolveTmdbMeta builds a full movie meta (poster, cast, trailer, imdb id)', async (t) => {
  const { base } = await startTmdb(t, (path) => (path === '/movie/550' ? MOVIE_DETAIL : null));
  const { meta } = await resolveTmdbMeta({ type: 'movie', tmdbId: '550' }, cfg(base));
  assert.equal(meta.id, 'tmdb:550');
  assert.equal(meta.name, 'Fight Club');
  assert.equal(meta.poster, 'https://image.tmdb.org/t/p/w500/fc.jpg');
  assert.equal(meta.logo, 'https://image.tmdb.org/t/p/w500/logo.png');
  assert.equal(meta.imdb_id, 'tt0137523');
  assert.equal(meta.runtime, '139 min');
  assert.deepEqual(meta.genres, ['Drama']);
  assert.ok(meta.cast.includes('Brad Pitt'));
  assert.deepEqual(meta.director, ['David Fincher']);
  assert.equal(meta.trailerStreams[0].ytId, 'abc');
  assert.equal(meta.behaviorHints.defaultVideoId, 'tmdb:550');
});

const TV_DETAIL = {
  id: 1396, name: 'Breaking Bad', overview: 'Un profesor de química.', poster_path: '/bb.jpg',
  first_air_date: '2008-01-20', last_air_date: '2013-09-29', status: 'Ended', vote_average: 9.0,
  episode_run_time: [47], genres: [{ id: 18, name: 'Drama' }], created_by: [{ name: 'Vince Gilligan' }],
  external_ids: { imdb_id: 'tt0903747' }, seasons: [{ season_number: 1 }, { season_number: 2 }],
  credits: { cast: [{ name: 'Bryan Cranston' }] }, images: { logos: [] }, videos: { results: [] },
};

test('resolveTmdbMeta builds series meta with episode videos from seasons', async (t) => {
  const { base } = await startTmdb(t, (path) => {
    if (path === '/tv/1396') return TV_DETAIL;
    if (path === '/tv/1396/season/1') return { episodes: [{ episode_number: 1, name: 'Pilot', air_date: '2008-01-20', still_path: '/p1.jpg', overview: 'Inicio.' }] };
    if (path === '/tv/1396/season/2') return { episodes: [{ episode_number: 1, name: 'Seven Thirty-Seven', air_date: '2009-03-08', still_path: '/p2.jpg' }] };
    return null;
  });
  const { meta } = await resolveTmdbMeta({ type: 'series', tmdbId: '1396' }, cfg(base));
  assert.equal(meta.id, 'tmdb:1396');
  assert.equal(meta.releaseInfo, '2008-2013');
  assert.equal(meta.videos.length, 2);
  assert.equal(meta.videos[0].id, 'tmdb:1396:1:1');
  assert.equal(meta.videos[0].released, '2008-01-20T00:00:00.000Z');
  assert.equal(meta.videos[1].id, 'tmdb:1396:2:1');
  assert.equal(meta.behaviorHints.defaultVideoId, 'tmdb:1396:1:1');
});

/* ----------------------------- HTTP routes ---------------------------- */

test('server exposes catalog + meta resources and routes when TMDB key is set', async (t) => {
  const { base } = await startTmdb(t, (path) => {
    if (path === '/discover/movie') return { results: [MOVIE_ITEM] };
    if (path === '/search/movie') return { results: [MOVIE_ITEM] };
    if (path === '/movie/550') return MOVIE_DETAIL;
    return null;
  });
  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: 'test', tmdbApiBase: base, enableCatalogs: true, logRequests: false };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;

  const manifest = await (await fetch(`${url}/manifest.json`)).json();
  assert.ok(manifest.resources.includes('catalog'));
  assert.ok(manifest.resources.includes('meta'));
  assert.equal(manifest.catalogs.length, 27);

  const cat = await (await fetch(`${url}/catalog/movie/mh-netflix.json`)).json();
  assert.equal(cat.metas[0].id, 'tmdb:550');

  const search = await (await fetch(`${url}/catalog/movie/mh-buscar/search=fight%20club.json`)).json();
  assert.equal(search.metas[0].name, 'Fight Club');

  const meta = await (await fetch(`${url}/meta/movie/tmdb:550.json`)).json();
  assert.equal(meta.meta.id, 'tmdb:550');
  assert.equal(meta.meta.imdb_id, 'tt0137523');
});

test('server resolves /meta/series for tmdb: and tt: IDs without episode suffix and avoids caching null meta', async (t) => {
  const { base } = await startTmdb(t, (path, params) => {
    if (path === '/find/tt0903747') return { tv_results: [{ id: 1396 }] };
    if (path === '/tv/1396') {
      if (params.append_to_response?.includes('season/1')) {
        return {
          'season/1': { episodes: [{ episode_number: 1, name: 'Pilot' }] },
          'season/2': { episodes: [{ episode_number: 1, name: 'S2E1' }] },
          'season/3': { episodes: [{ episode_number: 1, name: 'S3E1' }] },
          'season/4': { episodes: [{ episode_number: 1, name: 'S4E1' }] },
          'season/5': { episodes: [{ episode_number: 1, name: 'S5E1' }] },
        };
      }
      return {
        ...TV_DETAIL,
        seasons: [1, 2, 3, 4, 5].map((n) => ({ season_number: n })),
      };
    }
    return null;
  });

  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: 'test', tmdbApiBase: base, enableCatalogs: true, logRequests: false };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;

  // Series meta by tmdb:<id> (catalog item click in Stremio)
  const resSeries = await fetch(`${url}/meta/series/tmdb:1396.json`);
  assert.equal(resSeries.headers.get('cache-control'), 'public, max-age=21600');
  const bodySeries = await resSeries.json();
  assert.equal(bodySeries.meta.id, 'tmdb:1396');
  assert.equal(bodySeries.meta.videos.length, 5);
  assert.equal(bodySeries.meta.videos[4].id, 'tmdb:1396:5:1');

  // Series meta by IMDb tt<id>
  clearCatalogCaches();
  const resImdb = await fetch(`${url}/meta/series/tt0903747.json`);
  const bodyImdb = await resImdb.json();
  assert.equal(bodyImdb.meta.id, 'tmdb:1396');

  // Unknown item returns meta: null with Cache-Control: no-store
  const resMissing = await fetch(`${url}/meta/movie/tmdb:99999999.json`);
  assert.equal(resMissing.headers.get('cache-control'), 'no-store');
  const bodyMissing = await resMissing.json();
  assert.equal(bodyMissing.meta, null);

  // Empty catalog response uses Cache-Control: no-store
  const resEmptyCat = await fetch(`${url}/catalog/movie/mh-buscar.json`);
  assert.equal(resEmptyCat.headers.get('cache-control'), 'no-store');
});

test('resolveTmdbMeta retries with lightweight append_to_response if full TMDB detail fails', async (t) => {
  const { base, requests } = await startTmdb(t, (path, params) => {
    if (path === '/movie/550') {
      if (params.append_to_response?.includes('images')) return null;
      return { id: 550, title: 'Fight Club', external_ids: { imdb_id: 'tt0137523' } };
    }
    return null;
  });
  const { meta } = await resolveTmdbMeta({ type: 'movie', tmdbId: '550' }, cfg(base));
  assert.equal(meta.id, 'tmdb:550');
  assert.equal(meta.imdb_id, 'tt0137523');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].params.append_to_response, 'external_ids');
});

test('server exposes Nuvio catalogs and metadata without a TMDB key, but hides unsupported shelves', async (t) => {
  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: '', logRequests: false };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const manifest = await (await fetch(`${url}/manifest.json`)).json();
  assert.deepEqual(manifest.resources, ['stream', 'catalog', 'meta']);
  assert.equal(manifest.catalogs.length, 18);
  assert.ok(manifest.catalogs.some((entry) => entry.type === 'movie' && entry.id === 'mh-estrenos' && entry.name === 'Novedades y próximos estrenos'));
  assert.ok(manifest.catalogs.some((entry) => entry.type === 'series' && entry.id === 'mh-estrenos' && entry.name === 'Novedades y regresos'));
  assert.ok(!manifest.catalogs.some((entry) => ['mh-en-cines', 'mh-apple', 'mh-max', 'mh-paramount', 'mh-crunchyroll'].includes(entry.id)));
  assert.deepEqual(getCatalogManifest({ tmdbApiKey: '', catalogKeys: ['netflix'], catalogTypes: ['series'] })
    .map(({ id, type }) => [id, type]), [['mh-netflix', 'series']]);
  const disabled = await (await fetch(`${url}/catalog/movie/mh-en-cines.json`)).json();
  assert.deepEqual(disabled, { metas: [] });
});

test('user-supplied TMDB v4 Read Access Token (long JWT) flows through config and resolves catalogs', async (t) => {
  // Regression: parseUserConfig used to cap the key at 200 chars, silently dropping
  // TMDB's recommended v4 Read Access Token (~300 chars) -> empty catalogs.
  const { base, requests } = await startTmdb(t, (path) => {
    if (path === '/discover/movie') return { results: [MOVIE_ITEM] };
    return null;
  });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const v4 =
    b64({ alg: 'HS256' }) + '.' +
    b64({ aud: 'a'.repeat(32), sub: '640000000000000000000000', scopes: ['api_read'], version: 1, iat: 1680000000, exp: 1999999999, jti: '1234567' }) +
    '.' + 's'.repeat(43);
  assert.ok(v4.length > 200, 'fixture token must exceed the old 200-char cap');

  // No server key: the user brings their own v4 token via the install URL.
  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: '', tmdbApiBase: base, enableCatalogs: true, logRequests: false };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const cfg = encodeUserConfig({ tmdb: v4 });

  const manifest = await (await fetch(`${url}/${cfg}/manifest.json`)).json();
  assert.ok(manifest.resources.includes('catalog'), 'manifest must expose catalogs with a v4 token');
  assert.ok(manifest.catalogs.length > 0);

  const cat = await (await fetch(`${url}/${cfg}/catalog/movie/mh-netflix.json`)).json();
  assert.equal(cat.metas[0].id, 'tmdb:550');
  // The v4 token must reach TMDB as a Bearer header (not dropped, not an api_key param).
  const discover = requests.find((r) => r.path === '/discover/movie');
  assert.equal(discover.authorization, `Bearer ${v4}`);
  assert.equal(discover.params.api_key, undefined);
});
