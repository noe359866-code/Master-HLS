import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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

test('subtitle hosts use a separate policy instead of the media allowUrl', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<video src="${base}/movie.mp4"></video><track kind="captions" src="${base}/subs/es.vtt" srclang="es">`);
  });
  const port = await listen(server);
  t.after(() => server.close());
  base = `http://127.0.0.1:${port}`;
  const mediaPolicy = (url) => new URL(url).pathname !== '/subs/es.vtt';
  const subtitlePolicy = (url) => new URL(url).pathname === '/subs/es.vtt';

  const legacy = await extractStreamsFromEmbed(`${base}/player`, { allowUrl: mediaPolicy });
  assert.equal(legacy.length, 1);
  assert.deepEqual(legacy[0].subtitles, []);

  const separated = await extractStreamsFromEmbed(`${base}/player`, {
    allowUrl: mediaPolicy,
    allowSubtitleUrl: subtitlePolicy,
  });
  assert.equal(separated.length, 1);
  assert.deepEqual(separated[0].subtitles.map((subtitle) => subtitle.url), [`${base}/subs/es.vtt`]);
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

test('Vimeos submits its single-use playback form with the GET cookie before extracting HLS', async (t) => {
  let base = '';
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(body).toString() });
    res.setHeader('Content-Type', 'text/html');
    if (req.method === 'GET' && req.url === '/embed-abc.html?cf=fixture') {
      res.setHeader('Set-Cookie', 'pg_session=fixture-cookie; Path=/; HttpOnly');
      return res.end(`<html><h1>Loading video</h1>
        <form id="playback" method="post" action="/embed-abc.html?cf=fixture">
          <input value="playback" name="op" type="hidden">
          <input name="file_code" value="abc" type="hidden">
          <input type="hidden" value="challenge token" name="pg_challenge">
          <input name="pg_credential" value="credential" type="hidden">
          <input name="pg_context" value="ctx" type="hidden">
        </form></html>`);
    }
    if (req.method === 'POST' && req.url === '/embed-abc.html?cf=fixture' &&
        req.headers.cookie === 'pg_session=fixture-cookie' &&
        new URLSearchParams(Buffer.concat(body).toString()).get('pg_challenge') === 'challenge token') {
      return res.end(`<script>window.VIDAPI_CF_STREAM_RESPONSE={"data":{"stream_urls":["${base}/hls2/film_,n,h,.urlset/master.m3u8?t=fixture&v=1,2"]}};</script>`);
    }
    res.writeHead(403).end('No stream');
  });
  await listen(server);
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;

  const streams = await extractStreamsFromEmbed(`${base}/embed-abc.html?cf=fixture`, {
    host: 'vimeos.net', referer: 'https://videoapi.la/e/movie/550', language: 'LAT',
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/hls2/film_,n,h,.urlset/master.m3u8?t=fixture&v=1,2`);
  assert.equal(streams[0].format, 'hls');
  assert.deepEqual(requests.map((r) => r.method), ['GET', 'POST']);
  assert.equal(requests[1].headers.origin, base);
  assert.equal(requests[1].headers.referer, 'https://videoapi.la/e/movie/550');
  assert.equal(new URLSearchParams(requests[1].body).get('pg_context'), 'ctx');
});

test('Vimeos reads XVSPlaybackGuard JSON grants without evaluating player JavaScript', async (t) => {
  const credential = 'a1'.repeat(32);
  let base = '';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    const grant = JSON.stringify({
      url: `${base}/hls/master.m3u8?x=1&y=2`,
      credential,
      meta: { note: '} {' },
    }).replaceAll('&', '&amp;');
    res.end(`<script>XVSPlaybackGuard.create(${grant});</script>`);
  });
  await listen(server);
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;

  const streams = await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'vimeos.net' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/hls/master.m3u8?x=1&y=2`);
  assert.equal(streams[0].headers['X-XVS-Playback'], credential);
  assert.equal(streams[0].playbackCredentialOrigin, base);
  assert.equal(streams[0].headers.Referer, `${base}/`);
});

test('Vimeos keeps only the credentialed grant when the page also prints the same playlist generically', async (t) => {
  const credential = 'b2'.repeat(32);
  let base = '';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    const grant = JSON.stringify({ url: `${base}/hls/master.m3u8?pg=grant-token`, credential });
    res.end(`<script>XVSPlaybackGuard.create(${grant});</script>
      <script>var player = { file: "${base}/hls/master.m3u8?pg=generic-token" };</script>`);
  });
  await listen(server);
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;

  const streams = await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'vimeos.net' });
  assert.equal(streams.length, 1, 'the uncredentialed twin of a granted playlist must not be offered');
  assert.equal(streams[0].url, `${base}/hls/master.m3u8?pg=grant-token`);
  assert.equal(streams[0].headers['X-XVS-Playback'], credential);
});

