import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { limitCandidates } from '../src/providers/index.js';
import { DEFAULT_USER_AGENT } from '../src/utils/http.js';
import {
  candidateIdentity,
  clearVerifyCache,
  detectDashAudioLanguage,
  detectHlsAudioLanguage,
  detectQuality,
  formatBytes,
  hlsPlaylistHasAdSegments,
  normalizeLanguage,
  qualityEvidence,
  qualityScore,
  qualityTier,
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
  // Strict: no evidence => "Auto", never an invented "HD" claim.
  assert.equal(detectQuality('', ''), 'Auto');
  // A measured height beats an inflated text claim (provider says 4K, real 720).
  assert.equal(detectQuality('', '4K', 720), '720p');
  // CAM source trumps even a measured/claimed resolution.
  assert.equal(detectQuality('', 'HDCAM', 1080), 'CAM');

  assert.ok(qualityScore('4K') > qualityScore('1440p'));
  assert.ok(qualityScore('1440p') > qualityScore('1080p'));
  assert.ok(qualityScore('240p') > qualityScore('CAM'));
});

test('qualityEvidence flags measured vs text-claimed resolutions', () => {
  // Measured from the playlist height => trustworthy, no estimate marker.
  assert.deepEqual(qualityEvidence({ url: 'x.m3u8', quality: '1080p', detectedHeight: 1080 }), { quality: '1080p', measured: true });
  // Only a provider text claim => not measured.
  assert.deepEqual(qualityEvidence({ url: 'x.mp4', quality: '1080p' }), { quality: '1080p', measured: false });
  // Measured height overrides an inflated claim.
  assert.deepEqual(qualityEvidence({ url: 'x.m3u8', quality: '4K', detectedHeight: 720 }), { quality: '720p', measured: true });
  // No evidence at all => Auto, not measured.
  assert.deepEqual(qualityEvidence({ url: 'x.m3u8', quality: '' }), { quality: 'Auto', measured: false });
});

test('qualityTier maps resolutions to marketing tiers and labels include them', () => {
  assert.equal(qualityTier('4K'), 'UHD');
  assert.equal(qualityTier('2160p'), 'UHD');
  assert.equal(qualityTier('1440p'), 'QHD');
  assert.equal(qualityTier('1080p'), 'FHD');
  assert.equal(qualityTier('720p'), 'HD');
  assert.equal(qualityTier('576p'), 'SD');
  assert.equal(qualityTier('480p'), 'SD');
  assert.equal(qualityTier('360p'), 'SD');
  assert.equal(qualityTier('Auto'), '');
  assert.equal(qualityTier('CAM'), '');
  // Measured 4K HLS reads "4K · UHD · HLS"; a claimed 720p MP4 keeps "~" + tier.
  const uhd = toStremioStream({ url: 'https://c.test/m.m3u8', format: 'hls', quality: '4K', detectedHeight: 2160, language: 'SUB' });
  assert.match(uhd.name, /4K · UHD · HLS/);
  const hd = toStremioStream({ url: 'https://c.test/m.mp4', format: 'mp4', quality: '720p', language: 'CAST' });
  assert.match(hd.name, /~720p · HD · MP4/);
});

test('only 4K streams reveal their provider; hosts never leak', () => {
  // 4K is the exception to the provider-free design: the source is shown.
  const uhd = toStremioStream({ url: 'https://cdn.test/m.mp4', format: 'mp4', quality: '4K', detectedHeight: 2160, language: 'SUB', provider: 'Youplex', host: 'SomeCDN' });
  assert.match(uhd.name, /4K · UHD · MP4 · Youplex/);
  assert.ok(!uhd.name.includes('SomeCDN') && !uhd.title.includes('SomeCDN'), 'the host must never be exposed');

  // Every quality below 4K keeps its provider-free label.
  const fhd = toStremioStream({ url: 'https://cdn.test/m.mp4', format: 'mp4', quality: '1080p', language: 'LAT', provider: 'Cuevana3', host: 'MixDrop' });
  assert.ok(!fhd.name.includes('Cuevana3') && !fhd.title.includes('Cuevana3'));
  assert.ok(!fhd.name.includes('MixDrop') && !fhd.title.includes('MixDrop'));

  // A 4K stream with no provider field stays clean (no trailing separator).
  const noProv = toStremioStream({ url: 'https://cdn.test/m.m3u8', format: 'hls', quality: '4K', detectedHeight: 2160, language: 'SUB' });
  assert.match(noProv.name, /4K · UHD · HLS/);
  assert.ok(!/·\s*$/.test(noProv.name));
});

