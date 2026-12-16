import assert from 'node:assert/strict';
import test from 'node:test';
import { TtlCache } from '../src/utils/cache.js';

test('TTL cache expires entries at their deadline before evicting healthy LRU entries', (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const cache = new TtlCache({ maxEntries: 2 });
  cache.set('healthy', 1, 10_000);
  cache.set('expired', 2, 1000);
  now = 2000;
  cache.set('replacement', 3);
  assert.equal(cache.get('healthy'), 1);
  assert.equal(cache.get('expired'), undefined);
  assert.equal(cache.get('replacement'), 3);
  assert.equal(cache.size(), 2);
});
