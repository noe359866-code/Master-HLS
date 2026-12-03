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
import {
  parseLatanimeSearch,
  parseLatanimeServers,
  parseLatanimeTitle,
  resolveLatanimeStreams,
} from '../src/providers/latanime.js';
import {
  clearPorygonCache,
  matchPorygonSeries,
  parsePorygonSitemap,
  resolvePorygonSubsStreams,
} from '../src/providers/porygonsubs.js';
import {
  parseTioAnimeEpisodes,
  parseTioAnimeSearch,
  parseTioAnimeServers,
  resolveTioAnimeStreams,
} from '../src/providers/tioanime.js';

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

test('TioAnime validates episode lists and resolves direct servers while skipping Mega', async (t) => {
  const origin = await startMockServer(t, (req, res, base) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/directorio') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<ul><li><article><a href="/anime/frieren"><h3>Sousou no Frieren</h3></a></article></li></ul>');
    }
    if (u.pathname === '/anime/frieren') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<script>var episodes = [1, 2, 3];</script>');
    }
    if (u.pathname === '/ver/frieren-3') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>var videos = [["Mega","https://mega.nz/#!abc"],["YourUpload","${base}/yourupload/ep3"]];</script>`);
    }
    if (u.pathname === '/yourupload/ep3') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<meta property="og:video" content="${base}/cdn/frieren-3.mp4">`);
    }
    res.writeHead(404).end();
  });

  assert.equal(parseTioAnimeSearch('<a href="/anime/naruto"><h3>Naruto</h3></a>')[0].slug, 'naruto');
  assert.deepEqual(parseTioAnimeEpisodes('<script>var episodes = [1,2];</script>'), [1, 2]);
  assert.equal(parseTioAnimeServers('<script>var videos = [["Mega","x"],["Voe","https://voe.sx/e/1"]];</script>').length, 1);

  const streams = await resolveTioAnimeStreams(
    { type: 'series', title: 'Sousou no Frieren', season: 1, episode: 3 },
    { tioanimeBaseUrl: origin },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'TioAnime');
  assert.equal(streams[0].url, `${origin}/cdn/frieren-3.mp4`);
});

test('Latanime cleans dub/season suffixes, skips Catalan and merges Latino + Subtitulado', async (t) => {
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

  assert.deepEqual(parseLatanimeTitle('Jujutsu Kaisen S2 Latino 1080p'), {
    cleanTitle: 'Jujutsu Kaisen Season 2',
    base: 'Jujutsu Kaisen',
    language: 'Latino',
    isCatalan: false,
  });
  assert.equal(parseLatanimeTitle('Naruto Catalán').isCatalan, true);

  const origin = await startMockServer(t, (req, res, base) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/buscar') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <a href="/anime/jujutsu-kaisen-s2-latino"><h3>Jujutsu Kaisen S2 Latino</h3><span>Anime</span></a>
        <a href="/anime/jujutsu-kaisen-s2-catalan"><h3>Jujutsu Kaisen S2 Catalán</h3><span>Anime</span></a>
        <a href="/anime/jujutsu-kaisen-2nd-season"><h3>Jujutsu Kaisen 2nd Season</h3><span>Anime</span></a>
        <a href="/anime/jujutsu-kaisen-latino"><h3>Jujutsu Kaisen Latino</h3><span>Anime</span></a>
      `);
    }
    if (u.pathname === '/ver/jujutsu-kaisen-s2-latino-episodio-4') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <h2>Jujutsu Kaisen S2 Latino - 4</h2>
        <a class="play-video" data-player="${b64(`${base}/uqload/jjk-lat`)}"></a>
        <a class="play-video" data-player="${b64('https://mega.nz/file/123')}"></a>
      `);
    }
    if (u.pathname === '/ver/jujutsu-kaisen-2nd-season-episodio-4') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`
        <h2>Jujutsu Kaisen 2nd Season - 4</h2>
        <a class="play-video" data-player="${b64(`${base}/uqload/jjk-sub`)}"></a>
      `);
    }
    if (u.pathname === '/uqload/jjk-lat') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>sources: ["${base}/cdn/jjk-s2e4-lat.m3u8"]</script>`);
    }
    if (u.pathname === '/uqload/jjk-sub') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>sources: ["${base}/cdn/jjk-s2e4-sub.m3u8"]</script>`);
    }
    res.writeHead(404).end();
  });

  const parsedCards = parseLatanimeSearch('<a href="/anime/a"><h3>Jujutsu Kaisen Catalán</h3></a><a href="/anime/b"><h3>Jujutsu Kaisen Castellano</h3></a>');
  assert.equal(parsedCards.length, 1);
  assert.equal(parsedCards[0].language, 'Castellano');
  assert.equal(parseLatanimeServers(`<h2>Foo Castellano - 1</h2><a class="play-video" data-player="${b64('https://voe.sx/e/1')}"></a>`).length, 1);

  const streams = await resolveLatanimeStreams(
    { type: 'series', title: 'Jujutsu Kaisen', season: 2, episode: 4 },
    { latanimeBaseUrl: origin },
  );

  assert.equal(streams.length, 2);
  assert.equal(streams.find((s) => s.language === 'Latino')?.url, `${origin}/cdn/jjk-s2e4-lat.m3u8`);
  assert.equal(streams.find((s) => s.language === 'Subtitulado')?.url, `${origin}/cdn/jjk-s2e4-sub.m3u8`);
});