test('toStremioStream marks estimated quality (~) and estimated weight (≈)', () => {
  // MP4 with only a text-claimed resolution and an exact Content-Length size.
  const mp4 = toStremioStream({ url: 'https://c.test/m.mp4', format: 'mp4', quality: '1080p', language: 'LAT', videoSize: 1_500_000_000 });
  assert.match(mp4.name, /~1080p · FHD · MP4/);
  assert.match(mp4.title, /💾 1\.40 GB/);
  assert.ok(!mp4.title.includes('≈'), 'exact MP4 size must not be marked approximate');

  // HLS with a measured height (clean quality) and an estimated weight.
  const hls = toStremioStream({ url: 'https://c.test/m.m3u8', format: 'hls', quality: '1080p', detectedHeight: 1080, language: 'LAT', videoSize: 1_400_000_000, videoSizeEstimated: true });
  assert.match(hls.name, /1080p · FHD · HLS/);
  assert.ok(!hls.name.includes('~'), 'measured HLS quality must not carry the estimate marker');
  assert.match(hls.title, /💾 ≈ 1\.30 GB/);

  // No quality evidence => Auto, no estimate marker, no invented size.
  const auto = toStremioStream({ url: 'https://c.test/m.m3u8', format: 'hls', quality: '', language: 'SUB' });
  assert.match(auto.name, /Auto · HLS/);
  assert.ok(!auto.title.includes('💾'), 'no size is invented when unknown');
});

test('candidate identities normalize header casing and order without merging different playback access', () => {
  const url = 'https://cdn.example/movie.m3u8';
  const base = candidateIdentity({ url, headers: { Referer: 'https://first.example/', Origin: 'https://first.example' } });
  assert.equal(base, candidateIdentity({ url, headers: { origin: 'https://first.example', referer: 'https://first.example/' } }));
  assert.equal(candidateIdentity({ url }), candidateIdentity({ url, headers: { 'user-agent': DEFAULT_USER_AGENT } }));
  assert.notEqual(base, candidateIdentity({ url, headers: { Referer: 'https://second.example/', Origin: 'https://first.example' } }));
  assert.notEqual(base, candidateIdentity({ url: `${url}?token=other`, headers: { Referer: 'https://first.example/', Origin: 'https://first.example' } }));
});

test('subtitle URLs reject unsafe schemes, private hosts and credentials without breaking valid tracks', () => {
  const stream = toStremioStream({ url: 'https://cdn.example/movie.m3u8', subtitles: [
    { url: 'javascript:alert(1)', lang: 'spa' }, { url: 'data:text/vtt,unsafe', lang: 'spa' },
    { url: 'http://127.0.0.1/private.vtt', lang: 'spa' }, { url: 'http://[::1]/private.vtt' },
    { url: 'https://localhost/private.vtt' }, { url: 'https://user:pass@subs.example/private.vtt' },
    { url: 'https://subs.example/thumbnail.vtt' }, { url: 'https://subs.example/es.vtt', lang: 'spa' },
    { url: 'https://subs.example/en.vtt', lang: 42 },
  ] });
  assert.deepEqual(stream.subtitles, [
    { id: 'sub-1', url: 'https://subs.example/es.vtt', lang: 'spa' },
    { id: 'sub-2', url: 'https://subs.example/en.vtt', lang: 'spa' },
  ]);
  assert.equal(toStremioStream({ url: 'https://cdn.example/movie.m3u8', subtitles: [{ url: 'javascript:alert(1)' }] }).subtitles, undefined);
});

test('formatBytes renders human readable sizes', () => {
  assert.equal(formatBytes(1_500_000_000), '1.40 GB');
  assert.equal(formatBytes(734_003_200), '700.0 MB');
  assert.equal(formatBytes(0), '');
  assert.equal(formatBytes(undefined), '');
});

test('an opaque MP4 HEAD failure is not cached as a dead stream', async (t) => {
  clearVerifyCache();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return { status: 0, ok: false, headers: new Headers(), body: null };
  });
  const candidate = { url: 'https://cdn.example/opaque.mp4' };
  assert.equal(await verifyCandidateStream(candidate), null);
  assert.equal(await verifyCandidateStream(candidate), null);
  assert.equal(calls, 2);
});

