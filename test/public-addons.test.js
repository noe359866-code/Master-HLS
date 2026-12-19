import assert from 'node:assert/strict';
import http from 'node:http';
import test, { beforeEach } from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { clearStreamCache, resolveAllStreams } from '../src/providers/index.js';
import { clearPublicAddonCaches, fetchCinemetaMeta, fetchNuvioMeta, nuvioConfiguredBase } from '../src/public-addons.js';
import { createApp } from '../src/server.js';
import { resolveMediaMetadata } from '../src/tmdb.js';
import { encodeUserConfig } from '../src/userconfig.js';
import './helpers/hosts.js';

beforeEach(() => { clearPublicAddonCaches(); clearStreamCache(); });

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

test('internal metadata stores only title, year and IDs, never artwork or synopsis', async (t) => {
  const { base } = await fixture(t, (url) => url.pathname.endsWith('/meta/movie/tt0816692.json')
    ? { data: { meta: { ...MOVIE, year: 2014, releaseInfo: '',
      poster: 'https://127.0.0.1/private', description: 'Unused synopsis' } } } : null);
  const meta = await fetchNuvioMeta('movie', MOVIE.id, keyless(base));
  assert.equal(meta.id, MOVIE.id);
  assert.equal(meta.name, MOVIE.name);
  assert.equal(meta.releaseInfo, '2014');
  assert.equal(meta.links[0].url, 'https://www.themoviedb.org/movie/157336');
  for (const field of ['poster', 'background', 'description', 'trailers', 'imdbRating']) {
    assert.ok(!Object.hasOwn(meta, field), field);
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
  const configured = { ...config, metadataLanguage: 'es-ES', metadataRegion: 'MX' };
  assert.equal((await fetchNuvioMeta('movie', MOVIE.id, configured)).name, 'Interestelar (ES)');
  assert.deepEqual(requests, [
    `/${LOCALE}/meta/movie/tt0816692.json`,
    `/${encodeURIComponent(JSON.stringify({ language: 'es-ES', region: 'MX' }))}/meta/movie/tt0816692.json`,
  ]);
});

test('internal Nuvio metadata validates requested IDs and episode names without publishing fiches', async (t) => {
  const { base, requests } = await fixture(t, (url) => {
    if (url.pathname === `/${LOCALE}/meta/movie/tt0816692.json`) return { data: { meta: MOVIE } };
    if (url.pathname === `/${LOCALE}/meta/series/tt0903747.json` ||
        url.pathname === `/${LOCALE}/meta/series/tmdb%3A1396.json`) return { data: { meta: SERIES } };
    if (url.pathname === `/${LOCALE}/meta/movie/tt0000001.json` ||
        url.pathname === `/${LOCALE}/meta/movie/tmdb%3A157337.json`) return { data: { meta: MOVIE } };
    return null;
  });
  const config = keyless(base);
  const movie = await fetchNuvioMeta('movie', MOVIE.id, config);
  assert.equal(movie.name, 'Interestelar');
  assert.ok(!Object.hasOwn(movie, 'trailers')); // upstream ficha data is internal, not published
  const series = await fetchNuvioMeta('series', SERIES.id, config);
  assert.deepEqual(series.videos.map(({ id, title }) => [id, title]), [
    ['tt0903747:1:1', 'Principio del fin'], ['tt0903747:1:2', 'El gato en la bolsa'],
  ]);
  assert.equal((await fetchNuvioMeta('series', 'tmdb:1396', config)).id, SERIES.id);
  assert.equal(await fetchNuvioMeta('movie', 'tt0000001', config), null);
  assert.equal(await fetchNuvioMeta('movie', 'tmdb:157337', config), null);
  assert.ok(requests.some((path) => path.endsWith('tmdb%3A1396.json')));
  const addon = await startApp(t, config);
  const hits = requests.length;
  const response = await fetch(`${addon}/meta/series/tt0903747.json`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'Not found' });
  assert.equal(requests.length, hits, 'Stremio /meta must not contact upstream Nuvio');
});

