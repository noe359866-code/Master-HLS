import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { withBudget } from '../src/utils/context.js';
import { fetchJson, fetchText, fetchWithTimeout, setHttpLimits } from '../src/utils/http.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('fetchText deduplicates identical concurrent GETs', async (t) => {
  let hits = 0;
  const server = http.createServer(async (req, res) => {
    hits++;
    await new Promise((r) => setTimeout(r, 40));
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html>shared</html>');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const url = `http://127.0.0.1:${port}/page`;
  const [a, b, c] = await Promise.all([fetchText(url), fetchText(url), fetchText(url)]);
  assert.equal(hits, 1);
  assert.equal(a.text, '<html>shared</html>');
  assert.equal(b.text, a.text);
  assert.equal(c.text, a.text);
});

test('fetchJson exposes the effective redirect URL for mirrors, including failed and invalid JSON responses', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/start') return res.writeHead(302, { Location: '/mirror/search?q=fixture' }).end();
    if (req.url === '/missing') return res.writeHead(302, { Location: '/mirror/missing' }).end();
    if (req.url === '/invalid') return res.writeHead(302, { Location: '/mirror/invalid' }).end();
    if (req.url === '/mirror/search?q=fixture') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    if (req.url === '/mirror/invalid') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{invalid');
    return res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const success = await fetchJson(`${base}/start`, { retries: 0 });
  assert.equal(success.url, `${base}/mirror/search?q=fixture`);
  assert.deepEqual(success.data, { ok: true });
  const missing = await fetchJson(`${base}/missing`, { retries: 0 });
  assert.equal(missing.status, 404);
  assert.equal(missing.url, `${base}/mirror/missing`);
  const invalid = await fetchJson(`${base}/invalid`, { retries: 0 });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.url, `${base}/mirror/invalid`);
});

test('fetchText caps body size while streaming (maxBytes)', async (t) => {
  const chunk = 'x'.repeat(64 * 1024);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    for (let i = 0; i < 40; i++) res.write(chunk);
    res.end();
  });
  const port = await listen(server);
  t.after(() => server.close());

  const res = await fetchText(`http://127.0.0.1:${port}/big`, { maxBytes: 2048, retries: 0 });
  assert.equal(res.ok, true);
  assert.ok(res.text.length <= 2048, `expected <= 2048 chars, got ${res.text.length}`);
});

test('per-host concurrency limit serializes requests to the same host', async (t) => {
  let active = 0;
  let maxActive = 0;
  const server = http.createServer(async (req, res) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 30));
    active--;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  const port = await listen(server);
  t.after(() => {
    server.close();
    setHttpLimits({ global: 32, perHost: 6 });
  });

  setHttpLimits({ global: 32, perHost: 1 });
  await Promise.all([
    fetchText(`http://127.0.0.1:${port}/a`, { retries: 0 }),
    fetchText(`http://127.0.0.1:${port}/b`, { retries: 0 }),
    fetchText(`http://127.0.0.1:${port}/c`, { retries: 0 }),
  ]);
  assert.equal(maxActive, 1);
});

test('request budget aborts in-flight fetches (no zombie work after timeout)', async (t) => {
  let finished = false;
  const server = http.createServer((req, res) => {
    setTimeout(() => {
      finished = true;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('late');
    }, 1500);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const started = Date.now();
  const res = await withBudget(120, () =>
    fetchText(`http://127.0.0.1:${port}/slow`, { timeoutMs: 5000, retries: 0 }),
  );
  const elapsed = Date.now() - started;
  assert.equal(res.ok, false);
  assert.match(res.error || '', /abort/i);
  assert.ok(elapsed < 800, `expected fast abort, took ${elapsed}ms`);
  assert.equal(finished, false);
});

test('fetchWithTimeout retries retryable statuses and succeeds', async (t) => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls++;
    if (calls === 1) {
      res.writeHead(503, { 'Retry-After': '0' });
      res.end('busy');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('recovered');
  });
  const port = await listen(server);
  t.after(() => server.close());

  const res = await fetchWithTimeout(`http://127.0.0.1:${port}/flaky`, { timeoutMs: 2000, retries: 1 });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'recovered');
  assert.equal(calls, 2);
});

test('fetchText times out when the server sends headers but stalls the body', { timeout: 4000 }, async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.write('<html>incomplete');
  });
  const port = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });

  const result = await fetchText(`http://127.0.0.1:${port}/stall`, { timeoutMs: 150, retries: 0 });
  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP timeout/);
});

test('incomplete bodies keep the host slot and queued requests respect their own timeout', { timeout: 4000 }, async (t) => {
  let startBody;
  const started = new Promise((resolve) => { startBody = resolve; });
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/held') {
      res.write('first chunk');
      startBody(res);
    } else {
      res.end('ok');
    }
  });
  const port = await listen(server);
  setHttpLimits({ perHost: 1 });
  t.after(() => {
    setHttpLimits({ perHost: 6 });
    server.close();
    server.closeAllConnections();
  });

  const base = `http://127.0.0.1:${port}`;
  const first = fetchText(`${base}/held`, { timeoutMs: 2000, retries: 0 });
  const response = await started;
  const queued = await fetchText(`${base}/queued`, { timeoutMs: 120, retries: 0 });
  assert.equal(queued.ok, false);
  assert.match(queued.error, /timeout/i);
  assert.deepEqual(hits, ['/held']);
  response.end(' and last chunk');
  assert.equal((await first).text, 'first chunk and last chunk');
  assert.equal((await fetchText(`${base}/after`, { retries: 0 })).text, 'ok');
  assert.deepEqual(hits, ['/held', '/after']);
});

test('fetchText keeps different authorization headers and byte caps separate', async (t) => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`é😊/${req.headers.authorization}`);
  });
  const port = await listen(server);
  t.after(() => server.close());

  const url = `http://127.0.0.1:${port}/session`;
  const a = { Authorization: 'Bearer local-a' };
  const [fullA, fullB, cappedA] = await Promise.all([
    fetchText(url, { headers: a }),
    fetchText(url, { headers: new Headers({ authorization: 'Bearer local-b' }) }),
    fetchText(url, { headers: a, maxBytes: 5 }),
  ]);
  assert.equal(hits, 3);
  assert.equal(fullA.text, 'é😊/Bearer local-a');
  assert.equal(fullB.text, 'é😊/Bearer local-b');
  assert.equal(cappedA.text, 'é');
});

test('identical reads in different budgets do not share a stalled response', { timeout: 4000 }, async (t) => {
  let signalStarted;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (++hits === 1) {
      res.write('slow first request');
      signalStarted();
    } else {
      res.end('independent response');
    }
  });
  const port = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });

  const url = `http://127.0.0.1:${port}/page`;
  const options = { retries: 0, timeoutMs: 1500 };
  const slow = withBudget(500, () => fetchText(url, options));
  await started;
  const fast = await withBudget(300, () => fetchText(url, options));
  assert.equal(fast.text, 'independent response');
  const stalled = await slow;
  assert.equal(stalled.ok, false);
  assert.match(stalled.error, /abort/i);
  assert.equal(hits, 2);
});
