import assert from 'node:assert/strict';
import test from 'node:test';
import { describePlayer } from '../scripts/inspect-playback.js';
import { probe } from '../scripts/smoke-providers.js';

const page = 'https://videoapp.mov/e/movie/157336';

test('playback diagnosis reports only structure and hostnames, not signed URLs', () => {
  const html = `<title>Player</title>
    <iframe src="https://vimeos.net/e/abc?token=private-token"></iframe>
    <iframe data-src="https://adservice.example/v?key=private-token"></iframe>
    <video src="https://cdn.example/video/master.m3u8?token=private-token"></video>
    <script>const dataLink = [{"sortedEmbeds": [{"link": "private-token"}]}];</script>`;
  const shape = describePlayer(html, page);
  assert.equal(shape.frames, 2);
  assert.deepEqual(shape.frameHosts, ['vimeos.net', 'adservice.example']);
  assert.deepEqual(shape.embedHosts, ['vimeos.net']);
  assert.equal(shape.embeddable, 1);
  assert.equal(shape.inline, 1);
  assert.equal(shape.dataLink, true);
  assert.equal(shape.sortedEmbeds, 1);
  assert.doesNotMatch(JSON.stringify(shape), /private-token|\/e\/abc|\/video\/master/);
});

test('a resolver with no stage hooks is not reported as a failed HTTP search', async () => {
  const result = await probe(async () => [], { type: 'movie', title: 'Fixture' }, {});
  assert.equal(result.reason, 'sin-candidatos');
  assert.deepEqual(result.trace, []);
});
