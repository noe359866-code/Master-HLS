import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import { buildManifest, createApp } from '../src/server.js';
import { checkBeamup, normalizeBeamupOrigin, runBeamupCheck } from '../scripts/check-beamup.js';

const origin = 'https://a1b2c3d4e5f6-fanpelis-stremio.baby-beamup.club';
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const manifest = buildManifest(getBaseConfig({}), origin);
const health = { ok: true, addon: 'Fanpelis', version: VERSION, streamOnly: true };

function successfulFetch(url) {
  const path = new URL(url).pathname;
  if (path === '/health') return Response.json(health);
  if (path === '/manifest.json') return Response.json(manifest);
  if (path === '/configure') return new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
  if (path.startsWith('/assets/')) {
    const png = path.endsWith('.png');
    // Real magic bytes: the checker downloads the artwork, it no longer stats it.
    const bytes = Buffer.from(png ? '89504e470d0a1a0a' : 'ffd8ff00', 'hex');
    return new Response(bytes, { headers: {
      'Content-Type': png ? 'image/png' : 'image/jpeg',
      'Access-Control-Allow-Origin': '*', 'Content-Length': String(bytes.length),
    } });
  }
  return Response.json({ error: 'Not found' }, { status: 404 });
}

function capturedLogger() {
  const log = [];
  const error = [];
  return { log, error, logger: { log: (message) => log.push(message), error: (message) => error.push(message) } };
}

test('Beamup accepts only a public HTTPS deployment origin, not install links or credentials', () => {
  assert.equal(normalizeBeamupOrigin(`${origin}/`), origin);
  for (const value of [
    '', origin.replace('https:', 'http:'), 'https://localhost', 'https://127.0.0.1',
    'https://a1b2c3d4e5f6-fanpelis-stremio-docker.baby-beamup.club.evil.test',
    origin.replace('https://', 'https://user:secret@'), `${origin}:8443`,
    `${origin}/manifest.json`, `${origin}/?cfg=token`, `${origin}/#secret`,
  ]) {
    assert.throws(() => normalizeBeamupOrigin(value), /origen HTTPS de Beamup/);
  }
});

test('Beamup check validates the stream-only addon, HTTPS artwork and absent public catalog/meta routes', async (t) => {
  const config = getBaseConfig({ PORT: '7412', TMDB_API_KEY: 'server-key', ENABLE_CATALOGS: '1' });
  assert.equal(config.port, 7412); // Beamup supplies PORT; the app must honor it.
  assert.equal(config.trustProxyHops, 0); // The platform Nginx does not overwrite forwarded headers.
  const server = createApp({ baseConfig: config }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const local = `http://127.0.0.1:${server.address().port}`;
  const requests = [];
  const fetchImpl = (url, options) => {
    const parsed = new URL(url);
    requests.push(`${options.method} ${parsed.pathname}`);
    assert.equal(parsed.origin, origin); // Never probe some other host.
    if (parsed.pathname === '/health') {
      assert.equal(parsed.searchParams.get('beamup'), '1');
      assert.match(parsed.searchParams.get('_'), /^\d+$/); // A fresh key on every verification.
      assert.equal(options.headers['Cache-Control'], 'no-cache');
    }
    return new Promise((resolve, reject) => {
      const req = http.request(`${local}${parsed.pathname}${parsed.search}`, {
        method: options.method, signal: options.signal,
        headers: { ...options.headers, Host: new URL(origin).hostname.split('.')[0] },
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve(new Response(options.method === 'HEAD' ? null : Buffer.concat(chunks), {
          status: res.statusCode, headers: res.headers,
        })));
      });
      req.on('error', reject);
      req.end();
    });
  };
  const result = await checkBeamup(origin, { fetchImpl });
  assert.equal(result.manifestUrl, `${origin}/manifest.json`);
  assert.equal(result.configureUrl, `${origin}/configure`);
  assert.equal(result.streamOnly, true);
  assert.deepEqual(requests, [
    'GET /health', 'GET /manifest.json', 'GET /assets/logo-small.png',
    'GET /assets/hero.jpg', 'GET /configure', 'GET /catalog/movie/mh-netflix.json',
    'GET /meta/movie/tt0816692.json',
  ]);
});

test('Beamup check rejects any catalog or meta announced, even if stream is present', async () => {
  for (const advertised of [
    { ...manifest, resources: ['stream', 'catalog'] },
    { ...manifest, resources: ['stream', 'meta'] },
    { ...manifest, catalogs: [{ type: 'movie', id: 'mh-netflix' }] },
    { ...manifest, resources: [] },
  ]) {
    const calls = [];
    const fetchImpl = async (url) => {
      const path = new URL(url).pathname;
      calls.push(path);
      return Response.json(path === '/health' ? health : advertised);
    };
    await assert.rejects(checkBeamup(origin, { fetchImpl }), /exclusivamente stream/);
    assert.deepEqual(calls, ['/health', '/manifest.json']);
  }
});

