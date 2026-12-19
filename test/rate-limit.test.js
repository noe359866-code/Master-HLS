import assert from 'node:assert/strict';
import test from 'node:test';
import { createIntervalGate } from '../src/utils/rate-limit.js';

test('upstream interval gate serializes calls per origin and keeps origins independent', async () => {
  const gate = createIntervalGate();
  const started = [];
  await Promise.all([
    gate('https://api.example.test', 25).then(() => started.push(['a1', Date.now()])),
    gate('https://api.example.test', 25).then(() => started.push(['a2', Date.now()])),
    gate('https://other.example.test', 25).then(() => started.push(['b1', Date.now()])),
  ]);
  const sameOrigin = started.filter(([name]) => name.startsWith('a')).map(([, at]) => at).sort((a, b) => a - b);
  assert.equal(sameOrigin.length, 2);
  assert.ok(sameOrigin[1] - sameOrigin[0] >= 20, `expected spacing, got ${sameOrigin[1] - sameOrigin[0]} ms`);
  assert.equal(started.length, 3);
});

test('an aborted waiter leaves the FIFO queue and does not strand later requests', async () => {
  const gate = createIntervalGate();
  await gate('origin', 35);
  const controller = new AbortController();
  const waiting = gate('origin', 35, { signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(waiting, /Aborted/);

  const started = Date.now();
  await gate('origin', 0);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 150, `a cancelled queue entry must not hang later callers (${elapsed} ms)`);
  assert.ok(elapsed >= 15, 'the active origin interval must still be respected');
});
