import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  buildTitleQueries,
  extractEmbedCandidates,
  normalizeTitle,
  resolvePageStreams,
  scoreTitle,
} from '../src/utils/embeds.js';
import {
  findFanPelisEpisode,
  parseFanPelisCards,
  pickFanPelisApiEpisodes,
  pickFanPelisApiPost,
  resolveFanPelisStreams,
} from '../src/providers/fanpelis.js';
import { normalizeVideoAppUrl } from '../src/providers/videoapp.js';
import { resolvePelisForteStreams, parsePelisForteCards } from '../src/providers/pelisforte.js';
import { resolveAreaDocumentalStreams, parseAreaDocumentalResults } from '../src/providers/areadocumental.js';
import { resolveDocumaniaTVStreams, parseDocumaniaResults, documaniaVideoId } from '../src/providers/documaniatv.js';
import { withBudget } from '../src/utils/context.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function origin(server) {
  return `http://127.0.0.1:${server.address().port}`;
}
const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

/* ----------------------------- shared utils ----------------------------- */

test('normalizeTitle / scoreTitle / buildTitleQueries', () => {
  assert.equal(normalizeTitle('¡El Club de la Pelea! (1999)'), 'el club de la pelea 1999');
  const meta = { title: 'El club de la pelea', originalTitle: 'Fight Club', titles: ['Fight Club'], year: 1999 };
  assert.equal(scoreTitle('Fight Club', meta), 100);
  assert.ok(scoreTitle('El club de la pelea', meta) >= 90);
  assert.ok(scoreTitle('Some Totally Different Movie', meta) < 40);
  const q = buildTitleQueries({ title: 'Matrix (1999)', originalTitle: 'The Matrix', titles: ['The Matrix'] }, 3);
  assert.deepEqual(q, ['Matrix', 'The Matrix']);
});

test('extractEmbedCandidates keeps players, drops ads/downloads/assets', () => {
  const html = `
    <iframe src="https://vimeos.net/embed/abc"></iframe>
    <div data-src="https://voe.sx/e/xyz"></div>
    <iframe src="https://google.com/ads/frame"></iframe>
    <a href="https://mp4.nu/download.php?h=zzz">descargar</a>
    <iframe src="https://cdn.site/player.js"></iframe>
    <script>var p="https://doodstream.com/e/aa11";</script>
  `;
  const found = extractEmbedCandidates(html, 'https://site.example/');
  assert.ok(found.includes('https://vimeos.net/embed/abc'));
  assert.ok(found.includes('https://voe.sx/e/xyz'));
  assert.ok(found.includes('https://doodstream.com/e/aa11'));
  assert.ok(!found.some((u) => /google\.com|mp4\.nu|player\.js/.test(u)));
});

