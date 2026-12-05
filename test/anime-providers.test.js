import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  parseAnimeAV1Info,
  parseAnimeAV1Search,
  parseAnimeAV1Servers,
  resolveAnimeAV1Streams,
} from '../src/providers/animeav1.js';
import {
  parseHenaojaraEncryptedOptions,
  parseHenaojaraEpisodes,
  parseHenaojaraSearch,
  resolveHenaojaraStreams,
} from '../src/providers/henaojara.js';

function startMockServer(t, handler) {
  let origin = '';
  const server = http.createServer((req, res) => handler(req, res, origin));
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => server.close());
      origin = `http://127.0.0.1:${server.address().port}`;
      resolve(origin);
    });
  });
}

test('AnimeAV1 parses SvelteKit search/episode payloads and resolves DUB + SUB streams only', async (t) => {
  const origin = await startMockServer(t, (req, res, base) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/catalogo') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <article>
          <a href="/media/dandadan"><h3>Dan Da Dan</h3></a>
          <div class="text-xs">TV Anime</div>
        </article>
      `);
    }
    if (u.pathname === '/media/dandadan') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <script>
          kit.start(app, element, {
            node_ids: [0, 2],
            data: [null, { data: { media: { startDate: "2024-10-03", episodes: [{ number: 1 }, { number: 2 }] } } }]
          });
        </script>
      `);
    }
    if (u.pathname === '/media/dandadan/2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <script>
          kit.start(app, element, {
            node_ids: [0, 3],
            data: [null, {
              data: {
                embeds: {
                  DUB: [
                    { server: "YourUpload", url: "${base}/yourupload/embed/dub" },
                    { server: "Mega", url: "https://mega.nz/file/ignored" }
                  ],
                  SUB: [
                    { server: "HLS", url: "${base}/player/play/sub123" }
                  ]
                }
              }
            }]
          });
        </script>
      `);
    }
    if (u.pathname === '/yourupload/embed/dub') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<meta property="og:video" content="${base}/cdn/dandadan-dub.mp4" />`);
    }
    res.writeHead(404).end();
  });

  assert.equal(parseAnimeAV1Search('<article><a href="/media/foo"><h3>Foo</h3></a><div class="text-xs">TV</div></article>')[0].slug, 'foo');
  assert.deepEqual(
    parseAnimeAV1Info('<script>kit.start(a,b,{data:[{data:{media:{startDate:"2024-01-01",episodes:[{number:1}]}}}]});</script>'),
    { year: 2024, episodes: [1], episodesCount: 1 },
  );
  assert.equal(
    parseAnimeAV1Servers('<script>kit.start(a,b,{data:[{data:{embeds:{DUB:[{server:"YourUpload",url:"https://yourupload.com/embed/1"}]}}}]});</script>')[0].language,
    'Latino',
  );
  assert.equal(
    parseAnimeAV1Servers('<script>kit.start(a,b,{"data":[{"data":{"embeds":{"SUB":[{"server":"HLS","url":"https://player.example/play/abc"}]}}}]});</script>')[0].language,
    'Subtitulado',
  );

  const streams = await resolveAnimeAV1Streams(
    { type: 'series', title: 'Dan Da Dan', titles: ['Dandadan'], year: 2024, season: 1, episode: 2 },
    { animeav1BaseUrl: origin },
  );

  assert.equal(streams.length, 2);
  assert.ok(streams.every((s) => s.provider === 'AnimeAV1'));
  const dub = streams.find((s) => s.language === 'Latino');
  const sub = streams.find((s) => s.language === 'Subtitulado');
  assert.equal(dub?.url, `${origin}/cdn/dandadan-dub.mp4`);
  assert.equal(sub?.url, `${origin}/player/m3u8/sub123`);
  assert.equal(sub?.format, 'hls');

  // Missing episode returns [] instead of falling back to episode 1.
  const missing = await resolveAnimeAV1Streams(
    { type: 'series', title: 'Dan Da Dan', year: 2024, season: 1, episode: 9 },
    { animeav1BaseUrl: origin },
  );
  assert.deepEqual(missing, []);
});

test('Henaojara decodes /hj hex embeds and merges dubbed + subtitled entries for the exact episode', async (t) => {
  const toHex = (str) => Buffer.from(str, 'utf8').toString('hex');

  const origin = await startMockServer(t, (req, res, base) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/animes') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <article><figure><a href="/anime/solo-leveling-latino"><b>Anime</b></a></figure><h3>Solo Leveling Latino</h3></article>
        <article><figure><a href="/anime/solo-leveling"><b>Anime</b></a></figure><h3>Solo Leveling</h3></article>
      `);
    }
    if (u.pathname === '/anime/solo-leveling-latino' || u.pathname === '/anime/solo-leveling') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<script>var eps = [[1,"a"],[2,"b"]];</script>');
    }
    if (u.pathname === '/ver/solo-leveling-latino-2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<div class="opt" data-encrypt="tok-lat"></div>');
    }
    if (u.pathname === '/ver/solo-leveling-2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<div class="opt" data-encrypt="tok-sub"></div>');
    }
    if (u.pathname === '/hj' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        const isLat = body.includes('tok-lat');
        const embedUrl = isLat ? `${base}/uqload/lat` : `${base}/uqload/sub`;
        const megaHex = toHex('https://mega.nz/file/skip');
        res.end(`<ul><li encrypt="${toHex(embedUrl)}"></li><li encrypt="${megaHex}"></li></ul>`);
      });
      return;
    }
    if (u.pathname === '/uqload/lat') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>sources: ["${base}/cdn/sl-lat.mp4"]</script>`);
    }
    if (u.pathname === '/uqload/sub') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>sources: ["${base}/cdn/sl-sub.m3u8"]</script>`);
    }
    res.writeHead(404).end();
  });

  assert.equal(parseHenaojaraSearch('<article><a href="/anime/test-latino"></a><h3>Test Latino</h3></article>')[0].language, 'Latino');
  assert.deepEqual(parseHenaojaraEpisodes('<script>var eps = [[1],[3]];</script>'), [1, 3]);
  assert.equal(parseHenaojaraEncryptedOptions(`<li encrypt="${toHex('https://uqload.net/embed-1.html')}"></li>`, 'Castellano')[0].language, 'Castellano');

  const streams = await resolveHenaojaraStreams(
    { type: 'series', title: 'Solo Leveling', season: 1, episode: 2 },
    { henaojaraBaseUrl: origin },
  );

  assert.equal(streams.length, 2);
  assert.equal(streams.find((s) => s.language === 'Latino')?.url, `${origin}/cdn/sl-lat.mp4`);
  assert.equal(streams.find((s) => s.language === 'Subtitulado')?.url, `${origin}/cdn/sl-sub.m3u8`);
});