test('Cinemeta provides the original title and exact episode when Nuvio is unavailable', async (t) => {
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
  const backup = await fetchCinemetaMeta('series', SERIES.id, config);
  assert.equal(backup.poster, undefined);
  assert.deepEqual(backup.videos.map(({ id, title }) => [id, title]), [['tt0903747:1:1', 'Pilot']]);
  const meta = await resolveMediaMetadata(parseStremioId('series', 'tt0903747:1:1'), '', config.tmdbApiBase, config);
  assert.equal(meta.title, 'Breaking Bad');
  assert.equal(meta.episodeTitle, 'Pilot');
});

test('Cinemeta supplies a missing episode title without replacing a localized Nuvio title', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname.endsWith(`/${LOCALE}/meta/series/tt0903747.json`)) {
      return { data: { meta: { ...SERIES, name: 'Serie localizada', videos: [] } } };
    }
    if (url.pathname === '/meta/series/tt0903747.json') {
      return { data: { meta: { ...SERIES, name: 'Breaking Bad',
        videos: [{ id: 'tt0903747:1:1', name: 'Pilot', season: 1, number: 1 }] } } };
    }
    return null;
  });
  const config = keyless(base);
  const meta = await resolveMediaMetadata(parseStremioId('series', 'tt0903747:1:1'), '', config.tmdbApiBase, config);
  assert.equal(meta.title, 'Serie localizada');
  assert.equal(meta.originalTitle, 'Breaking Bad');
  assert.equal(meta.episodeTitle, 'Pilot');
});

test('a legacy TMDB key falls back to Nuvio when the requested episode lookup fails', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname === '/tv/1396') return { data: {
      id: 1396, name: 'Breaking Bad', external_ids: { imdb_id: SERIES.id },
    } };
    if (url.pathname === '/tv/1396/season/1/episode/1') return { status: 503, data: {} };
    if (url.pathname === `/${LOCALE}/meta/series/tt0903747.json`) return { data: { meta: SERIES } };
    if (url.pathname === '/meta/series/tt0903747.json') return { data: { meta: {
      id: SERIES.id, type: 'series', name: 'Breaking Bad',
      videos: [{ id: 'tt0903747:1:1', name: 'Pilot', season: 1, episode: 1 }],
    } } };
    return null;
  });
  const config = keyless(base);
  const meta = await resolveMediaMetadata(
    parseStremioId('series', 'tmdb:tv:1396:1:1'), 'legacy-key', base, config,
  );
  assert.equal(meta.episodeTitle, 'Principio del fin');
  assert.equal(meta.imdbId, SERIES.id);
  assert.equal(meta.metadataIncomplete, true, 'a failed legacy lookup cannot pin this result for six hours');
});

test('a movie IMDb ID cannot inherit a TV match from a legacy TMDB /find reply', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname === '/find/tt0123456') return { data: {
      movie_results: [], tv_results: [{ id: 444, name: 'Wrong TV title' }],
    } };
    if (url.pathname === '/meta/movie/tt0123456.json') return { data: { meta: {
      id: 'tt0123456', type: 'movie', name: 'Correct Movie', moviedb_id: 555,
    } } };
    return null;
  });
  const config = keyless(base);
  const meta = await resolveMediaMetadata(
    parseStremioId('movie', 'tt0123456'), 'legacy-key', base, config,
  );
  assert.equal(meta.title, 'Correct Movie');
  assert.equal(meta.tmdbId, '555');
  assert.ok(!meta.titles.includes('Wrong TV title'));
});

test('legacy TMDB detail must match the requested title ID before its metadata is used', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname === '/movie/712') return { data: {
      id: 713, title: 'Wrong Movie', external_ids: { imdb_id: 'tt9999999' },
    } };
    if (url.pathname === `/${LOCALE}/meta/movie/tmdb%3A712.json`) return { data: { meta: {
      id: 'tmdb:712', type: 'movie', name: 'Correct Movie',
    } } };
    return null;
  });
  const config = keyless(base);
  const meta = await resolveMediaMetadata(parseStremioId('movie', 'tmdb:712'), 'legacy-key', base, config);
  assert.equal(meta.title, 'Correct Movie');
  assert.equal(meta.tmdbId, '712');
  assert.equal(meta.imdbId, null);
  assert.equal(meta.metadataIncomplete, true);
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

