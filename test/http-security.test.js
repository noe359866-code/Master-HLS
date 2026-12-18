import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { fetchText } from '../src/utils/http.js';

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('concurrent HTTP dedupe separates private mode and reuses only identical policies', async (t) => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const pending = [];
  globalThis.fetch = (url, options) => new Promise((resolve) => {
    pending.push({ url, options, resolve });
  });
  const url = 'https://cdn.example.com/shared-flight.txt';
  const first = fetchText(url, { allowPrivate: true, retries: 0 });
  const restrictive = fetchText(url, { allowPrivate: false, retries: 0 });
  const sameAsFirst = fetchText(url, { allowPrivate: true, retries: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  const flightCount = pending.length;
  pending.splice(0).forEach((flight, index) => flight.resolve(new Response(`response-${index}`, { status: 200 })));
  const results = await Promise.all([first, restrictive, sameAsFirst]);
  assert.equal(flightCount, 2, 'different private policies must not share an in-flight response');
  assert.deepEqual(results.map((result) => result.text), ['response-0', 'response-1', 'response-0']);
  assert.equal(pending.length, 0);
});

test('manual cross-origin redirects strip credentials without leaking to the target', async (t) => {
  const final = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    res.end(JSON.stringify({
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
      playback: req.headers['x-xvs-playback'],
      apiKey: req.headers['x-api-key'],
      referer: req.headers.referer,
      origin: req.headers.origin,
    }));
  });
  const target = await listen(t, final);
  const first = http.createServer((req, res) => res.writeHead(302, { Location: `${target}/video.mp4` }).end());
  const origin = await listen(t, first);
  const response = await fetchText(`${origin}/source.mp4`, {
    headers: {
      Authorization: 'Bearer private-tmdb-token',
      Cookie: 'session=private',
      'X-XVS-Playback': 'a1'.repeat(32),
      'X-Api-Key': 'private-api-key',
      Referer: `${origin}/player?token=private&expires=4102444800`,
      Origin: origin,
    },
    retries: 0,
  });
  assert.equal(response.ok, true);
  assert.equal(response.url, `${target}/video.mp4`);
  assert.deepEqual(JSON.parse(response.text), {});
});

test('cross-origin 307 rejects a credentialed POST before contacting the target', async (t) => {
  let targetHits = 0;
  const final = http.createServer((req, res) => {
    targetHits += 1;
    res.end('unexpected');
  });
  const target = await listen(t, final);
  const first = http.createServer((req, res) => res.writeHead(307, { Location: `${target}/replay` }).end());
  const origin = await listen(t, first);
  const response = await fetchText(`${origin}/challenge`, {
    method: 'POST',
    body: 'pg_challenge=single-use-secret',
    headers: { Cookie: 'session=private', 'Content-Type': 'application/x-www-form-urlencoded' },
    retries: 0,
  });
  assert.equal(response.ok, false);
  assert.match(response.error, /Cross-origin redirect with a request body rejected/);
  assert.equal(targetHits, 0);
});

test('same-origin 307 preserves a request body and its session headers', async (t) => {
  let received;
  const server = http.createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(307, { Location: '/finish' }).end();
      return;
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      received = { body: Buffer.concat(chunks).toString(), cookie: req.headers.cookie };
      res.end('ok');
    });
  });
  const origin = await listen(t, server);
  const response = await fetchText(`${origin}/start`, {
    method: 'POST',
    body: 'pg_challenge=same-origin',
    headers: { Cookie: 'session=private', 'Content-Type': 'application/x-www-form-urlencoded' },
    retries: 0,
  });
  assert.equal(response.ok, true);
  assert.deepEqual(received, { body: 'pg_challenge=same-origin', cookie: 'session=private' });
});
