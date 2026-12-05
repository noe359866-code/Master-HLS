import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { extractStreamsFromEmbed, extractSubtitlesFromText } from '../src/extractors/hosts.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('extractSubtitlesFromText handles JWPlayer tracks, Playerjs subtitles and <track> tags', () => {
  const html = `
    <script>
      jwplayer("v").setup({
        tracks: [
          {file:"https://cdn.example.com/es.srt", label:"Español", kind:"captions"},
          {file:"https://cdn.example.com/en.vtt", label:"English", kind:"captions"},
          {file:"https://cdn.example.com/thumbs/thumbnail.vtt", kind:"thumbnails"}
        ]
      });
      var player = new Playerjs({file:"https://cdn.example.com/v.mp4", subtitle:"[Español]https://cdn.example.com/lat.srt"});
    </script>
    <video><track kind="captions" src="/subs/extra.vtt" srclang="es"></video>
  `;
  const subs = extractSubtitlesFromText(html, 'https://player.example.com/e/abc');
  const urls = subs.map((s) => s.url);
  assert.ok(urls.includes('https://cdn.example.com/es.srt'));
  assert.ok(urls.includes('https://cdn.example.com/en.vtt'));
  assert.ok(urls.includes('https://cdn.example.com/lat.srt'));
  assert.ok(urls.includes('https://player.example.com/subs/extra.vtt'));
  assert.ok(!urls.some((u) => /thumbnail/.test(u)));
  assert.equal(subs.find((s) => s.url.endsWith('en.vtt')).lang, 'eng');
  assert.equal(subs.find((s) => s.url.endsWith('es.srt')).lang, 'spa');
});

test('Vimeos extractor no longer throws and attaches subtitles (regression)', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
      <script>
        var player = { sources: ["https://cdn.vimeos.net/hls2/x/film_,n,h,.urlset/master.m3u8?t=fixture&v=1,2"] };
        jwplayer("v").setup({tracks:[{file:"https://cdn.vimeos.net/x/es.srt",label:"Español",kind:"captions"}]});
      </script>
    `);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/embed-abc.html`, {
    host: 'vimeos.net',
    language: 'LAT',
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].host, 'Vimeos');
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.vimeos.net/hls2/x/film_,n,h,.urlset/master.m3u8?t=fixture&v=1,2');
  assert.equal(streams[0].subtitles.length, 1);
  assert.equal(streams[0].subtitles[0].url, 'https://cdn.vimeos.net/x/es.srt');
});

test('Uqload and Vidguard packed players resolve through the generic extractor', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url.startsWith('/uqload')) {
      res.end('<script>var player = {sources:["https://cdn.uqload.example/movie.mp4"]};</script>');
      return;
    }
    res.end('<script>var player = {hls2:"https://cdn.vidguard.example/master.m3u8"};</script>');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const uq = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/uqload/embed-1.html`, { host: 'Uqload' });
  assert.equal(uq.length, 1);
  assert.equal(uq[0].host, 'Uqload');
  assert.equal(uq[0].format, 'mp4');
  assert.equal(uq[0].url, 'https://cdn.uqload.example/movie.mp4');

  const vg = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/vidguard/e/abc`, { host: 'Vidguard' });
  assert.equal(vg.length, 1);
  assert.equal(vg[0].host, 'Vidguard');
  assert.equal(vg[0].format, 'hls');
  assert.equal(vg[0].url, 'https://cdn.vidguard.example/master.m3u8');
});

test('generic extractor follows one level of player iframes on jump pages', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url === '/jump') {
      res.end(`<iframe src="${base}/inner/player"></iframe>`);
      return;
    }
    if (req.url === '/inner/player') {
      res.end('<script>var file = "https://cdn.example.com/inner/master.m3u8";</script>');
      return;
    }
    res.end('');
  });
  const port = await listen(server);
  base = `http://127.0.0.1:${port}`;
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`${base}/jump`, { host: 'Embed' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example.com/inner/master.m3u8');
});

