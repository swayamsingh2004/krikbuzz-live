# Scaling Krikbuzz Live to 100,000 fans

## What was measured (one laptop, client and server on the same machine)

| Test | Result |
|---|---|
| 50 WS clients, 1 instance | every ball to every client, p99 **4 ms**, 0 missing, 0 out of order |
| 2,000 WS clients, 1 instance | p99 **39 ms**, max 40 ms, 0 missing |
| Reconnect: 10 clients drop and come back with `since` | 10/10 resume at `lastSeq + 1`, no gaps |
| G1: 2 instances + Redis | identical ball stream on both; chat crosses instances; rate limit shared |
| Leader killed (crash) | follower takes over once the lock expires (two ticks, 4 s at the default interval); `seq` stays contiguous |
| Leader stopped (SIGTERM) | lock released; longest gap between balls 1.0 s (the normal interval) |

Reproduce with `npm run loadtest -- <url> <clients> <seconds>` and `npm run g1-check`.

## The load at 100k

A ball every 2 s, 100k sockets, so **50,000 socket writes per second** per match, each ~600 bytes: about 30 MB/s of egress before TLS. Add heartbeats (100k pings every 25 s, ~4k/s) and commentary and leaderboard messages (×2–3 messages per ball).

## What breaks, in order

1. **Socket fan-out on one event loop.** Serializing once per ball is already done; the cost is the per-socket write, TLS framing and memory (~50–100 KB per socket with buffers). One Node process tops out around 10–30k active sockets.
   **Fix:** horizontal hub instances behind a load balancer (no stickiness needed, since any instance can replay). The Redis bus is already in place. Use ~10 instances at 10k sockets each. Beyond that, a dedicated gateway tier (uWebSockets.js, or a managed service such as Ably or Pusher) with the API stateless behind it.

2. **Reconnect storms.** When a stadium's network flickers, tens of thousands of clients reconnect within seconds, each running `SELECT … WHERE seq > ?`.
   **Fix:** keep the last ~600 balls of each live match in an in-memory ring buffer on every hub (they all receive every ball anyway) and replay from it, touching the DB only for older history. The client already uses exponential backoff with jitter; add admission control that sheds new connections with `Retry-After` under overload.

3. **The database.** SQLite is single-writer and single-host. Ball writes are tiny (one every 2 s), but chat and predictions grow with fans.
   **Fix:** Postgres (the schema ports directly), with balls written only by the simulator leader. Predictions use the same unique constraint and transaction lock. Chat inserts are batched, and reads come from replicas. The leaderboard becomes a Redis sorted set updated at over end, so `ZREVRANGE` for the top 20 and `ZREVRANK` for "me" never touch SQL.

4. **Chat volume.** 100k people typing is a firehose no one can read. Rate limits already cap abuse; at scale, fan out a sampled or "top" stream (for example 20 messages per second per room), and shard rooms (chat sub-rooms of ~5k fans each) while balls go to everyone.

5. **Redis pub/sub.** One channel per match is fine for tens of instances; publish volume is tiny (one ball every 2 s). Beyond that, use sharded pub/sub or NATS, or Redis Streams if consumers need durability.

6. **The LLM.** One commentary call per ball is independent of fan count (good), but "Ask the match" grows with fans. It is deterministic-first, so most questions never reach the model. Add a per-ball answer cache keyed by normalised question plus `seq`, a per-user quota, and the existing circuit breaker and template fallbacks.

7. **Push notifications.** A wicket means 100k web-push sends. Move them to a queue with workers (already off the live path and concurrency-bounded).

## Unchanged by scale

The contract (`seq`, replay with `since`), the single scoring engine, and the "persist, then publish" ordering stay the same at any size. Only the transport and storage behind them change.
