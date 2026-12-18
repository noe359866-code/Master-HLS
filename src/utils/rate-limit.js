/** Bounded per-client budget plus a process-wide in-flight cap for scrapers. */
export function createResolutionGuard({ perMinute = 300, maxActive = 8, now = Date.now } = {}) {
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
