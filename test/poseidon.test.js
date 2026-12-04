import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  parsePoseidonNextData,
  parsePoseidonSearch,
  pickPoseidonResult,
  poseidonEpisodePath,
  poseidonLanguage,
  poseidonVideos,
  resolvePoseidonEmbed,
  resolvePoseidonStreams,
} from '../src/providers/poseidon.js';

const nextHtml = (data) =>
  `<html><head></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;

// Local fixture for the PoseidonHD site (search / detail / player / r.php).
// External embed hosts are mocked separately via globalThis.fetch.
async function fixture(t, { searchHtml = '', movieVideos = null, episodeVideos = null, player = null, rphpLocation = null } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    requests.push(`${req.method} ${u.pathname}${u.search}`);
    if (u.pathname === '/search') return res.end(searchHtml);
    if (u.pathname === '/pelicula/27205/el-origen') {
      return res.end(nextHtml({ props: { pageProps: { thisMovie: { videos: movieVideos } } } }));
    }
    if (u.pathname === '/serie/1396/breaking-bad/temporada/1/episodio/2') {
      return res.end(nextHtml({ props: { pageProps: { episode: { videos: episodeVideos } } } }));
    }
    if (u.pathname === '/player.php') {
      const e = u.searchParams.get('e') || 'x';
      const value = typeof player === 'function' ? player(e) : player;
      return res.end(`<html><script>var url = '${value}'; const loadRedirect = () => {};</script></html>`);
    }
    if (u.pathname === '/r.php' && req.method === 'POST') {
      if (rphpLocation) {
        res.writeHead(302, { location: rphpLocation });
        return res.end();
      }
      return res.end('https://streamwish.to/e/from-rphp');
    }
    return res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return { config: { poseidonBaseUrl: base }, requests, base };
}

// Mock external embed hosts so the shared host extractors yield a direct stream.
function mockEmbedHosts(t, base, { kind = 'direct' } = {}) {
  const calls = [];
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const addr = new URL(url);
    if (addr.origin === base) return nativeFetch(url, options);
    calls.push(addr.href);
    const id = addr.pathname.split('/').pop() || 'x';
    if (kind === 'direct') {
      // var url already points at a direct HLS master; no external fetch happens.
      return Promise.resolve(new Response('', { status: 200 }));
    }
    // streamwish-style page with a keyed media URL the extractor can parse.
    return Promise.resolve(
      new Response(`<html><script>var player = { file: "https://cdn.test/${id}/master.m3u8", type: "hls" };</script></html>`, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
  });
  return calls;
}

const searchHtml = `
  <div>
    <a href="/pelicula/27205/el-origen" title="El Origen">El Origen</a>
    <a href="/pelicula/603/matrix" title="Matrix">Matrix</a>
    <a href="/serie/1396/breaking-bad" title="Breaking Bad">Breaking Bad</a>
    <a href="/serie/9999/otra-serie" title="Otra Serie">Otra Serie</a>
  </div>`;

test('poseidonLanguage maps audio keys to LAT / CAST / SUB', () => {
  assert.equal(poseidonLanguage('latino'), 'LAT');
  assert.equal(poseidonLanguage('Latino'), 'LAT');
  assert.equal(poseidonLanguage('spanish'), 'CAST');
  assert.equal(poseidonLanguage('castellano'), 'CAST');
  assert.equal(poseidonLanguage('español'), 'CAST');
  assert.equal(poseidonLanguage('english'), 'SUB');
  assert.equal(poseidonLanguage('inglés'), 'SUB');
  assert.equal(poseidonLanguage('subtitulado'), 'SUB');
});

test('parsePoseidonSearch extracts detail links with TMDB ids and types', () => {
  const results = parsePoseidonSearch(searchHtml, 'https://www.poseidonhd2.co');
  assert.equal(results.length, 4);
  assert.deepEqual(results[0], {
    type: 'movie',
    tmdbId: '27205',
    slug: 'el-origen',
    url: 'https://www.poseidonhd2.co/pelicula/27205/el-origen',
    title: 'El Origen',
  });
  assert.equal(results[2].type, 'series');
  assert.equal(results[2].tmdbId, '1396');
});

test('pickPoseidonResult prefers an exact TMDB id match over title', () => {
  const results = parsePoseidonSearch(searchHtml, 'https://x.test');
  const movie = pickPoseidonResult(results, { type: 'movie', tmdbId: '603', title: 'El Origen' });
  assert.equal(movie.tmdbId, '603'); // id wins even though title says Origen
  const series = pickPoseidonResult(results, { type: 'series', tmdbId: '1396', title: 'Breaking Bad' });
  assert.equal(series.slug, 'breaking-bad');
  // No id match and a weak title → null.
  assert.equal(pickPoseidonResult(results, { type: 'movie', tmdbId: '111', title: 'Nonexistent Film' }), null);
});

test('poseidonEpisodePath builds /serie/{id}/{slug}/temporada/{s}/episodio/{e}', () => {
  assert.equal(
    poseidonEpisodePath('https://www.poseidonhd2.co/serie/1396/breaking-bad', 1, 2),
    'https://www.poseidonhd2.co/serie/1396/breaking-bad/temporada/1/episodio/2',
  );
});

test('parsePoseidonNextData + poseidonVideos read the per-language video map', () => {
  const data = parsePoseidonNextData(nextHtml({ props: { pageProps: { thisMovie: { videos: { latino: [{ result: 'u' }] } } } } }));
  assert.deepEqual(poseidonVideos(data, 'movie'), { latino: [{ result: 'u' }] });
  assert.equal(poseidonVideos(data, 'series'), null);
  assert.equal(parsePoseidonNextData('<html>no script</html>'), null);
  assert.equal(parsePoseidonNextData('<script id="__NEXT_DATA__" type="application/json">{bad json</script>'), null);
});

test('resolvePoseidonEmbed passes absolute embeds and resolves player.php var url', async (t) => {
  const { base } = await fixture(t, { player: () => 'https://streamwish.to/e/abc123' });
  // Direct embed URL passes straight through (no fetch).
  assert.equal(await resolvePoseidonEmbed('https://voe.sx/e/xyz', base), 'https://voe.sx/e/xyz');
  // player.php → var url.
  assert.equal(await resolvePoseidonEmbed(`${base}/player.php?e=abc123`, base), 'https://streamwish.to/e/abc123');
});

test('resolvePoseidonEmbed POSTs a relative token to r.php and reads the returned URL', async (t) => {
  // r.php returns the real embed URL in the body (hermetic: no external redirect).
  const { base } = await fixture(t, { player: () => 'relative-token-123' });
  const real = await resolvePoseidonEmbed(`${base}/player.php?e=tok`, base);
  assert.equal(real, 'https://streamwish.to/e/from-rphp');
});

test('resolvePoseidonStreams resolves a movie across LAT/CAST/SUB with direct HLS', async (t) => {
  const movieVideos = {
    latino: [{ result: '', cyberlocker: 'streamwish', quality: '1080p' }],
    spanish: [{ result: '', cyberlocker: 'voe', quality: '720p' }],
    english: [{ result: '', cyberlocker: 'streamtape', quality: 'HD' }],
  };
  const { config, base } = await fixture(t, { searchHtml, movieVideos, player: (e) => `https://cdn.test/${e}/master.m3u8` });
  // Point each language's player at a distinct direct HLS master.
  movieVideos.latino[0].result = `${base}/player.php?e=lat`;
  movieVideos.spanish[0].result = `${base}/player.php?e=cast`;
  movieVideos.english[0].result = `${base}/player.php?e=sub`;
  mockEmbedHosts(t, base, { kind: 'direct' });

  const streams = await resolvePoseidonStreams({ type: 'movie', tmdbId: '27205', title: 'El Origen', originalTitle: 'Inception' }, config);
  assert.equal(streams.length, 3);
  assert.ok(streams.every((s) => s.provider === 'PoseidonHD'));
  const byLang = Object.fromEntries(streams.map((s) => [s.language, s]));
  assert.equal(byLang.LAT.url, 'https://cdn.test/lat/master.m3u8');
  assert.equal(byLang.CAST.url, 'https://cdn.test/cast/master.m3u8');
  assert.equal(byLang.SUB.url, 'https://cdn.test/sub/master.m3u8');
  assert.equal(byLang.LAT.format, 'hls');
});

