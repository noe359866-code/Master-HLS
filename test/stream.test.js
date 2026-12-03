import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { limitCandidates } from '../src/providers/index.js';
import {
  clearVerifyCache,
  detectQuality,
  formatBytes,
  qualityScore,
  toStremioStream,
  verifyCandidateStream,
} from '../src/utils/stream.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('detectQuality understands 1440p/4K aliases, numeric heights and CAM rips', () => {
  assert.equal(detectQuality('', '1440p'), '1440p');
  assert.equal(detectQuality('', 'UHD'), '4K');
  assert.equal(detectQuality('', 'QHD'), '1440p');
  assert.equal(detectQuality('', 'FHD'), '1080p');
  assert.equal(detectQuality('https://cdn.example.com/v.mp4?h=720'), '720p');
  assert.equal(detectQuality('', '', 1440), '1440p');
  assert.equal(detectQuality('', 'HDCAM'), 'CAM');
  assert.equal(detectQuality('', ''), 'HD');

  assert.ok(qualityScore('4K') > qualityScore('1440p'));
  assert.ok(qualityScore('1440p') > qualityScore('1080p'));
  assert.ok(qualityScore('240p') > qualityScore('CAM'));
});

test('formatBytes renders human readable sizes', () => {
  assert.equal(formatBytes(1_500_000_000), '1.40 GB');
  assert.equal(formatBytes(734_003_200), '700.0 MB');
  assert.equal(formatBytes(0), '');
  assert.equal(formatBytes(undefined), '');
});

test('verifyCandidateStream reads HLS master playlist height and caches the result', async (t) => {
  clearVerifyCache();
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n1080.m3u8\n');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const candidate = { url: `http://127.0.0.1:${port}/master.m3u8`, format: 'hls', provider: 'X' };
  const first = await verifyCandidateStream(candidate, 3000);
  assert.ok(first);
  assert.equal(first.detectedHeight, 1080);
  assert.equal(first.verified, true);

  const second = await verifyCandidateStream(candidate, 3000);
  assert.ok(second);
  assert.equal(hits, 1, 'second verification must be served from cache');

  const bypass = await verifyCandidateStream(candidate, 3000, { bypassCache: true });
  assert.ok(bypass);
  assert.equal(hits, 2);
});

test('verifyCandidateStream captures MP4 size from HEAD content-length', async (t) => {
  clearVerifyCache();
  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(734_003_200) });
      res.end();
      return;
    }
    res.writeHead(405).end();
  });
  const port = await listen(server);
  t.after(() => server.close());

  const verified = await verifyCandidateStream(
    { url: `http://127.0.0.1:${port}/movie.mp4`, format: 'mp4' },
    3000,
  );
  assert.ok(verified);
  assert.equal(verified.videoSize, 734_003_200);
});

test('verifyCandidateStream rejects HTML paywalls disguised as video/mp4', async (t) => {
  clearVerifyCache();
  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    // 200 + video/mp4 content-type, but the body is an HTML error page.
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    res.end('<!doctype html><html><head><title>Forbidden</title></head><body>paywall</body></html>');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const verified = await verifyCandidateStream(
    { url: `http://127.0.0.1:${port}/fake.mp4`, format: 'mp4' },
    3000,
  );
  assert.equal(verified, null);
});

test('toStremioStream exposes videoSize and size label, keeps direct URL + proxyHeaders', () => {
  const stream = toStremioStream(
    {
      url: 'https://cdn.example.com/movie.mp4',
      format: 'mp4',
      provider: 'FlixLatam',
      host: 'MixDrop',
      language: 'LAT',
      quality: '1080p',
      videoSize: 1_500_000_000,
      headers: { Referer: 'https://flixlatam.com/', Origin: 'https://flixlatam.com' },
      subtitles: [{ url: 'https://cdn.example.com/es.srt', lang: 'spa' }],
    },
    { titleLabel: 'Fight Club (1999)' },
  );

  assert.equal(stream.url, 'https://cdn.example.com/movie.mp4');
  assert.match(stream.name, /1080p · MP4/);
  assert.match(stream.title, /1\.40 GB/);
  assert.match(stream.title, /Fight Club \(1999\)/);
  assert.match(stream.title, /Latino/);
  // Provider and host names must never appear in the user-facing labels.
  assert.ok(!stream.name.includes('FlixLatam') && !stream.title.includes('FlixLatam'));
  assert.ok(!stream.name.includes('MixDrop') && !stream.title.includes('MixDrop'));
  assert.equal(stream.behaviorHints.videoSize, 1_500_000_000);
  assert.equal(stream.behaviorHints.notWebReady, true);
  assert.equal(stream.behaviorHints.proxyHeaders.request.Referer, 'https://flixlatam.com/');
  assert.equal(stream.subtitles.length, 1);
  assert.equal(stream.subtitles[0].lang, 'spa');
});

test('limitCandidates caps per provider and total while keeping sort order', () => {
  const list = [
    { provider: 'A', url: 'a1' },
    { provider: 'A', url: 'a2' },
    { provider: 'A', url: 'a3' },
    { provider: 'B', url: 'b1' },
    { provider: 'B', url: 'b2' },
    { provider: 'C', url: 'c1' },
  ];
  const capped = limitCandidates(list, { maxTotal: 4, maxPerProvider: 2 });
  assert.deepEqual(capped.map((c) => c.url), ['a1', 'a2', 'b1', 'b2']);

  const totalOnly = limitCandidates(list, { maxTotal: 3, maxPerProvider: 5 });
  assert.deepEqual(totalOnly.map((c) => c.url), ['a1', 'a2', 'a3']);
});

test('verifyCandidateStream times out on stalled playlists without poisoning the verification cache', { timeout: 4000 }, async (t) => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    if (++hits === 1) res.write('#EXTM3U\n');
    else res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n1080.m3u8\n');
  });
  const port = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });

  const candidate = { url: `http://127.0.0.1:${port}/stall.m3u8`, format: 'hls' };
  assert.equal(await verifyCandidateStream(candidate, 150), null);
  const verified = await verifyCandidateStream(candidate, 1500);
  assert.equal(verified.detectedHeight, 1080);
  assert.equal(hits, 2);
});

test('torrent hashes, magnets and torrent files are neither verified nor exposed', async (t) => {
  const outbound = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network request'); });
  for (const candidate of [
    { format: 'torrent', infoHash: 'a'.repeat(40) },
    { format: 'mp4', url: `magnet:?xt=urn:btih:${'a'.repeat(40)}` },
    { format: 'mp4', url: 'https://fixture.test/movie.torrent' },
  ]) {
    assert.equal(await verifyCandidateStream(candidate), null);
    assert.equal(toStremioStream(candidate), null);
  }
  assert.equal(outbound.mock.callCount(), 0);
});
