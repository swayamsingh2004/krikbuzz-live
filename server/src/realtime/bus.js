// Message bus between "whoever produced an event" and "every hub instance".
// LocalBus: one process. RedisBus (G1): pub/sub across instances, plus a
// leader lock so exactly one instance runs the ball simulator.

import { EventEmitter } from 'node:events';

export class LocalBus {
  constructor() {
    this.ee = new EventEmitter();
    this.ee.setMaxListeners(0);
    this.kind = 'local';
  }
  async publish(channel, msg) {
    this.ee.emit(channel, msg);
  }
  async subscribe(channel, handler) {
    this.ee.on(channel, handler);
  }
  /** Single process: always the leader. */
  async tryLead() {
    return true;
  }
  async releaseLead() {}
  async close() {}
}

export class RedisBus {
  constructor({ url, instanceId, log }) {
    this.kind = 'redis';
    this.url = url;
    this.instanceId = instanceId;
    this.log = log;
    this.handlers = new Map();
  }

  async connect() {
    const { default: Redis } = await import('ioredis');
    const opts = { maxRetriesPerRequest: 2, enableAutoPipelining: true };
    this.pub = new Redis(this.url, opts);
    this.sub = new Redis(this.url, opts);
    this.sub.on('message', (channel, raw) => {
      const hs = this.handlers.get(channel);
      if (!hs) return;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      for (const h of hs) h(msg);
    });
    await Promise.all([this.pub.ping(), this.sub.ping()]);
    return this;
  }

  async publish(channel, msg) {
    await this.pub.publish(channel, JSON.stringify(msg));
  }

  async subscribe(channel, handler) {
    if (!this.handlers.has(channel)) {
      this.handlers.set(channel, new Set());
      await this.sub.subscribe(channel);
    }
    this.handlers.get(channel).add(handler);
  }

  /** Take or renew the simulator lock; true while this instance leads. */
  async tryLead(key, ttlMs) {
    const lockKey = `krikbuzz:leader:${key}`;
    const got = await this.pub.set(lockKey, this.instanceId, 'PX', ttlMs, 'NX');
    if (got === 'OK') return true;
    // Renew only if we already hold it (compare-and-extend in one step).
    const renewed = await this.pub.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
      1,
      lockKey,
      this.instanceId,
      String(ttlMs),
    );
    return renewed === 1;
  }

  /** Give the lock up on shutdown so a follower takes over on its next tick. */
  async releaseLead(key) {
    await this.pub.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      `krikbuzz:leader:${key}`,
      this.instanceId,
    );
  }

  /** Sliding-window rate limit shared by every instance. */
  async hit(key, max, windowMs) {
    const now = Date.now();
    const res = await this.pub.eval(
      `redis.call('zremrangebyscore', KEYS[1], 0, ARGV[1] - ARGV[2])
       local n = redis.call('zcard', KEYS[1])
       if n >= tonumber(ARGV[3]) then
         local oldest = redis.call('zrange', KEYS[1], 0, 0, 'WITHSCORES')
         return {0, tonumber(oldest[2])}
       end
       redis.call('zadd', KEYS[1], ARGV[1], ARGV[1] .. '-' .. ARGV[4])
       redis.call('pexpire', KEYS[1], ARGV[2])
       return {1, 0}`,
      1,
      `krikbuzz:rl:${key}`,
      String(now),
      String(windowMs),
      String(max),
      Math.random().toString(36).slice(2),
    );
    const [ok, oldest] = res;
    return ok === 1 ? { ok: true } : { ok: false, retryAfterMs: Math.max(1, oldest + windowMs - now) };
  }

  async close() {
    await Promise.allSettled([this.pub?.quit(), this.sub?.quit()]);
  }
}

export async function createBus({ config, log }) {
  if (!config.redisUrl) return new LocalBus();
  const bus = new RedisBus({ url: config.redisUrl, instanceId: config.instanceId, log });
  await bus.connect();
  log.info({ redis: true }, 'connected to Redis pub/sub');
  return bus;
}
