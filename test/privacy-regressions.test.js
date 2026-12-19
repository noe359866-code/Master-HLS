import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { encodeUserConfig, parseUserConfig } from '../src/userconfig.js';
import { clearStreamCache } from '../src/providers/index.js';
import './helpers/hosts.js';

async function start(t, config) {
  const server = createApp({ baseConfig: config }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

function withoutProviders(overrides = {}) {
  const cfg = { ...getBaseConfig({}), tmdbApiKey: '', logRequests: false, ...overrides };
  for (const key of Object.keys(cfg)) {
    if (key.startsWith('enable')) cfg[key] = false;
  }
  return cfg;
}

test('personal TMDB links are encrypted and private without reflecting the key in HTML', async (t) => {
  const secret = 'persistent-private-test-secret-1234567890';
  const base = await start(t, withoutProviders({ configSecret: secret }));
  const key = 'my-personal-tmdb-key';
  const prefs = { tmdb: key, lang: 'es-ES', maxStreams: 3 };
  const response = await fetch(`${base}/config-link`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prefs),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-accel-expires'), '0');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const { url } = await response.json();
  const segment = new URL(url).pathname.split('/')[1];
  assert.match(segment, /^v2_[\w-]+$/);
  assert.ok(!url.includes(key));
  assert.ok(!Buffer.from(segment.slice(3), 'base64url').toString('utf8').includes(key));
  assert.deepEqual(parseUserConfig(segment, secret), prefs);
  assert.equal(parseUserConfig(segment, 'a-wrong-but-long-enough-secret-for-rotation'), null);
  const mutate = segment.slice(0, 22) + (segment[22] === 'A' ? 'B' : 'A') + segment.slice(23);
  assert.equal(parseUserConfig(mutate, secret), null);

  const manifest = await fetch(url);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual((await manifest.json()).resources, ['stream']);
  const edit = await fetch(`${base}/${segment}/configure`);
  assert.equal(edit.headers.get('cache-control'), 'private, no-store');
  assert.equal(edit.headers.get('referrer-policy'), 'no-referrer');
  const html = await edit.text();
  assert.ok(!html.includes(key), 'HTML must never prefill a decrypted TMDB key');
  assert.doesNotMatch(html, /fetch\('\/config-link'/);
  assert.doesNotMatch(html, /id="tmdb"|class="cat"/);
  for (const path of [
    `/${segment}/stream/movie/bad-id.json`,
    `/${segment}/catalog/movie/not-a-real-catalog.json`,
    `/${segment}/meta/movie/bad-id.json`,
  ]) {
    const res = await fetch(base + path);
    assert.equal(res.status, path.includes('/stream/') ? 200 : 404, path);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', path);
    await res.arrayBuffer();
  }

  // Existing installations keep working, but must not reflect their old,
  // readable base64 key in the edit page or a publicly cacheable response.
  const legacy = encodeUserConfig(prefs);
  const oldManifest = await fetch(`${base}/${legacy}/manifest.json`);
  assert.equal(oldManifest.status, 200);
  assert.equal(oldManifest.headers.get('cache-control'), 'private, no-store');
  assert.ok(!(await (await fetch(`${base}/${legacy}/configure`)).text()).includes(key));
});

test('no CONFIG_SECRET fails closed for personal keys and malformed JSON never echoes secrets', async (t) => {
  const base = await start(t, withoutProviders());
  const disabled = await fetch(`${base}/config-link`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tmdb: 'private-personal-value' }),
  });
  assert.equal(disabled.status, 503);
  assert.equal(disabled.headers.get('cache-control'), 'private, no-store');
  assert.ok(!(await disabled.text()).includes('private-personal-value'));
  const invalid = await fetch(`${base}/config-link`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: '{"tmdb":"private-personal-value",',
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await invalid.json(), { error: 'Invalid request' });
  const noKey = await fetch(`${base}/config-link`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lang: 'en-US' }),
  });
  assert.equal(noKey.status, 200);
  assert.deepEqual(parseUserConfig(new URL((await noKey.json()).url).pathname.split('/')[1]), { lang: 'en-US' });
});

test('cross-origin config-link preflight allows POST and simple text/plain JSON works on Beamup', async (t) => {
  const base = await start(t, withoutProviders());
  const preflight = await fetch(`${base}/config-link`, { method: 'OPTIONS', headers: {
    Origin: 'https://web.stremio.com', 'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-methods'), /\bPOST\b/);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Content-Type/i);
  const response = await fetch(`${base}/config-link`, { method: 'POST', headers: {
    Origin: 'https://web.stremio.com', 'Content-Type': 'text/plain',
  }, body: JSON.stringify({ maxStreams: 4 }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(parseUserConfig(new URL((await response.json()).url).pathname.split('/')[1]), { maxStreams: 4 });
  const invalid = await fetch(`${base}/config-link`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{bad' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'Invalid configuration' });
});

test('unauthenticated /debug cannot re-scrape; configured token works only as a header', async (t) => {
  clearStreamCache();
  let calls = 0;
  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture.test');
    if (url.pathname === '/e/movie/884') {
      calls++;
      return res.writeHead(200, { 'Content-Type': 'text/html' })
        .end('<script>window.PM_UI="debug-ui"</script>');
    }
    if (url.pathname === '/servers') {
      return res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ servers: [{ id: 'one', lang: 'LAT' }] }));
    }
    if (url.pathname === '/video') {
      return res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ url: 'https://cdn.example.com/movie.mp4', type: 'video/mp4', lang: 'LAT' }));
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => upstream.close());
  const providerBase = `http://127.0.0.1:${upstream.address().port}`;
  const cfg = withoutProviders({
    debugToken: 'test-admin-token', verifyStreams: false,
    movieMasterDemoUrl: providerBase,
    movieMasterApiUrl: providerBase,
  });
  cfg.enableMovieMaster = true;
  const base = await start(t, cfg);
  const path = '/debug/movie/tmdb:884.json?nocache=1';
  for (const [suffix, headers] of [
    ['', {}], ['&token=test-admin-token', {}], ['', { 'X-Debug-Token': 'bad-token' }],
  ]) {
    const denied = await fetch(base + path + suffix, { headers });
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get('cache-control'), 'private, no-store');
    await denied.arrayBuffer();
  }
  assert.equal(calls, 0);
  const headers = { 'X-Debug-Token': 'test-admin-token' };
  const first = await fetch(base + path, { headers });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  assert.equal((await first.json()).streams.length, 1);
  const next = await fetch(base + path, { headers });
  assert.equal(next.status, 200);
  assert.equal((await next.json()).diagnostics.cacheHit, false);
  assert.equal(calls, 2);

  const noTokenConfigured = await start(t, withoutProviders());
  assert.equal((await fetch(noTokenConfigured + path, { headers })).status, 404);
});

test('rate limits cannot be evaded by an arbitrary X-Forwarded-For header', async (t) => {
  const base = await start(t, withoutProviders({ requestsPerMinute: 2, trustProxyHops: 0 }));
  for (const claimedIp of ['192.0.2.1', '192.0.2.2']) {
    const res = await fetch(`${base}/stream/movie/invalid.json`, { headers: { 'X-Forwarded-For': claimedIp } });
    assert.equal(res.status, 200);
    await res.arrayBuffer();
  }
  const blocked = await fetch(`${base}/stream/movie/invalid.json`, {
    headers: { 'X-Forwarded-For': '192.0.2.3' },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('retry-after'), '15');
});
