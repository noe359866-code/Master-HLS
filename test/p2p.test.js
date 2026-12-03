import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  detectSpanish,
  normalizeUpstreamBase,
  p2pStreamUrl,
  parseReleaseTags,
  resolveP2PStreams,
  toP2PCandidate,
  torrentioBase,
} from '../src/providers/p2p.js';
import { toStremioStream, verifyCandidateStream } from '../src/utils/stream.js';

const HASH = (ch) => ch.repeat(40);

const UPSTREAM_STREAMS = [
  { name: 'Torrentio\n4K', title: 'Movie.2023.2160p.WEB-DL.DDP5.1.H265-GRP\n👤 250 💾 15.2 GB', infoHash: HASH('a'), fileIdx: 1 },
  { name: 'Torrentio\n1080p', title: 'Movie.2023.1080p.BluRay.x264-GRP\n👤 120 💾 8.1 GB', infoHash: HASH('b') },
  { name: 'Torrentio\n1080p', title: 'Movie.2023.1080p.Latino.WEB-DL\n👤 90 💾 4.0 GB', infoHash: HASH('c') },
  { name: 'Torrentio\n720p', title: 'Movie.2023.720p.WEB\n👤 500 💾 2 GB', infoHash: HASH('d') },
  { name: 'Torrentio\n1080p', title: 'Movie.2023.CAMRip.1080p.x264\n👤 10', infoHash: HASH('e') },
  { name: 'Torrentio', title: 'Movie.2023.WEB-DL-GRP\n👤 10', infoHash: HASH('f') },
  { name: 'Debrid', title: '1080p cached', url: 'https://debrid.example.com/file.mp4' },
];

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('toP2PCandidate hard-gates everything outside 1080p–4K', () => {
  const ok4k = toP2PCandidate(UPSTREAM_STREAMS[0]);
  assert.equal(ok4k.quality, '4K');
  assert.equal(ok4k.infoHash, HASH('a'));
  assert.equal(ok4k.fileIdx, 1);
  assert.equal(ok4k.seeders, 250);
  assert.ok(ok4k.videoSize > 15 * 1024 ** 3);
  assert.equal(ok4k.provider, 'P2P');
  assert.equal(ok4k.format, 'torrent');

  const ok1080 = toP2PCandidate(UPSTREAM_STREAMS[1]);
  assert.equal(ok1080.quality, '1080p');
  assert.equal(ok1080.seeders, 120);

  const lat = toP2PCandidate(UPSTREAM_STREAMS[2]);
  assert.equal(lat.language, 'LAT');

  assert.equal(toP2PCandidate(UPSTREAM_STREAMS[3]), null); // 720p
  assert.equal(toP2PCandidate(UPSTREAM_STREAMS[4]), null); // CAM even tagged 1080p
  assert.equal(toP2PCandidate(UPSTREAM_STREAMS[5]), null); // unknown resolution
  assert.equal(toP2PCandidate(UPSTREAM_STREAMS[6]), null); // debrid URL, no infoHash
  assert.equal(toP2PCandidate(null), null);
  assert.equal(toP2PCandidate({ infoHash: 'xyz', title: '1080p' }), null); // invalid hash

  // 1440p is inside the band; screener/telesync never pass.
  assert.equal(toP2PCandidate({ infoHash: HASH('1'), title: 'Show.S01.1440p.WEB' }).quality, '1440p');
  assert.equal(toP2PCandidate({ infoHash: HASH('1'), title: 'Movie.2160p.SCREENER' }), null);
  assert.equal(toP2PCandidate({ infoHash: HASH('1'), title: 'Movie.1080p.HDTS' }), null);

  // "Solo 4K" mode drops 1080p/1440p.
  assert.equal(toP2PCandidate(UPSTREAM_STREAMS[1], { minHeight: 2160 }), null);
  assert.equal(toP2PCandidate(UPSTREAM_STREAMS[0], { minHeight: 2160 }).quality, '4K');
  // The floor can never be lowered below 1080.
  assert.equal(toP2PCandidate(UPSTREAM_STREAMS[3], { minHeight: 480 }), null);
});

