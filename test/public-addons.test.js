import assert from 'node:assert/strict';
import http from 'node:http';
import test, { beforeEach } from 'node:test';
import { clearCatalogCaches, resolveCatalog } from '../src/catalog.js';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { clearStreamCache, resolveAllStreams } from '../src/providers/index.js';
import { fetchNuvioMeta, mapPublicMeta, nuvioConfiguredBase } from '../src/public-addons.js';
import { createApp } from '../src/server.js';
import { resolveMediaMetadata } from '../src/tmdb.js';
import { encodeUserConfig } from '../src/userconfig.js';
import './helpers/hosts.js';

beforeEach(() => { clearCatalogCaches(); clearStreamCache(); });

const MOVIE = {
  id: 'tt0816692', type: 'movie', name: 'Interestelar', releaseInfo: '2014',
  description: 'Cooper y un grupo de exploradores utilizan un agujero de gusano.',
  poster: 'https://image.tmdb.org/t/p/w500/poster.jpg',
  trailers: [{ source: 'UoSSbmD9vqc', type: 'Trailer' }],
  links: [{ name: 'TMDB', url: 'https://www.themoviedb.org/movie/157336' }],
};
const ORIGINAL = { id: 'tt0816692', type: 'movie', name: 'Interstellar', releaseInfo: '2014', moviedb_id: 157336 };
const SERIES = {
  id: 'tt0903747', type: 'series', name: 'Breaking Bad', releaseInfo: '2008-2013',
  description: 'Un profesor de Química se asocia a un exestudiante.',
  links: [{ name: 'TMDB', url: 'https://www.themoviedb.org/tv/1396' }],
  videos: [
    { id: 'tt0903747:1:1', title: 'Principio del fin', season: 1, episode: 1, released: '2008-01-20T00:00:00.000Z' },
    { id: 'tt0903747:1:2', title: 'El gato en la bolsa', season: 1, episode: 2 },
    { id: 'tt9999999:1:1', title: 'No es este episodio', season: 1, episode: 1 },
  ],
};
const LOCALE = encodeURIComponent(JSON.stringify({ language: 'es-MX', region: 'US' }));

async function fixture(t, route) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture.test');
    requests.push(url.pathname);
    const reply = route(url, req, res);
    if (res.writableEnded) return;
    if (!reply) return res.writeHead(404).end();
    res.writeHead(reply.status || 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply.data));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

function keyless(base, extra = {}) {
  return {
    ...getBaseConfig({ NUVIO_BASE_URL: base, CINEMETA_BASE_URL: base }),
    tmdbApiKey: '', logRequests: false, ...extra,
  };
}

