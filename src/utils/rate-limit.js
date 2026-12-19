/** Bounded per-client budget plus a process-wide in-flight cap for scrapers. */
export function createResolutionGuard({ perMinute = 60, maxActive = 8, now = Date.now } = {}) {
  const clients = new Map();
  let active = 0;
  return (req, res, next) => {
    const timestamp = now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    let entry = clients.get(ip);
    if (!entry || timestamp >= entry.until) entry = { count: 0, until: timestamp + 60_000 };
    // Refresh insertion order and bound memory even with many distinct IPs.
    clients.delete(ip);
    clients.set(ip, entry);
    if (clients.size > 2048) clients.delete(clients.keys().next().value);
    if (entry.count >= perMinute || active >= maxActive) {
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Retry-After', '15');
      return res.status(429).json({ error: 'Too many concurrent requests' });
    }
    entry.count++;
    active++;
    let finished = false;
    const release = () => {
      if (finished) return;
      finished = true;
      active--;
    };
    res.once('close', release);
    res.once('finish', release);
    return next();
  };
}

function waitForSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error('Aborted'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then((value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    }, (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
  });
}

function delayWithSignal(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new Error('Aborted'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Aborted'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A cancellable FIFO interval gate. Calls sharing a key are serialized and
 * spaced by at least `intervalMs`; a caller that reaches its request deadline
 * leaves the queue instead of delaying everyone behind it.
 */
export function createIntervalGate({ now = Date.now, maxKeys = 128 } = {}) {
  const states = new Map();

  return async function waitForSlot(key, intervalMs = 0, { signal } = {}) {
    const id = String(key || '').trim().toLowerCase();
    if (!id) return;
    const interval = Number.isFinite(Number(intervalMs))
      ? Math.max(0, Math.min(60_000, Number(intervalMs)))
      : 0;
    let state = states.get(id);
    if (!state) {
      state = { tail: Promise.resolve(), nextAt: 0, waiters: 0 };
      states.set(id, state);
    } else if (state.waiters === 0 && state.nextAt <= now()) {
      state.tail = Promise.resolve();
    }

    state.waiters += 1;
    const previous = state.tail;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    state.tail = previous.catch(() => {}).then(() => gate);

    try {
      await waitForSignal(previous, signal);
      await delayWithSignal(Math.max(0, state.nextAt - now()), signal);
      if (signal?.aborted) throw new Error('Aborted');
      state.nextAt = now() + interval;
    } finally {
      release();
      state.waiters = Math.max(0, state.waiters - 1);
      if (state.waiters === 0 && state.nextAt <= now() && states.get(id) === state) {
        states.delete(id);
      }
      if (states.size > maxKeys) {
        for (const [candidate, item] of states) {
          if (candidate === id) continue;
          if (item.waiters === 0 && item.nextAt <= now()) states.delete(candidate);
          if (states.size <= maxKeys) break;
        }
      }
    }
  };
}

// Shared across the target providers so concurrent requests to the same API
// origin respect one process-wide cadence, not one cadence per resolver.
export const upstreamRequestGate = createIntervalGate();
