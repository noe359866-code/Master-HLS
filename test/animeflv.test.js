import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  analyzeTitle,
  parseAnimeFLVEpisodes,
  parseAnimeFLVSearch,
  parseAnimeFLVServers,
  resolveAnimeFLVStreams,
} from '../src/providers/animeflv.js';

const card = (slug, title, type) =>
  `<li><article><a href="/anime/${slug}"><figure><img src="/cover.jpg" alt="${title}"></figure>` +
  `<div><span class="Type">${type}</span><h3 class="Title">${title}</h3></div></a></article></li>`;

const SEARCH = {
  shingeki: [
    card('shingeki-no-kyojin', 'Shingeki no Kyojin', 'Anime'),
    card('shingeki-no-kyojin-season-2', 'Shingeki no Kyojin Season 2', 'Anime'),
    card('shingeki-no-kyojin-cronicle', 'Shingeki no Kyojin: Chronicle', 'Película'),
  ],
  overlord: [card('overlord', 'Overlord', 'Anime'), card('overlord-ii', 'Overlord II', 'Anime')],
  steins: [card('steins-gate', 'Steins;Gate', 'Anime'), card('steins-gate-0', 'Steins;Gate 0', 'Anime')],
};

async function withFixture(t) {
  const requests = [];
  const external = [];
  let base = '';

  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, base);
    requests.push(pathname);
    const html = (body) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
    const player = (name, file) => html(`<script>var sources = [{"file":"${base}/cdn/${file}","label":"1080p"}];</script>`);

    if (pathname === '/browse') {
      const query = (searchParams.get('q') || '').toLowerCase();
      const cards = ['shingeki', 'attack'].some((word) => query.includes(word))
        ? SEARCH.shingeki
        : query.includes('overlord')
          ? SEARCH.overlord
          : query.includes('steins')
            ? SEARCH.steins
            : null;
      return cards ? html(`<ul>${cards.join('')}</ul>`) : res.writeHead(404).end();
    }

    // Anime pages: `var episodes` lists the available episode numbers.
    const episodes = {
      '/anime/shingeki-no-kyojin': '[[1,101],[2,102]]',
      '/anime/shingeki-no-kyojin-season-2': '[[1,201],[2,202]]',
      '/anime/shingeki-no-kyojin-cronicle': '[[1,301]]',
      '/anime/overlord': '[[1,400]]',
      '/anime/overlord-ii': '[[1,401]]',
      '/anime/steins-gate': '[[1,502]]',
      '/anime/steins-gate-0': '[[1,501]]',
    };
    if (episodes[pathname]) {
      return html(`<script>var anime_info = ["slug","Title","Anime",null];\nvar episodes = ${episodes[pathname]};</script>`);
    }

    // Episode pages: `var videos` maps SUB (Japanese + subs) and DUB (Latino).
    if (pathname === '/ver/shingeki-no-kyojin-1') {
      return html(`<script>var videos = {"SUB":[
        {"title":"Uqload","url":"${base}/uqload/download-1","code":"${base}/uqload/embed-1.html"},
        {"title":"Mega","url":"https://mega.nz/#!abc","code":"https://mega.nz/embed#!abc"}
      ],"DUB":[
        {"title":"YourUpload","url":"https://www.yourupload.com/download/1","code":"${base}/yourupload/embed-1"}
      ]};</script>`);
    }
    if (pathname === '/ver/shingeki-no-kyojin-season-2-1') {
      return html(`<script>var videos = {"SUB":[{"title":"Uqload","code":"${base}/uqload/embed-s2.html"}]};</script>`);
    }
    if (pathname === '/ver/shingeki-no-kyojin-cronicle-1') {
      return html(`<script>var videos = {"SUB":[{"title":"Uqload","code":"${base}/uqload/embed-movie.html"}]};</script>`);
    }
    if (pathname === '/ver/overlord-ii-1') {
      return html(`<script>var videos = {"SUB":[{"title":"Uqload","code":"${base}/uqload/embed-overlord2.html"}]};</script>`);
    }
    if (pathname === '/ver/steins-gate-1') {
      return html(`<script>var videos = {"SUB":[{"title":"Uqload","code":"${base}/uqload/embed-steins.html"}]};</script>`);
    }
    if (pathname === '/ver/steins-gate-0-1') {
      return html(`<script>var videos = {"SUB":[{"title":"Uqload","code":"${base}/uqload/embed-steins0.html"}]};</script>`);
    }

    // Third-party players (served locally so the suite never touches the network).
    if (pathname === '/uqload/embed-1.html') return player('Uqload', 'sub-1080.m3u8');
    if (pathname === '/uqload/embed-s2.html') return player('Uqload', 's2.m3u8');
    if (pathname === '/uqload/embed-movie.html') return player('Uqload', 'movie.m3u8');
    if (pathname === '/uqload/embed-overlord2.html') return player('Uqload', 'overlord2.m3u8');
    if (pathname === '/uqload/embed-steins.html') return player('Uqload', 'steins.m3u8');
    if (pathname === '/uqload/embed-steins0.html') return player('Uqload', 'steins0.m3u8');
    if (pathname === '/yourupload/embed-1') {
      return html(`<html><head><meta property="og:video" content="${base}/cdn/dub.mp4"></head></html>`);
    }

    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;

  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, init) => {
    const url = new URL(input);
    if (url.hostname !== '127.0.0.1') {
      external.push(url.host);
      throw new Error(`Unexpected external request: ${url.host}`);
    }
    return fetchLocal(input, init);
  });

  return { base, requests, external, config: { animeflvBaseUrl: base, providerTimeoutMs: 5000 } };
}

