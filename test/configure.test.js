import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { Script } from 'node:vm';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { encodeUserConfig, mergeConfig, parseUserConfig } from '../src/userconfig.js';
import './helpers/hosts.js';

const legacyPreferences = {
  direct: 0, p2p: 1, p2pMin: 2160, trio: 1, p2pLang: 'lat', p2pProfile: 'remux', esOnly: 1,
  trioUrl: 'https://legacy.example/torrentio/manifest.json',
  mf: 'https://legacy.example/mediafusion/manifest.json',
  comet: 'https://legacy.example/comet/manifest.json',
};

test('legacy installation configs keep catalogs and limits but ignore retired playback settings', () => {
  const preferences = {
    tmdb: 'my-tmdb-key', lang: 'es-ES', region: 'MX', types: ['movie'],
    cats: ['estrenos', 'accion', 'netflix'], maxStreams: 8, maxStreamsPerProvider: 3,
  };
  const parsed = parseUserConfig(encodeUserConfig({ ...preferences, ...legacyPreferences }));
  assert.deepEqual(parsed, preferences);

  const base = getBaseConfig({ ENABLE_P2P: '1', TORRENTIO_CONFIG_URL: 'https://legacy.example' });
  assert.ok(!Object.hasOwn(base, 'enableP2P'));
  assert.ok(!Object.hasOwn(base, 'torrentioConfigUrl'));
  const merged = mergeConfig(base, parsed);
  assert.equal(merged.tmdbApiKey, 'my-tmdb-key');
  assert.equal(merged.catalogLanguage, 'es-ES');
  assert.equal(merged.catalogRegion, 'MX');
  assert.deepEqual(merged.catalogTypes, ['movie']);
  assert.deepEqual(merged.catalogKeys, ['estrenos', 'accion', 'netflix']);
  assert.equal(merged.maxStreams, 8);
  assert.equal(merged.maxStreamsPerProvider, 3);
  assert.ok(!Object.hasOwn(merged, 'enableDirectStreams'));
  assert.equal(mergeConfig(base, null), base);
});

test('parseUserConfig rejects garbage and strips unknown values', () => {
  for (const raw of ['', '!!!not-base64!!!', 'x'.repeat(5000), encodeUserConfig([1, 2]), encodeUserConfig('str')]) {
    assert.equal(parseUserConfig(raw), null);
  }
  const parsed = parseUserConfig(encodeUserConfig({
    lang: 'xx-XX', region: 'ZZ', types: ['movie', 'audio', 'movie'],
    cats: ['netflix', 'fake-catalog', 'netflix'], maxStreams: 0,
    maxStreamsPerProvider: 2.5, tmdb: '   ', obsolete: 1,
  }));
  assert.deepEqual(parsed, { types: ['movie'], cats: ['netflix'] });
});

