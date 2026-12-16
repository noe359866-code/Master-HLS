/**
 * Bounded in-memory TTL cache (LRU-ish via Map insertion order).
 * Keeps memory usage low on Render free tier (512 MB RAM).
 */
export class TtlCache {
  constructor({ maxEntries = 500, defaultTtlMs = 30 * 60 * 1000 } = {}) {
    this.maxEntries = maxEntries;
    this.defaultTtlMs = defaultTtlMs;
    this.store = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    if (this.store.has(key)) this.store.delete(key);
    if (this.store.size >= this.maxEntries) {
      // Expired entries can be more recent than healthy ones. Reclaim them
      // first so an outage does not evict useful metadata or working links.
      const now = Date.now();
      for (const [oldKey, entry] of this.store) {
        if (now >= entry.expiresAt) this.store.delete(oldKey);
      }
      if (this.store.size >= this.maxEntries) {
        this.store.delete(this.store.keys().next().value);
      }
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + Math.max(1000, ttlMs),
    });
    return value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  delete(key) {
    return this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }

  size() {
    const now = Date.now();
    for (const [k, v] of this.store.entries()) {
      if (now >= v.expiresAt) this.store.delete(k);
    }
    return this.store.size;
  }
}