const attackOnTitan = {
  type: 'series',
  title: 'Attack on Titan',
  originalTitle: 'Shingeki no Kyojin',
  titles: ['Attack on Titan', 'Shingeki no Kyojin'],
  year: 2013,
};

test('analyzeTitle separates the base title from explicit and soft season markers', () => {
  assert.deepEqual(analyzeTitle('Shingeki no Kyojin Season 2'), {
    base: 'shingeki no kyojin',
    season: 2,
    softSeason: null,
    year: null,
  });
  assert.deepEqual(analyzeTitle('Haikyuu!! 2nd Season'), {
    base: 'haikyuu',
    season: 2,
    softSeason: null,
    year: null,
  });
  assert.deepEqual(analyzeTitle('KonoSubarashii Sekai ni Shukufuku wo! 2'), {
    base: 'konosubarashii sekai ni shukufuku wo',
    season: null,
    softSeason: 2,
    year: null,
  });
  assert.deepEqual(analyzeTitle('Overlord II'), { base: 'overlord', season: null, softSeason: 2, year: null });
  assert.deepEqual(analyzeTitle('Steins;Gate 0'), { base: 'steins gate', season: null, softSeason: 0, year: null });

  // A trailing number or roman numeral alone is not a season.
  assert.equal(analyzeTitle('Kaiju No. 8').season, null);
  assert.equal(analyzeTitle('Lupin III').season, null);
  assert.equal(analyzeTitle('Attack on Titan: The Final Season').season, null);
  assert.deepEqual(analyzeTitle('Rurouni Kenshin (2023)'), {
    base: 'rurouni kenshin',
    season: null,
    softSeason: null,
    year: 2023,
  });
});

test('AnimeFLV page parsers read search cards, episode lists and server groups', () => {
  const results = parseAnimeFLVSearch(`<ul>${SEARCH.shingeki.join('')}</ul>`);
  assert.deepEqual(results, [
    { slug: 'shingeki-no-kyojin', title: 'Shingeki no Kyojin', type: 'Anime' },
    { slug: 'shingeki-no-kyojin-season-2', title: 'Shingeki no Kyojin Season 2', type: 'Anime' },
    { slug: 'shingeki-no-kyojin-cronicle', title: 'Shingeki no Kyojin: Chronicle', type: 'Película' },
  ]);

  assert.deepEqual(parseAnimeFLVEpisodes('<script>var episodes = [[1,101],[2,102]];</script>'), [1, 2]);
  assert.deepEqual(parseAnimeFLVEpisodes('<script>var episodes = [[1,101],[2,102]];</script>'), [1, 2]);
  assert.deepEqual(parseAnimeFLVEpisodes('<html>sin datos</html>'), []);

  const servers = parseAnimeFLVServers(
    '<script>var videos = {"SUB":[{"title":"Okru","url":"https://ok.ru/video/1","code":"//ok.ru/videoembed/1"}],' +
      '"DUB":[{"title":"YourUpload","url":"https://www.yourupload.com/download/1","code":"https://www.yourupload.com/embed/1"}]};</script>',
  );
  assert.deepEqual(servers, [
    { name: 'Okru', code: '//ok.ru/videoembed/1', url: 'https://ok.ru/video/1', language: 'Subtitulado' },
    {
      name: 'YourUpload',
      code: 'https://www.yourupload.com/embed/1',
      url: 'https://www.yourupload.com/download/1',
      language: 'Latino',
    },
  ]);
  assert.deepEqual(parseAnimeFLVServers('<script>var videos = {"SUB":</script>'), []);
});