test('PorygonSubs indexes sitemap and resolves initial + Livewire multi-language embeds', async (t) => {
  clearPorygonCache();

  const origin = await startMockServer(t, (req, res, base) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/sitemap.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?>
        <urlset>
          <url><loc>${base}/kaiju-no-8</loc></url>
          <url><loc>${base}/ver/kaiju-no-8-1</loc></url>
          <url><loc>${base}/ver/kaiju-no-8-2</loc></url>
        </urlset>`);
    }
    if (u.pathname === '/ver/kaiju-no-8-2') {
      const snap = JSON.stringify({ data: { embed: `${base}/uqload/pory-sub` }, memo: {} }).replace(/"/g, '&quot;');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'XSRF-TOKEN=abc; Path=/' });
      return res.end(`
        <div data-csrf="csrf-123" data-update-uri="/livewire/update"></div>
        <div class="text-gray-500"><span>2024</span></div>
        <div wire:snapshot="${snap}">
          <button data-position="btn-sub-0" wire:click="selecServer({ idioma: 1, slug: 'uqload' })"></button>
          <button data-position="btn-lat-1" wire:click="selecServer({ idioma: 2, slug: 'yourupload' })"></button>
          <button data-position="btn-lat-2" wire:click="selecServer({ idioma: 2, slug: 'mega' })"></button>
        </div>
      `);
    }
    if (u.pathname === '/livewire/update' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          components: [{ snapshot: JSON.stringify({ data: { embed: `${base}/yourupload/pory-lat` } }) }],
        }),
      );
    }
    if (u.pathname === '/uqload/pory-sub') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<script>sources: ["${base}/cdn/kaiju-sub.m3u8"]</script>`);
    }
    if (u.pathname === '/yourupload/pory-lat') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<meta property="og:video" content="${base}/cdn/kaiju-lat.mp4">`);
    }
    res.writeHead(404).end();
  });

  const list = parsePorygonSitemap(`<loc>${origin}/trigun</loc><loc>${origin}/ver/trigun-1</loc><loc>${origin}/ver/trigun-2</loc>`);
  assert.equal(matchPorygonSeries('Trigun', list)?.slug, 'trigun');

  const streams = await resolvePorygonSubsStreams(
    { type: 'series', title: 'Kaiju No. 8', year: 2024, season: 1, episode: 2 },
    { porygonsubsBaseUrl: origin },
  );

  assert.equal(streams.length, 2);
  assert.equal(streams.find((s) => s.language === 'Subtitulado')?.url, `${origin}/cdn/kaiju-sub.m3u8`);
  assert.equal(streams.find((s) => s.language === 'Latino')?.url, `${origin}/cdn/kaiju-lat.mp4`);
});
