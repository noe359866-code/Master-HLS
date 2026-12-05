import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  clearMovieboxCache,
  mapMovieboxStreams,
  pickMovieboxSubject,
  resolveMovieboxStreams,
  spanishDubKind,
} from '../src/providers/moviebox.js';

const JSON_HEADER = { 'Content-Type': 'application/json; charset=utf-8' };

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function origin(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

/* ------------------------------ search matching ------------------------------ */

test('pickMovieboxSubject prefers an exact original title and matches year', () => {
  const items = [
    { subjectId: 'dub', title: 'Inception [Hindi]', releaseDate: '2010-07-16' },
    { subjectId: 'orig', title: 'Inception', releaseDate: '2010-07-16' },
    { subjectId: 'other', title: 'Inception: The Cobol Job', releaseDate: '2010-01-01' },
  ];
  const match = pickMovieboxSubject(items, { title: 'Inception', year: 2010 });
  assert.equal(match.subjectId, 'orig');
  assert.equal(match.lang, 'Original');
});

test('pickMovieboxSubject matches the original English title when the localized title differs', () => {
  const items = [{ subjectId: 'orig', title: 'Inception', releaseDate: '2010-07-16' }];
  // Addon passes a Spanish (es-MX) title + the English original title.
  const match = pickMovieboxSubject(items, { title: 'Origen', originalTitle: 'Inception', year: 2010 });
  assert.equal(match.subjectId, 'orig');
});

test('pickMovieboxSubject falls back to a partial match and returns null when nothing fits', () => {
  const items = [{ id: 'x', title: 'Dune: Part Two', releaseDate: '2024-03-01', lanName: 'English' }];
  const match = pickMovieboxSubject(items, { title: 'Dune Part Two', year: 2024 });
  assert.equal(match.subjectId, 'x');
  assert.equal(match.lang, 'English');
  assert.equal(pickMovieboxSubject([], { title: 'Inception' }), null);
  assert.equal(pickMovieboxSubject([{ subjectId: 'z', title: 'Titanic' }], { title: 'Inception' }), null);
  assert.equal(pickMovieboxSubject([{ subjectId: 'z', title: 'Inception' }], {}), null);
});

/* ------------------------------ stream mapping ------------------------------ */

test('mapMovieboxStreams keeps 4K downloads first, dedups by resolution, tags SUB + subs', () => {
  const data = {
    downloads: [
      { url: 'https://cdn.example/dune/2160.mp4', resolution: 2160, format: 'mp4', size: 9_000_000_000 },
      { url: 'https://cdn.example/dune/1080.mp4', resolution: 1080, format: 'mp4' },
      { url: 'https://cdn.example/dune/vip.mp4', resolution: 4320, format: 'mp4', vipLocked: true },
    ],
    streams: [
      { url: 'https://cdn.example/dune/1080-play.mp4', resolutions: '1080', format: 'mp4' }, // dup resolution
      { url: 'https://cdn.example/dune/720.mp4', resolutions: '720', format: 'mp4' },
    ],
    captions: [
      { url: 'https://subs.example/en.vtt', lan: 'en' },
      { url: 'https://subs.example/es.vtt', lanName: 'Spanish' },
    ],
  };
  const streams = mapMovieboxStreams(data, { domain: 'https://mzfi.me' });
  assert.equal(streams.length, 3); // 2160, 1080 (download wins), 720 — vip + dup dropped
  assert.equal(streams[0].quality, '4K');
  assert.equal(streams[0].detectedHeight, 2160);
  assert.equal(streams[0].videoSize, 9_000_000_000);
  assert.ok(streams.every((s) => s.provider === 'MovieBox' && s.language === 'SUB'));
  assert.equal(streams[0].headers.Referer, 'https://mzfi.me/');
  assert.equal(streams[0].headers.Origin, 'https://mzfi.me');
  assert.equal(streams[0].subtitles.length, 2);
  assert.equal(streams[0].subtitles[1].lang, 'Spanish');
  assert.equal(streams[1].quality, '1080p');
  assert.equal(streams[1].url, 'https://cdn.example/dune/1080.mp4');
  assert.equal(streams[2].quality, '720p');
});

test('mapMovieboxStreams returns [] for empty/invalid data and skips non-media URLs', () => {
  assert.deepEqual(mapMovieboxStreams(null), []);
  assert.deepEqual(mapMovieboxStreams({ downloads: [], streams: [] }), []);
  const streams = mapMovieboxStreams({
    downloads: [{ url: 'https://cdn.example/page.html', resolution: 2160 }],
    streams: [{ url: 'https://cdn.example/movie.mp4', resolutions: '1080' }],
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].format, 'mp4');
});

/* ------------------------------ Spanish dubs ------------------------------ */

test('spanishDubKind classifies esla as LAT, es/Spanish as CAST, others as null', () => {
  assert.equal(spanishDubKind({ lanCode: 'esla', lanName: 'esla dub' }), 'LAT');
  assert.equal(spanishDubKind({ lanCode: 'es-419', lanName: 'Spanish Latino' }), 'LAT');
  assert.equal(spanishDubKind({ lanCode: 'es', lanName: 'Spanish dub' }), 'CAST');
  assert.equal(spanishDubKind({ lanCode: 'es-ES', lanName: 'Castellano' }), 'CAST');
  assert.equal(spanishDubKind({ lanCode: 'fr', lanName: 'French dub' }), null);
  assert.equal(spanishDubKind({ lanCode: 'ptbr', lanName: 'ptbr dub' }), null);
  assert.equal(spanishDubKind({ lanCode: 'hi', lanName: 'Hindi dub' }), null);
});

test('mapMovieboxStreams tags the variant language (LAT/CAST) on every stream', () => {
  const data = { downloads: [{ url: 'https://cdn.example/dub/720.mp4', resolution: 720, format: 'mp4' }] };
  const lat = mapMovieboxStreams(data, { domain: 'https://mzfi.me', language: 'LAT' });
  assert.equal(lat[0].language, 'LAT');
  assert.equal(lat[0].quality, '720p');
  const cast = mapMovieboxStreams(data, { language: 'CAST' });
  assert.equal(cast[0].language, 'CAST');
});

/* ------------------------------ resolver (integration) ------------------------------ */

function makeMovieboxServer({ token = 'test-token', items, downloads = [], streams = [], captions = [], failSearch = false, dubs = [], byDetailPath = {} } = {}) {
  let base = '';
  let sawSearch = null;
  const searches = [];
  let sawPlayQuery = null;
  const playQueries = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, base);
    const send = (obj, headers = {}) => {
      res.writeHead(200, { ...JSON_HEADER, ...headers });
      res.end(JSON.stringify(obj));
    };
    if (u.pathname === '/wefeed-h5api-bff/app/get-latest-app-pkgs') {
      send({}, { 'x-user': JSON.stringify({ token }) });
      return;
    }
    if (u.pathname === '/wefeed-h5api-bff/media-player/get-domain') {
      send({ code: 0, data: base });
      return;
    }
    if (u.pathname === '/wefeed-h5api-bff/subject/search') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        sawSearch = { body: JSON.parse(body || '{}'), auth: req.headers.authorization || '' };
        searches.push(sawSearch.body.keyword);
        if (failSearch) {
          res.writeHead(403, JSON_HEADER);
          res.end(JSON.stringify({ code: 1, message: 'forbidden' }));
          return;
        }
        send({ code: 0, data: { items } });
      });
      return;
    }
    if (u.pathname === '/wefeed-h5-bff/web/post/list/subject') {
      send({ code: 0, data: { items: [{ subject: { detailPath: 'inception-abc123' } }] } });
      return;
    }
    if (u.pathname === '/wefeed-h5api-bff/detail') {
      send({ code: 0, data: { subject: { subjectId: '999', dubs } } });
      return;
    }
    if (u.pathname === '/wefeed-h5api-bff/subject/download') {
      sawPlayQuery = u.searchParams;
      playQueries.push({ endpoint: 'download', subjectId: u.searchParams.get('subjectId'), detailPath: u.searchParams.get('detailPath'), referer: req.headers.referer || '' });
      const variant = byDetailPath[u.searchParams.get('detailPath')];
      send({ code: 0, data: { downloads: variant ? variant.downloads || [] : downloads, captions: variant ? variant.captions || [] : captions } });
      return;
    }
    if (u.pathname === '/wefeed-h5api-bff/subject/play') {
      playQueries.push({ endpoint: 'play', subjectId: u.searchParams.get('subjectId'), detailPath: u.searchParams.get('detailPath'), referer: req.headers.referer || '' });
      const variant = byDetailPath[u.searchParams.get('detailPath')];
      send({ code: 0, data: { streams: variant ? variant.streams || [] : streams } });
      return;
    }
    res.writeHead(404).end();
  });
  return {
    server,
    setBase: (b) => (base = b),
    getSearch: () => sawSearch,
    getSearches: () => searches,
    getPlayQuery: () => sawPlayQuery,
    getPlayQueries: () => playQueries,
  };
}

