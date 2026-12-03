import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { Script } from 'node:vm';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { encodeUserConfig, mergeConfig, parseUserConfig } from '../src/userconfig.js';

test('user config round-trips through base64url and validates every field', () => {
  const cfg = {
    tmdb: 'my-tmdb-key',
    lang: 'es-ES',
    region: 'MX',
    types: ['movie'],
    cats: ['estrenos', 'accion', 'netflix'],
    p2p: 0,
    direct: 1,
    maxStreams: 8,
    maxStreamsPerProvider: 3,
    p2pMin: 2160,
    trio: 0,
    p2pLang: 'lat',
    p2pProfile: 'remux',
    esOnly: 1,
    trioUrl: 'https://torrentio.strem.fun/language=spanish,latino|sort=qualitysize/manifest.json',
    mf: 'https://mediafusion.elfhosted.com/abc/manifest.json',
    comet: 'https://comet.elfhosted.com/xyz',
  };
  const parsed = parseUserConfig(encodeUserConfig(cfg));
  assert.equal(parsed.tmdb, 'my-tmdb-key');
  assert.equal(parsed.lang, 'es-ES');
  assert.equal(parsed.region, 'MX');
  assert.deepEqual(parsed.types, ['movie']);
  assert.deepEqual(parsed.cats, ['estrenos', 'accion', 'netflix']);
  assert.equal(parsed.p2p, 0);
  assert.equal(parsed.direct, 1);
  assert.equal(parsed.maxStreams, 8);
  assert.equal(parsed.maxStreamsPerProvider, 3);
  assert.equal(parsed.p2pMin, 2160);
  assert.equal(parsed.trio, 0);
  assert.equal(parsed.p2pLang, 'lat');
  assert.equal(parsed.p2pProfile, 'remux');
  assert.equal(parsed.esOnly, 1);
  assert.equal(parsed.trioUrl, undefined); // legacy user override is ignored
  assert.equal(parsed.mf, 'https://mediafusion.elfhosted.com/abc'); // manifest stripped
  assert.equal(parsed.comet, 'https://comet.elfhosted.com/xyz');
});

test('parseUserConfig rejects garbage and strips unknown values', () => {
  assert.equal(parseUserConfig(''), null);
  assert.equal(parseUserConfig('!!!not-base64!!!'), null);
  assert.equal(parseUserConfig('x'.repeat(5000)), null);
  assert.equal(parseUserConfig(Buffer.from('[1,2]').toString('base64url')), null);
  assert.equal(parseUserConfig(Buffer.from('"str"').toString('base64url')), null);

  const parsed = parseUserConfig(encodeUserConfig({
    lang: 'xx-XX',
    region: 'ZZ',
    types: ['movie', 'audio', 'movie'],
    cats: ['netflix', 'fake-catalog', 'netflix'],
    p2p: 7,
    direct: '0',
    maxStreams: 0,
    maxStreamsPerProvider: 2.5,
    p2pMin: 720,
    p2pLang: 'klingon',
    p2pProfile: '4k-only',
    esOnly: 5,
    trioUrl: 'javascript:alert(1)',
    mf: 'javascript:alert(1)',
    tmdb: '   ',
  }));
  assert.ok(parsed);
  assert.equal(parsed.lang, undefined);
  assert.equal(parsed.region, undefined);
  assert.deepEqual(parsed.types, ['movie']);
  assert.deepEqual(parsed.cats, ['netflix']);
  assert.equal(parsed.p2p, undefined);
  assert.equal(parsed.direct, undefined);
  assert.equal(parsed.maxStreams, undefined);
  assert.equal(parsed.maxStreamsPerProvider, undefined);
  assert.equal(parsed.p2pMin, undefined); // 720 is not a legal floor
  assert.equal(parsed.p2pLang, undefined);
  assert.equal(parsed.p2pProfile, undefined);
  assert.equal(parsed.esOnly, undefined);
  assert.equal(parsed.trioUrl, undefined);
  assert.equal(parsed.mf, undefined);
  assert.equal(parsed.tmdb, undefined);
});