async function startApp(t, config) {
  const server = createApp({ baseConfig: config }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('public metadata drops malformed/private artwork while keeping numeric ratings and years', () => {
  for (const poster of ['javascript:alert(1)', 'https://127.0.0.1/private',
    'https://local.internal/private', 'https://user:password@example.com/poster.jpg']) {
    const meta = mapPublicMeta({ ...MOVIE, poster, year: 2014, releaseInfo: '', imdbRating: 8.6 }, 'movie');
    assert.equal(meta.poster, undefined);
    assert.equal(meta.releaseInfo, '2014');
    assert.equal(meta.imdbRating, '8.6');
  }
});

test('Nuvio uses a URL-encoded JSON locale path (not base64 or a query), respecting personal language and region', async (t) => {
  const { base, requests } = await fixture(t, (url) => {
    if (url.pathname.endsWith('/meta/movie/tt0816692.json')) {
      return { data: { meta: { ...MOVIE, name: url.pathname.includes('es-ES') ? 'Interestelar (ES)' : MOVIE.name } } };
    }
    return null;
  });
  const config = keyless(base);
  assert.equal(nuvioConfiguredBase(config), `${base}/${LOCALE}`);
  assert.equal((await fetchNuvioMeta('movie', MOVIE.id, config)).name, 'Interestelar');
  const configured = { ...config, catalogLanguage: 'es-ES', catalogRegion: 'MX' };
  assert.equal((await fetchNuvioMeta('movie', MOVIE.id, configured)).name, 'Interestelar (ES)');
  assert.deepEqual(requests, [
    `/${LOCALE}/meta/movie/tt0816692.json`,
    `/${encodeURIComponent(JSON.stringify({ language: 'es-ES', region: 'MX' }))}/meta/movie/tt0816692.json`,
  ]);
});

test('keyless catalogs map only real Nuvio shelves, preserve IMDb IDs and configured pagination/genres', async (t) => {
  const { base, requests } = await fixture(t, (url) => {
    if (url.pathname === `/${LOCALE}/catalog/movie/netflix-movies/skip=20.json`) {
      return { data: { metas: [MOVIE, MOVIE, { ...MOVIE, id: 'tt0000001', adult: true },
        { ...MOVIE, id: 'evil:1' }, { ...MOVIE, id: 'tt0000002', type: 'series' }] } };
    }
    if (url.pathname === `/${LOCALE}/catalog/series/critically-acclaimed-series/genre=Action%20%26%20Adventure.json`) {
      return { data: { metas: [SERIES] } };
    }
    return null;
  });
  const config = keyless(base);
  const netflix = await resolveCatalog({ type: 'movie', id: 'mh-netflix', extra: { skip: '20' } }, config);
  assert.deepEqual(netflix.metas.map(({ id, name }) => [id, name]), [['tt0816692', 'Interestelar']]);
  assert.equal(netflix.metas[0].poster, MOVIE.poster);
  assert.equal(netflix.metas[0].description, MOVIE.description);
  assert.equal((await resolveCatalog({ type: 'series', id: 'mh-accion' }, config)).metas[0].id, SERIES.id);
  assert.deepEqual(requests, [
    `/${LOCALE}/catalog/movie/netflix-movies/skip=20.json`,
    `/${LOCALE}/catalog/series/critically-acclaimed-series/genre=Action%20%26%20Adventure.json`,
  ]);
  assert.deepEqual(await resolveCatalog({ type: 'movie', id: 'mh-max' }, config), { metas: [] });
  assert.deepEqual(await resolveCatalog({ type: 'movie', id: 'mh-netflix' }, { ...config, enableCatalogs: false }), { metas: [] });
  assert.equal(requests.length, 2, 'unadvertised shelves and disabled catalogs never contact Nuvio');
});

test('search uses Nuvio in Spanish, falls back to Cinemeta for empty or failed results, never for platform rows', async (t) => {
  let missing = true;
  const { base, requests } = await fixture(t, (url) => {
    if (url.pathname === `/${LOCALE}/catalog/movie/popular-movies/search=Interestelar.json`) {
      return { data: { metas: missing ? [] : [MOVIE] } };
    }
    if (url.pathname === '/catalog/movie/top/search=Interestelar.json') {
      return { data: { metas: [{ ...ORIGINAL, id: 'tt0816692' }] } };
    }
    if (url.pathname === `/${LOCALE}/catalog/movie/netflix-movies.json`) {
      return { status: 503, data: { error: 'upstream unavailable' } };
    }
    return null;
  });
  const config = keyless(base);
  const request = { type: 'movie', id: 'mh-buscar', extra: { search: 'Interestelar' } };
  assert.equal((await resolveCatalog(request, config)).metas[0].name, 'Interstellar');
  assert.deepEqual(requests.slice(0, 2), [
    `/${LOCALE}/catalog/movie/popular-movies/search=Interestelar.json`,
    '/catalog/movie/top/search=Interestelar.json',
  ]);
  clearCatalogCaches();
  missing = false;
  assert.equal((await resolveCatalog(request, config)).metas[0].name, 'Interestelar');
  assert.deepEqual(await resolveCatalog({ type: 'movie', id: 'mh-netflix' }, config), { metas: [] });
  assert.ok(!requests.some((r) => r.includes('/catalog/movie/top/') && r !== '/catalog/movie/top/search=Interestelar.json'));
});

test('Stremio HTTP search keeps literal percent signs and ampersands in movie titles', async (t) => {
  const query = 'Mr. & Mrs. 100%';
  const resource = `/${LOCALE}/catalog/movie/popular-movies/search=${encodeURIComponent(query)}.json`;
  const { base, requests } = await fixture(t, (url) => url.pathname === resource
    ? { data: { metas: [MOVIE] } } : null);
  const url = await startApp(t, keyless(base));
  const result = await (await fetch(`${url}/catalog/movie/mh-buscar/search=${encodeURIComponent(query)}.json`)).json();
  assert.equal(result.metas[0].name, MOVIE.name);
  assert.deepEqual(requests, [resource]);
});

test('failed Nuvio and Cinemeta search responses are not cached as empty results', async (t) => {
  let available = false;
  let attempts = 0;
  const { base } = await fixture(t, (url) => {
    if (url.pathname.includes('/popular-movies/search=')) {
      attempts++;
      return available ? { data: { metas: [MOVIE] } } : { status: 503, data: {} };
    }
    if (url.pathname.includes('/catalog/movie/top/search=')) return { status: 503, data: {} };
    return null;
  });
  const config = keyless(base);
  const search = { type: 'movie', id: 'mh-buscar', extra: { search: 'Interestelar' } };
  assert.deepEqual((await resolveCatalog(search, config)).metas, []);
  available = true;
  assert.equal((await resolveCatalog(search, config)).metas[0].name, 'Interestelar');
  assert.equal(attempts, 2);
});

test('HTTP meta for movie and series is localized, rejects wrong IDs, and preserves exact IMDb episode IDs', async (t) => {
  const { base, requests } = await fixture(t, (url) => {
    if (url.pathname === `/${LOCALE}/meta/movie/tt0816692.json`) return { data: { meta: MOVIE } };
    if (url.pathname === `/${LOCALE}/meta/series/tt0903747.json` ||
        url.pathname === `/${LOCALE}/meta/series/tmdb%3A1396.json`) return { data: { meta: SERIES } };
    if (url.pathname === `/${LOCALE}/meta/movie/tt0000001.json` ||
        url.pathname === `/${LOCALE}/meta/movie/tmdb%3A157337.json`) return { data: { meta: MOVIE } };
    if (url.pathname === `/${LOCALE}/meta/series/tmdb%3A14285.json`) return { data: { meta: {
      id: 'tmdb:14285', type: 'series', name: 'Serie sin IMDb',
      videos: [{ id: 'tmdb:14285:1:1', season: 1, episode: 1, title: 'Episodio uno' }],
    } } };
    if (url.pathname === '/meta/movie/tt0000001.json') return { status: 404, data: {} };
    return null;
  });
  const config = keyless(base);
  const url = await startApp(t, config);
  const movie = await (await fetch(`${url}/meta/movie/tt0816692.json`)).json();
  assert.equal(movie.meta.id, MOVIE.id);
  assert.equal(movie.meta.name, 'Interestelar');
  assert.equal(movie.meta.imdb_id, MOVIE.id);
  assert.equal(movie.meta.trailers[0].source, 'UoSSbmD9vqc');
  const series = await (await fetch(`${url}/meta/series/tt0903747.json`)).json();
  assert.equal(series.meta.description, SERIES.description);
  assert.deepEqual(series.meta.videos.map(({ id, title }) => [id, title]), [
    ['tt0903747:1:1', 'Principio del fin'], ['tt0903747:1:2', 'El gato en la bolsa'],
  ]);
  assert.equal(series.meta.behaviorHints.defaultVideoId, 'tt0903747:1:1');
  const legacy = await (await fetch(`${url}/meta/series/tmdb:1396.json`)).json();
  assert.equal(legacy.meta.id, SERIES.id, 'old TMDB IDs still lead to IMDb-based episodes without a key');
  const missingImdb = await (await fetch(`${url}/meta/series/tmdb:14285.json`)).json();
  assert.equal(missingImdb.meta.id, 'tmdb:14285');
  assert.equal(missingImdb.meta.videos[0].id, 'tmdb:14285:1:1');
  for (const badId of ['tt0000001', 'tmdb:157337']) {
    const wrong = await fetch(`${url}/meta/movie/${badId}.json`);
    assert.equal(wrong.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await wrong.json(), { meta: null }, 'never attach another film to the requested ID');
  }
  assert.ok(requests.some((r) => r.endsWith('tmdb%3A1396.json')));
});

test('Cinemeta backs up movie/series meta during Nuvio outage; invalid upstream artwork and video IDs are dropped', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname.startsWith(`/${LOCALE}/meta/`)) return { status: 503, data: {} };
    if (url.pathname === '/meta/series/tt0903747.json') return { data: { meta: {
      id: SERIES.id, type: 'series', name: 'Breaking Bad', poster: 'javascript:alert(1)',
      videos: [
        { id: 'tt0903747:1:1', name: 'Pilot', season: 1, number: 1, thumbnail: 'https://images.metahub.space/ep.jpg' },
        { id: 'tt0903747:1:2', name: 'Wrong number', season: 1, number: 3 },
      ],
    } } };
    return null;
  });
  const config = keyless(base);
  const url = await startApp(t, config);
  const response = await fetch(`${url}/meta/series/tt0903747.json`);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=21600');
  const { meta } = await response.json();
  assert.equal(meta.name, 'Breaking Bad');
  assert.deepEqual(meta.videos.map(({ id, title }) => [id, title]), [['tt0903747:1:1', 'Pilot']]);
  assert.equal(meta.poster, undefined);
  assert.equal(meta.videos[0].thumbnail, 'https://images.metahub.space/ep.jpg');
});

