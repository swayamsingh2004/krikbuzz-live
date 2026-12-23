#!/usr/bin/env node
// Realtime check, the same shape as the graders' test:
// N clients on one match; every ball must reach every client within 1 s, in
// order, with no gaps; then some clients drop and reconnect with their last
// seq and must get every missed ball before live ones.
//
//   node scripts/loadtest.js [baseUrl] [clients] [seconds]
//   node scripts/loadtest.js https://your-app.example.com 50 30
//
// Latency = receive time - server ts on the ball. Against a remote server
// that includes clock skew, so the per-ball spread between the first and last
// client to receive it is printed too (skew-free).

import WebSocket from 'ws';

const base = (process.argv[2] || 'http://localhost:8080').replace(/\/$/, '');
const N = Number(process.argv[3] || 50);
const SECONDS = Number(process.argv[4] || 20);
const wsBase = base.replace(/^http/, 'ws');
const matchId = 'demo';

const pct = (arr, p) => (arr.length ? [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : NaN);

function client(id, since) {
  return new Promise((resolve, reject) => {
    const c = { id, seqs: [], lat: [], recv: new Map(), live: false, ws: null, errors: [] };
    const ws = new WebSocket(`${wsBase}/ws?matchId=${matchId}&since=${since}`);
    c.ws = ws;
    ws.on('message', (d) => {
      const now = Date.now();
      const m = JSON.parse(String(d));
      if (m.type === 'live') {
        c.live = true;
        resolve(c);
      }
      if (m.type !== 'ball') return;
      const last = c.seqs[c.seqs.length - 1];
      if (last !== undefined && m.seq !== last + 1) c.errors.push(`gap/dup: ${last} -> ${m.seq}`);
      c.seqs.push(m.seq);
      if (!m.replay && c.live) {
        c.lat.push(now - m.ts);
        c.recv.set(m.seq, now);
      }
    });
    ws.on('error', reject);
  });
}

const start = await fetch(`${base}/api/matches/${matchId}`).then((r) => r.json());
const since = start.lastSeq;
console.log(`→ ${N} clients on ${base} (match ${matchId}, lastSeq ${since}) for ${SECONDS}s`);
const t0 = Date.now();
const clients = await Promise.all(Array.from({ length: N }, (_, i) => client(i, since)));
console.log(`  all ${N} connected and live in ${Date.now() - t0} ms`);

await new Promise((r) => setTimeout(r, SECONDS * 1000));

const all = clients.flatMap((c) => c.lat);
const seen = new Set(clients.flatMap((c) => c.seqs));
const balls = [...seen].sort((a, b) => a - b);
let missing = 0;
for (const c of clients) {
  const mine = new Set(c.seqs);
  for (const s of balls) if (!mine.has(s)) missing++;
}
const spreads = balls.map((s) => {
  const ts = clients.map((c) => c.recv.get(s)).filter(Boolean);
  return ts.length ? Math.max(...ts) - Math.min(...ts) : 0;
});
const over1s = all.filter((x) => x > 1000).length;
console.log(`  balls seen: ${balls.length} (${balls[0]}…${balls[balls.length - 1]}), deliveries: ${all.length}`);
console.log(`  latency ms  p50 ${pct(all, 50)}  p95 ${pct(all, 95)}  p99 ${pct(all, 99)}  max ${Math.max(...all)}`);
console.log(`  spread ms (first→last client per ball)  p95 ${pct(spreads, 95)}  max ${Math.max(...spreads)}`);
console.log(`  missing deliveries: ${missing}, >1s: ${over1s}, order errors: ${clients.reduce((n, c) => n + c.errors.length, 0)}`);

// Reconnect: drop 10 clients, wait for a few balls, come back with last seq.
const dropped = clients.slice(0, Math.min(10, N));
const lastSeqs = dropped.map((c) => c.seqs[c.seqs.length - 1] ?? since);
dropped.forEach((c) => c.ws.terminate());
console.log(`→ dropped ${dropped.length} clients; waiting 7 s`);
await new Promise((r) => setTimeout(r, 7000));
const back = await Promise.all(dropped.map((c, i) => client(`r${i}`, lastSeqs[i])));
await new Promise((r) => setTimeout(r, 3000));
let replayOk = 0;
back.forEach((c, i) => {
  const ok = c.errors.length === 0 && c.seqs[0] === lastSeqs[i] + 1;
  if (ok) replayOk++;
});
console.log(`  reconnect replay: ${replayOk}/${back.length} resumed at last seq + 1 with no gaps (replayed ${back[0]?.seqs.length ?? 0} balls each)`);

const pass = missing === 0 && over1s === 0 && replayOk === back.length && clients.every((c) => !c.errors.length);
console.log(pass ? '✔ PASS' : '✖ FAIL');
[...clients, ...back].forEach((c) => c.ws.terminate());
process.exit(pass ? 0 : 1);