test('an empty Nuvio IMDb lookup retries by TMDB id learned from Cinemeta', async (t) => {
  // Live Nuvio intermittently answers {"meta":{}} for an IMDb id it does
  // catalogue, while the TMDB-id lookup returns the localized ficha. With
  // only Cinemeta's English title, Spanish-titled catalogues find nothing.
  const { base } = await fixture(t, (url) => {
    if (url.pathname === `/${LOCALE}/meta/movie/tt0816692.json`) return { data: { meta: {} } };
    if (url.pathname === `/${LOCALE}/meta/movie/tmdb%3A157336.json`) return { data: { meta: MOVIE } };
    if (url.pathname === '/meta/movie/tt0816692.json') return { data: { meta: ORIGINAL } };
    return null;
  });
  const config = keyless(base);
  const meta = await resolveMediaMetadata(parseStremioId('movie', MOVIE.id), '', config.tmdbApiBase, config);
  assert.deepEqual(meta.titles, ['Interestelar', 'Interstellar']);
  assert.equal(meta.title, 'Interestelar');
  assert.equal(meta.tmdbId, '157336');
  assert.equal(meta.metadataIncomplete, false);
});

test('metadata carries sanitized genres from the public addons for anime scoping', async (t) => {
  const { base } = await fixture(t, (url) => {
    if (url.pathname === `/${LOCALE}/meta/movie/tt0816692.json`) {
      return { data: { meta: { ...MOVIE, genres: ['Animación', 'Ciencia ficción', 42, { name: 'Aventura' }] } } };
    }
    if (url.pathname === '/meta/movie/tt0816692.json') return { data: { meta: ORIGINAL } };
    return null;
  });
  const config = keyless(base);
  const meta = await resolveMediaMetadata(parseStremioId('movie', MOVIE.id), '', config.tmdbApiBase, config);
  assert.deepEqual(meta.genres, ['Animación', 'Ciencia ficción', 'Aventura']);
});

test('TMDB metadata searches title aliases across configured and other available languages', async (t) => {
  const languages = [];
  const { base } = await fixture(t, (url) => {
    languages.push(url.searchParams.get('language'));
    if (url.pathname === '/movie/987654') return { data: {
      id: 987654, title: 'Interestelar (Brasil)', original_title: 'Interstellar', release_date: '2014-11-07',
      translations: { translations: [
        { iso_639_1: 'fr', iso_3166_1: 'FR', data: { title: 'Interstellar (France)' } },
        { iso_639_1: 'es', iso_3166_1: 'ES', data: { title: 'Interestelar (España)' } },
        { iso_639_1: 'pt', iso_3166_1: 'PT', data: { title: 'Interestelar (Portugal)' } },
        { iso_639_1: 'pt', iso_3166_1: 'BR', data: { title: 'Interestelar (Brasil)' } },
        { iso_639_1: 'en', iso_3166_1: 'US', data: { title: 'Interstellar' } },
        { iso_639_1: 'es', iso_3166_1: 'MX', data: { title: 'Interestelar (Latino)' } },
      ] },
    } };
    return null;
  });
  const config = { ...keyless(base), metadataLanguage: 'pt-BR', metadataRegion: 'BR' };
  const meta = await resolveMediaMetadata(parseStremioId('movie', 'tmdb:987654'), 'legacy-key', base, config);
  assert.deepEqual(meta.titles, [
    'Interestelar (Brasil)', 'Interestelar (Portugal)', 'Interestelar (Latino)',
    'Interestelar (España)', 'Interstellar', 'Interstellar (France)',
  ]);
  assert.ok(languages.includes('pt-BR'));
});

test('targeted series metadata finds an episode beyond the generic 2,000-entry cap without sharing its cache', async (t) => {
  const id = 'tt1234567';
  const videos = Array.from({ length: 2002 }, (_, index) => ({
    id: `${id}:1:${index + 1}`, title: `Episode ${index + 1}`, season: 1, episode: index + 1,
  }));
  const { base } = await fixture(t, (url) => {
    if (url.pathname.endsWith(`/meta/series/${id}.json`)) return { data: { meta: { id, type: 'series', name: 'Long Series', videos } } };
    return null;
  });
  const config = keyless(base);
  const generic = await fetchNuvioMeta('series', id, config);
  assert.equal(generic.videos.length, 2000);
  const target = await resolveMediaMetadata(parseStremioId('series', `${id}:1:2001`), '', config.tmdbApiBase, config);
  assert.equal(target.episodeTitle, 'Episode 2001');
  assert.equal(target.metadataIncomplete, false);
  const next = await resolveMediaMetadata(parseStremioId('series', `${id}:1:2002`), '', config.tmdbApiBase, config);
  assert.equal(next.episodeTitle, 'Episode 2002');
  assert.equal((await fetchNuvioMeta('series', id, config, { season: 1, episode: 2001 })).videos.length, 1);
});

