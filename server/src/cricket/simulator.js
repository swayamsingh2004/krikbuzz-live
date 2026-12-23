// Decides what happens on the next delivery. It only *chooses* the outcome;
// the shared engine (applyBall) is the single place that scores it.

import { BALLS_PER_OVER, currentInnings } from '../../../shared/engine.js';

// Outcome weights per phase: [dot, 1, 2, 3, 4, 6, wicket, wide, no-ball, bye, leg-bye]
const PHASES = {
  powerplay: [32, 32, 7, 1, 15, 5, 3.5, 3, 0.8, 0.7, 1],
  middle: [33, 38, 9, 1.2, 9, 3.5, 3.8, 2.5, 0.6, 0.6, 1],
  death: [25, 30, 9, 1, 15, 10, 6, 3, 1, 0.5, 0.8],
};
const OUTCOMES = ['0', '1', '2', '3', '4', '6', 'W', 'wd', 'nb', 'b', 'lb'];
const WICKET_KINDS = [
  ['caught', 55],
  ['bowled', 18],
  ['lbw', 14],
  ['run out', 9],
  ['stumped', 4],
];

function weighted(pairs, rnd) {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of pairs) {
    r -= w;
    if (r <= 0) return v;
  }
  return pairs[pairs.length - 1][0];
}

function pick(list, rnd) {
  return list[Math.floor(rnd() * list.length)];
}

/** Bowler for the over the next ball belongs to. */
export function chooseBowler(state, rnd = Math.random) {
  const inn = currentInnings(state);
  const overIdx = Math.floor(inn.legalBalls / BALLS_PER_OVER);
  if (inn.overs[overIdx]) return inn.overs[overIdx].bowler;
  const team = state.teams[inn.bowlingTeam];
  const quota = Math.ceil(state.maxOvers / 5);
  const last = overIdx > 0 ? inn.overs[overIdx - 1]?.bowler : null;
  const oversBy = (name) => inn.overs.filter((o) => o && o.bowler === name).length;
  const eligible = team.bowlers.filter((b) => b !== last && oversBy(b) < quota);
  const pool = eligible.length ? eligible : team.bowlers.filter((b) => b !== last);
  // Prefer whoever has the most overs left, random among equals.
  const most = Math.max(...pool.map((b) => quota - oversBy(b)));
  return pick(pool.filter((b) => quota - oversBy(b) === most), rnd);
}

function phaseFor(state, overIdx) {
  if (overIdx < Math.min(6, Math.floor(state.maxOvers * 0.3))) return 'powerplay';
  if (overIdx >= state.maxOvers - Math.max(1, Math.floor(state.maxOvers * 0.2))) return 'death';
  return 'middle';
}

/**
 * Next delivery for the live innings. `forced` (admin only) can pin the
 * outcome: { runs, extra: 'wd'|'nb'|'b'|'lb', extraRuns, wicket: true|kind }.
 */
export function nextBall(state, { rnd = Math.random, forced = null } = {}) {
  const inn = currentInnings(state);
  const overIdx = Math.floor(inn.legalBalls / BALLS_PER_OVER);
  const legalInOver = inn.legalBalls % BALLS_PER_OVER;
  const bowler = chooseBowler(state, rnd);
  const fielding = state.teams[inn.bowlingTeam];

  let outcome;
  if (forced) {
    if (forced.wicket) outcome = 'W';
    else if (forced.extra) outcome = forced.extra;
    else outcome = String(forced.runs ?? 0);
  } else {
    const weights = PHASES[phaseFor(state, overIdx)];
    outcome = weighted(OUTCOMES.map((o, i) => [o, weights[i]]), rnd);
  }

  const ball = {
    innings: inn.number,
    over: overIdx,
    ball: legalInOver + 1,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    batter: inn.striker,
    nonStriker: inn.nonStriker,
    bowler,
    runsBat: 0,
    extras: { type: null, runs: 0 },
    wicket: null,
  };

  switch (outcome) {
    case 'W': {
      const kind = typeof forced?.wicket === 'string' ? forced.wicket : weighted(WICKET_KINDS, rnd);
      const w = { kind, playerOut: inn.striker, fielder: null };
      if (kind === 'caught') w.fielder = rnd() < 0.08 ? bowler : pick(fielding.players, rnd);
      if (kind === 'stumped') w.fielder = fielding.keeper;
      if (kind === 'run out') {
        w.fielder = pick(fielding.players, rnd);
        if (rnd() < 0.35) w.playerOut = inn.nonStriker;
        ball.runsBat = rnd() < 0.4 ? 1 : 0;
      }
      ball.wicket = w;
      break;
    }
    case 'wd':
      ball.extras = { type: 'wd', runs: forced?.extraRuns ?? (rnd() < 0.08 ? 5 : 1) };
      break;
    case 'nb':
      ball.extras = { type: 'nb', runs: 1 };
      ball.runsBat = forced?.runs ?? pick([0, 0, 1, 1, 2, 4, 6], rnd);
      break;
    case 'b':
    case 'lb':
      ball.extras = { type: outcome, runs: forced?.extraRuns ?? pick([1, 1, 1, 2, 4], rnd) };
      break;
    default:
      ball.runsBat = Number(outcome);
  }

  ball.legal = ball.extras.type !== 'wd' && ball.extras.type !== 'nb';
  return ball;
}