test('mergeConfig overlays user choices and never lowers the P2P floor below 1080', () => {
  const base = { ...getBaseConfig({}), tmdbApiKey: '' };
  const user = parseUserConfig(encodeUserConfig({ tmdb: 'k', lang: 'es-ES', region: 'MX', types: ['series'], cats: ['drama'], p2p: 1, p2pMin: 2160 }));
  const merged = mergeConfig(base, user);
  assert.equal(merged.tmdbApiKey, 'k');
  assert.equal(merged.catalogLanguage, 'es-ES');
  assert.equal(merged.catalogRegion, 'MX');
  assert.deepEqual(merged.catalogTypes, ['series']);
  assert.deepEqual(merged.catalogKeys, ['drama']);
  assert.equal(merged.enableP2P, true);
  assert.equal(merged.p2pMinQuality, 2160);

  // No user config -> base untouched.
  assert.equal(mergeConfig(base, null), base);

  // Defaults keep P2P on with a 1080 floor, Spanish priority and REMUX preference.
  assert.equal(base.enableP2P, true);
  assert.equal(base.p2pMinQuality, 1080);
  assert.equal(base.p2pLanguage, 'es');
  assert.equal(base.p2pProfile, 'prefer');
  assert.equal(base.p2pSpanishOnly, false);
  const lowFloor = getBaseConfig({ P2P_MIN_QUALITY: '480' });
  assert.equal(lowFloor.p2pMinQuality, 1080);

  const custom = mergeConfig(base, parseUserConfig(encodeUserConfig({ p2pLang: 'all', p2pProfile: 'remux', esOnly: 1 })));
  assert.equal(custom.p2pLanguage, 'all');
  assert.equal(custom.p2pProfile, 'remux');
  assert.equal(custom.p2pSpanishOnly, true);
});

test('/configure renders the real picker and /<cfg>/ routes honor the user config', async (t) => {
  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: '', enableP2P: false, logRequests: false };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Configure page: real form, no demo data.
  const page = await (await fetch(`${base}/configure`)).text();
  assert.match(page, /Configura tu Fanpelis/);
  assert.match(page, /Torrentio/);
  assert.match(page, /p2pMin/);
  assert.match(page, /Solo 4K/);
  assert.match(page, /p2pLang/);
  assert.match(page, /Solo REMUX/);
  assert.match(page, /esOnly/);
  assert.doesNotMatch(page, /trioUrl|torrentio\.strem\.fun\/configure/);
  assert.match(page, /id="streamMode"/);
  assert.match(page, /type="radio" name="streamMode" value="both"/);
  assert.match(page, /type="radio" name="streamMode" value="direct"/);
  assert.match(page, /type="radio" name="streamMode" value="p2p"/);
  assert.match(page, /class="setup-panel setup-install"/);
  assert.match(page, /id="urlBox"[^>]*readonly/);
  assert.match(page, /id="summaryResults"/);
  const heroAsset = await fetch(`${base}/assets/configure-cinema.webp`);
  assert.equal(heroAsset.status, 200);
  assert.equal(heroAsset.headers.get('content-type'), 'image/webp');
  await heroAsset.arrayBuffer();
  assert.match(page, /id="maxStreams" type="number" min="1" max="15"/);
  assert.match(page, /id="maxStreamsPerProvider" type="number" min="1" max="5"/);
  assert.doesNotThrow(() => new Script(page.match(/<script>([\s\S]+?)<\/script>/)[1]));
  assert.match(page, /themoviedb\.org/);
  assert.ok(!/demo/i.test(page));
  assert.match(page, /00a8e1/i);
  assert.match(page, /Configuración personal/);
  assert.match(page, /class="nav"/);

  // 2. Configured manifest: user key enables catalogs, filtered by types+cats.
  const cfg = encodeUserConfig({ tmdb: 'user-key', lang: 'es-ES', region: 'MX', types: ['movie'], cats: ['estrenos', 'accion'], p2p: 0, p2pMin: 2160, maxStreams: 4, trioUrl: 'https://legacy.example/private' });
  const manifest = await (await fetch(`${base}/${cfg}/manifest.json`)).json();
  assert.equal(manifest.behaviorHints.configurable, true);
  assert.deepEqual(manifest.types, ['movie']);
  assert.deepEqual(manifest.catalogs.map((c) => c.id).sort(), ['mh-accion', 'mh-estrenos']);
  assert.ok(manifest.catalogs.every((c) => c.type === 'movie'));
  assert.deepEqual(manifest.resources, ['stream', 'catalog', 'meta']);

  // 3. The same server's default manifest stays unconfigured (no key -> stream only).
  const plain = await (await fetch(`${base}/manifest.json`)).json();
  assert.deepEqual(plain.resources, ['stream']);
  assert.deepEqual(plain.types, ['movie', 'series']);

  // 4. Catalogs outside the user's selection resolve empty without hitting TMDB.
  const excluded = await (await fetch(`${base}/${cfg}/catalog/movie/mh-netflix.json`)).json();
  assert.deepEqual(excluded, { metas: [] });
  const wrongType = await (await fetch(`${base}/${cfg}/catalog/series/mh-estrenos.json`)).json();
  assert.deepEqual(wrongType, { metas: [] });

  // 5. Re-opening /<cfg>/configure prefills the user's choices.
  const prefill = await (await fetch(`${base}/${cfg}/configure`)).text();
  assert.match(prefill, /user-key/);
  assert.match(prefill, /es-ES/);
  assert.match(prefill, /"maxStreams":4/);
  assert.doesNotMatch(prefill, /legacy\.example/);

  // 6. Invalid config segments 404 instead of silently using defaults.
  const bad = await fetch(`${base}/bm90LWpzb24/manifest.json`);
  assert.equal(bad.status, 404);

  // 7. Landing links to the configurator.
  const landing = await (await fetch(`${base}/`)).text();
  assert.match(landing, /href="\/configure"/);
  assert.match(landing, /P2P 1080p–4K/);
});