test('Okru extractor parses data-options metadata into direct MP4 qualities', async (t) => {
  const metadata = JSON.stringify({
    videos: [
      { name: 'sd', url: 'https://vd1.mycdn.me/?id=1&expires=111&type=1' },
      { name: 'full', url: 'https://vd1.mycdn.me/?id=2&expires=222&type=1' },
    ],
  });
  const options = JSON.stringify({ flashvars: { metadata } }).replace(/"/g, '&quot;');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<div data-module="OKVideo" data-options="${options}"></div>`);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/videoembed/123`, { host: 'Okru' });
  assert.equal(streams.length, 2);
  assert.equal(streams[0].format, 'mp4');
  assert.equal(streams[0].quality, '1080p');
  assert.match(streams[0].url, /id=2/);
  assert.equal(streams[1].quality, '480p');
});

test('Okru extractor falls back to hlsManifestUrl when videos array is empty', async (t) => {
  const metadata = JSON.stringify({
    videos: [],
    hlsManifestUrl: 'https://vd2.mycdn.me/hls/stream.m3u8?sig=abc',
  });
  const options = JSON.stringify({ flashvars: { metadata } }).replace(/"/g, '&quot;');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<div data-module="OKVideo" data-options="${options}"></div>`);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/videoembed/456`, { host: 'Okru' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://vd2.mycdn.me/hls/stream.m3u8?sig=abc');
});

test('StreamWish/VidHide extractors resolve extensionless hls4 links, .txt playlists and reverse-typed HLS sources', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url === '/streamwish/e/1') {
      res.end(`<script>var links = {"hls4":"/stream/token-123","hls2":"https://cdn.sw.example/alt.txt"};</script>`);
      return;
    }
    if (req.url === '/typed-reverse') {
      res.end(`<script>var cfg = {type:"application/x-mpegURL", file:"${base}/hls/no-ext-stream"};</script>`);
      return;
    }
    if (req.url === '/pct-encoded') {
      res.end(`<script>var p = decodeURIComponent("https%3A%2F%2Fcdn.pct.example%2Fvideo%2Fmaster.m3u8%3Ft%3D1");</script>`);
      return;
    }
    res.end('');
  });
  const port = await listen(server);
  base = `http://127.0.0.1:${port}`;
  t.after(() => server.close());

  const sw = await extractStreamsFromEmbed(`${base}/streamwish/e/1`, { host: 'StreamWish' });
  assert.equal(sw.length, 2);
  assert.equal(sw[0].format, 'hls');
  assert.equal(sw[0].url, `${base}/stream/token-123`);
  assert.equal(sw[1].url, 'https://cdn.sw.example/alt.txt');

  const rev = await extractStreamsFromEmbed(`${base}/typed-reverse`, { host: 'Embed' });
  assert.equal(rev.length, 1);
  assert.equal(rev[0].format, 'hls');
  assert.equal(rev[0].url, `${base}/hls/no-ext-stream`);

  const pct = await extractStreamsFromEmbed(`${base}/pct-encoded`, { host: 'Embed' });
  assert.equal(pct.length, 1);
  assert.equal(pct[0].format, 'hls');
  assert.equal(pct[0].url, 'https://cdn.pct.example/video/master.m3u8?t=1');
});

test('generic extractor follows JS redirects and 2-hop wrapper iframes to reach HLS', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url === '/redir') {
      res.end(`<script>window.location.replace("${base}/wrap");</script>`);
      return;
    }
    if (req.url === '/wrap') {
      res.end(`<iframe data-src="${base}/player"></iframe>`);
      return;
    }
    if (req.url === '/player') {
      res.end(`<script>var player = {hls:"https://cdn.example/hop/master.m3u8"};</script>`);
      return;
    }
    res.end('');
  });
  const port = await listen(server);
  base = `http://127.0.0.1:${port}`;
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`${base}/redir`, { host: 'Embed' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://cdn.example/hop/master.m3u8');
});