test('/configure renders the real picker and /<cfg>/ routes honor the user config', async (t) => {
  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: '', logRequests: false };
  const app = createApp({ baseConfig });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Configure page: real form, no demo data.
  const page = await (await fetch(`${base}/configure`)).text();
  assert.match(page, /Configura tu Fanpelis/);
  assert.match(page, /Directos · HLS, MP4 y DASH/);
  assert.doesNotMatch(page, /streamMode|P2P|Torrentio|MediaFusion|Comet/i);
  assert.match(page, /class="setup-panel setup-install"/);
  assert.match(page, /id="urlBox"[^>]*readonly/);
  assert.match(page, /id="summaryResults"/);
  assert.match(page, /Tu catálogo en Stremio/);
  assert.match(page, /"en-cines":\[\]/);
  assert.match(page, /"netflix":\["movie","series"\]/);
  assert.match(page, /Solo con clave TMDB/);
  assert.match(page, /Cinemeta sirve de respaldo \(no garantiza español\)/);
  assert.match(page, /data-catalog-preset="essential"[^>]*>Esenciales/);
  assert.match(page, /data-catalog-preset="all"[^>]*>Todos/);
  assert.match(page, /data-catalog-preset="none"[^>]*>Ninguno/);
  assert.match(page, /data-count-group="discover"[\s\S]+data-count-group="platforms"[\s\S]+data-count-group="genres"[\s\S]+data-count-group="search"/);
  const heroAsset = await fetch(`${base}/assets/configure-cinema.webp`);
  assert.equal(heroAsset.status, 200);
  assert.equal(heroAsset.headers.get('content-type'), 'image/webp');
  await heroAsset.arrayBuffer();
  assert.match(page, /id="maxStreams" type="number" min="1" max="15"/);
  // Client app picker: each app carries its own time budget.
  assert.match(page, /name="clientApp" value="stremio" checked/);
  assert.match(page, /name="clientApp" value="nuvio"/);
  assert.match(page, /name="clientApp" value="wuplay"/);
  assert.match(page, /name="clientApp" value="otras"/);
  assert.match(page, /id="timeout" type="number" min="5" max="18"/);
  assert.match(page, /id="summaryApp"/);
  assert.match(page, /id="appHint"/);
  assert.match(page, /id="maxStreamsPerProvider" type="number" min="1" max="5"/);
  assert.doesNotThrow(() => new Script(page.match(/<script>([\s\S]+?)<\/script>/)[1]));
  assert.match(page, /themoviedb\.org/);
  assert.ok(!/demo/i.test(page));
  assert.match(page, /00a8e1/i);
  assert.match(page, /Configuración personal/);
  assert.match(page, /class="nav"/);
  // Quality showcase: resolution badges + Stremio-style label preview.
  assert.match(page, /Calidades de video disponibles/);
  assert.match(page, /class="quality-grid"/);
  assert.match(page, /q-card q-4k/);
  assert.match(page, /q-card q-1080/);
  assert.match(page, /class="stream-preview"/);
  assert.match(page, /4K · UHD · HLS/);

  // 2. Configured manifest: user key enables catalogs, filtered by types+cats.
  const cfg = encodeUserConfig({ tmdb: 'user-key', lang: 'es-ES', region: 'MX', types: ['movie'], cats: ['estrenos', 'accion'], ...legacyPreferences, maxStreams: 4 });
  const manifest = await (await fetch(`${base}/${cfg}/manifest.json`)).json();
  assert.equal(manifest.behaviorHints.configurable, true);
  assert.deepEqual(manifest.types, ['movie']);
  assert.deepEqual(manifest.catalogs.map((c) => c.id).sort(), ['mh-accion', 'mh-estrenos']);
  assert.ok(manifest.catalogs.every((c) => c.type === 'movie'));
  assert.deepEqual(manifest.resources, ['stream', 'catalog', 'meta']);

  // 3. The server's default manifest exposes 18 Nuvio catalogs without a key.
  const plain = await (await fetch(`${base}/manifest.json`)).json();
  assert.deepEqual(plain.resources, ['stream', 'catalog', 'meta']);
  assert.equal(plain.catalogs.length, 18);
  assert.deepEqual(plain.types, ['movie', 'series']);

  // 4. Catalogs outside the user's selection resolve empty without hitting TMDB.
  const excluded = await (await fetch(`${base}/${cfg}/catalog/movie/mh-netflix.json`)).json();
  assert.deepEqual(excluded, { metas: [] });
  const wrongType = await (await fetch(`${base}/${cfg}/catalog/series/mh-estrenos.json`)).json();
  assert.deepEqual(wrongType, { metas: [] });

  // 5. Re-opening /<cfg>/configure prefills preferences but never writes a
  // personal key back into the HTML (legacy URLs themselves remain readable).
  const prefill = await (await fetch(`${base}/${cfg}/configure`)).text();
  assert.doesNotMatch(prefill, /user-key/);
  assert.match(prefill, /es-ES/);
  assert.match(prefill, /"maxStreams":4/);
  assert.doesNotMatch(prefill, /legacy\.example/);

  // 5b. Re-opening with a chosen app prefills the picker and its budget.
  const appCfg = encodeUserConfig({ app: 'wuplay', timeout: 8 });
  const appPrefill = await (await fetch(`${base}/${appCfg}/configure`)).text();
  assert.match(appPrefill, /"app":"wuplay"/);
  assert.match(appPrefill, /"timeout":8/);
  assert.match(appPrefill, /const TIMEOUT_MAX = 18;/);

  // 6. Invalid config segments 404 instead of silently using defaults.
  const bad = await fetch(`${base}/bm90LWpzb24/manifest.json`);
  assert.equal(bad.status, 404);

  // 7. Landing links to the configurator and keeps TMDB clearly optional.
  const landing = await (await fetch(`${base}/`)).text();
  assert.match(landing, /href="\/configure"/);
  assert.match(landing, /HLS · MP4 directos/);
  assert.match(landing, /Calidad de video, a la vista/);
  assert.match(landing, /class="quality-grid"/);
  assert.match(landing, /Catálogos Nuvio sin API Key de TMDB/);
  assert.match(landing, /class="tile netflix"/);
  assert.doesNotMatch(landing, /class="tile apple"/);
  assert.match(landing, /TMDB 100% opcional/);
  assert.doesNotMatch(landing, /P2P|Torrentio|MediaFusion|Comet/i);
  assert.match(page, /Listo para usar sin API Key de TMDB/);
  assert.match(page, /id="summaryTmdb"/);
});