test('resolveMovieboxStreams runs the full flow and surfaces a 4K SUB stream', async (t) => {
  clearMovieboxCache();
  const mock = makeMovieboxServer({
    items: [{ subjectId: '999', title: 'Inception', releaseDate: '2010-07-16' }],
    downloads: [{ url: 'https://cdn.example/inception/2160.mp4', resolution: 2160, format: 'mp4', size: 8_000_000_000 }],
    streams: [{ url: 'https://cdn.example/inception/1080.mp4', resolutions: '1080', format: 'mp4' }],
    captions: [{ url: 'https://subs.example/en.vtt', lan: 'en' }],
  });
  await listen(mock.server);
  t.after(() => mock.server.close());
  const base = origin(mock.server);
  mock.setBase(base);

  const streams = await resolveMovieboxStreams(
    { type: 'movie', title: 'Inception', year: 2010 },
    { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, providerTimeoutMs: 5000 },
  );

  const search = mock.getSearch();
  assert.equal(search.body.keyword, 'Inception');
  assert.equal(search.body.subjectType, 1);
  assert.equal(search.auth, 'Bearer test-token');
  const q = mock.getPlayQuery();
  assert.equal(q.get('subjectId'), '999');
  assert.equal(q.get('detailPath'), 'inception-abc123');

  assert.equal(streams.length, 2);
  assert.equal(streams[0].quality, '4K');
  assert.equal(streams[0].language, 'SUB');
  assert.equal(streams[0].provider, 'MovieBox');
  assert.equal(streams[0].subtitles.length, 1);
  assert.equal(streams[1].quality, '1080p');
});

