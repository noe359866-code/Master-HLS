import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { fetchText } from '../src/utils/http.js';

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('manual cross-origin redirects strip credentials without leaking to the target', async (t) => {
  const final = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    res.end(JSON.stringify({ authorization: req.headers.authorization, cookie: req.headers.cookie }));
  });
  const target = await listen(t, final);
  const first = http.createServer((req, res) => res.writeHead(302, { Location: `${target}/video.mp4` }).end());
  const origin = await listen(t, first);
  const response = await fetchText(`${origin}/source.mp4`, {
    headers: { Authorization: 'Bearer private-tmdb-token', Cookie: 'session=private' }, retries: 0,
  });
  assert.equal(response.ok, true);
  assert.equal(response.url, `${target}/video.mp4`);
  assert.deepEqual(JSON.parse(response.text), {});
});
