// G1: two instances share one DB and fan out through Redis pub/sub.
// Runs only when TEST_REDIS_URL is set (e.g. redis://127.0.0.1:6379).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './helpers.js';

const url = process.env.TEST_REDIS_URL;

test('balls and chat cross instances; rate limit and leadership are shared', { skip: !url && 'set TEST_REDIS_URL to run' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'krikbuzz-g1-'));
  const dbPath = join(dir, 'g1.db');
  const a = await startServer({ dbPath, redisUrl: url, instanceId: 'A' });
  const b = await startServer({ dbPath, redisUrl: url, instanceId: 'B' });
  try {
    const onB = b.connect('matchId=demo');
    await onB.opened;
    await onB.waitFor((m) => m.type === 'live');

    // A ball bowled on A reaches a client of B.
    const ball = await a.bowl();
    const got = await onB.waitFor((m) => m.type === 'ball' && m.seq === ball.seq);
    assert.equal(got.seq, ball.seq);

    // Chat posted on A reaches B; the rate limit counts across both.
    const fan = await a.fan('Cross');
    const r = await a.api('POST', '/api/matches/demo/chat', { token: fan.token, body: { text: 'hi from A' } });
    assert.equal(r.status, 201);
    await onB.waitFor((m) => m.type === 'chat' && m.message.id === r.body.message.id);
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await (i % 2 ? b : a).api('POST', '/api/matches/demo/chat', { token: fan.token, body: { text: `m${i}` } })).status);
    assert.deepEqual(codes, [201, 201, 201, 201, 429]);

    // Only one instance may hold the simulator lock.
    const key = `sim:test-${Date.now()}`;
    assert.equal(await a.srv.bus.tryLead(key, 2000), true);
    assert.equal(await b.srv.bus.tryLead(key, 2000), false);
    await a.srv.bus.releaseLead(key);
    assert.equal(await b.srv.bus.tryLead(key, 2000), true);
    onB.close();
  } finally {
    await a.close();
    await b.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