test('resolveMovieboxStreams surfaces Español Latino (LAT) + Castellano (CAST) dubs alongside the original', async (t) => {
  clearMovieboxCache();
  const mock = makeMovieboxServer({
    items: [{ subjectId: '999', title: 'Inception', releaseDate: '2010-07-16' }],
    downloads: [{ url: 'https://cdn.example/inception/2160.mp4', resolution: 2160, format: 'mp4' }],
    captions: [{ url: 'https://subs.example/en.vtt', lan: 'en' }],
    dubs: [
      { type: 0, original: true, lanCode: 'en', lanName: 'Original Audio', subjectId: '999', detailPath: 'inception-abc123' },
      { type: 0, lanCode: 'esla', lanName: 'esla dub', subjectId: 'lat-id', detailPath: 'inception-lat' },
      { type: 0, lanCode: 'es', lanName: 'Spanish dub', subjectId: 'cast-id', detailPath: 'inception-cast' },
      { type: 0, lanCode: 'fr', lanName: 'French dub', subjectId: 'fr-id', detailPath: 'inception-fr' },
      { type: 1, lanCode: 'es', lanName: 'Spanish subs', subjectId: 'sub-id', detailPath: 'inception-sub' },
    ],
    byDetailPath: {
      'inception-lat': { downloads: [{ url: 'https://cdn.example/inception/lat-720.mp4', resolution: 720, format: 'mp4' }] },
      'inception-cast': { downloads: [{ url: 'https://cdn.example/inception/cast-720.mp4', resolution: 720, format: 'mp4' }] },
    },
  });
  await listen(mock.server);
  t.after(() => mock.server.close());
  const base = origin(mock.server);
  mock.setBase(base);

  const streams = await resolveMovieboxStreams(
    { type: 'movie', title: 'Origen', originalTitle: 'Inception', year: 2010 },
    { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, providerTimeoutMs: 5000 },
  );

  const langs = streams.map((s) => s.language);
  assert.ok(langs.includes('SUB'), 'original SUB present');
  assert.ok(langs.includes('LAT'), 'Latino dub present');
  assert.ok(langs.includes('CAST'), 'Castellano dub present');
  assert.ok(!langs.includes('fr'), 'French dub not surfaced');
  const lat = streams.find((s) => s.language === 'LAT');
  assert.equal(lat.url, 'https://cdn.example/inception/lat-720.mp4');
  assert.equal(lat.quality, '720p');
  // Spanish dubs carry the aggregated (original) captions.
  assert.ok(lat.subtitles.some((s) => s.lang === 'en'));
  // Each dub variant must be queried with its OWN detailPath referer.
  const latQuery = mock.getPlayQueries().find((q) => q.subjectId === 'lat-id');
  assert.equal(latQuery.detailPath, 'inception-lat');
  assert.ok(latQuery.referer.includes('inception-lat'));
});