test('Nuvio fiche keeps Spanish text while Cinemeta fills a missing series episode list', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname.endsWith(`/${LOCALE}/meta/series/tt0903747.json`)) {
      return { data: { meta: { ...SERIES, videos: [] } } };
    }
    if (url.pathname === '/meta/series/tt0903747.json') {
      return { data: { meta: { ...SERIES, name: 'Breaking Bad', description: 'Original English synopsis',
        videos: [{ id: 'tt0903747:1:1', name: 'Pilot', season: 1, number: 1 }] } } };
    }
    return null;
  });
  const url = await startApp(t, keyless(base));
  const { meta } = await (await fetch(`${url}/meta/series/tt0903747.json`)).json();
  assert.equal(meta.description, SERIES.description);
  assert.deepEqual(meta.videos.map(({ id, title }) => [id, title]), [['tt0903747:1:1', 'Pilot']]);
});

test('stream resolver combines Interestelar and Interstellar, maps TMDB and localizes the exact episode', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname === `/${LOCALE}/meta/movie/tt0816692.json` ||
        url.pathname === `/${LOCALE}/meta/movie/tmdb%3A157336.json`) return { data: { meta: MOVIE } };
    if (url.pathname === '/meta/movie/tt0816692.json') return { data: { meta: ORIGINAL } };
    if (url.pathname === `/${LOCALE}/meta/series/tt0903747.json`) return { data: { meta: SERIES } };
    if (url.pathname === '/meta/series/tt0903747.json') return { data: { meta: {
      id: SERIES.id, type: 'series', name: 'Breaking Bad', moviedb_id: 1396,
      videos: [{ id: 'tt0903747:1:1', name: 'Pilot', season: 1, episode: 1 }],
    } } };
    return null;
  });
  const config = keyless(base);
  const movie = await resolveMediaMetadata(parseStremioId('movie', MOVIE.id), '', config.tmdbApiBase, config);
  assert.deepEqual(movie.titles, ['Interestelar', 'Interstellar']);
  assert.equal(movie.tmdbId, '157336');
  assert.equal(movie.year, 2014);
  assert.equal(movie.originalTitle, 'Interstellar');
  const legacy = await resolveMediaMetadata(parseStremioId('movie', 'tmdb:157336'), '', config.tmdbApiBase, config);
  assert.equal(legacy.imdbId, MOVIE.id);
  assert.deepEqual(legacy.titles, ['Interestelar', 'Interstellar']);
  const episode = await resolveMediaMetadata(parseStremioId('series', 'tt0903747:1:1'), '', config.tmdbApiBase, config);
  assert.equal(episode.episodeTitle, 'Principio del fin');
  assert.equal(episode.tmdbId, '1396');
  assert.equal(episode.season, 1);
  assert.equal(episode.episode, 1);
});

