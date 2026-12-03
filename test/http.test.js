import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { withBudget } from '../src/utils/context.js';
import { fetchText, fetchWithTimeout, setHttpLimits } from '../src/utils/http.js';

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