test('resolvePageStreams reads inline JWPlayer media without embeds', async () => {
  const html = `<script>jwplayer("v").setup({file:"https://cdn.x.example/movie/master.m3u8",type:"application/x-mpegURL"});</script>`;
  const streams = await resolvePageStreams(html, 'https://x.example/video/1', { provider: 'X', language: 'CAST' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.x.example/movie/master.m3u8');
  assert.equal(streams[0].provider, 'X');
});

/* ------------------------------- FanPelis ------------------------------- */

test('parseFanPelisCards distinguishes movies and series', () => {
  const cards = parseFanPelisCards(
    `<a href="/peliculas/matrix-1999"><h3>Matrix</h3><span>1999</span></a>
     <a href="/series/batman-1992"><h3>Batman</h3><span>1992</span></a>`,
    'https://fanpelis.to',
  );
  assert.equal(cards.length, 2);
  assert.equal(cards[0].type, 'movie');
  assert.equal(cards[1].type, 'series');
  assert.equal(cards[0].year, 1999);
});

test('findFanPelisEpisode matches season/episode slug and label', () => {
  const html = `
    <a href="/episodio/batman-temporada-1-episodio-2">EP | 2</a>
    <a href="/episodio/batman-temporada-1-episodio-3">EP | 3</a>
    <a href="/episodio/batman-temporada-2-episodio-3">EP | 3</a>`;
  const url = findFanPelisEpisode(html, 'https://fanpelis.to', 1, 3);
  assert.equal(url, 'https://fanpelis.to/episodio/batman-temporada-1-episodio-3');
});

test('resolveFanPelisStreams resolves a movie via embedded player', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/?s=')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/peliculas/matrix-1999"><h3>Matrix</h3><span>1999</span></a>`);
      return;
    }
    if (req.url === '/peliculas/matrix-1999') {
      res.writeHead(200, HTML);
      res.end(`<div class="player"><iframe src="${base}/embed/vim"></iframe></div>`);
      return;
    }
    if (req.url === '/embed/vim') {
      res.writeHead(200, HTML);
      res.end(`<script>jwplayer("p").setup({sources:[{file:"https://cdn.fan.example/matrix/master.m3u8",label:"1080p"}]});</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveFanPelisStreams(
    { type: 'movie', titles: ['Matrix', 'The Matrix'], year: 1999 },
    { fanpelisBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'FanPelis');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.fan.example/matrix/master.m3u8');
});

test('resolveFanPelisStreams navigates series to the requested episode', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/?s=')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/series/batman-1992"><h3>Batman</h3><span>1992</span></a>`);
      return;
    }
    if (req.url === '/series/batman-1992') {
      res.writeHead(200, HTML);
      res.end(`
        <a href="${base}/episodio/batman-temporada-1-episodio-2">EP | 2</a>
        <a href="${base}/episodio/batman-temporada-1-episodio-3">EP | 3</a>`);
      return;
    }
    if (req.url === '/episodio/batman-temporada-1-episodio-3') {
      res.writeHead(200, HTML);
      res.end(`<iframe src="${base}/embed/ep3"></iframe>`);
      return;
    }
    if (req.url === '/embed/ep3') {
      res.writeHead(200, HTML);
      res.end(`<script>var player={file:"https://cdn.fan.example/batman/s1e3.mp4"};</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveFanPelisStreams(
    { type: 'series', titles: ['Batman'], year: 1992, season: 1, episode: 3 },
    { fanpelisBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.fan.example/batman/s1e3.mp4');
  assert.equal(streams[0].format, 'mp4');
});

test('resolveFanPelisStreams resolves via /api/rest/ JSON and upgrades videoapp.zip embeds', async (t) => {
  assert.equal(
    normalizeVideoAppUrl('https://videoapp.zip/e/tv/1396/1/1', 'https://videoapp.mov'),
    'https://videoapp.mov/e/tv/1396/1/1',
  );

  const matchedPost = pickFanPelisApiPost(
    [{ _id: 20103, title: 'Breaking Bad (2008)', original_title: 'Breaking Bad', type: 'tvshows', release_date: '2008-01-20' }],
    { type: 'series', title: 'Breaking Bad', year: 2008 },
  );
  assert.equal(matchedPost?._id, 20103);

  const orderedEps = pickFanPelisApiEpisodes(
    [
      { _id: 26786, slug: 'breaking-bad-temporada-1-episodio-1-2', show_id: '1396', season_number: 1, episode_number: 1 },
      { _id: 26785, slug: 'breaking-bad-temporada-1-episodio-1', show_id: '1396', season_number: 1, episode_number: 1 },
    ],
    { season: 1, episode: 1, tmdbId: '1396' },
  );
  assert.deepEqual(orderedEps.map((e) => e._id), [26785, 26786]);

  let base = '';
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, base || 'http://127.0.0.1');
    const json = (data) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: false, data }));
    };

    if (u.pathname === '/api/rest/search' && u.searchParams.get('query') === 'Breaking Bad') {
      return json({
        posts: [
          {
            _id: 20103,
            title: 'Breaking Bad (2008)',
            original_title: 'Breaking Bad',
            type: 'tvshows',
            release_date: '2008-01-20',
          },
        ],
      });
    }
    if (u.pathname === '/api/rest/episodes' && u.searchParams.get('post_id') === '20103') {
      return json([
        { _id: 26785, slug: 'breaking-bad-temporada-1-episodio-1', show_id: '1396', season_number: 1, episode_number: 1 },
      ]);
    }
    if (u.pathname === '/api/rest/player' && u.searchParams.get('post_id') === '26785') {
      return json({
        embeds: [
          { lang: 'latino', quality: 'Full HD', url: `${base}/vimeos-host/embed-1x01.html` },
          { lang: 'castellano', quality: 'Full HD', url: 'https://videoapp.zip/e/tv/1396/1/1' },
        ],
        downloads: [{ url: 'magnet:?xt=urn:btih:ignored' }],
      });
    }
    if (u.pathname === '/vimeos-host/embed-1x01.html') {
      res.writeHead(200, HTML);
      return res.end(`<script>jwplayer("p").setup({file:"https://cdn.fan.example/bb/lat-1x01.m3u8"});</script>`);
    }
    if (u.pathname === '/e/tv/1396/1/1') {
      res.writeHead(200, HTML);
      return res.end(`<video src="https://cdn.videoapp.example/bb/cast-1x01.m3u8"></video>`);
    }

    res.writeHead(404).end();
  });

  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveFanPelisStreams(
    { type: 'series', tmdbId: '1396', title: 'Breaking Bad', year: 2008, season: 1, episode: 1 },
    { fanpelisBaseUrl: base, videoappBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.deepEqual(
    streams.map((s) => ({ url: s.url, quality: s.quality })),
    [
      { url: 'https://cdn.fan.example/bb/lat-1x01.m3u8', quality: '1080p' },
      { url: 'https://cdn.videoapp.example/bb/cast-1x01.m3u8', quality: '1080p' },
    ],
  );
});

/* ------------------------------ PelisForte ------------------------------ */

test('parsePelisForteCards strips branding and reads year', () => {
  const cards = parsePelisForteCards(
    `<a href="/pelicula/matrix-1-1999-1640847890"><h3>Matrix</h3><span>1999</span>Ver pelicula</a>`,
    'https://www2.pelisforte.se',
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0].title, 'Matrix');
  assert.equal(cards[0].year, 1999);
});

test('resolvePelisForteStreams resolves streaming and ignores download links', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/?s=')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/pelicula/matrix-1-1999-1640847890"><h3>Matrix</h3><span>1999</span></a>`);
      return;
    }
    if (req.url === '/pelicula/matrix-1-1999-1640847890') {
      res.writeHead(200, HTML);
      res.end(`
        <iframe src="${base}/embed/srv1"></iframe>
        <table class="downloads">
          <tr><td>1fichier</td><td><a href="https://mp4.nu/download.php?h=abc&title=def">Descargar</a></td></tr>
          <tr><td>Pixeldrain</td><td><a href="https://pixeldrain.com/u/xyz">Descargar</a></td></tr>
        </table>`);
      return;
    }
    if (req.url === '/embed/srv1') {
      res.writeHead(200, HTML);
      res.end(`<script>sources:[{file:"https://cdn.pf.example/matrix.mp4",type:"video/mp4"}]</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolvePelisForteStreams(
    { type: 'movie', titles: ['Matrix'], year: 1999 },
    { pelisforteBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'PelisForte');
  assert.equal(streams[0].format, 'mp4');
  assert.equal(streams[0].url, 'https://cdn.pf.example/matrix.mp4');
  assert.ok(!streams.some((s) => /mp4\.nu|pixeldrain/.test(s.url)));
});

test('resolvePelisForteStreams returns nothing for series', async () => {
  const streams = await resolvePelisForteStreams({ type: 'series', titles: ['X'], season: 1, episode: 1 }, {});
  assert.deepEqual(streams, []);
});

/* ---------------------------- Area-Documental --------------------------- */

test('parseAreaDocumentalResults reads player.php titles', () => {
  const items = parseAreaDocumentalResults(
    `<a href="/player.php?titulo=Grizzly+Man">Grizzly Man</a>
     <a href="/player.php?titulo=Otro+Doc">Otro Doc</a>`,
    'https://www.area-documental.com',
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Grizzly Man');
  assert.equal(items[0].titulo, 'Grizzly Man');
});

test('resolveAreaDocumentalStreams resolves inline documentary player', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/resultados.php')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/player.php?titulo=Grizzly+Man">Grizzly Man</a>`);
      return;
    }
    if (req.url.startsWith('/player.php')) {
      res.writeHead(200, HTML);
      res.end(`<script>jwplayer("v").setup({file:"https://cdn.area.example/grizzly/master.m3u8"});</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveAreaDocumentalStreams(
    { type: 'movie', titles: ['Grizzly Man'], year: 2005 },
    { areadocumentalBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'AreaDocumental');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].language, 'CAST');
});

/* ------------------------------ DocumaniaTV ----------------------------- */

test('documaniaVideoId + parseDocumaniaResults', () => {
  assert.equal(documaniaVideoId('https://www.documaniatv.com/biografias/musk-video_5e5b91df8.html'), '5e5b91df8');
  const items = parseDocumaniaResults(
    `<a href="/biografias/musk-video_5e5b91df8.html" title="Musk">Musk</a>`,
    'https://www.documaniatv.com',
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].videoId, '5e5b91df8');
  assert.equal(items[0].title, 'Musk');
});

test('resolveDocumaniaTVStreams resolves via ajax player endpoint', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search.php')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/biografias/musk-video_5e5b91df8.html" title="Musk">Musk</a>`);
      return;
    }
    if (req.url.startsWith('/ajax.php') && req.url.includes('vid=5e5b91df8')) {
      res.writeHead(200, HTML);
      res.end(`<script>jwplayer("v").setup({file:"https://cdn.docu.example/musk/index.m3u8"});</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveDocumaniaTVStreams(
    { type: 'movie', titles: ['Musk'], year: 2021 },
    { documaniatvBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'DocumaniaTV');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.docu.example/musk/index.m3u8');
});

test('documentary providers ignore series requests', async () => {
  assert.deepEqual(await resolveAreaDocumentalStreams({ type: 'series', titles: ['X'], season: 1, episode: 1 }, {}), []);
  assert.deepEqual(await resolveDocumaniaTVStreams({ type: 'series', titles: ['X'], season: 1, episode: 1 }, {}), []);
});

test('extractEmbedCandidates finds lazy frames and independent player attributes', () => {
  const html = `
    <iframe src="about:blank" data-lazy-src="../embed/ep3"></iframe>
    <div data-src="https://site.example/thumb.jpg#gallery" data-embed="/player/stream"></div>
    <iframe data-src="/player/stream"></iframe>`;
  assert.deepEqual(extractEmbedCandidates(html, 'https://site.example/series/ep3'), [
    'https://site.example/embed/ep3',
    'https://site.example/player/stream',
  ]);
});

test('FanPelis catalog skips episode links and keeps a title after an untitled duplicate', () => {
  const cards = parseFanPelisCards(`
    <a href="/series/batman"></a>
    <a href="/episodio/batman-temporada-1-episodio-3">Batman</a>
    <a href="/series/batman"><h3>Batman</h3></a>`);
  assert.deepEqual(cards, [{ url: 'https://fanpelis.to/series/batman', title: 'Batman', year: null, type: 'series' }]);
});

test('FanPelis rejects ambiguous labels and never substitutes another season or episode', () => {
  const base = 'https://fanpelis.to/series/batman';
  const html = `
    <a href="/episodio/batman-temporada-2-episodio-3">EP | 3</a>
    <a href="/episodio/batman-temporada-1-episodio-30">Episodio 3</a>
    <a href="/episodio/batman-extra">Episodio 3</a>`;
  assert.equal(findFanPelisEpisode(html, base, 1, 3), null);
  assert.equal(findFanPelisEpisode(html, base, 3, 3), null);
  assert.equal(findFanPelisEpisode(`${html}<a href="../episodio/batman-episodio-03">T1 E03</a>`, base, 1, 3),
    'https://fanpelis.to/episodio/batman-episodio-03');
  assert.equal(findFanPelisEpisode('<a href="/episodio/batman-temporada-1-especial">EP | 03</a>', base, 1, 3),
    'https://fanpelis.to/episodio/batman-temporada-1-especial');
});

test('FanPelis supports /animes/ cards and falls back to -2 mirror episode URLs', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/?s=')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/animes/naruto-2002"><h3>Naruto</h3><span>2002</span></a>`);
      return;
    }
    if (req.url === '/animes/naruto-2002') {
      res.writeHead(200, HTML);
      res.end(`
        <a href="${base}/episodio/naruto-temporada-1-episodio-1">EP | 1</a>
        <a href="${base}/episodio/naruto-temporada-1-episodio-1-2">EP | 1</a>`);
      return;
    }
    if (req.url === '/episodio/naruto-temporada-1-episodio-1') {
      res.writeHead(200, HTML);
      res.end('<div>Servidor caído</div>');
      return;
    }
    if (req.url === '/episodio/naruto-temporada-1-episodio-1-2') {
      res.writeHead(200, HTML);
      res.end('<video src="https://cdn.fan.example/naruto-1x01.m3u8"></video>');
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveFanPelisStreams(
    { type: 'series', titles: ['Naruto'], year: 2002, season: 1, episode: 1 },
    { fanpelisBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.fan.example/naruto-1x01.m3u8');
});

test('DocumaniaTV falls back to XML sitemap when search.php fails', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search.php')) {
      res.writeHead(500).end();
      return;
    }
    if (req.url === '/sitemap-index.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(`<sitemapindex><sitemap><loc>${base}/uploads/sitemap-1.xml</loc></sitemap></sitemapindex>`);
      return;
    }
    if (req.url === '/uploads/sitemap-1.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(`<urlset><url><loc>${base}/biografias/musk-video_5e5b91df8.html</loc></url></urlset>`);
      return;
    }
    if (req.url.startsWith('/ajax.php')) {
      res.writeHead(500).end();
      return;
    }
    if (req.url === '/biografias/musk-video_5e5b91df8.html') {
      res.writeHead(200, HTML);
      res.end('<script>jwplayer("v").setup({file:"https://cdn.docu.example/musk-page.mp4"});</script>');
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveDocumaniaTVStreams(
    { type: 'movie', titles: ['Musk'], year: 2021 },
    { documaniatvBaseUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.docu.example/musk-page.mp4');
});

test('DocumaniaTV reaches the sitemap fallback even when search.php hangs', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search.php')) return; // hang: never respond
    if (req.url === '/sitemap-index.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(`<sitemapindex><sitemap><loc>${base}/uploads/sitemap-1.xml</loc></sitemap></sitemapindex>`);
      return;
    }
    if (req.url === '/uploads/sitemap-1.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(`<urlset><url><loc>${base}/biografias/musk-video_5e5b91df8.html</loc></url></urlset>`);
      return;
    }
    if (req.url.startsWith('/ajax.php')) {
      res.writeHead(500).end();
      return;
    }
    if (req.url === '/biografias/musk-video_5e5b91df8.html') {
      res.writeHead(200, HTML);
      res.end('<script>jwplayer("v").setup({file:"https://cdn.docu.example/musk-page.mp4"});</script>');
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  base = origin(server);

  // One hanging search attempt (1500ms) must leave budget for the sitemap
  // path; retries/more queries would burn the whole 2600ms deadline.
  const streams = await withBudget(2600, () =>
    resolveDocumaniaTVStreams(
      { type: 'movie', titles: ['Musk'], year: 2021 },
      { documaniatvBaseUrl: base, providerTimeoutMs: 1500 },
    ),
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.docu.example/musk-page.mp4');
});

test('DocumaniaTV falls back to the video page when the ajax player hangs', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search.php')) {
      res.writeHead(200, HTML);
      res.end(`<a href="${base}/biografias/musk-video_5e5b91df8.html" title="Musk">Musk</a>`);
      return;
    }
    if (req.url.startsWith('/ajax.php')) return; // hang: never respond
    if (req.url === '/biografias/musk-video_5e5b91df8.html') {
      res.writeHead(200, HTML);
      res.end('<script>jwplayer("v").setup({file:"https://cdn.docu.example/musk-page.mp4"});</script>');
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  base = origin(server);

  const streams = await withBudget(2600, () =>
    resolveDocumaniaTVStreams(
      { type: 'movie', titles: ['Musk'], year: 2021 },
      { documaniatvBaseUrl: base, providerTimeoutMs: 1500 },
    ),
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.docu.example/musk-page.mp4');
});

test('AreaDocumental reaches the exact-title player fallback when search hangs', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/resultados.php')) return; // hang: never respond
    if (req.url.startsWith('/player.php')) {
      res.writeHead(200, HTML);
      res.end('<script>jwplayer("v").setup({file:"https://cdn.area.example/grizzly/master.m3u8"});</script>');
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  base = origin(server);

  const streams = await withBudget(2600, () =>
    resolveAreaDocumentalStreams(
      { type: 'movie', titles: ['Grizzly Man'], year: 2005 },
      { areadocumentalBaseUrl: base, providerTimeoutMs: 1500 },
    ),
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'AreaDocumental');
  assert.equal(streams[0].url, 'https://cdn.area.example/grizzly/master.m3u8');
});
