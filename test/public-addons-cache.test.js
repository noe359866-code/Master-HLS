import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { clearCatalogCaches, resolveCatalog } from '../src/catalog.js';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { clearStreamCache, resolveAllStreams } from '../src/providers/index.js';
import './helpers/hosts.js';

async function serverFor(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

function json(res, data) {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

test('catalog, metadata and stream caches isolate Nuvio language, region and source without TMDB', async (t) => {
  clearCatalogCaches();
  clearStreamCache();
  const hits = { catalog: 0, meta: 0, provider: 0 };
  const source = (label) => (req, res) => {
    const path = new URL(req.url, 'http://fixture.test').pathname;
    const title = `Interestelar ${label} ${path.includes('es-ES') ? 'ES' : path.includes('region%22%3A%22MX') ? 'MX' : 'US'}`;
    const meta = { id: 'tt0816692', type: 'movie', name: title, releaseInfo: '2014' };
    if (path.includes('/catalog/movie/netflix-movies.json')) {
      hits.catalog++;
      return json(res, { metas: [meta] });
    }
    if (path.includes('/meta/movie/tt0816692.json')) {
      hits.meta++;
      return json(res, { meta });
    }
    res.writeHead(404).end();
  };
  const first = await serverFor(t, source('Uno'));
  const second = await serverFor(t, source('Dos'));
  const provider = await serverFor(t, (req, res) => {
    const url = new URL(req.url, 'http://fixture.test');
    hits.provider++;
    res.setHeader('Content-Type', 'text/html');
    if (url.searchParams.has('s')) {
      const query = url.searchParams.get('s');
      return res.end(`<section class="catalog-shell"><article class="p182-card"><a href="/film/"><h3>${query}</h3><div class="p182-card__meta"><span>2014</span></div></a></article></section>`);
    }
    if (url.pathname === '/film/') return res.end(`<article class="watch-page"><h1>Film</h1><section id="p182-theater"><iframe data-uvpi-src="${provider}/player/"></iframe></section></article>`);
    if (url.pathname === '/player/') return res.end('<video src="https://cdn.9bg.net/movie/video.mp4"></video>');
    res.writeHead(404).end();
  });
  const base = getBaseConfig({ NUVIO_BASE_URL: first, CINEMETA_BASE_URL: first, PELIS182_BASE_URL: provider });
  const config = { ...base, verifyStreams: false, tmdbApiKey: '' };
  for (const key of Object.keys(config)) if (key.startsWith('enable') && key !== 'enablePelis182' && key !== 'enableCatalogs') config[key] = false;
  const localeEs = { ...config, catalogLanguage: 'es-ES' };
  const regionMx = { ...config, catalogRegion: 'MX' };
  const originDos = { ...config, nuvioBase: second };
  const respaldoDos = { ...config, cinemetaBase: second };
  const catalog = { type: 'movie', id: 'mh-netflix' };
  assert.equal((await resolveCatalog(catalog, config)).metas[0].name, 'Interestelar Uno US');
  assert.equal((await resolveCatalog(catalog, localeEs)).metas[0].name, 'Interestelar Uno ES');
  assert.equal((await resolveCatalog(catalog, regionMx)).metas[0].name, 'Interestelar Uno MX');
  assert.equal((await resolveCatalog(catalog, originDos)).metas[0].name, 'Interestelar Dos US');
  assert.equal((await resolveCatalog(catalog, respaldoDos)).metas[0].name, 'Interestelar Uno US');
  assert.equal(hits.catalog, 5, 'Cinemeta origin is also part of the catalog cache key');
  assert.equal((await resolveCatalog(catalog, config)).metas[0].name, 'Interestelar Uno US');
  assert.equal(hits.catalog, 5, 'same locale and source should reuse the catalog cache');

  const target = parseStremioId('movie', 'tt0816692');
  const a = await resolveAllStreams(target, config);
  const cached = await resolveAllStreams(target, config);
  const b = await resolveAllStreams(target, localeEs);
  const c = await resolveAllStreams(target, regionMx);
  const d = await resolveAllStreams(target, originDos);
  const e = await resolveAllStreams(target, respaldoDos);
  assert.deepEqual([a, cached, b, c, d, e].map((r) => r.meta.title), [
    'Interestelar Uno US', 'Interestelar Uno US', 'Interestelar Uno ES',
    'Interestelar Uno MX', 'Interestelar Dos US', 'Interestelar Uno US',
  ]);
  assert.equal(e.meta.originalTitle, 'Interestelar Dos US');
  assert.deepEqual([a, cached, b, c, d, e].map((r) => r.diagnostics.cacheHit), [false, true, false, false, false, false]);
  assert.ok([a, cached, b, c, d, e].every((r) => r.streams.length === 1));
  assert.equal(hits.meta, 6, 'four localized Nuvio fichas plus two isolated Cinemeta originals');
  assert.equal(hits.provider, 15, 'the provider is not contacted on a stream-cache hit');
});