test('the client app sets the time budget and never exceeds the server limit', () => {
  const base = getBaseConfig({});
  const merged = (prefs, from = base) => mergeConfig(from, parseUserConfig(encodeUserConfig(prefs)));

  // Stremio keeps the server budget; the shorter apps shrink it (and the link check with it).
  assert.equal(merged({ app: 'stremio' }).providerTimeoutMs, base.providerTimeoutMs);
  assert.equal(merged({ app: 'nuvio' }).providerTimeoutMs, 12_000);
  assert.equal(merged({ app: 'wuplay' }).providerTimeoutMs, 10_000);
  assert.equal(merged({ app: 'otras' }).providerTimeoutMs, 15_000);
  for (const app of ['nuvio', 'wuplay', 'otras']) {
    assert.ok(merged({ app }).verifyTimeoutMs < base.verifyTimeoutMs, `${app} must shrink verification`);
  }

  // Seconds fine-tune the preset, clamped to the server ceiling.
  assert.equal(merged({ app: 'nuvio', timeout: 8 }).providerTimeoutMs, 8_000);
  assert.equal(merged({ timeout: 9 }).providerTimeoutMs, 9_000);
  assert.equal(merged({ timeout: 30 }).providerTimeoutMs, base.providerTimeoutMs);
  const short = getBaseConfig({ PROVIDER_TIMEOUT_MS: '7000' });
  assert.equal(merged({ app: 'stremio' }, short).providerTimeoutMs, 7_000);
  assert.equal(merged({ timeout: 20 }, short).providerTimeoutMs, 7_000);

  // Unknown apps and out-of-range seconds are ignored, so old URLs keep working.
  assert.deepEqual(parseUserConfig(encodeUserConfig({ app: 'kodi', timeout: 300 })), {});
  assert.deepEqual(parseUserConfig(encodeUserConfig({ app: 'nuvio', timeout: 2 })), { app: 'nuvio' });
  assert.equal(mergeConfig(base, null).providerTimeoutMs, base.providerTimeoutMs);
});

test('per-user playback limits cannot exceed the server limits', () => {
  const base = getBaseConfig({ MAX_STREAMS: '9', MAX_STREAMS_PER_PROVIDER: '3' });
  const prefs = parseUserConfig(encodeUserConfig({ maxStreams: 100, maxStreamsPerProvider: 20, direct: 0, p2p: 1 }));
  const merged = mergeConfig(base, prefs);
  assert.equal(merged.maxStreams, 9);
  assert.equal(merged.maxStreamsPerProvider, 3);
});

test('configured stream endpoint only returns direct results, even for old P2P-only installs', async (t) => {
  const hits = { direct: 0, p2p: 0 };
  let upstreamUrl;
  const api = http.createServer((req, res) => {
    const path = new URL(req.url, upstreamUrl).pathname;
    if (path === '/e/movie/921234') {
      hits.direct++;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(`<html><body>${Array.from({ length: 4 }, (_, i) =>
        `<video src="${upstreamUrl}/file/${i}/1080p.mp4"></video>`).join('')}</body></html>`);
    }
    res.setHeader('Content-Type', 'application/json');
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
  const externalRequests = [];
  t.mock.method(globalThis, 'fetch', (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/movie/921234') {
      return Promise.resolve(Response.json({ title: 'Fixture', external_ids: { imdb_id: 'tt9212345' } }));
    }
    if (url.hostname !== '127.0.0.1') {
      externalRequests.push(url.host);
      throw new Error('Unexpected external request');
    }
    return fetchLocal(input, init);
  });

  const baseConfig = getBaseConfig({});
  for (const key of Object.keys(baseConfig)) if (key.startsWith('enable')) baseConfig[key] = false;
  Object.assign(baseConfig, {
    enableVideoApp: true,
    // Even legacy in-memory settings cannot reactivate the removed provider.
    enableP2P: true,
    tmdbApiKey: 'test-key',
    videoappBaseUrl: upstreamUrl,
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

  const direct = await streamsFor({ maxStreams: 1 });
  assert.equal(direct.length, 1);
  assert.ok(direct[0].url);
  assert.deepEqual(hits, { direct: 1, p2p: 0 });

  const legacy = await streamsFor({ ...legacyPreferences, maxStreamsPerProvider: 2 });
  assert.equal(legacy.length, 2);
  assert.ok(legacy.every((stream) => stream.url?.endsWith('.mp4') && !Object.hasOwn(stream, 'infoHash') && !Object.hasOwn(stream, 'sources')));
  assert.deepEqual(hits, { direct: 2, p2p: 0 });

  // Retired preferences don't change the output or create a separate cache entry.
  assert.deepEqual(await streamsFor({ maxStreamsPerProvider: 2 }), legacy);
  assert.deepEqual(hits, { direct: 2, p2p: 0 });
  assert.deepEqual(externalRequests, []);
});
