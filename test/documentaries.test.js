import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  parseDocumentaryCards,
  resolveCiberDocumentalesStreams,
  resolveDocumentalesOnlineStreams,
} from '../src/providers/documentaries.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function origin(server) {
  return `http://127.0.0.1:${server.address().port}`;
}
const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

/* ----------------------------- parser ----------------------------- */

test('parseDocumentaryCards keeps root-level posts and drops taxonomy/nav/sidebar', () => {
  const base = 'https://www.ciberdocumentales.com';
  const html = `
    <nav class="menu"><a href="/naturaleza/">Naturaleza</a><a href="/page/2/">Siguiente</a></nav>
    <article><h2 class="entry-title"><a href="/el-hombre-y-la-tierra-mi-amiga-la-nutria/">El Hombre y la Tierra: Mi Amiga la Nutria</a></h2></article>
    <article><h3><a href="/planeta-azul-iii/">Planeta Azul III</a></h3><span>2026</span></article>
    <div class="sidebar widget"><h3><a href="/historia/">Historia</a></h3></div>
    <a href="/tag/naturaleza/">Naturaleza</a>
    <a href="/category/sociedad/">Sociedad</a>
    <a href="https://external.example/otro/">Externo</a>
    <a href="/contacto/">Contacto</a>
  `;
  const cards = parseDocumentaryCards(html, base);
  const urls = cards.map((c) => c.url);
  assert.ok(urls.includes('https://www.ciberdocumentales.com/el-hombre-y-la-tierra-mi-amiga-la-nutria/'));
  assert.ok(urls.includes('https://www.ciberdocumentales.com/planeta-azul-iii/'));
  assert.equal(cards.length, 2, 'only the two documentary posts survive');
  assert.ok(!urls.some((u) => /\/(?:tag|category|page|contacto|naturaleza|historia|sociedad)\//.test(u)));
  const planeta = cards.find((c) => c.url.endsWith('/planeta-azul-iii/'));
  assert.equal(planeta.title, 'Planeta Azul III');
  assert.equal(planeta.year, 2026);
});

test('parseDocumentaryCards reads thumbnail alt text and strips branding', () => {
  const base = 'https://www.documentales-online.com';
  const html = `
    <article><h2><a href="/fyre/"><img alt="Fyre - Documentales Online" src="/x.jpg"></a></h2></article>
    <article><h2><a href="/wham/">Wham! Ver documental</a></h2></article>
  `;
  const cards = parseDocumentaryCards(html, base);
  assert.equal(cards.length, 2);
  assert.equal(cards.find((c) => c.url.endsWith('/fyre/')).title, 'Fyre');
  assert.equal(cards.find((c) => c.url.endsWith('/wham/')).title, 'Wham!');
});

test('parseDocumentaryCards ignores empty input', () => {
  assert.deepEqual(parseDocumentaryCards('', 'https://www.ciberdocumentales.com'), []);
});

/* ----------------------------- resolvers ----------------------------- */

function documentaryServer(t, { slug, title, mediaPath }) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/' && url.searchParams.has('s')) {
      res.writeHead(200, HTML);
      res.end(`
        <nav><a href="/naturaleza/">Naturaleza</a></nav>
        <article><h2 class="entry-title"><a href="${slug}">${title}</a></h2></article>
        <article><h2 class="entry-title"><a href="/un-documental-ajeno/">Un Documental Ajeno</a></h2></article>
      `);
      return;
    }
    if (url.pathname === slug) {
      res.writeHead(200, HTML);
      res.end(`<html><body><div id="v"></div><script>jwplayer("v").setup({sources:[{file:"${mediaPath}"}]});</script></body></html>`);
      return;
    }
    res.writeHead(404, HTML);
    res.end('<html><body>not found</body></html>');
  });
  t.after(() => server.close());
  return server;
}

test('resolveCiberDocumentalesStreams resolves a movie via search then inline player', async (t) => {
  const server = documentaryServer(t, {
    slug: '/el-hombre-y-la-tierra/',
    title: 'El Hombre y la Tierra',
    mediaPath: '/video/master.m3u8',
  });
  await listen(server);
  const base = origin(server);
  const streams = await resolveCiberDocumentalesStreams(
    { type: 'movie', title: 'El Hombre y la Tierra', titles: ['El Hombre y la Tierra'] },
    { ciberdocumentalesBaseUrl: base, providerTimeoutMs: 8000 },
  );
  assert.ok(streams.length >= 1);
  assert.equal(streams[0].url, `${base}/video/master.m3u8`);
  assert.equal(streams[0].provider, 'CiberDocumentales');
  assert.equal(streams[0].language, 'CAST');
  assert.equal(streams[0].format, 'hls');
});

test('resolveDocumentalesOnlineStreams resolves a movie and tags CAST audio', async (t) => {
  const server = documentaryServer(t, {
    slug: '/planeta-azul-iii/',
    title: 'Planeta Azul III',
    mediaPath: '/media/planeta.mp4',
  });
  await listen(server);
  const base = origin(server);
  const streams = await resolveDocumentalesOnlineStreams(
    { type: 'movie', title: 'Planeta Azul III', titles: ['Blue Planet III'] },
    { documentalesonlineBaseUrl: base, providerTimeoutMs: 8000 },
  );
  assert.ok(streams.length >= 1);
  assert.equal(streams[0].url, `${base}/media/planeta.mp4`);
  assert.equal(streams[0].provider, 'DocumentalesOnline');
  assert.equal(streams[0].language, 'CAST');
  assert.equal(streams[0].format, 'mp4');
});

test('resolveCiberDocumentalesStreams matches an episode post from a series-name query', async (t) => {
  const server = documentaryServer(t, {
    slug: '/el-hombre-y-la-tierra-mi-amiga-la-nutria/',
    title: 'El Hombre y la Tierra: Mi Amiga la Nutria',
    mediaPath: '/video/master.m3u8',
  });
  await listen(server);
  const base = origin(server);
  const streams = await resolveCiberDocumentalesStreams(
    { type: 'movie', title: 'El Hombre y la Tierra', titles: ['El Hombre y la Tierra'] },
    { ciberdocumentalesBaseUrl: base, providerTimeoutMs: 8000 },
  );
  assert.ok(streams.length >= 1, 'a series-name query should resolve one of its episode posts');
  assert.equal(streams[0].url, `${base}/video/master.m3u8`);
  assert.equal(streams[0].provider, 'CiberDocumentales');
});

test('documentary resolvers ignore series requests', async () => {
  const meta = { type: 'series', title: 'X', season: 1, episode: 1 };
  assert.deepEqual(await resolveCiberDocumentalesStreams(meta, {}), []);
  assert.deepEqual(await resolveDocumentalesOnlineStreams(meta, {}), []);
});

test('resolveCiberDocumentalesStreams returns nothing when no title matches', async (t) => {
  const server = documentaryServer(t, {
    slug: '/un-documental-ajeno/',
    title: 'Un Documental Ajeno',
    mediaPath: '/video/master.m3u8',
  });
  await listen(server);
  const base = origin(server);
  const streams = await resolveCiberDocumentalesStreams(
    { type: 'movie', title: 'Titulo Inexistente XYZ', titles: ['Titulo Inexistente XYZ'] },
    { ciberdocumentalesBaseUrl: base, providerTimeoutMs: 8000 },
  );
  assert.deepEqual(streams, []);
});
