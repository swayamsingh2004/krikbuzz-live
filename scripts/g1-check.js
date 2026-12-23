#!/usr/bin/env node
// G1 check: two instances behind Redis pub/sub.
//   node scripts/g1-check.js http://localhost:8101 http://localhost:8102
// - balls bowled by the leader reach clients on the other instance
// - chat posted on A reaches a client on B
// - the chat rate limit is shared (3 on A + 3 on B -> the 6th is 429)
// - a token issued by A is accepted by B

import WebSocket from 'ws';

const [A, B] = [process.argv[2] || 'http://localhost:8101', process.argv[3] || 'http://localhost:8102'];
const ok = (c, m) => console.log(`${c ? '✔' : '✖'} ${m}`) || c;
const j = (url, opts = {}) =>
  fetch(url, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) }, body: opts.body && JSON.stringify(opts.body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

function listen(base) {
  const msgs = [];
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo`);
  ws.on('message', (d) => msgs.push({ ...JSON.parse(String(d)), _at: Date.now() }));
  return new Promise((r) => ws.on('open', () => r({ ws, msgs })));
}

const results = [];
const onA = await listen(A);
const onB = await listen(B);
await new Promise((r) => setTimeout(r, 5000));
const ballsA = onA.msgs.filter((m) => m.type === 'ball').map((m) => m.seq);
const ballsB = onB.msgs.filter((m) => m.type === 'ball').map((m) => m.seq);
results.push(ok(ballsA.length >= 3 && JSON.stringify(ballsA) === JSON.stringify(ballsB), `both instances streamed the same balls: ${ballsA.join(',')}`));
const comm = onB.msgs.filter((m) => m.type === 'commentary').length;
results.push(ok(comm >= ballsB.length - 1, `commentary fanned out across instances (${comm})`));

const email = `g1${Date.now()}@test.dev`;
const sign = await j(`${A}/api/auth/signup`, { method: 'POST', body: { email, password: 'secret123', name: 'G1 Fan' } });
const auth = { authorization: `Bearer ${sign.body.token}` };
const me = await j(`${B}/api/auth/me`, { headers: auth });
results.push(ok(me.status === 200, 'token issued by A is accepted by B'));

const posted = await j(`${A}/api/matches/demo/chat`, { method: 'POST', headers: auth, body: { text: 'hello from instance A' } });
await new Promise((r) => setTimeout(r, 300));
results.push(ok(onB.msgs.some((m) => m.type === 'chat' && m.message.id === posted.body?.message?.id), 'chat posted on A arrived on a client of B'));

const codes = [];
for (let i = 0; i < 5; i++) codes.push((await j(`${i % 2 ? B : A}/api/matches/demo/chat`, { method: 'POST', headers: auth, body: { text: `msg ${i}` } })).status);
results.push(ok(codes.slice(0, 4).every((c) => c === 201) && codes[4] === 429, `rate limit shared across instances: ${codes.join(',')}`));

onA.ws.close();
onB.ws.close();
process.exit(results.every(Boolean) ? 0 : 1);