test('resolvePoseidonStreams navigates to the exact series episode page', async (t) => {
  const episodeVideos = { latino: [{ result: '', cyberlocker: 'streamwish', quality: 'HD' }] };
  const { config, base, requests } = await fixture(t, { searchHtml, episodeVideos, player: (e) => `https://cdn.test/${e}/master.m3u8` });
  episodeVideos.latino[0].result = `${base}/player.php?e=s1e2`;
  mockEmbedHosts(t, base, { kind: 'direct' });

  const streams = await resolvePoseidonStreams(
    { type: 'series', tmdbId: '1396', title: 'Breaking Bad', season: 1, episode: 2 },
    config,
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].language, 'LAT');
  assert.equal(streams[0].url, 'https://cdn.test/s1e2/master.m3u8');
  assert.ok(requests.includes('GET /serie/1396/breaking-bad/temporada/1/episodio/2'));
});

test('resolvePoseidonStreams integrates the StreamWish host extractor', async (t) => {
  const movieVideos = { latino: [{ result: '', cyberlocker: 'streamwish', quality: 'HD' }] };
  const { config, base } = await fixture(t, { searchHtml, movieVideos, player: () => 'https://streamwish.to/e/lat99' });
  movieVideos.latino[0].result = `${base}/player.php?e=lat99`;
  const calls = mockEmbedHosts(t, base, { kind: 'streamwish' });

  const streams = await resolvePoseidonStreams({ type: 'movie', tmdbId: '27205', title: 'El Origen' }, config);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.test/lat99/master.m3u8');
  assert.equal(streams[0].language, 'LAT');
  assert.ok(calls.some((c) => c === 'https://streamwish.to/e/lat99'));
});

test('resolvePoseidonStreams returns [] when nothing matches the TMDB id/title', async (t) => {
  const { config, base } = await fixture(t, { searchHtml });
  mockEmbedHosts(t, base, { kind: 'direct' });
  const streams = await resolvePoseidonStreams({ type: 'movie', tmdbId: '123456', title: 'Totally Unknown Movie' }, config);
  assert.deepEqual(streams, []);
});

test('resolvePoseidonStreams rejects invalid media and incomplete episodes', async (t) => {
  const { config } = await fixture(t, {});
  assert.deepEqual(await resolvePoseidonStreams({ type: 'series', tmdbId: '1396', title: 'Breaking Bad', season: 1 }, config), []);
  assert.deepEqual(await resolvePoseidonStreams({ type: 'movie' }, config), []);
  assert.deepEqual(await resolvePoseidonStreams(null, config), []);
});
