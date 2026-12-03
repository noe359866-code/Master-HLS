import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { resolveFrikiSerieStreams } from '../src/providers/frikiserie.js';

async function fixture(t, { catalog, chapters }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/series') return res.end(`<script type="application/json" id="ng-state">${JSON.stringify({ 'data-info': catalog })}</script>`);
    if (req.url === '/assets/data/capitulos.json') return res.end(JSON.stringify({ capitulos: chapters }));
    return res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return { config: { frikiserieBaseUrl: `http://127.0.0.1:${server.address().port}` }, requests };
}

const initialD = { titulo: 'Initial D', slug: 'initial-d', tipo: 'serie', irAListaVideo: true, fecha: '1998' };
const media = { type: 'series', title: 'Initial D', year: 1998, season: 1, episode: 10 };

test('FrikiSeries matches the exact show, season and episode in the public index', async (t) => {
  const { config, requests } = await fixture(t, {
    catalog: [
      { ...initialD, slug: 'initial-d-remake', fecha: 2023 },
      { ...initialD, slug: 'compilacion', tipo: 'pelicula', irAListaVideo: false },
      initialD,
    ],
    chapters: [
      { serie: 'initial-d', temporada: 1, capitulo: 1, video: 'https://media.fixture.test/s1e1.mp4' },
      { serie: 'initial-d', temporada: 2, capitulo: 10, video: 'https://media.fixture.test/s2e10.mp4' },
      { serie: 'initial-d-remake', temporada: 1, capitulo: 10, video: 'https://media.fixture.test/remake.mp4' },
      { serie: 'initial-d', temporada: '1', capitulo: '10', video: 'https://ok.ru/video/1234' },
    ],
  });
  const calls = [];
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const addr = new URL(url);
    if (addr.origin === config.frikiserieBaseUrl) return nativeFetch(url, options);
    calls.push([addr.href, new Headers(options.headers).get('referer')]);
    const metadata = JSON.stringify({ flashvars: { metadata: { videos: [{ name: 'hd', url: 'https://media.fixture.test/s1e10.mp4' }] } } });
    return Promise.resolve(new Response(`<div data-module="OKVideo" data-options='${metadata}'></div>`));
  });
  const [stream] = await resolveFrikiSerieStreams(media, config);
  assert.equal(stream?.provider, 'FrikiSeries');
  assert.equal(stream?.language, 'LAT');
  assert.equal(stream?.url, 'https://media.fixture.test/s1e10.mp4');
  assert.deepEqual(calls, [['https://ok.ru/videoembed/1234', `${config.frikiserieBaseUrl}/lista-series/initial-d`]]);
  assert.deepEqual(await resolveFrikiSerieStreams({ ...media, episode: 3 }, config), []);
  assert.deepEqual(requests, ['/series', '/assets/data/capitulos.json']);
});

test('FrikiSeries does not use compilations, ambiguous titles or incomplete episodes', async (t) => {
  const { config, requests } = await fixture(t, {
    catalog: [initialD, { ...initialD, slug: 'another-show' }, { ...initialD, titulo: 'Compiled', slug: 'compiled', tipo: 'pelicula' }],
    chapters: [],
  });
  assert.deepEqual(await resolveFrikiSerieStreams({ ...media, episode: undefined }, config), []);
  assert.deepEqual(await resolveFrikiSerieStreams({ ...media, type: 'movie' }, config), []);
  assert.deepEqual(requests, []);
  assert.deepEqual(await resolveFrikiSerieStreams(media, config), []);
  assert.deepEqual(await resolveFrikiSerieStreams({ ...media, title: 'Compiled' }, config), []);
  assert.deepEqual(requests, ['/series']);
});
