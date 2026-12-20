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

test('legacy installations keep stream preferences and locale but ignore retired catalogs', () => {
  const preferences = {
    tmdb: 'my-tmdb-key', lang: 'es-ES', region: 'MX', types: ['movie'],
    cats: ['estrenos', 'accion', 'netflix'], maxStreams: 8, maxStreamsPerProvider: 3,
    enableMovy: true, enableVideoAPI: true, enableTungTube: true, enabledProviders: ['Movy'],
  };
  const parsed = parseUserConfig(encodeUserConfig({ ...preferences, ...legacyPreferences }));
  assert.deepEqual(parsed, {
    tmdb: 'my-tmdb-key', lang: 'es-ES', region: 'MX', maxStreams: 8, maxStreamsPerProvider: 3,
  });

  const base = getBaseConfig({ ENABLE_CATALOGS: '1', ENABLE_P2P: '1', TORRENTIO_CONFIG_URL: 'https://legacy.example' });
  assert.ok(!Object.hasOwn(base, 'enableCatalogs'));
  assert.ok(!Object.hasOwn(base, 'enableP2P'));
  assert.ok(!Object.hasOwn(base, 'torrentioConfigUrl'));
  const merged = mergeConfig(base, parsed);
  assert.equal(merged.tmdbApiKey, 'my-tmdb-key');
  assert.equal(merged.metadataLanguage, 'es-ES');
  assert.equal(merged.metadataRegion, 'MX');
  assert.ok(!Object.hasOwn(merged, 'catalogTypes'));
  assert.ok(!Object.hasOwn(merged, 'catalogKeys'));
  assert.equal(merged.maxStreams, 8);
  assert.equal(merged.maxStreamsPerProvider, 3);
  assert.equal(mergeConfig(base, null), base);
});

test('old locale environment variables remain a fallback for internal lookups', () => {
  const old = getBaseConfig({ CATALOG_LANGUAGE: 'es-ES', CATALOG_REGION: 'MX' });
  assert.equal(old.metadataLanguage, 'es-ES');
  assert.equal(old.metadataRegion, 'MX');
  const newer = getBaseConfig({
    CATALOG_LANGUAGE: 'en-US', CATALOG_REGION: 'US', METADATA_LANGUAGE: 'pt-BR', METADATA_REGION: 'BR',
  });
  assert.equal(newer.metadataLanguage, 'pt-BR');
  assert.equal(newer.metadataRegion, 'BR');
});