test('end-to-end: IMDb ID without a TMDB key reaches MovieMaster and returns verified HLS', async (t) => {
  let base = '';
  const fixtureServer = await fixture(t, (url, _req, res) => {
    if (url.pathname === `/${LOCALE}/meta/movie/tt0816692.json`) return { data: { meta: MOVIE } };
    if (url.pathname === '/meta/movie/tt0816692.json') return { data: { meta: ORIGINAL } };
    if (url.pathname === '/e/movie/157336') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<script>window.PM_UI="fixture-ui"</script>');
      return null;
    }
    if (url.pathname === '/servers') return { data: { servers: [{ id: 'one', lang: 'LAT' }] } };
    if (url.pathname === '/video') return { data: { url: `${base}/cdn/master.m3u8`, type: 'application/vnd.apple.mpegurl', lang: 'LAT' } };
    if (url.pathname === '/cdn/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
      return null;
    }
    return null;
  });
  base = fixtureServer.base;
  const config = keyless(base, {
    movieMasterDemoUrl: base,
    movieMasterApiUrl: base,
    movieMasterMaxServerLookups: 1,
    verifyStreams: true,
    providerTimeoutMs: 8000,
  });
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  config.enableMovieMaster = true;
  const result = await resolveAllStreams(parseStremioId('movie', MOVIE.id), config, { bypassCache: true });
  assert.deepEqual(result.meta.titles, ['Interestelar', 'Interstellar']);
  assert.equal(result.diagnostics.verifiedCandidates, 1);
  assert.equal(result.streams[0].url, `${base}/cdn/master.m3u8`);
  for (const path of ['/e/movie/157336', '/servers', '/video', '/cdn/master.m3u8']) {
    assert.ok(fixtureServer.requests.includes(path), `expected local request to ${path}`);
  }
});

test('personal locale changes internal stream lookups, not the manifest or public routes', async (t) => {
  const { base, requests } = await fixture(t, (url) => {
    if (url.pathname.endsWith('/meta/movie/tt0816692.json') && url.pathname.startsWith('/%7B')) {
      return { data: { meta: { ...MOVIE, name: url.pathname.includes('es-ES') ? 'Interestelar (ES)' : 'Interestelar (MX)' } } };
    }
    if (url.pathname === '/meta/movie/tt0816692.json') return { data: { meta: ORIGINAL } };
    return null;
  });
  const config = keyless(base);
  for (const key of Object.keys(config)) if (key.startsWith('enable')) config[key] = false;
  const appBase = await startApp(t, config);
  const pref = encodeUserConfig({ lang: 'es-ES', region: 'MX', types: ['series'], cats: ['netflix', 'apple'] });
  for (const url of [`${appBase}/manifest.json`, `${appBase}/${pref}/manifest.json`]) {
    const manifest = await (await fetch(url)).json();
    assert.deepEqual(manifest.resources, ['stream']);
    assert.deepEqual(manifest.types, ['movie', 'series']);
    assert.deepEqual(manifest.catalogs, []);
  }
  for (const url of [`${appBase}/stream/movie/tt0816692.json`, `${appBase}/${pref}/stream/movie/tt0816692.json`]) {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { streams: [] });
  }
  assert.ok(requests.includes(`/${LOCALE}/meta/movie/tt0816692.json`));
  assert.ok(requests.includes(`/${encodeURIComponent(JSON.stringify({ language: 'es-ES', region: 'MX' }))}/meta/movie/tt0816692.json`));
  assert.equal((await fetch(`${appBase}/${pref}/catalog/series/mh-netflix.json`)).status, 404);
});