test('Vimeos rejects malformed, off-origin and truncated grants instead of leaking or dropping the credential', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    const malformed = JSON.stringify({ url: `${base}/hls/master.m3u8`, credential: 'not-a-credential' });
    const offOrigin = JSON.stringify({ url: 'https://attacker.example/hls/master.m3u8', credential: 'a1'.repeat(32) });
    const truncated = JSON.stringify({ url: `${base}/hls/truncated.m3u8`, credential: 'a1'.repeat(32) }).slice(0, -1);
    res.end(`<script>XVSPlaybackGuard.create(${malformed});XVSPlaybackGuard.create(${offOrigin});XVSPlaybackGuard.create(${truncated};</script>`);
  });
  await listen(server);
  t.after(() => server.close());
  base = `http://127.0.0.1:${server.address().port}`;

  assert.deepEqual(await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'vimeos.net' }), []);
});

test('Vimeos refuses a cross-origin playback form even if it claims to return HLS', async (t) => {
  const offsiteRequests = [];
  const offsite = http.createServer((req, res) => {
    offsiteRequests.push(req.method);
    res.end('<script>file="https://cdn.example.com/unsafe.m3u8"</script>');
  });
  await listen(offsite);
  t.after(() => offsite.close());
  const outside = `http://127.0.0.1:${offsite.address().port}`;
  const player = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<form id="playback" method="post" action="${outside}/steal">
      <input name="op" value="playback"><input name="file_code" value="abc">
      <input name="pg_challenge" value="secret"><input name="pg_credential" value="token">
    </form>`);
  });
  await listen(player);
  t.after(() => player.close());
  const base = `http://127.0.0.1:${player.address().port}`;
  assert.deepEqual(await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'vimeos.net' }), []);
  assert.deepEqual(offsiteRequests, []);
});

test('Vimeos never follows a POST redirect with a challenge cookie to another origin', async (t) => {
  const offsiteRequests = [];
  const offsite = http.createServer((req, res) => {
    offsiteRequests.push(req.url);
    res.end('unexpected');
  });
  await listen(offsite);
  t.after(() => offsite.close());
  const outside = `http://127.0.0.1:${offsite.address().port}`;
  const player = http.createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.setHeader('Set-Cookie', 'pg_session=secret; Path=/');
      return res.end(`<form id="playback" action="/embed-abc.html" method="post">
        <input name="op" value="playback"><input name="file_code" value="abc">
        <input name="pg_challenge" value="challenge"><input name="pg_credential" value="credential">
      </form>`);
    }
    for await (const _ of req) { /* consume form */ }
    res.writeHead(302, { Location: `${outside}/stolen` }).end();
  });
  await listen(player);
  t.after(() => player.close());
  const base = `http://127.0.0.1:${player.address().port}`;
  assert.deepEqual(await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'vimeos.net' }), []);
  assert.deepEqual(offsiteRequests, []);
});

test('Vimeos does not replay a single-use POST on a same-origin HTTP 307', async (t) => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method === 'GET') {
      return res.end(`<form id="playback" action="/submit" method="post">
        <input name="op" value="playback"><input name="file_code" value="abc">
        <input name="pg_challenge" value="challenge"><input name="pg_credential" value="credential">
      </form>`);
    }
    for await (const _ of req) { /* consume form */ }
    res.writeHead(307, { Location: '/submit-again' }).end();
  });
  await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'vimeos.net' }), []);
  assert.deepEqual(requests, ['GET /embed-abc.html', 'POST /submit']);
});

test('Vimeos only submits a #playback form, not an unrelated POST form', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.method);
    res.end(`<form id="unrelated" method="post" action="/submit">
      <input name="op" value="playback"><input name="file_code" value="abc">
      <input name="pg_challenge" value="challenge"><input name="pg_credential" value="credential">
    </form>`);
  });
  await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'vimeos.net' }), []);
  assert.deepEqual(requests, ['GET']);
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

test('generic extractor preserves working iframe mirrors instead of stopping at the first', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url === '/jump') {
      res.end(`<iframe src="${base}/mirror/a"></iframe><iframe src="${base}/mirror/b"></iframe>`);
      return;
    }
    const id = req.url.endsWith('/a') ? 'a' : 'b';
    res.end(`<script>var file = "https://cdn.example.com/${id}/master.m3u8";</script>`);
  });
  const port = await listen(server);
  base = `http://127.0.0.1:${port}`;
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`${base}/jump`, { host: 'Embed' });
  assert.deepEqual(streams.map((stream) => stream.url), [
    'https://cdn.example.com/a/master.m3u8',
    'https://cdn.example.com/b/master.m3u8',
  ]);
});

test('Vimeos extractor falls back to the generic iframe resolver when its player shell changes', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url === '/vimeos') return res.end('<h1>Loading video</h1><iframe src="/player"></iframe>');
    if (req.url === '/player') return res.end('<script>var file="https://cdn.example.com/fallback/master.m3u8";</script>');
    res.end('');
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;

  const streams = await extractStreamsFromEmbed(`${base}/vimeos`, { host: 'Vimeos' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example.com/fallback/master.m3u8');
  // The shared HTTP layer coalesces the identical Vimeos GET, then the generic
  // parser follows the new wrapper iframe.
  assert.deepEqual(requests, ['/vimeos', '/player']);
});