test('p2pStreamUrl builds IMDb movie/series ids and rejects tmdb-only targets', () => {
  assert.equal(
    p2pStreamUrl('https://x.example/', { type: 'movie', imdbId: 'tt0133093' }),
    'https://x.example/stream/movie/tt0133093.json',
  );
  assert.equal(
    p2pStreamUrl('https://x.example', { type: 'series', imdbId: 'tt0903747', season: 1, episode: 2 }),
    'https://x.example/stream/series/tt0903747:1:2.json',
  );
  assert.equal(p2pStreamUrl('https://x.example', { type: 'series', imdbId: 'tt0903747' }), null);
  assert.equal(p2pStreamUrl('https://x.example', { type: 'movie', tmdbId: '550' }), null);
  assert.equal(p2pStreamUrl('', { type: 'movie', imdbId: 'tt0133093' }), null);
});

test('normalizeUpstreamBase strips /manifest.json and torrentioBase pre-filters low quality', () => {
  assert.equal(
    normalizeUpstreamBase('https://mediafusion.elfhosted.com/abc123/manifest.json'),
    'https://mediafusion.elfhosted.com/abc123',
  );
  assert.equal(normalizeUpstreamBase('https://x.example///'), 'https://x.example');
  assert.equal(normalizeUpstreamBase('not a url'), '');
  assert.equal(normalizeUpstreamBase(''), '');
  const base = torrentioBase('https://torrentio.strem.fun');
  assert.ok(base.includes('qualityfilter=480p,720p,scr,cam'));
  assert.ok(base.includes('sort=qualitysize'));
  // Spanish priority by default, exactly like a hand-configured Torrentio.
  assert.ok(base.includes('language=spanish,latino'));
  assert.ok(torrentioBase('https://x.example', { language: 'lat' }).includes('language=latino'));
  assert.ok(torrentioBase('https://x.example', { language: 'cast' }).includes('language=spanish'));
  assert.ok(!torrentioBase('https://x.example', { language: 'all' }).includes('language='));
});

test('parseReleaseTags / detectSpanish recognize REMUX, HDR, DV and Spanish audio', () => {
  const remux = parseReleaseTags('Movie.2023.2160p.UHD.BluRay.REMUX.DV.HDR10.x265-GROUP');
  assert.equal(remux.remux, true);
  assert.equal(remux.tier, 3);
  assert.ok(remux.tags.includes('REMUX'));
  assert.ok(remux.tags.includes('DV'));
  assert.ok(remux.tags.includes('HDR10'));
  assert.ok(remux.tags.includes('x265'));

  assert.equal(parseReleaseTags('Show.S01E01.1080p.WEB-DL').tier, 1);
  assert.equal(parseReleaseTags('Movie.1080p.BluRay.x264').tier, 2);
  assert.equal(parseReleaseTags('Movie.1080p.HDTV').remux, false);

  assert.equal(detectSpanish('Movie.1080p.Latino.WEB-DL'), 'LAT');
  assert.equal(detectSpanish('Movie.1080p.Castellano.BluRay'), 'CAST');
  assert.equal(detectSpanish('Movie.1080p.Spanish.REMUX'), 'CAST');
  assert.equal(detectSpanish('Movie.1080p.Dual.Latino'), 'LAT');
  assert.equal(detectSpanish('Movie.2160p.REMUX-GROUP'), null);
});

test('P2P profiles: solo REMUX, preferencia REMUX/BluRay y solo español', async (t) => {
  const streams = [
    { name: 'T\n4K', title: 'Movie.2023.2160p.WEB-DL.x265\n👤 300 💾 15 GB', infoHash: HASH('1') },
    { name: 'T\n4K', title: 'Movie.2023.2160p.UHD.BluRay.REMUX.DV.HDR\n👤 20 💾 60 GB', infoHash: HASH('2') },
    { name: 'T\n1080p', title: 'Movie.2023.1080p.Castellano.BluRay.REMUX\n👤 15 💾 25 GB', infoHash: HASH('3') },
    { name: 'T\n1080p', title: 'Movie.2023.1080p.WEB-DL\n👤 400 💾 4 GB', infoHash: HASH('4') },
  ];
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ streams }));
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const media = { type: 'movie', imdbId: 'tt0133093' };
  const cfg = { torrentioBaseUrl: base, providerTimeoutMs: 4000 };

  // Solo REMUX: only the two REMUX releases survive.
  const remuxOnly = await resolveP2PStreams(media, { ...cfg, p2pProfile: 'remux' });
  assert.deepEqual(remuxOnly.map((c) => c.infoHash), [HASH('2'), HASH('3')]);

  // Prefer (default): at 4K the REMUX beats the WEB-DL despite fewer seeders.
  const prefer = await resolveP2PStreams(media, cfg);
  assert.deepEqual(prefer.map((c) => c.infoHash), [HASH('2'), HASH('1'), HASH('3'), HASH('4')]);

  // Solo español: only the Castellano REMUX has Spanish audio.
  const esOnly = await resolveP2PStreams(media, { ...cfg, p2pSpanishOnly: true });
  assert.deepEqual(esOnly.map((c) => c.infoHash), [HASH('3')]);
  assert.equal(esOnly[0].language, 'CAST');

  // Labels carry the release chips, still provider-free.
  const stream = toStremioStream(prefer[0]);
  assert.ok(stream.title.includes('REMUX'));
  assert.ok(stream.title.includes('DV'));
  assert.ok(!stream.title.includes('Torrentio'));
});