test('per-user playback limits cannot exceed the server limits', () => {
  const base = getBaseConfig({ MAX_STREAMS: '9', MAX_STREAMS_PER_PROVIDER: '3' });
  const prefs = parseUserConfig(encodeUserConfig({ maxStreams: 100, maxStreamsPerProvider: 20, direct: 0, p2p: 1 }));
  const merged = mergeConfig(base, prefs);
  assert.equal(merged.maxStreams, 9);
  assert.equal(merged.maxStreamsPerProvider, 3);
  assert.equal(merged.enableDirectStreams, false);
  assert.equal(merged.enableP2P, true);
});

test('configured stream endpoint enforces the selected modes and result limits', async (t) => {
  const hits = { direct: 0, p2p: 0 };
  let upstreamUrl;
  const api = http.createServer((req, res) => {
    const path = new URL(req.url, upstreamUrl).pathname;
    res.setHeader('Content-Type', 'application/json');
    if (path === '/api/v1/movie/921234') {
      hits.direct++;
      return res.end(JSON.stringify({ sources: Array.from({ length: 4 }, (_, i) => ({
        lang: 'latino', type: 'mp4', url: `${upstreamUrl}/file/${i}/1080p.mp4`,
      })) }));
    }
    if (path.endsWith('/stream/movie/tt9212345.json')) {
      hits.p2p++;
      return res.end(JSON.stringify({ streams: Array.from({ length: 4 }, (_, i) => ({
        name: 'Torrentio 1080p', title: 'Fixture 1080p WEB-DL Latino', infoHash: String(i + 1).repeat(40),
      })) }));
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => api.close());
  upstreamUrl = `http://127.0.0.1:${api.address().port}`;

  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/movie/921234') {
      return Promise.resolve(Response.json({ title: 'Fixture', external_ids: { imdb_id: 'tt9212345' } }));
    }
    assert.equal(url.hostname, '127.0.0.1');
    return fetchLocal(input, init);
  });

  const baseConfig = getBaseConfig({});
  for (const key of Object.keys(baseConfig)) if (key.startsWith('enable')) baseConfig[key] = false;
  Object.assign(baseConfig, {
    enableUnLimPlay: true,
    enableP2P: true,
    tmdbApiKey: 'test-key',
    unlimplayApiKey: 'test-key',
    unlimplayBaseUrl: upstreamUrl,
    torrentioBaseUrl: upstreamUrl,
    verifyStreams: false,
    logRequests: false,
  });
  const server = createApp({ baseConfig }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  async function streamsFor(prefs) {
    const config = encodeUserConfig(prefs);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/${config}/stream/movie/tmdb:921234.json`);
    assert.equal(res.status, 200);
    return (await res.json()).streams;
  }

  const direct = await streamsFor({ p2p: 0, maxStreams: 1 });
  assert.equal(direct.length, 1);
  assert.ok(direct[0].url);
  assert.deepEqual(hits, { direct: 1, p2p: 0 });

  const torrent = await streamsFor({ direct: 0, p2p: 1, maxStreamsPerProvider: 2 });
  assert.equal(torrent.length, 2);
  assert.ok(torrent.every((stream) => stream.infoHash));
  assert.deepEqual(hits, { direct: 1, p2p: 1 });

  const mixed = await streamsFor({ maxStreams: 4, maxStreamsPerProvider: 2 });
  assert.equal(mixed.length, 4);
  assert.equal(mixed.filter((stream) => stream.infoHash).length, 2);
  assert.equal(mixed.filter((stream) => stream.url).length, 2);
  assert.deepEqual(hits, { direct: 2, p2p: 2 });
});
