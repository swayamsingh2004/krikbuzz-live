import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBall,
  bucketFor,
  createMatchState,
  formatOvers,
  nextOpenOver,
  replay,
  scoreOf,
  scorePrediction,
} from '../../shared/engine.js';
import { nextBall } from '../src/cricket/simulator.js';
import { DEMO_TEAMS } from '../src/cricket/teams.js';

const fresh = (maxOvers = 20) => createMatchState({ matchId: 't', cycle: 1, maxOvers, teams: DEMO_TEAMS, battingFirst: 'MUM' });
let seq = 0;
function deliver(state, outcome) {
  const b = nextBall(state, { forced: outcome });
  b.seq = ++seq;
  b.cycle = state.cycle;
  return { ball: b, fx: applyBall(state, b) };
}

test('buckets and prediction scoring: 10 exact, 3 neighbour, 0 otherwise', () => {
  assert.equal(bucketFor(0), '0-5');
  assert.equal(bucketFor(5), '0-5');
  assert.equal(bucketFor(6), '6-10');
  assert.equal(bucketFor(10), '6-10');
  assert.equal(bucketFor(11), '11+');
  assert.equal(scorePrediction('0-5', 3), 10);
  assert.equal(scorePrediction('6-10', 3), 3);
  assert.equal(scorePrediction('11+', 3), 0);
  assert.equal(scorePrediction('6-10', 12), 3);
  assert.equal(scorePrediction('0-5', 12), 0);
  assert.equal(scorePrediction('nonsense', 12), 0);
});

test('overs count legal balls only; wides and no-balls add runs but not balls', () => {
  const s = fresh();
  deliver(s, { runs: 1 });
  deliver(s, { extra: 'wd', extraRuns: 1 });
  deliver(s, { extra: 'nb', runs: 4 });
  deliver(s, { runs: 0 });
  const sc = scoreOf(s);
  assert.equal(sc.legalBalls, 2);
  assert.equal(sc.overs, '0.2');
  assert.equal(sc.runs, 1 + 1 + 5 + 0);
  assert.equal(sc.runRate, 21); // 7 runs in 2 balls
  const inn = s.innings[0];
  assert.deepEqual(inn.extras, { wd: 1, nb: 1, b: 0, lb: 0 });
});

test('byes count to the team, not the batter or bowler', () => {
  const s = fresh();
  const { ball } = deliver(s, { extra: 'lb', extraRuns: 2 });
  const inn = s.innings[0];
  assert.equal(inn.runs, 2);
  assert.equal(inn.batters[ball.batter].runs, 0);
  assert.equal(inn.batters[ball.batter].balls, 1);
  assert.equal(inn.bowlers[ball.bowler].runs, 0);
});

test('strike rotates on odd runs and at the end of the over', () => {
  const s = fresh();
  const inn = s.innings[0];
  const [a, b] = [inn.striker, inn.nonStriker];
  deliver(s, { runs: 1 });
  assert.equal(inn.striker, b);
  deliver(s, { runs: 4 });
  assert.equal(inn.striker, b);
  for (let i = 0; i < 4; i++) deliver(s, { runs: 0 });
  assert.equal(inn.legalBalls, 6);
  assert.equal(inn.striker, a, 'ends change after the over');
});

test('a bowler never bowls consecutive overs and stays within the quota', () => {
  const s = fresh();
  let guard = 0;
  while (s.status !== 'complete' && guard++ < 1000) deliver(s, { runs: 1 });
  for (const inn of s.innings) {
    const overs = inn.overs.filter(Boolean);
    for (let i = 1; i < overs.length; i++) assert.notEqual(overs[i].bowler, overs[i - 1].bowler);
    const per = {};
    for (const o of overs) per[o.bowler] = (per[o.bowler] || 0) + 1;
    for (const n of Object.values(per)) assert.ok(n <= 4);
  }
});

test('innings ends at 10 wickets and the chase ends when the target is reached', () => {
  const s = fresh(5);
  for (let i = 0; i < 10; i++) deliver(s, { wicket: 'bowled' });
  assert.equal(s.innings[0].complete, true);
  assert.equal(s.innings[0].endReason, 'all out');
  assert.equal(s.currentInnings, 2);
  assert.equal(s.innings[1].target, 1);
  const { fx } = deliver(s, { runs: 1 });
  assert.equal(fx.endsMatch, true);
  assert.equal(s.status, 'complete');
  assert.match(s.result, /won by 10 wickets/);
});

test('innings ends after maxOvers of legal balls', () => {
  const s = fresh(2);
  for (let i = 0; i < 12; i++) deliver(s, { runs: 2 });
  assert.equal(s.innings[0].endReason, 'overs complete');
  assert.equal(formatOvers(s.innings[0].legalBalls), '2.0');
  assert.equal(s.innings[0].runs, 24);
});

test('next open over: the first over without a delivery', () => {
  const s = fresh(20);
  assert.deepEqual(nextOpenOver(s), { cycle: 1, innings: 1, over: 0 });
  deliver(s, { runs: 0 });
  assert.deepEqual(nextOpenOver(s), { cycle: 1, innings: 1, over: 1 });
  for (let i = 0; i < 5; i++) deliver(s, { runs: 0 });
  assert.deepEqual(nextOpenOver(s), { cycle: 1, innings: 1, over: 1 }, 'over 1 open until its first ball');
});

test('replaying stored balls rebuilds an identical scorecard', () => {
  const s = fresh(20);
  const balls = [];
  let guard = 0;
  while (s.status !== 'complete' && guard++ < 1000) balls.push(deliver(s).ball);
  const rebuilt = replay(fresh(20), balls);
  assert.deepEqual(rebuilt.innings, s.innings);
  assert.equal(rebuilt.result, s.result);
});

test('random simulation: team total always equals batters + extras', () => {
  for (let k = 0; k < 20; k++) {
    const s = fresh(20);
    let guard = 0;
    while (s.status !== 'complete' && guard++ < 1000) deliver(s);
    for (const inn of s.innings) {
      const bat = Object.values(inn.batters).reduce((t, b) => t + b.runs, 0);
      const ex = Object.values(inn.extras).reduce((t, x) => t + x, 0);
      assert.equal(inn.runs, bat + ex);
      const wk = Object.values(inn.batters).filter((b) => b.out).length;
      assert.equal(inn.wickets, wk);
      assert.ok(inn.legalBalls <= 120);
    }
  }
});