test('audio preferences are independent, validated and exposed by configure/health', async (t) => {
  const base = getBaseConfig({ AUDIO_LANGUAGE_FILTER: 'tur', METADATA_LANGUAGE: 'es-ES' });
  assert.equal(base.audioLanguage, 'tur');
  const parsed = parseUserConfig(encodeUserConfig({
    audioLanguage: 'rus', lang: 'en-US', metadataLanguage: 'tr-TR', obsolete: true,
  }));
  assert.deepEqual(parsed, { audioLanguage: 'rus', lang: 'en-US' });
  const merged = mergeConfig(base, parsed);
  assert.equal(merged.audioLanguage, 'rus');
  assert.equal(merged.metadataLanguage, 'en-US');
  assert.deepEqual(parseUserConfig(encodeUserConfig({ audioLanguage: 'not-a-language' })), {});
  assert.deepEqual(parseUserConfig(encodeUserConfig({ audioLanguage: 'nld' })), { audioLanguage: 'nld' });
  assert.deepEqual(parseUserConfig(encodeUserConfig({ audioLanguage: 'fas' })), { audioLanguage: 'fas' });
  assert.equal(mergeConfig(base, parseUserConfig(encodeUserConfig({ lang: 'es-MX' }))).audioLanguage, 'tur');

  const server = createApp({ baseConfig: { ...base, logRequests: false } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await (await fetch(`${origin}/configure`)).text();
  assert.match(page, /id="audioLanguage"/);
  assert.match(page, /const DEFAULT_AUDIO_LANGUAGE = "tur";/);
  assert.match(page, /value="lat"/);
  assert.match(page, /value="cast"/);
  assert.match(page, /value="eng"/);
  assert.match(page, /value="dual"/);
  assert.match(page, /value="tur"/);
  assert.match(page, /value="rus"/);
  assert.match(page, /value="nld"/);
  assert.match(page, /value="fas"/);
  assert.match(page, /value="other">Otros idiomas identificados</);
  assert.match(page, /value="unknown"/);
  assert.doesNotThrow(() => new Script(page.match(/<script>([\s\S]+?)<\/script>/)[1]));
  const health = await (await fetch(`${origin}/health`)).json();
  assert.equal(health.limits.audioLanguage, 'tur');
  assert.deepEqual(health.providers, {
    movieMaster: true, laMovie: true, pelisJuanita: true, cinemaOS: true,
    pelis182: true, spinFlix: true, animeFLV: true,
  });
});

test('configurator reflects deployment metadata defaults, not fixed es-MX/US values', async (t) => {
  const config = getBaseConfig({ METADATA_LANGUAGE: 'es-ES', METADATA_REGION: 'MX' });
  const server = createApp({ baseConfig: config }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await (await fetch(`${base}/configure`)).text();
  assert.match(page, /const DEFAULT_LANG = "es-ES";/);
  assert.match(page, /const DEFAULT_REGION = "MX";/);
  const override = parseUserConfig(encodeUserConfig({ lang: 'es-MX', region: 'US' }));
  assert.equal(mergeConfig(config, override).metadataLanguage, 'es-MX');
  assert.equal(mergeConfig(config, override).metadataRegion, 'US');
});

test('an older personal TMDB v4 link still resolves stream titles but cannot enable catalogs', async (t) => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${encode({ alg: 'HS256' })}.${encode({ aud: 'a'.repeat(32), sub: 'legacy', scopes: ['api_read'] })}.${'s'.repeat(130)}`;
  assert.ok(token.length > 200, 'v4 token fixture exceeds the old 200-character limit');
  const hits = [];
  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture.test');
    hits.push({ path: url.pathname, authorization: req.headers.authorization, queryKey: url.searchParams.get('api_key') });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 987654, title: 'Película identificada', release_date: '2014-01-01' }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const baseConfig = { ...getBaseConfig({}), tmdbApiBase: `http://127.0.0.1:${upstream.address().port}`, logRequests: false };
  for (const key of Object.keys(baseConfig)) if (key.startsWith('enable')) baseConfig[key] = false;
  const server = createApp({ baseConfig }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cfg = encodeUserConfig({ tmdb: token, cats: ['netflix'], types: ['movie'] });
  assert.equal(parseUserConfig(cfg).tmdb, token);
  const manifest = await (await fetch(`${base}/${cfg}/manifest.json`)).json();
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.catalogs, []);
  assert.equal((await fetch(`${base}/${cfg}/catalog/movie/mh-netflix.json`)).status, 404);
  const response = await fetch(`${base}/${cfg}/stream/movie/tmdb:987654.json`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { streams: [] });
  assert.deepEqual(hits, [{ path: '/movie/987654', authorization: `Bearer ${token}`, queryKey: null }]);
});

test('parseUserConfig rejects garbage and ignores old catalog selections', () => {
  for (const raw of ['', '!!!not-base64!!!', 'x'.repeat(5000), encodeUserConfig([1, 2]), encodeUserConfig('str')]) {
    assert.equal(parseUserConfig(raw), null);
  }
  const parsed = parseUserConfig(encodeUserConfig({
    lang: 'xx-XX', region: 'ZZ', types: ['movie', 'audio', 'movie'],
    cats: ['netflix', 'fake-catalog', 'netflix'], maxStreams: 0,
    maxStreamsPerProvider: 2.5, tmdb: '   ', obsolete: 1,
  }));
  assert.deepEqual(parsed, {});
});

test('/configure only offers stream settings; old personal URLs keep their streams but not catalogs', async (t) => {
  const baseConfig = { ...getBaseConfig({}), tmdbApiKey: '', logRequests: false };
  const server = createApp({ baseConfig }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const page = await (await fetch(`${base}/configure`)).text();
  assert.match(page, /Configura tu Fanpelis/);
  assert.match(page, /Directos · HLS, MP4, MKV y DASH/);
  assert.match(page, /class="setup-panel setup-install"/);
  assert.match(page, /id="urlBox"[^>]*readonly/);
  assert.match(page, /id="summaryResults"/);
  assert.match(page, /Identificar títulos/);
  assert.match(page, /No necesitas una API Key de TMDB/);
  assert.match(page, /Nuvio y Cinemeta aportan alias/);
  assert.doesNotMatch(page, /Tu catálogo en Stremio|Elegir catálogos|Catálogos elegidos|id="tmdb"|id="typeMovie"|class="cat"|data-catalog-preset/);
  const heroAsset = await fetch(`${base}/assets/configure-cinema.webp`);
  assert.equal(heroAsset.status, 200);
  assert.equal(heroAsset.headers.get('content-type'), 'image/webp');
  await heroAsset.arrayBuffer();
  assert.match(page, /id="maxStreams" type="number" min="1" max="15"/);
  assert.match(page, /name="clientApp" value="stremio" checked/);
  assert.match(page, /name="clientApp" value="nuvio"/);
  assert.match(page, /name="clientApp" value="wuplay"/);
  assert.match(page, /name="clientApp" value="otras"/);
  assert.match(page, /id="timeout" type="number" min="5" max="30"/);
  assert.match(page, /id="summaryApp"/);
  assert.match(page, /id="appHint"/);
  assert.match(page, /id="maxStreamsPerProvider" type="number" min="1" max="5"/);
  assert.doesNotThrow(() => new Script(page.match(/<script>([\s\S]+?)<\/script>/)[1]));
  assert.match(page, /Configuración personal/);
  assert.match(page, /Cómo se muestran las calidades de video/);
  assert.match(page, /class="quality-grid"/);
  assert.match(page, /q-card q-4k/);
  assert.match(page, /class="stream-preview"/);
  assert.match(page, /4K · UHD · HLS/);

  // Even a legacy URL carrying a TMDB key and catalog selections only announces streams.
  const cfg = encodeUserConfig({ tmdb: 'user-key', lang: 'es-ES', region: 'MX', types: ['movie'], cats: ['estrenos', 'accion'], ...legacyPreferences, maxStreams: 4 });
  for (const url of [`${base}/manifest.json`, `${base}/${cfg}/manifest.json`]) {
    const manifest = await (await fetch(url)).json();
    assert.equal(manifest.behaviorHints.configurable, true);
    assert.deepEqual(manifest.types, ['movie', 'series']);
    assert.deepEqual(manifest.catalogs, []);
    assert.deepEqual(manifest.resources, ['stream']);
  }
  for (const path of [
    '/catalog/movie/mh-netflix.json', '/meta/series/tt0903747.json',
    `/${cfg}/catalog/movie/mh-estrenos.json`, `/${cfg}/meta/movie/tmdb:550.json`,
  ]) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 404, path);
    assert.deepEqual(await response.json(), { error: 'Not found' });
  }

  // Re-opening an existing URL restores stream options, never embeds a key.
  const prefill = await (await fetch(`${base}/${cfg}/configure`)).text();
  assert.doesNotMatch(prefill, /user-key|"types":|"cats":/);
  assert.match(prefill, /es-ES/);
  assert.match(prefill, /"maxStreams":4/);
  assert.doesNotMatch(prefill, /legacy\.example/);

  const appCfg = encodeUserConfig({ app: 'wuplay', timeout: 8 });
  const appPrefill = await (await fetch(`${base}/${appCfg}/configure`)).text();
  assert.match(appPrefill, /"app":"wuplay"/);
  assert.match(appPrefill, /"timeout":8/);
  assert.match(appPrefill, /const TIMEOUT_MAX = 30;/);
  assert.equal((await fetch(`${base}/bm90LWpzb24/manifest.json`)).status, 404);

  const landing = await (await fetch(`${base}/`)).text();
  assert.match(landing, /href="\/configure"/);
  assert.match(landing, /Solo recurso stream/);
  assert.match(landing, /Sin clave TMDB obligatoria/);
  assert.match(landing, /Calidad de video, a la vista/);
  assert.match(landing, /class="quality-grid"/);
  assert.doesNotMatch(landing, /Tus plataformas, en filas|class="tile|estrenosSection|loadEstrenos|\/catalog\/movie/);
  assert.doesNotMatch(landing, /P2P|Torrentio|MediaFusion|Comet/i);
});

test('the client app sets the time budget and never exceeds the server limit', () => {
  const base = getBaseConfig({});
  const merged = (prefs, from = base) => mergeConfig(from, parseUserConfig(encodeUserConfig(prefs)));

  // Every app is capped by the hard 6.5 s response deadline, whatever the
  // legacy PROVIDER_TIMEOUT_MS ceiling says; verification shrinks with it.
  assert.equal(base.responseDeadlineMs, 6_500);
  assert.equal(merged({ app: 'stremio' }).providerTimeoutMs, 6_500);
  assert.equal(merged({ app: 'nuvio' }).providerTimeoutMs, 6_500);
  assert.equal(merged({ app: 'wuplay' }).providerTimeoutMs, 6_500);
  assert.equal(merged({ app: 'otras' }).providerTimeoutMs, 6_500);
  for (const app of ['nuvio', 'wuplay', 'otras']) {
    assert.ok(merged({ app }).verifyTimeoutMs < base.verifyTimeoutMs, `${app} must shrink verification`);
  }

  // Seconds fine-tune the preset, clamped to the response cap.
  assert.equal(merged({ app: 'nuvio', timeout: 8 }).providerTimeoutMs, 6_500);
  assert.equal(merged({ timeout: 9 }).providerTimeoutMs, 6_500);
  assert.equal(merged({ timeout: 30 }).providerTimeoutMs, 6_500);
  const short = getBaseConfig({ PROVIDER_TIMEOUT_MS: '7000' });
  assert.equal(merged({ app: 'stremio' }, short).providerTimeoutMs, 6_500);
  assert.equal(merged({ timeout: 20 }, short).providerTimeoutMs, 6_500);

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
    const url = new URL(req.url, upstreamUrl);
    if (url.pathname === '/e/movie/921234') {
      hits.direct++;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<script>window.PM_UI="fixture-ui"</script>');
    }
    if (url.pathname === '/servers') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ servers: [{ id: 'one', lang: 'LAT' }, { id: 'two', lang: 'LAT' }] }));
    }
    if (url.pathname === '/video') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const index = url.searchParams.get('embed') === 'one' ? 0 : 1;
      return res.end(JSON.stringify({ url: `${upstreamUrl}/file/${index}/1080p.mp4`, type: 'video/mp4', lang: 'LAT' }));
    }
    if (url.pathname === '/stream/movie/tt9212345.json') {
      hits.p2p++;
      res.setHeader('Content-Type', 'application/json');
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
      return Promise.resolve(Response.json({ id: 921234, title: 'Fixture', external_ids: { imdb_id: 'tt9212345' } }));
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
    enableMovieMaster: true,
    // Even legacy in-memory settings cannot reactivate a retired torrent source.
    enableP2P: true,
    tmdbApiKey: 'test-key',
    movieMasterDemoUrl: upstreamUrl,
    movieMasterApiUrl: upstreamUrl,
    movieMasterMaxServerLookups: 2,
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