test('Beamup check reports a stale manifest version separately from invalid stream resources', async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    return Response.json(path === '/health' ? health : { ...manifest, version: '0.0.0' });
  };
  await assert.rejects(checkBeamup(origin, { fetchImpl }), /manifest\.json: versión 0\.0\.0 distinta de .*caché/);
});

test('Beamup check refuses to announce a link when the manifest points to foreign artwork', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(`${options.method} ${new URL(url).pathname}`);
    const path = new URL(url).pathname;
    return Response.json(path === '/health' ? health : { ...manifest, logo: 'https://elsewhere.example/logo.png' });
  };
  await assert.rejects(checkBeamup(origin, { fetchImpl }), /logo.*HTTPS.*Beamup/);
  assert.deepEqual(calls, ['GET /health', 'GET /manifest.json']);
});

test('Beamup check rejects undisclosed live catalog/meta routes', async () => {
  for (const exposed of ['/catalog/movie/mh-netflix.json', '/meta/movie/tt0816692.json']) {
    const calls = [];
    const fetchImpl = async (url, options) => {
      const path = new URL(url).pathname;
      calls.push(`${options.method} ${path}`);
      return path === exposed ? Response.json({ exposed: true }) : successfulFetch(url);
    };
    await assert.rejects(checkBeamup(origin, { fetchImpl }), /se esperaba HTTP 404, llegó 200/);
    assert.equal(calls.at(-1), `GET ${exposed}`);
  }
});

test('Beamup reports HTTP redirects instead of calling them a network failure and never follows them', async () => {
  for (const [location, detail] of [
    ['/health/', 'al mismo origen'],
    ['https://elsewhere.example/health?secret=fixture', 'a otro origen'],
    [undefined, 'sin Location'],
  ]) {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push([url, options.redirect]);
      return new Response(null, { status: 302, headers: location ? { Location: location } : {} });
    };
    await assert.rejects(checkBeamup(origin, { fetchImpl }), (error) => {
      assert.match(error.message, new RegExp(`/health: HTTP 302.*${detail}.*no seguida`));
      assert.doesNotMatch(error.message, /sin respuesta HTTP|secret|elsewhere/);
      assert.equal(error.status, 302);
      return true;
    });
    assert.equal(calls.length, 1);
    const [url, redirect] = calls[0];
    assert.equal(new URL(url).pathname, '/health');
    assert.equal(new URL(url).searchParams.get('beamup'), '1');
    assert.match(new URL(url).searchParams.get('_'), /^\d+$/);
    assert.equal(redirect, 'manual');
  }
  const calls = [];
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push([path, options.redirect]);
    return path === '/catalog/movie/mh-netflix.json'
      ? new Response(null, { status: 307, headers: { Location: '/elsewhere' } }) : successfulFetch(url);
  };
  await assert.rejects(checkBeamup(origin, { fetchImpl }), /se esperaba HTTP 404, llegó 307/);
  assert.equal(calls.at(-1)[0], '/catalog/movie/mh-netflix.json');
  assert.ok(calls.every(([, redirect]) => redirect === 'manual'));
});

test('Beamup preserves DNS, TLS and timeout causes instead of hiding them behind fetch failed', async () => {
  const failures = [
    [new TypeError('fetch failed', { cause: Object.assign(new Error('lookup failed'), { code: 'ENOTFOUND' }) }), /sin respuesta HTTP \(DNS; ENOTFOUND\)/],
    [new TypeError('fetch failed', { cause: Object.assign(new Error('cert failed'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }) }), /TLS\/certificado; ERR_TLS_CERT_ALTNAME_INVALID/],
    [new TypeError('fetch failed', { cause: new AggregateError([
      Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('unreachable'), { code: 'EHOSTUNREACH' }),
    ]) }), /conexión rechazada.*ECONNREFUSED, EHOSTUNREACH/],
    [new DOMException('The operation was aborted due to timeout', 'TimeoutError'), /timeout \(12000 ms\); TimeoutError/],
  ];
  for (const [failure, expected] of failures) {
    await assert.rejects(checkBeamup(origin, { fetchImpl: async () => { throw failure; } }), (error) => {
      assert.match(error.message, expected);
      assert.equal(error.networkStage, 'connection');
      assert.equal(error.cause, failure);
      return true;
    });
  }
});