test('verifyCandidateStream reads HLS master height, estimates weight from the variant and caches', async (t) => {
  clearVerifyCache();
  let masterHits = 0;
  let variantHits = 0;
  // 20 segments x 6 s = 120 s of VOD; 5 Mbps => 75,000,000 bytes.
  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n'
    + Array.from({ length: 20 }, (_, i) => `#EXTINF:6.0,\nseg${i}.ts`).join('\n')
    + '\n#EXT-X-ENDLIST\n';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    if (req.url === '/master.m3u8') {
      masterHits++;
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n1080.m3u8\n');
    } else {
      variantHits++;
      res.end(media);
    }
  });
  const port = await listen(server);
  t.after(() => server.close());

  const candidate = { url: `http://127.0.0.1:${port}/master.m3u8`, format: 'hls', provider: 'X' };
  const first = await verifyCandidateStream(candidate, 3000);
  assert.ok(first);
  assert.equal(first.detectedHeight, 1080);
  assert.equal(first.verified, true);
  assert.equal(first.videoSize, 75_000_000);
  assert.equal(first.videoSizeEstimated, true);
  assert.equal(masterHits, 1);
  assert.equal(variantHits, 1);

  const second = await verifyCandidateStream(candidate, 3000);
  assert.ok(second);
  assert.equal(second.videoSize, 75_000_000);
  assert.equal(masterHits, 1, 'second verification must be served from cache');
  assert.equal(variantHits, 1, 'cached verification must not refetch the variant');

  const bypass = await verifyCandidateStream(candidate, 3000, { bypassCache: true });
  assert.ok(bypass);
  assert.equal(masterHits, 2);
  assert.equal(variantHits, 2);
});

test('verifyCandidateStream estimates weight for a direct HLS media playlist', async (t) => {
  clearVerifyCache();
  // A single-quality media playlist (no master): 10 segments x 6 s = 60 s.
  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n'
    + Array.from({ length: 10 }, (_, i) => `#EXTINF:6.0,\nseg${i}.ts`).join('\n')
    + '\n#EXT-X-ENDLIST\n';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    res.end(media);
  });
  const port = await listen(server);
  t.after(() => server.close());

  // No BANDWIDTH/RESOLUTION: bitrate is estimated from the claimed 720p quality.
  const verified = await verifyCandidateStream(
    { url: `http://127.0.0.1:${port}/index.m3u8`, format: 'hls', quality: '720p' },
    3000,
  );
  assert.ok(verified);
  // 2.5 Mbps (720p heuristic) x 60 s / 8 = 18,750,000 bytes.
  assert.equal(verified.videoSize, 18_750_000);
  assert.equal(verified.videoSizeEstimated, true);
});

test('hlsPlaylistHasAdSegments only flags ad-CDN segment URIs, not comments or tag text', () => {
  const ad = '#EXTM3U\n#EXTINF:6.0,\nhttps://v16m-default.tiktokcdn.com/video/tos/seg1.ts\n';
  const normal = '#EXTM3U\n#EXTINF:6.0,\nhttps://cdn.example.com/movie/seg1.ts\n';
  const mentionedInComment = '#EXTM3U\n#EXT-X-COMMENT: not tiktokcdn content\n#EXTINF:6.0,\nseg1.ts\n';
  assert.equal(hlsPlaylistHasAdSegments(ad), true);
  assert.equal(hlsPlaylistHasAdSegments(normal), false);
  assert.equal(hlsPlaylistHasAdSegments(mentionedInComment), false);
});

test('verifyCandidateStream refuses ad-CDN playlists (direct media and master variants)', async (t) => {
  clearVerifyCache();
  const adMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n'
    + '#EXTINF:6.0,\nhttps://v16m-default.tiktokcdn.com/ad/seg1.ts\n#EXT-X-ENDLIST\n';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    if (req.url === '/master.m3u8') {
      return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nvariant.m3u8\n');
    }
    res.end(adMedia);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const adReported = [];
  assert.equal(
    await verifyCandidateStream(
      { url: `http://127.0.0.1:${port}/index.m3u8`, format: 'hls' }, 3000,
      { bypassCache: true, onAdPlaylist: (candidate) => adReported.push(candidate.url) },
    ),
    null,
    'a direct media playlist of ad segments must not verify',
  );
  assert.equal(
    await verifyCandidateStream(
      { url: `http://127.0.0.1:${port}/master.m3u8`, format: 'hls' }, 3000,
      { bypassCache: true, onAdPlaylist: (candidate) => adReported.push(candidate.url) },
    ),
    null,
    'a master whose variant serves ad segments must not verify',
  );
  assert.equal(adReported.length, 2, 'the orchestrator is told which candidates are ads so it can drop them');
});