test('end-to-end: IMDb ID without a TMDB key reaches a Spanish-only Pelis182 result and verified HLS', async (t) => {
  let base = '';
  const searches = [];
  const fixtureServer = await fixture(t, (url, req, res) => {
    if (url.pathname === `/${LOCALE}/meta/movie/tt0816692.json`) return { data: { meta: MOVIE } };
    if (url.pathname === '/meta/movie/tt0816692.json') return { data: { meta: ORIGINAL } };
    if (url.pathname === '/' && url.searchParams.has('s')) {
      const search = url.searchParams.get('s');
      searches.push(search);
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(search === 'Interestelar'
        ? '<section class="catalog-shell"><article class="p182-card"><a href="/interestelar/"><h3>Interestelar</h3><div class="p182-card__meta"><span>2014</span></div></a></article></section>'
        : '<section class="catalog-shell"></section>');
      return null;
    }
    if (url.pathname === '/interestelar/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<article class="watch-page"><h1 class="watch-title">Interestelar</h1><section id="p182-theater"><iframe data-uvpi-src="/player/movie/"></iframe></section></article>');
      return null;
    }
    if (url.pathname === '/player/movie/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<video src="${base}/cdn/master.m3u8"></video>`);
      return null;
    }
    if (url.pathname === '/cdn/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
      return null;
    }
    return null;
  });
  base = fixtureServer.base;
  const config = keyless(base, { pelis182BaseUrl: base, verifyStreams: true, providerTimeoutMs: 8000 });
  for (const key of Object.keys(config)) if (key.startsWith('enable') && key !== 'enablePelis182') config[key] = false;
  config.enablePelis182 = true;
  const result = await resolveAllStreams(parseStremioId('movie', MOVIE.id), config, { bypassCache: true });
  assert.deepEqual(result.meta.titles, ['Interestelar', 'Interstellar']);
  assert.deepEqual(searches, ['Interestelar']);
  assert.equal(result.diagnostics.verifiedCandidates, 1);
  assert.equal(result.streams[0].url, `${base}/cdn/master.m3u8`);
});