test('resolveMovieboxStreams with movieboxSpanish=false keeps only the original SUB', async (t) => {
  clearMovieboxCache();
  const mock = makeMovieboxServer({
    items: [{ subjectId: '999', title: 'Inception', releaseDate: '2010-07-16' }],
    downloads: [{ url: 'https://cdn.example/inception/2160.mp4', resolution: 2160, format: 'mp4' }],
    dubs: [{ type: 0, lanCode: 'esla', lanName: 'esla dub', subjectId: 'lat-id', detailPath: 'inception-lat' }],
    byDetailPath: { 'inception-lat': { downloads: [{ url: 'https://cdn.example/inception/lat-720.mp4', resolution: 720, format: 'mp4' }] } },
  });
  await listen(mock.server);
  t.after(() => mock.server.close());
  const base = origin(mock.server);
  mock.setBase(base);

  const streams = await resolveMovieboxStreams(
    { type: 'movie', title: 'Inception', year: 2010 },
    { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, movieboxSpanish: false, providerTimeoutMs: 5000 },
  );
  assert.ok(streams.every((s) => s.language === 'SUB'));
  assert.ok(streams.some((s) => s.quality === '4K'));
});

test('resolveMovieboxStreams searches the original English title first for a localized title', async (t) => {
  clearMovieboxCache();
  const mock = makeMovieboxServer({
    items: [{ subjectId: '999', title: 'Inception', releaseDate: '2010-07-16' }],
    downloads: [{ url: 'https://cdn.example/inception/2160.mp4', resolution: 2160, format: 'mp4' }],
  });
  await listen(mock.server);
  t.after(() => mock.server.close());
  const base = origin(mock.server);
  mock.setBase(base);

  const streams = await resolveMovieboxStreams(
    { type: 'movie', title: 'Origen', originalTitle: 'Inception', year: 2010 },
    { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(mock.getSearches()[0], 'Inception'); // original title tried first
  assert.equal(streams.length, 1);
  assert.equal(streams[0].quality, '4K');
});

test('resolveMovieboxStreams handles series (se/ep) and returns [] on no match / failure', async (t) => {
  clearMovieboxCache();
  const mock = makeMovieboxServer({
    items: [{ subjectId: '555', title: 'Breaking Bad', releaseDate: '2008-01-20' }],
    downloads: [{ url: 'https://cdn.example/bb/s1e2.mp4', resolution: 1080, format: 'mp4' }],
  });
  await listen(mock.server);
  t.after(() => mock.server.close());
  const base = origin(mock.server);
  mock.setBase(base);

  const streams = await resolveMovieboxStreams(
    { type: 'series', title: 'Breaking Bad', season: 1, episode: 2 },
    { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(mock.getSearch().body.subjectType, 2);
  assert.equal(mock.getPlayQuery().get('se'), '1');
  assert.equal(mock.getPlayQuery().get('ep'), '2');
  assert.equal(streams.length, 1);
  assert.equal(streams[0].quality, '1080p');

  // Series without episode -> cannot resolve.
  assert.deepEqual(
    await resolveMovieboxStreams({ type: 'series', title: 'Breaking Bad', season: 1 }, { movieboxH5ApiUrl: base }),
    [],
  );
  // No title -> cannot resolve.
  assert.deepEqual(await resolveMovieboxStreams({ type: 'movie' }, { movieboxH5ApiUrl: base }), []);
});

test('resolveMovieboxStreams returns [] when search fails or yields no usable item', async (t) => {
  clearMovieboxCache();
  const mock = makeMovieboxServer({ items: [], failSearch: true });
  await listen(mock.server);
  t.after(() => mock.server.close());
  const base = origin(mock.server);
  mock.setBase(base);

  assert.deepEqual(
    await resolveMovieboxStreams({ type: 'movie', title: 'Inception' }, { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, providerTimeoutMs: 5000 }),
    [],
  );
});

test('MovieBox does not cache empty token across transient token fetch failures', async (t) => {
  clearMovieboxCache();
  let pkgCalls = 0;
  let seenAuth = '';
  let base = '';
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/wefeed-h5api-bff/app/get-latest-app-pkgs') {
      pkgCalls++;
      if (pkgCalls === 1) return res.writeHead(500).end();
      res.writeHead(200, { 'Content-Type': 'application/json', 'x-user': JSON.stringify({ token: 'tok_recovered' }) });
      return res.end('{}');
    }
    if (u.pathname === '/wefeed-h5api-bff/media-player/get-domain') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: base }));
    }
    if (u.pathname === '/wefeed-h5api-bff/subject/search') {
      seenAuth = req.headers.authorization || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: { items: [{ subjectId: '999', title: 'Inception', releaseDate: '2010-07-16' }] } }));
    }
    if (u.pathname === '/wefeed-h5-bff/web/post/list/subject') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: { items: [{ subject: { detailPath: 'inception' } }] } }));
    }
    if (u.pathname === '/wefeed-h5api-bff/detail') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: { subject: { dubs: [] } } }));
    }
    if (u.pathname === '/wefeed-h5api-bff/subject/download') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: { downloads: [{ url: 'https://cdn.example/inception/1080.mp4', resolution: 1080, format: 'mp4' }] } }));
    }
    if (u.pathname === '/wefeed-h5api-bff/subject/play') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: { streams: [] } }));
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  await resolveMovieboxStreams({ type: 'movie', title: 'Inception', year: 2010 }, { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, providerTimeoutMs: 5000 });
  const streams = await resolveMovieboxStreams({ type: 'movie', title: 'Inception', year: 2010 }, { movieboxH5ApiUrl: base, movieboxDetailApiUrl: base, providerTimeoutMs: 5000 });
  assert.equal(pkgCalls, 2);
  assert.equal(seenAuth, 'Bearer tok_recovered');
  assert.equal(streams.length, 1);
});