test('verifyCandidateStream does not invent a weight for live HLS (no ENDLIST)', async (t) => {
  clearVerifyCache();
  const live = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n#EXTINF:6.0,\nseg1.ts\n';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    res.end(live);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const verified = await verifyCandidateStream(
    { url: `http://127.0.0.1:${port}/live.m3u8`, format: 'hls', quality: '1080p' },
    3000,
  );
  assert.ok(verified);
  assert.equal(verified.videoSize, undefined, 'live streams have no fixed total size');
  assert.ok(!verified.videoSizeEstimated);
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

test('verifyCandidateStream validates MKV with a bounded EBML Range probe', async (t) => {
  clearVerifyCache();
  const requests = [];
  const prefix = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x82, 0x88, 1, 2, 3, 4, 5, 6, 7, 8]);
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, range: req.headers.range || '' });
    if (req.url === '/movie.mkv' || req.url === '/extensionless') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'video/x-matroska', 'Content-Length': '2000000' });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': 'video/x-matroska',
        'Content-Length': String(prefix.length),
        'Content-Range': `bytes 0-${prefix.length - 1}/2000000`,
      });
      res.end(prefix);
      return;
    }
    if (req.url === '/fake.mkv') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'video/x-matroska', 'Content-Length': '2000000' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/x-matroska' });
      res.end('<!doctype html><html><body>paywall</body></html>');
      return;
    }
    res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const base = `http://127.0.0.1:${port}`;

  const verified = await verifyCandidateStream({ url: `${base}/movie.mkv`, provider: 'Fixture' }, 3000, { bypassCache: true });
  assert.ok(verified);
  assert.equal(verified.format, 'mkv');
  assert.equal(verified.verified, true);
  assert.equal(verified.videoSize, 2_000_000);
  const extensionless = await verifyCandidateStream({ url: `${base}/extensionless`, format: 'mkv', provider: 'Fixture' }, 3000, { bypassCache: true });
  assert.equal(extensionless.format, 'mkv');
  assert.equal(await verifyCandidateStream({ url: `${base}/fake.mkv`, provider: 'Fixture' }, 3000, { bypassCache: true }), null,
    'a Matroska MIME must not make an HTML paywall playable');
  assert.deepEqual(requests.map(({ method, url }) => `${method} ${url}`), [
    'HEAD /movie.mkv', 'GET /movie.mkv',
    'HEAD /extensionless', 'GET /extensionless',
    'HEAD /fake.mkv', 'GET /fake.mkv',
  ]);
  assert.ok(requests.filter(({ method }) => method === 'GET').every(({ range }) => range === 'bytes=0-1023'));
});

test('toStremioStream delivers direct MKV without torrent fields', () => {
  const stream = toStremioStream({
    url: 'https://cdn.example.com/movie.mkv',
    format: 'mkv',
    quality: '1080p',
    language: 'LAT',
    verified: true,
  });
  assert.ok(stream);
  assert.equal(stream.url, 'https://cdn.example.com/movie.mkv');
  assert.match(stream.name, /1080p · FHD · MKV/);
  assert.equal(stream.behaviorHints.bingeGroup, 'fanpelis-lat-mkv');
  assert.equal(Object.hasOwn(stream, 'infoHash'), false);
  assert.equal(Object.hasOwn(stream, 'sources'), false);
});