test('personal configuration selects Nuvio locale and catalogs while leaving the global install unchanged', async (t) => {
  const { base, requests } = await fixture(t, (url) => {
    if (url.pathname.includes('/catalog/series/netflix-series.json')) {
      return { data: { metas: [{ ...SERIES, name: url.pathname.includes('es-ES') ? 'Serie (ES)' : 'Serie (MX)', videos: undefined }] } };
    }
    return null;
  });
  const appBase = await startApp(t, keyless(base));
  const pref = encodeUserConfig({ lang: 'es-ES', region: 'MX', types: ['series'], cats: ['netflix', 'apple'] });
  const manifest = await (await fetch(`${appBase}/${pref}/manifest.json`)).json();
  assert.deepEqual(manifest.catalogs.map(({ id, type }) => [id, type]), [['mh-netflix', 'series']]);
  assert.deepEqual(manifest.resources, ['stream', 'catalog', 'meta']);
  const response = await fetch(`${appBase}/${pref}/catalog/series/mh-netflix.json`);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal((await response.json()).metas[0].name, 'Serie (ES)');
  assert.equal((await (await fetch(`${appBase}/catalog/series/mh-netflix.json`)).json()).metas[0].name, 'Serie (MX)');
  assert.ok(requests.some((r) => r.startsWith(`/${encodeURIComponent(JSON.stringify({ language: 'es-ES', region: 'MX' }))}/catalog/`)));
  assert.deepEqual(await (await fetch(`${appBase}/${pref}/catalog/series/mh-apple.json`)).json(), { metas: [] });
});
