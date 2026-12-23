// A restart must not lose or renumber anything: the live cycle is rebuilt
// by replaying stored balls through the same engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './helpers.js';

test('state and seq survive a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'krikbuzz-'));
  const dbPath = join(dir, 'test.db');
  try {
    const a = await startServer({ dbPath });
    for (let i = 0; i < 40; i++) await a.bowl();
    const before = (await a.api('GET', '/api/matches/demo')).body;
    await a.close();

    const b = await startServer({ dbPath });
    const after = (await b.api('GET', '/api/matches/demo')).body;
    assert.equal(after.lastSeq, before.lastSeq);
    assert.deepEqual(after.state.innings, before.state.innings);
    const next = await b.bowl();
    assert.equal(next.seq, before.lastSeq + 1);
    await b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