test('toStremioStream exposes videoSize and size label, keeps direct URL + proxyHeaders', () => {
  const stream = toStremioStream(
    {
      url: 'https://cdn.example.com/movie.mp4',
      format: 'mp4',
      provider: 'Cuevana3',
      host: 'MixDrop',
      language: 'LAT',
      quality: '1080p',
      videoSize: 1_500_000_000,
      headers: { Referer: 'https://cuevanas3.pro/', Origin: 'https://cuevanas3.pro' },
      subtitles: [{ url: 'https://cdn.example.com/es.srt', lang: 'spa' }],
    },
    { titleLabel: 'Fight Club (1999)' },
  );

  assert.equal(stream.url, 'https://cdn.example.com/movie.mp4');
  assert.match(stream.name, /1080p · FHD · MP4/);
  assert.match(stream.title, /1\.40 GB/);
  assert.match(stream.title, /Fight Club \(1999\)/);
  assert.match(stream.title, /Latino/);
  // Provider and host names must never appear in the user-facing labels.
  assert.ok(!stream.name.includes('Cuevana3') && !stream.title.includes('Cuevana3'));
  assert.ok(!stream.name.includes('MixDrop') && !stream.title.includes('MixDrop'));
  assert.equal(stream.behaviorHints.videoSize, 1_500_000_000);
  assert.equal(stream.behaviorHints.notWebReady, true);
  assert.equal(stream.behaviorHints.proxyHeaders.request.Referer, 'https://cuevanas3.pro/');
  assert.equal(stream.subtitles.length, 1);
  assert.equal(stream.subtitles[0].lang, 'spa');
});

test('toStremioStream forwards a playback grant only for a valid Vimeos candidate', () => {
  const credential = 'c3'.repeat(32);
  const candidate = {
    url: 'https://cdn.vimeos.net/movie/master.m3u8',
    format: 'hls',
    host: 'Vimeos',
    headers: { 'X-XVS-Playback': credential },
  };
  const stream = toStremioStream(candidate);
  assert.equal(stream.behaviorHints.notWebReady, true);
  assert.equal(stream.behaviorHints.proxyHeaders.request['X-XVS-Playback'], credential);

  const otherHost = toStremioStream({ ...candidate, host: 'Other' });
  assert.equal(otherHost.behaviorHints.proxyHeaders, undefined);
  const malformed = toStremioStream({
    ...candidate,
    headers: { 'X-XVS-Playback': 'not-a-credential' },
  });
  assert.equal(malformed.behaviorHints.proxyHeaders, undefined);

  const scoped = { ...candidate, playbackCredentialOrigin: 'https://cdn.vimeos.net' };
  const redirected = toStremioStream({ ...scoped, finalUrl: 'https://attacker.example/movie/master.m3u8' });
  assert.equal(redirected.behaviorHints.proxyHeaders, undefined);
  const lookalike = toStremioStream({ ...scoped, finalUrl: 'https://cdn.vimeos.net.attacker.example/master.m3u8' });
  assert.equal(lookalike.behaviorHints.proxyHeaders, undefined);
  const sameOrigin = toStremioStream({ ...scoped, finalUrl: 'https://cdn.vimeos.net/movie/final.m3u8' });
  assert.equal(sameOrigin.behaviorHints.proxyHeaders.request['X-XVS-Playback'], credential);
});

test('toStremioStream does not forward a FlyStream cookie to a redirect outside its scope', () => {
  const candidate = {
    url: 'https://cdn.flystream.net/movie/master.m3u8',
    format: 'hls',
    provider: 'FlyStream',
    cookieDomain: 'flystream.net',
    headers: { Cookie: 'session=private' },
  };
  const direct = toStremioStream(candidate);
  assert.equal(direct.behaviorHints.proxyHeaders.request.Cookie, 'session=private');
  const subdomain = toStremioStream({ ...candidate, finalUrl: 'https://media.flystream.net/final.m3u8' });
  assert.equal(subdomain.behaviorHints.proxyHeaders.request.Cookie, 'session=private');
  const redirected = toStremioStream({ ...candidate, finalUrl: 'https://attacker.example/final.m3u8' });
  assert.equal(redirected.behaviorHints.proxyHeaders, undefined);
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
  let masterHits = 0;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    if (req.url === '/stall.m3u8') {
      masterHits++;
      if (masterHits === 1) { res.write('#EXTM3U\n'); return; } // stall: never ends
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n1080.m3u8\n');
    } else {
      res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n');
    }
  });
  const port = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });

  const candidate = { url: `http://127.0.0.1:${port}/stall.m3u8`, format: 'hls' };
  assert.equal(await verifyCandidateStream(candidate, 150), null);
  const verified = await verifyCandidateStream(candidate, 1500);
  assert.equal(verified.detectedHeight, 1080);
  assert.equal(masterHits, 2, 'the stalled first read must not be cached; the master is refetched once');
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