test('Beamup distinguishes an incomplete HTTP body from invalid JSON', async () => {
  const failure = new TypeError('fetch failed', { cause: Object.assign(new Error('body timeout'), { code: 'UND_ERR_BODY_TIMEOUT' }) });
  const body = new ReadableStream({ start(controller) { controller.error(failure); } });
  const fetchImpl = async () => new Response(body, { headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(checkBeamup(origin, { fetchImpl }), (error) => {
    assert.match(error.message, /respuesta HTTP incompleta.*UND_ERR_BODY_TIMEOUT/);
    assert.equal(error.networkStage, 'body');
    return true;
  });
  await assert.rejects(checkBeamup(origin, { fetchImpl: async () => new Response('broken', { headers: { 'Content-Type': 'application/json' } }) }), /JSON ausente o inválido/);
});

test('Beamup retries a transient deployment failure and stops after a complete success', async () => {
  const { logger, log, error } = capturedLogger();
  const sleeps = [];
  const calls = [];
  let healthAttempts = 0;
  const result = await runBeamupCheck(origin, {
    attempts: 3, logger, sleep: async (ms) => { sleeps.push(ms); },
    lookupImpl: async () => { throw new Error('DNS must not run for an HTTP response'); },
    fetchImpl: async (url, options) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === '/health' && ++healthAttempts < 3) return new Response(null, { status: 503 });
      return successfulFetch(url);
    },
  });
  assert.equal(result.manifestUrl, `${origin}/manifest.json`);
  assert.deepEqual(sleeps, [5000, 10000]);
  assert.equal(healthAttempts, 3);
  assert.equal(calls.filter((path) => path === '/manifest.json').length, 1);
  assert.ok(log[0].includes(origin));
  assert.match(log[0], /hasta 3 intentos/);
  assert.deepEqual(error, ['Intento 1/3: /health: HTTP 503', 'Intento 2/3: /health: HTTP 503']);
});

test('Beamup default readiness budget uses 18 attempts and caps delays at 20 seconds', async () => {
  const { logger, error } = capturedLogger();
  const sleeps = [];
  let calls = 0;
  await assert.rejects(runBeamupCheck(origin, {
    logger, sleep: async (ms) => { sleeps.push(ms); },
    fetchImpl: async () => { calls++; return new Response(null, { status: 502 }); },
    lookupImpl: async () => { throw new Error('DNS must not run for an HTTP response'); },
  }), /HTTP 502/);
  assert.equal(calls, 18);
  assert.deepEqual(sleeps.slice(0, 4), [5000, 10000, 15000, 20000]);
  assert.equal(sleeps.length, 17);
  assert.ok(sleeps.every((ms) => ms <= 20000));
  assert.ok(error.at(-1).includes('El proxy respondió'));
});

test('Beamup diagnoses DNS on first and final connection failures and never retries invalid origins', async () => {
  const { logger, error } = capturedLogger();
  const sleeps = [];
  const dnsCalls = [];
  const failure = new TypeError('fetch failed', { cause: Object.assign(new Error('lookup'), { code: 'ENOTFOUND' }) });
  await assert.rejects(runBeamupCheck(origin, {
    attempts: 2, logger, sleep: async (ms) => { sleeps.push(ms); },
    fetchImpl: async () => { throw failure; },
    lookupImpl: async (hostname, options) => {
      dnsCalls.push([hostname, options]);
      if (dnsCalls.length === 1) return [{ address: '192.0.2.1', family: 4 }];
      throw Object.assign(new Error('lookup'), { code: 'ENOTFOUND' });
    },
  }), /sin respuesta HTTP \(DNS; ENOTFOUND\)/);
  assert.deepEqual(sleeps, [5000]);
  assert.deepEqual(dnsCalls, [[new URL(origin).hostname, { all: true }], [new URL(origin).hostname, { all: true }]]);
  assert.ok(error.some((message) => message.includes('resuelve (IPv4)')));
  assert.ok(error.some((message) => message.includes('no se pudo resolver (ENOTFOUND)')));
  assert.ok(error.some((message) => message.includes('Diagnóstico: Comprueba que Beamup haya creado el registro DNS')));

  const invalid = capturedLogger();
  await assert.rejects(runBeamupCheck('https://example.com', {
    attempts: 2, logger: invalid.logger, fetchImpl: () => { throw new Error('must not fetch'); },
    lookupImpl: () => { throw new Error('must not resolve'); }, sleep: () => { throw new Error('must not sleep'); },
  }), /origen HTTPS de Beamup/);
  assert.deepEqual(invalid.log, []);
  assert.deepEqual(invalid.error, []);
});
