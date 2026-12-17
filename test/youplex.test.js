import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createHash, createHmac } from 'node:crypto';
import {
  decryptYouplexPayload,
  is4KYouplexSource,
  mapYouplexSources,
  resolveYouplexStreams,
  signYouplexRequest,
  youplexScrapeUrl,
} from '../src/providers/youplex.js';

const SECRET = 'yp_sw_v6_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c';
const JSON_HEADER = { 'Content-Type': 'application/json; charset=utf-8' };

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function origin(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

// Mirror of the youplex cipher (SHA256-counter keystream XOR + HMAC tag) so we can
// produce realistic encrypted fixtures and assert the provider decrypts them.
function encryptForTest(sensitive, secret = SECRET, iv = 'aabbccddeeff00112233445566778899') {
  const plain = Buffer.from(JSON.stringify(sensitive), 'utf8');
  const keystream = Buffer.alloc(plain.length);
  let offset = 0;
  let counter = 0;
  while (offset < plain.length) {
    const block = createHash('sha256').update(`${secret}:${iv}:${counter}`).digest();
    const n = Math.min(block.length, plain.length - offset);
    block.copy(keystream, offset, 0, n);
    offset += n;
    counter += 1;
  }
  const cipher = Buffer.alloc(plain.length);
  for (let i = 0; i < plain.length; i += 1) cipher[i] = plain[i] ^ keystream[i];
  const data = cipher.toString('base64');
  const tag = createHmac('sha256', secret).update(`${iv}.${data}`).digest('hex').slice(0, 32);
  return { encrypted: true, enc: { iv, data, tag }, provider: 'youplex' };
}

/* ------------------------------ signing / URL ------------------------------ */

test('signYouplexRequest produces the truncated HMAC the backend expects', () => {
  const { ts, sig } = signYouplexRequest('movie', '27205', SECRET, 1_700_000_000_000);
  assert.equal(ts, '1700000000');
  const expected = createHmac('sha256', SECRET).update('movie:27205:1700000000').digest('hex').slice(0, 32);
  assert.equal(sig, expected);
  assert.match(sig, /^[a-f0-9]{32}$/);
});

test('youplexScrapeUrl builds signed movie and TV scrape URLs', () => {
  const movie = youplexScrapeUrl(
    { type: 'movie', tmdbId: '27205', title: 'Inception', year: 2010, imdbId: 'tt1375666' },
    { apiUrl: 'https://api.youplex.site', secret: SECRET, nowMs: 1_700_000_000_000 },
  );
  const mu = new URL(movie);
  assert.equal(mu.origin + mu.pathname, 'https://api.youplex.site/scrape');
  assert.equal(mu.searchParams.get('type'), 'movie');
  assert.equal(mu.searchParams.get('id'), '27205');
  assert.equal(mu.searchParams.get('_enc'), '1');
  assert.equal(mu.searchParams.get('_ts'), '1700000000');
  assert.equal(mu.searchParams.get('title'), 'Inception');
  assert.equal(mu.searchParams.get('year'), '2010');
  assert.equal(mu.searchParams.get('imdb_id'), 'tt1375666');
  assert.ok(mu.searchParams.get('_sig'));

  const tv = youplexScrapeUrl(
    { type: 'series', tmdbId: '1396', season: 1, episode: 2 },
    { apiUrl: 'https://api.youplex.site', secret: SECRET },
  );
  const tu = new URL(tv);
  assert.equal(tu.searchParams.get('type'), 'tv');
  assert.equal(tu.searchParams.get('season'), '1');
  assert.equal(tu.searchParams.get('episode'), '2');
  assert.equal(tu.searchParams.get('s'), '1');
  assert.equal(tu.searchParams.get('e'), '2');

  // No TMDB id / non-numeric id / series without episode -> cannot resolve.
  assert.equal(youplexScrapeUrl({ type: 'movie', title: 'Inception' }), null);
  assert.equal(youplexScrapeUrl({ type: 'movie', tmdbId: 'tt1375666' }), null);
  assert.equal(youplexScrapeUrl({ type: 'series', tmdbId: '1396' }), null);
  assert.equal(youplexScrapeUrl({ type: 'series', tmdbId: '1396', season: -1, episode: 1 }), null);
  assert.equal(youplexScrapeUrl({ type: 'series', tmdbId: '1396', season: 1, episode: 0 }), null);
  assert.equal(youplexScrapeUrl({ type: 'unknown', tmdbId: '1396' }), null);
  assert.equal(youplexScrapeUrl({ type: 'movie', tmdbId: '99999999999' }), null);
});

/* ------------------------------ decryption ------------------------------ */

test('decryptYouplexPayload round-trips an encrypted scrape payload', () => {
  const sensitive = { success: true, sources: [{ url: 'https://cdn.example/4k/master.m3u8', quality: '2160p', type: 'hls' }], subtitles: [] };
  const encrypted = encryptForTest(sensitive);
  const decrypted = decryptYouplexPayload(encrypted, SECRET);
  assert.equal(decrypted.success, true);
  assert.equal(decrypted.sources[0].url, 'https://cdn.example/4k/master.m3u8');
  assert.equal(decrypted.provider, 'youplex'); // public field preserved
  assert.equal(decrypted.encrypted, undefined);
  assert.equal(decrypted.enc, undefined);
});

test('decryptYouplexPayload passes through plain payloads and rejects tampered ones', () => {
  const plain = { success: true, sources: [] };
  assert.equal(decryptYouplexPayload(plain, SECRET), plain);
  const encrypted = encryptForTest({ success: true, sources: [] });
  encrypted.enc.tag = '0'.repeat(32);
  assert.equal(decryptYouplexPayload(encrypted, SECRET), null);
  assert.equal(decryptYouplexPayload(encrypted, 'wrong-secret'), null);
});

/* ------------------------------ 4K filter + mapping ------------------------------ */

test('is4KYouplexSource keeps 4K and adaptive HLS, drops explicit sub-4K', () => {
  assert.equal(is4KYouplexSource({ quality: '2160p', url: 'https://x/a.mp4' }, 'mp4'), true);
  assert.equal(is4KYouplexSource({ quality: '4K', url: 'https://x/a.mp4' }, 'mp4'), true);
  assert.equal(is4KYouplexSource({ url: 'https://x/2160/master.m3u8' }, 'hls'), true);
  assert.equal(is4KYouplexSource({ quality: 'Auto', type: 'hls', url: 'https://x/master.m3u8' }, 'hls'), true);
  assert.equal(is4KYouplexSource({ quality: '1080p', url: 'https://x/a.mp4' }, 'mp4'), false);
  assert.equal(is4KYouplexSource({ quality: '720p', url: 'https://x/master.m3u8' }, 'hls'), false);
  assert.equal(is4KYouplexSource({ quality: 'Auto', url: 'https://x/a.mp4' }, 'mp4'), false);
});

test('mapYouplexSources filters to 4K, tags SUB and carries subtitles/headers', () => {
  const payload = {
    success: true,
    sources: [
      { url: 'https://cdn.example/m/2160.mp4', quality: '2160p', type: 'mp4', headers: { Referer: 'https://www.youplex.site/', Origin: 'https://www.youplex.site' } },
      { url: 'https://cdn.example/m/master.m3u8', quality: 'Auto', type: 'hls' },
      { url: 'https://cdn.example/m/1080.mp4', quality: '1080p', type: 'mp4' },
      { url: 'https://cdn.example/m/720.m3u8', quality: '720p', type: 'hls' },
    ],
    subtitles: [{ url: 'https://subs.example/en.vtt', lang: 'eng' }, { url: 'https://subs.example/es.vtt', language: 'spa' }],
  };
  const streams = mapYouplexSources(payload);
  assert.equal(streams.length, 2);
  assert.ok(streams.every((s) => s.provider === 'Youplex' && s.language === 'SUB'));
  assert.equal(streams[0].quality, '4K');
  assert.equal(streams[0].headers.Referer, 'https://www.youplex.site/');
  assert.equal(streams[0].subtitles.length, 2);
  assert.equal(streams[0].subtitles[1].lang, 'spa');
  assert.equal(streams[1].format, 'hls');
});

/* ------------------------------ resolver (integration) ------------------------------ */

test('Youplex drops unsafe subtitle schemes and private hosts before exposing them', () => {
  const streams = mapYouplexSources({ sources: [{ url: 'https://cdn.example/4k.m3u8', quality: '4K' }], subtitles: [
    { url: 'javascript:alert(1)', lang: 'spa' }, { url: 'http://127.0.0.1/private.vtt', lang: 'spa' },
    { url: 'https://localhost/private.vtt', lang: 'spa' }, { url: 'https://user:pass@subs.example/private.vtt' },
    { url: 'https://subs.example/es.vtt', lang: 'spa' }, { url: 'https://subs.example/en.vtt', lang: 12 },
  ] });
  assert.deepEqual(streams[0].subtitles, [
    { url: 'https://subs.example/es.vtt', lang: 'spa' }, { url: 'https://subs.example/en.vtt', lang: 'eng' },
  ]);
});

test('resolveYouplexStreams resolves an encrypted 4K scrape response', async (t) => {
  let base = '';
  let sawQuery = null;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/scrape') {
      sawQuery = u.searchParams;
      const sensitive = {
        success: true,
        sources: [
          { url: 'https://cdn.example/inception/2160.mp4', quality: '2160p', type: 'mp4' },
          { url: 'https://cdn.example/inception/1080.mp4', quality: '1080p', type: 'mp4' },
        ],
        subtitles: [{ url: 'https://subs.example/en.vtt', lang: 'eng' }],
      };
      res.writeHead(200, JSON_HEADER);
      res.end(JSON.stringify(encryptForTest(sensitive)));
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveYouplexStreams(
    { type: 'movie', tmdbId: '27205', title: 'Inception', year: 2010 },
    { youplexApiUrl: base, youplexBaseUrl: 'https://www.youplex.site', providerTimeoutMs: 5000 },
  );
  assert.equal(sawQuery.get('type'), 'movie');
  assert.equal(sawQuery.get('id'), '27205');
  assert.equal(sawQuery.get('_enc'), '1');
  assert.ok(sawQuery.get('_sig'));
  assert.equal(streams.length, 1); // only the 4K source survives
  assert.equal(streams[0].url, 'https://cdn.example/inception/2160.mp4');
  assert.equal(streams[0].quality, '4K');
  assert.equal(streams[0].language, 'SUB');
  assert.equal(streams[0].provider, 'Youplex');
});

test('resolveYouplexStreams also accepts a plain (unencrypted) JSON response', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/scrape')) {
      res.writeHead(200, JSON_HEADER);
      res.end(JSON.stringify({
        success: true,
        sources: [{ url: 'https://cdn.example/bb/s1e2.m3u8', quality: 'Auto', type: 'hls' }],
        subtitles: [],
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  const streams = await resolveYouplexStreams(
    { type: 'series', tmdbId: '1396', season: 1, episode: 2 },
    { youplexApiUrl: base, providerTimeoutMs: 5000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].language, 'SUB');
});

test('resolveYouplexStreams returns [] on failure, no 4K, or missing TMDB id', async (t) => {
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/scrape')) {
      res.writeHead(200, JSON_HEADER);
      res.end(JSON.stringify({ success: false, sources: [], error: 'All providers failed' }));
      return;
    }
    res.writeHead(404).end();
  });
  await listen(server);
  t.after(() => server.close());
  base = origin(server);

  assert.deepEqual(
    await resolveYouplexStreams({ type: 'movie', tmdbId: '27205' }, { youplexApiUrl: base, providerTimeoutMs: 5000 }),
    [],
  );
  assert.deepEqual(await resolveYouplexStreams({ type: 'movie', title: 'Inception' }, {}), []);
});