test('VOE follows relative redirect targets once and extracts the final HLS playlist', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url === '/voe') return res.end('<script>document.location = "/final";</script>');
    if (req.url === '/final') return res.end('<script>var file = "https://cdn.example.com/voe/master.m3u8";</script>');
    res.end('');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/voe`, { host: 'VOE' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example.com/voe/master.m3u8');
  assert.deepEqual(requests, ['/voe', '/final']);
});

test('Streamtape appends stream=1 with correct URL query handling', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<script>document.getElementById("videolink").innerHTML = "https://cdn.example.com/get_video?id=abc";</script>`);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const streams = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/embed`, { host: 'Streamtape' });
  assert.equal(streams.length, 1);
  const parsed = new URL(streams[0].url);
  assert.equal(parsed.pathname, '/get_video');
  assert.equal(parsed.searchParams.get('id'), 'abc');
  assert.equal(parsed.searchParams.get('stream'), '1');
});

test('host-specific fallback extractors handle YourUpload, MixDrop, MP4Upload and Filemoon fixtures', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/yourupload/')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<meta property="og:video" content="https://cdn.example.com/yourupload.mp4">');
    }
    if (req.url.startsWith('/mixdrop/')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>MDCore.wurl = "https://cdn.example.com/mixdrop.mp4";</script>');
    }
    if (req.url.startsWith('/mp4upload/')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>player.src("https://cdn.example.com/mp4upload.mp4?sig=1");</script>');
    }
    if (req.url.startsWith('/api/videos/')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end('{}');
    }
    if (req.url.startsWith('/filemoon/')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>var sources = [{file:"https://cdn.example.com/filemoon/master.m3u8",type:"application/x-mpegURL"}];</script>');
    }
    res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;

  for (const [path, host, expected, format] of [
    ['/yourupload/embed/1', 'YourUpload', 'https://cdn.example.com/yourupload.mp4', 'mp4'],
    ['/mixdrop/e/1', 'MixDrop', 'https://cdn.example.com/mixdrop.mp4', 'mp4'],
    ['/mp4upload/embed/1', 'MP4Upload', 'https://cdn.example.com/mp4upload.mp4?sig=1', 'mp4'],
    ['/filemoon/e/1', 'Filemoon', 'https://cdn.example.com/filemoon/master.m3u8', 'hls'],
  ]) {
    const streams = await extractStreamsFromEmbed(`${base}${path}`, { host });
    assert.equal(streams[0]?.url, expected, `${host} should resolve its fixture`);
    assert.equal(streams[0]?.format, format, `${host} should preserve the right media type`);
  }
});

test('Doodstream resolves its pass_md5 token into a temporary direct-play URL', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/dood/e/token123') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<script>var pass = "/pass_md5/token123";</script>');
    }
    if (req.url === '/pass_md5/token123') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('https://cdn.example.com/temp/');
    }
    res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;

  const streams = await extractStreamsFromEmbed(`${base}/dood/e/token123`, { host: 'Doodstream' });
  assert.equal(streams.length, 1);
  const direct = new URL(streams[0].url);
  assert.match(direct.pathname, /^\/temp\/[A-Za-z0-9]{10}$/);
  assert.equal(direct.searchParams.get('token'), 'token123');
  assert.ok(direct.searchParams.has('expiry'));
  assert.equal(streams[0].format, 'mp4');
});

test('Filemoon decrypts Byse playback API payload and emits its playable rendition', async (t) => {
  const p1 = crypto.randomBytes(16);
  const p2 = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.concat([p1, p2]), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ sources: [{ url: 'https://cdn.example.com/byse/playlist.m3u8' }] }), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  let base = '';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/videos/abc123/embed/details') {
      return res.end(JSON.stringify({ embed_frame_url: `${base}/embed/abc123` }));
    }
    if (req.url === '/api/videos/abc123/embed/playback') {
      return res.end(JSON.stringify({ playback: {
        iv: iv.toString('base64url'),
        payload: ciphertext.toString('base64url'),
        key_parts: [p1.toString('base64url'), p2.toString('base64url')],
      } }));
    }
    res.writeHead(404).end('{}');
  });
  const port = await listen(server);
  t.after(() => server.close());
  base = `http://127.0.0.1:${port}`;

  const streams = await extractStreamsFromEmbed(`${base}/embed/abc123`, { host: 'Filemoon' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.example.com/byse/playlist.m3u8');
  assert.equal(streams[0].format, 'hls');
});

test('Okru extractor parses data-options metadata into direct MP4 qualities', async (t) => {
  const metadata = JSON.stringify({
    videos: [
      { name: 'sd', url: 'https://vd1.mycdn.me/?id=1&expires=4102444800&type=1' },
      { name: 'full', url: 'https://vd1.mycdn.me/?id=2&expires=4102444800000&type=1' },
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