test('resolveAnimeFLVStreams resolves SUB and DUB servers of the exact episode', async (t) => {
  const { base, external, config } = await withFixture(t);

  const streams = await resolveAnimeFLVStreams({ ...attackOnTitan, season: 1, episode: 1 }, config);

  assert.deepEqual(streams.map((stream) => stream.url).sort(), [`${base}/cdn/dub.mp4`, `${base}/cdn/sub-1080.m3u8`]);
  assert.ok(streams.every((stream) => stream.provider === 'AnimeFLV'));

  const sub = streams.find((stream) => stream.format === 'hls');
  assert.equal(sub.language, 'Subtitulado');
  assert.equal(sub.host, 'Uqload');
  assert.equal(sub.headers.Referer, `${base}/`);

  const dub = streams.find((stream) => stream.format === 'mp4');
  assert.equal(dub.language, 'Latino');
  assert.equal(dub.host, 'YourUpload');
  assert.equal(dub.headers.Referer, 'https://yourupload.com/');

  // Mega is never requested: it cannot yield a direct HLS/MP4/MKV file.
  assert.deepEqual(external, []);
});

test('resolveAnimeFLVStreams opens the entry of the requested season, never a neighbouring one', async (t) => {
  const { base, requests, config } = await withFixture(t);

  const season2 = await resolveAnimeFLVStreams({ ...attackOnTitan, season: 2, episode: 1 }, config);
  assert.deepEqual(season2.map((stream) => stream.url), [`${base}/cdn/s2.m3u8`]);
  assert.ok(requests.includes('/ver/shingeki-no-kyojin-season-2-1'));
  assert.ok(!requests.includes('/ver/shingeki-no-kyojin-1'));

  // A trailing roman numeral is a season marker only when that season is requested.
  const overlord = await resolveAnimeFLVStreams(
    { type: 'series', title: 'Overlord', titles: ['Overlord'], season: 2, episode: 1 },
    config,
  );
  assert.deepEqual(overlord.map((stream) => stream.url), [`${base}/cdn/overlord2.m3u8`]);

  // No entry for the requested season: return nothing instead of another season.
  requests.length = 0;
  assert.deepEqual(await resolveAnimeFLVStreams({ ...attackOnTitan, season: 3, episode: 1 }, config), []);
  assert.ok(!requests.some((path) => path.startsWith('/ver/') || path.startsWith('/anime/')));
});

test('resolveAnimeFLVStreams keeps separate shows apart by the marker in their own title', async (t) => {
  const { base, config } = await withFixture(t);

  const zero = await resolveAnimeFLVStreams(
    { type: 'series', title: 'Steins;Gate 0', titles: ['Steins;Gate 0'], season: 1, episode: 1 },
    config,
  );
  assert.deepEqual(zero.map((stream) => stream.url), [`${base}/cdn/steins0.m3u8`]);

  const original = await resolveAnimeFLVStreams(
    { type: 'series', title: 'Steins;Gate', titles: ['Steins;Gate'], season: 1, episode: 1 },
    config,
  );
  assert.deepEqual(original.map((stream) => stream.url), [`${base}/cdn/steins.m3u8`]);
});

test('resolveAnimeFLVStreams uses the movie entry for movies and rejects missing episodes', async (t) => {
  const { base, requests, config } = await withFixture(t);

  const movie = await resolveAnimeFLVStreams(
    { type: 'movie', title: 'Shingeki no Kyojin: Chronicle', titles: ['Attack on Titan: Chronicle'], year: 2020 },
    config,
  );
  assert.deepEqual(movie.map((stream) => stream.url), [`${base}/cdn/movie.m3u8`]);
  assert.ok(requests.includes('/ver/shingeki-no-kyojin-cronicle-1'));

  // The episode is not in the entry's list: no player page is opened.
  requests.length = 0;
  assert.deepEqual(await resolveAnimeFLVStreams({ ...attackOnTitan, season: 1, episode: 5 }, config), []);
  assert.ok(!requests.some((path) => path.startsWith('/ver/')));

  // Specials (season 0) and unknown titles resolve to nothing.
  assert.deepEqual(await resolveAnimeFLVStreams({ ...attackOnTitan, season: 0, episode: 1 }, config), []);
  assert.deepEqual(
    await resolveAnimeFLVStreams({ type: 'series', title: 'No existe', titles: ['No existe'], season: 1, episode: 1 }, config),
    [],
  );
  assert.deepEqual(await resolveAnimeFLVStreams({ type: 'movie', title: 'tt0137523' }, config), []);
});
