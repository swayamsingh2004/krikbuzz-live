// Contract tests: the exact HTTP + WebSocket surface the brief specifies.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { sleep, startServer, uniqueEmail } from './helpers.js';

let t;
before(async () => {
  t = await startServer();
});
after(() => t.close());

describe('health and auth', () => {
  test('GET /api/health -> { status: "ok" }', async () => {
    const r = await t.api('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { status: 'ok' });
  });

  test('signup returns token + user; role cannot be self-assigned', async () => {
    const email = uniqueEmail();
    const r = await t.api('POST', '/api/auth/signup', { body: { email, password: 'secret123', name: 'Asha', role: 'admin' } });
    assert.equal(r.status, 201);
    assert.equal(typeof r.body.token, 'string');
    assert.equal(r.body.user.email, email);
    assert.equal(r.body.user.role, 'fan');
    assert.equal(r.body.user.password_hash, undefined);
  });

  test('duplicate email -> 409, bad input -> 400', async () => {
    const email = uniqueEmail();
    await t.api('POST', '/api/auth/signup', { body: { email, password: 'secret123', name: 'A' } });
    assert.equal((await t.api('POST', '/api/auth/signup', { body: { email, password: 'secret123', name: 'A' } })).status, 409);
    assert.equal((await t.api('POST', '/api/auth/signup', { body: { email: 'nope', password: 'secret123', name: 'A' } })).status, 400);
    assert.equal((await t.api('POST', '/api/auth/signup', { body: { email: uniqueEmail(), password: '1', name: 'A' } })).status, 400);
  });

  test('login returns token + user; wrong password -> 401', async () => {
    const email = uniqueEmail();
    await t.api('POST', '/api/auth/signup', { body: { email, password: 'secret123', name: 'B' } });
    const ok = await t.api('POST', '/api/auth/login', { body: { email, password: 'secret123' } });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.token);
    assert.equal(ok.body.user.email, email);
    const me = await t.api('GET', '/api/auth/me', { token: ok.body.token });
    assert.equal(me.body.user.email, email);
    assert.equal((await t.api('POST', '/api/auth/login', { body: { email, password: 'wrong-pass' } })).status, 401);
    assert.equal((await t.api('GET', '/api/auth/me', { token: 'garbage' })).status, 401);
  });

  test('simulate is admin only: 401 / 403 / 200', async () => {
    const { token } = await t.fan();
    assert.equal((await t.api('POST', '/api/matches/demo/simulate')).status, 401);
    assert.equal((await t.api('POST', '/api/matches/demo/simulate', { token })).status, 403);
    const r = await t.api('POST', '/api/matches/demo/simulate', { token: await t.admin(), body: { action: 'ball' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.balls.length, 1);
  });
});

describe('matches and balls', () => {
  test('GET /api/matches lists the always-live demo match', async () => {
    const r = await t.api('GET', '/api/matches');
    assert.equal(r.status, 200);
    const demo = r.body.matches.find((m) => m.id === 'demo');
    assert.ok(demo);
    assert.equal(demo.status, 'live');
  });

  test('GET /balls?since=<seq> returns every ball after seq, in order', async () => {
    for (let i = 0; i < 8; i++) await t.bowl();
    const all = (await t.api('GET', '/api/matches/demo/balls?since=0')).body.balls;
    assert.ok(all.length >= 8);
    all.forEach((b, i) => {
      assert.equal(b.type, 'ball');
      assert.ok(Number.isInteger(b.seq));
      if (i) assert.equal(b.seq, all[i - 1].seq + 1, 'contiguous, increasing seq');
    });
    const mid = all[3].seq;
    const after = (await t.api('GET', `/api/matches/demo/balls?since=${mid}`)).body.balls;
    assert.deepEqual(after.map((b) => b.seq), all.filter((b) => b.seq > mid).map((b) => b.seq));
    assert.equal((await t.api('GET', '/api/matches/demo/balls?since=-1')).status, 400);
    assert.equal((await t.api('GET', '/api/matches/nope/balls?since=0')).status, 404);
  });

  test('scoreboard in each ball is correct to that ball', async () => {
    const r = await t.api('GET', '/api/matches/demo');
    const { state } = r.body;
    const balls = (await t.api('GET', '/api/matches/demo/balls?since=0')).body.balls.filter((b) => b.cycle === state.cycle);
    const last = balls[balls.length - 1];
    const inn = state.innings[last.innings - 1];
    assert.equal(last.score.runs, inn.runs);
    assert.equal(last.score.wickets, inn.wickets);
    const legal = balls.filter((b) => b.innings === last.innings && b.legal).length;
    assert.equal(last.score.legalBalls, legal);
    assert.equal(last.score.overs, `${Math.floor(legal / 6)}.${legal % 6}`);
  });

  test('every ball gets one line of commentary, after the ball itself', async () => {
    const ball = await t.bowl();
    assert.equal(ball.commentary, null, 'ball is published before commentary exists');
    await sleep(50);
    const stored = (await t.api('GET', `/api/matches/demo/balls?since=${ball.seq - 1}`)).body.balls[0];
    assert.equal(typeof stored.commentary, 'string');
    assert.ok(stored.commentary.length > 5);
  });
});

describe('websocket', () => {
  test('replays missed balls in order, then streams live ones', async () => {
    for (let i = 0; i < 5; i++) await t.bowl();
    const all = (await t.api('GET', '/api/matches/demo/balls?since=0')).body.balls;
    const since = all[all.length - 4].seq;
    const c = t.connect(`matchId=demo&since=${since}`);
    await c.opened;
    await c.waitFor((m) => m.type === 'live');
    const replayed = c.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(replayed, all.filter((b) => b.seq > since).map((b) => b.seq));
    const live = await t.bowl();
    const got = await c.waitFor((m) => m.type === 'ball' && m.seq === live.seq);
    assert.equal(got.type, 'ball');
    const seqs = c.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(seqs, [...new Set(seqs)].sort((a, b) => a - b), 'no duplicates, strictly increasing');
    c.close();
  });

  test('a reconnecting client resumes from its last seq without gaps or duplicates', async () => {
    const c1 = t.connect('matchId=demo');
    await c1.opened;
    await c1.waitFor((m) => m.type === 'live');
    const b1 = await t.bowl();
    await c1.waitFor((m) => m.seq === b1.seq);
    c1.close();
    const missed = [await t.bowl(), await t.bowl(), await t.bowl()];
    const c2 = t.connect(`matchId=demo&since=${b1.seq}`);
    await c2.opened;
    await c2.waitFor((m) => m.type === 'live');
    const b5 = await t.bowl();
    await c2.waitFor((m) => m.seq === b5.seq);
    assert.deepEqual(c2.messages.filter((m) => m.type === 'ball').map((m) => m.seq), [...missed.map((b) => b.seq), b5.seq]);
    c2.close();
  });

  test('50 clients each receive every ball within 1 second', async () => {
    const clients = Array.from({ length: 50 }, () => t.connect('matchId=demo'));
    await Promise.all(clients.map((c) => c.opened));
    await Promise.all(clients.map((c) => c.waitFor((m) => m.type === 'live')));
    const balls = [];
    for (let i = 0; i < 5; i++) {
      balls.push(await t.bowl());
      await sleep(20);
    }
    for (const b of balls) {
      const got = await Promise.all(clients.map((c) => c.waitFor((m) => m.type === 'ball' && m.seq === b.seq, 1000)));
      for (const m of got) assert.ok(m._at - b.ts < 1000, `latency ${m._at - b.ts}ms`);
    }
    clients.forEach((c) => c.close());
  });

  test('unknown match is rejected', async () => {
    const c = t.connect('matchId=nope&since=0');
    const err = await c.waitFor((m) => m.type === 'error');
    assert.equal(err.error, 'match_not_found');
  });
});

describe('predictions and leaderboard', () => {
  test('lock, one per fan per over, and 10/3/0 scoring', async () => {
    const admin = await t.admin();
    // Start a fresh cycle so over 0 has not begun.
    await t.api('POST', '/api/matches/demo/simulate', { token: admin, body: { action: 'reset' } });
    const [a, b, c] = [await t.fan('Ana'), await t.fan('Ben'), await t.fan('Cy')];
    const predict = (who, bucket, over = 0) => t.api('POST', '/api/matches/demo/predictions', { token: who.token, body: { innings: 1, over, bucket } });

    assert.equal((await predict(a, '0-5')).status, 201);
    assert.equal((await predict(b, '6-10')).status, 201);
    assert.equal((await predict(c, '11+')).status, 201);
    const dup = await predict(a, '6-10');
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, 'already_predicted');
    assert.equal((await predict(a, '7-9')).status, 400);
    assert.equal((await t.api('POST', '/api/matches/demo/predictions', { body: { innings: 1, over: 0, bucket: '0-5' } })).status, 401);

    // Over 0: exactly 4 runs -> bucket 0-5
    await t.bowl({ runs: 1 });
    const late = await predict(await t.fan('Late'), '0-5');
    assert.equal(late.status, 409, 'locked once the over has started');
    assert.equal(late.body.error, 'prediction_locked');
    for (const r of [1, 1, 1, 0, 0]) await t.bowl({ runs: r });

    const lb = (await t.api('GET', '/api/matches/demo/leaderboard', { token: a.token })).body;
    const pts = (u) => lb.leaderboard.find((r) => r.userId === u.user.id)?.points;
    assert.equal(pts(a), 10);
    assert.equal(pts(b), 3);
    assert.equal(pts(c), 0);
    assert.equal(lb.leaderboard[0].userId, a.user.id);
    assert.equal(lb.me.userId, a.user.id);

    const mine = (await t.api('GET', '/api/matches/demo/predictions/me', { token: a.token })).body.predictions;
    assert.equal(mine[0].status, 'scored');
    assert.equal(mine[0].actualRuns, 4);
  });

  test('concurrent duplicate predictions: exactly one wins', async () => {
    const f = await t.fan('Racer');
    const win = (await t.api('GET', '/api/matches/demo')).body.predictionWindow;
    const results = await Promise.all(
      Array.from({ length: 8 }, () => t.api('POST', '/api/matches/demo/predictions', { token: f.token, body: { innings: win.innings, over: win.over, bucket: '6-10' } })),
    );
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(results.filter((r) => r.status === 409).length, 7);
  });

  test('leaderboard update is pushed over the websocket when an over ends', async () => {
    const c = t.connect('matchId=demo');
    await c.opened;
    await c.waitFor((m) => m.type === 'live');
    let guard = 0;
    while (guard++ < 12) {
      const b = await t.bowl({ runs: 1 });
      if (b.endsOver) break;
    }
    const msg = await c.waitFor((m) => m.type === 'leaderboard');
    assert.ok(Array.isArray(msg.leaderboard));
    c.close();
  });
});

describe('chat', () => {
  test('realtime: a posted message reaches websocket clients', async () => {
    const f = await t.fan('Chatty');
    const c = t.connect('matchId=demo');
    await c.opened;
    await c.waitFor((m) => m.type === 'live');
    const r = await t.api('POST', '/api/matches/demo/chat', { token: f.token, body: { text: 'What a match!' } });
    assert.equal(r.status, 201);
    const msg = await c.waitFor((m) => m.type === 'chat');
    assert.equal(msg.message.text, 'What a match!');
    assert.equal(msg.message.name, 'Chatty');
    const hist = (await t.api('GET', '/api/matches/demo/chat')).body.messages;
    assert.ok(hist.some((m) => m.id === r.body.message.id));
    c.close();
  });

  test('rate limit: 5 messages per 10 seconds, the 6th is 429', async () => {
    const f = await t.fan('Spammer');
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await t.api('POST', '/api/matches/demo/chat', { token: f.token, body: { text: `msg ${i}` } })).status);
    assert.deepEqual(codes, [201, 201, 201, 201, 201, 429]);
  });

  test('abuse is blocked with 422 and never broadcast', async () => {
    const f = await t.fan('Rude');
    const r = await t.api('POST', '/api/matches/demo/chat', { token: f.token, body: { text: 'you are a f*cking idiot' } });
    assert.equal(r.status, 422);
    assert.equal(r.body.error, 'message_blocked');
    const hist = (await t.api('GET', '/api/matches/demo/chat')).body.messages;
    assert.ok(!hist.some((m) => /idiot/.test(m.text)));
  });

  test('chat needs auth and a non-empty text', async () => {
    assert.equal((await t.api('POST', '/api/matches/demo/chat', { body: { text: 'hi' } })).status, 401);
    const f = await t.fan();
    assert.equal((await t.api('POST', '/api/matches/demo/chat', { token: f.token, body: { text: '   ' } })).status, 400);
  });
});

describe('ask the match', () => {
  test('answers "who is the top scorer?" from stored data', async () => {
    for (let i = 0; i < 30; i++) await t.bowl();
    const r = await t.api('POST', '/api/matches/demo/ask', { body: { question: 'Who is the top scorer?' } });
    assert.equal(r.status, 200);
    assert.equal(typeof r.body.answer, 'string');
    const { state } = (await t.api('GET', '/api/matches/demo')).body;
    const top = state.innings.flatMap((i) => Object.values(i.batters)).sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
    assert.ok(r.body.answer.includes(top.name.replace(' (wk)', '')), r.body.answer);
    assert.ok(r.body.answer.includes(String(top.runs)));
  });

  test('refuses what the data cannot answer', async () => {
    for (const question of ["What is Arjun Mehra's career average?", 'Who will win?', 'What is the weather like?', 'Tell me a joke about the stadium']) {
      const r = await t.api('POST', '/api/matches/demo/ask', { body: { question } });
      assert.equal(r.status, 200);
      assert.equal(r.body.source, 'refusal', `${question} -> ${r.body.answer}`);
    }
  });

  test('validates input', async () => {
    assert.equal((await t.api('POST', '/api/matches/demo/ask', { body: {} })).status, 400);
  });
});