test('toStremioStream formats title icons, subtitle badges, and playback status cleanly', () => {
  const movie = toStremioStream(
    {
      url: 'https://cdn.example/video.m3u8',
      format: 'hls',
      quality: '1080p',
      detectedHeight: 1080,
      language: 'LAT',
      verified: true,
      subtitles: [
        { url: 'https://cdn.example/es.vtt', lang: 'spa' },
        { url: 'https://cdn.example/en.vtt', lang: 'eng' },
      ],
    },
    { titleLabel: 'Dune: Part Two (2024)' },
  );
  assert.match(movie.title, /^🎬 Dune: Part Two \(2024\)\n/);
  assert.match(movie.title, /💬 Sub ES\/EN/);
  assert.match(movie.title, /✓ Verificado/);

  const episode = toStremioStream(
    {
      url: 'https://cdn.example/ep.mpd',
      format: 'dash',
      quality: '720p',
      detectedHeight: 720,
      language: 'CAS',
      dashOnly: true,
    },
    { titleLabel: 'Breaking Bad · S01E01 — Pilot' },
  );
  assert.match(episode.title, /^📺 Breaking Bad · S01E01 — Pilot\n/);
  assert.match(episode.title, /⚠ DASH/);
});

test('normalizeLanguage never labels unknown or English streams as Latino', () => {
  assert.deepEqual(normalizeLanguage(''), { code: 'UNK', label: '🎧 Audio N/D' });
  assert.deepEqual(normalizeLanguage('No identificado'), { code: 'UNK', label: '🎧 Audio N/D' });
  assert.deepEqual(normalizeLanguage('en'), { code: 'ENG', label: '🇺🇸 Inglés' });
  assert.deepEqual(normalizeLanguage('English'), { code: 'ENG', label: '🇺🇸 Inglés' });
  assert.deepEqual(normalizeLanguage('Inglés'), { code: 'ENG', label: '🇺🇸 Inglés' });
  assert.deepEqual(normalizeLanguage('SUB'), { code: 'SUB', label: '📝 Subtitulado' });
  assert.deepEqual(normalizeLanguage('LAT'), { code: 'LAT', label: '🇲🇽 Latino' });
  assert.deepEqual(normalizeLanguage('CAST'), { code: 'CAST', label: '🇪🇸 Castellano' });
  assert.deepEqual(normalizeLanguage('DUAL'), { code: 'DUAL', label: '🌐 Dual' });
  assert.deepEqual(normalizeLanguage('Audio original'), { code: 'ORG', label: '🎙 Audio original' });
  // Word boundaries prevent substrings like "template" from triggering LAT.
  assert.equal(normalizeLanguage('template').code, 'TEMPLATE');
});

test('verifyCandidateStream inspects HLS and DASH audio tracks to correct false Latino tags', async (t) => {
  clearVerifyCache();
  assert.equal(
    detectHlsAudioLanguage('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en",NAME="English"\n'),
    'ENG',
  );
  assert.equal(
    detectHlsAudioLanguage(
      '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="es-419",NAME="Latino"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en",NAME="English"\n',
    ),
    'DUAL',
  );
  assert.equal(
    detectDashAudioLanguage('<MPD><Period><AdaptationSet contentType="audio" lang="en"></AdaptationSet></Period></MPD>'),
    'ENG',
  );

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    if (req.url === '/master-en.m3u8') {
      res.end(
        '#EXTM3U\n'
        + '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="aud-en.m3u8"\n'
        + '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="aud"\n1080.m3u8\n',
      );
      return;
    }
    res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const mislabeled = await verifyCandidateStream(
    { url: `http://127.0.0.1:${port}/master-en.m3u8`, format: 'hls', language: 'LAT' },
    3000,
  );
  assert.equal(mislabeled.language, 'ENG');
  const stremio = toStremioStream(mislabeled);
  assert.match(stremio.title, /🇺🇸 Inglés/);
  assert.ok(!stremio.title.includes('Latino'));

  // Cached verification preserves resolution even for an untagged candidate.
  const cached = await verifyCandidateStream(
    { url: `http://127.0.0.1:${port}/master-en.m3u8`, format: 'hls', language: '' },
    3000,
  );
  assert.equal(cached.language, 'ENG');
});

test('verifyCandidateStream accepts BOM-prefixed HLS playlists and .m3u8 inside query params', async (t) => {
  clearVerifyCache();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    res.end('\uFEFF#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const url = `http://127.0.0.1:${port}/proxy?url=https://origin.test/master.m3u8&token=abc`;
  const verified = await verifyCandidateStream({ url }, 3000);
  assert.ok(verified);
  assert.equal(verified.format, 'hls');
});