test('a user-pasted Torrentio config URL is used verbatim (their español/REMUX config)', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ streams: UPSTREAM_STREAMS }));
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const own = `${base}/language=spanish,latino|sort=qualitysize|qualityfilter=480p,720p,scr,cam`;

  const out = await resolveP2PStreams(
    { type: 'movie', imdbId: 'tt0133093' },
    { torrentioConfigUrl: `${own}/manifest.json`, providerTimeoutMs: 4000 },
  );
  assert.ok(out.length > 0);
  assert.equal(seen.length, 1);
  // Their option path is preserved, not replaced by the built-in defaults.
  assert.ok(decodeURIComponent(seen[0]).startsWith('/language=spanish,latino|sort=qualitysize|qualityfilter=480p,720p,scr,cam/stream/movie/tt0133093.json'));
});

test('resolveP2PStreams merges upstreams, dedupes by infoHash and keeps only 1080p–4K', async (t) => {
  const server = http.createServer((req, res) => {
    if (/^\/.*\/stream\/movie\/tt0133093\.json$/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ streams: UPSTREAM_STREAMS }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;

  const media = { type: 'movie', imdbId: 'tt0133093', title: 'The Matrix', year: 1999 };
  const config = {
    torrentioBaseUrl: base,
    p2pTorrentio: true,
    mediafusionUrl: `${base}/mf-config`, // same catalog -> must dedupe
    providerTimeoutMs: 4000,
  };

  const candidates = await resolveP2PStreams(media, config);
  assert.equal(candidates.length, 3);
  assert.deepEqual(candidates.map((c) => c.quality), ['4K', '1080p', '1080p']);
  assert.deepEqual(candidates.map((c) => c.seeders), [250, 120, 90]);
  assert.ok(candidates.every((c) => c.format === 'torrent' && c.infoHash));

  const only4k = await resolveP2PStreams(media, { ...config, p2pMinQuality: 2160 });
  assert.equal(only4k.length, 1);
  assert.equal(only4k[0].quality, '4K');

  const disabled = await resolveP2PStreams(media, { ...config, p2pTorrentio: false, mediafusionUrl: '' });
  assert.equal(disabled.length, 0);

  const noImdb = await resolveP2PStreams({ type: 'movie', tmdbId: '603' }, config);
  assert.equal(noImdb.length, 0);
});

test('P2P streams render designed provider-free labels and pass verification untouched', async () => {
  const candidate = toP2PCandidate(UPSTREAM_STREAMS[0]);
  const stream = toStremioStream(candidate, { titleLabel: 'The Matrix (1999)' });

  assert.equal(stream.name, '🟣 4K · P2P');
  assert.ok(stream.title.includes('👤 250'));
  assert.ok(stream.title.includes('💾'));
  assert.ok(!stream.name.includes('Torrentio'));
  assert.ok(!stream.title.includes('Torrentio'));
  assert.equal(stream.url, undefined);
  assert.equal(stream.infoHash, HASH('a'));
  assert.equal(stream.fileIdx, 1);
  assert.ok(stream.sources.some((s) => s.startsWith('tracker:')));
  assert.ok(stream.sources.includes(`dht:${HASH('a')}`));
  assert.equal(stream.behaviorHints.bingeGroup, 'fanpelis-p2p-sub-4k');
  assert.ok(stream.behaviorHints.videoSize > 0);

  const verified = await verifyCandidateStream(candidate, 1000);
  assert.equal(verified.verified, true);
  assert.equal(verified.infoHash, HASH('a'));

  const latStream = toStremioStream(toP2PCandidate(UPSTREAM_STREAMS[2]));
  assert.equal(latStream.name, '🔵 1080p · P2P');
  assert.ok(latStream.title.includes('🇲🇽 Latino'));
});
