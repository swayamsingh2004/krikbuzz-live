// Sliding-window rate limiter. In-memory for one instance; when the bus is
// Redis-backed the window lives in Redis so the limit holds across instances.

export function createRateLimiter({ bus } = {}) {
  const hits = new Map(); // key -> timestamps (ascending)

  function memoryHit(key, max, windowMs, now = Date.now()) {
    const arr = (hits.get(key) || []).filter((t) => t > now - windowMs);
    if (arr.length >= max) {
      hits.set(key, arr);
      return { ok: false, retryAfterMs: arr[0] + windowMs - now };
    }
    arr.push(now);
    hits.set(key, arr);
    return { ok: true };
  }

  // Keep memory bounded: drop keys idle for a minute.
  const sweep = setInterval(() => {
    const cutoff = Date.now() - 60_000;
    for (const [k, arr] of hits) if (!arr.length || arr[arr.length - 1] < cutoff) hits.delete(k);
  }, 30_000);
  sweep.unref();

  return {
    async hit(key, max, windowMs) {
      if (bus?.kind === 'redis') return bus.hit(key, max, windowMs);
      return memoryHit(key, max, windowMs);
    },
    memoryHit,
    close: () => clearInterval(sweep),
  };
}
