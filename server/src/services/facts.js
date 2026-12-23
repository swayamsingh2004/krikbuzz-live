// Turns the engine state (rebuilt from stored balls) into the facts object
// that "Ask the match" and innings summaries are allowed to use. Nothing in
// here is generated: every value is counted from the ball-by-ball data.

import { formatOvers, round2, scoreOf } from '../../../shared/engine.js';

const sr = (runs, balls) => (balls ? round2((runs * 100) / balls) : 0);
const econ = (runs, balls) => (balls ? round2((runs * 6) / balls) : 0);

export function inningsFacts(state, inn) {
  const teams = state.teams;
  const score = scoreOf(state, inn.number);
  const batting = inn.battingOrder.map((name) => {
    const b = inn.batters[name];
    return {
      name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: sr(b.runs, b.balls),
      status: b.out ? b.dismissal : 'not out',
    };
  });
  const bowling = inn.bowlerOrder.map((name) => {
    const b = inn.bowlers[name];
    return { name, overs: formatOvers(b.balls), maidens: b.maidens, runs: b.runs, wickets: b.wickets, economy: econ(b.runs, b.balls), wides: b.wides, noBalls: b.noBalls };
  });
  const overs = inn.overs.filter(Boolean);
  const currentOver = overs.length ? overs[overs.length - 1] : null;
  const extrasTotal = inn.extras.wd + inn.extras.nb + inn.extras.b + inn.extras.lb;
  return {
    innings: inn.number,
    battingTeam: teams[inn.battingTeam].name,
    battingTeamCode: inn.battingTeam,
    bowlingTeam: teams[inn.bowlingTeam].name,
    score: `${inn.runs}/${inn.wickets}`,
    runs: inn.runs,
    wickets: inn.wickets,
    overs: score.overs,
    runRate: score.runRate,
    target: inn.target,
    runsNeeded: score.runsNeeded,
    ballsRemaining: score.ballsRemaining,
    ballsLeft: state.maxOvers * 6 - inn.legalBalls,
    requiredRate: score.requiredRate,
    complete: inn.complete,
    endReason: inn.endReason,
    extras: { total: extrasTotal, wides: inn.extras.wd, noBalls: inn.extras.nb, byes: inn.extras.b, legByes: inn.extras.lb },
    boundaries: { fours: batting.reduce((s, b) => s + b.fours, 0), sixes: batting.reduce((s, b) => s + b.sixes, 0) },
    batting,
    yetToBat: teams[inn.battingTeam].players.filter((p) => !inn.battingOrder.includes(p)),
    bowling,
    fallOfWickets: inn.fow,
    atCrease: inn.complete ? null : { striker: inn.striker, nonStriker: inn.nonStriker },
    currentPartnership: inn.complete ? null : { batters: inn.partnership.batters, runs: inn.partnership.runs, balls: inn.partnership.balls },
    currentBowler: inn.complete || !currentOver ? null : currentOver.bowler,
    overByOver: overs.map((o) => ({ over: o.over + 1, bowler: o.bowler, runs: o.runs, wickets: o.wickets, balls: o.balls.join(' ') })),
  };
}

function leader(list, key, tie = () => 0) {
  return [...list].sort((a, b) => b[key] - a[key] || tie(a, b))[0] || null;
}

export function matchFacts(match, state) {
  const innings = state.innings.filter((i) => i.number <= state.currentInnings).map((i) => inningsFacts(state, i));
  const allBat = innings.flatMap((i) => i.batting.map((b) => ({ ...b, team: i.battingTeam })));
  const allBowl = innings.flatMap((i) => i.bowling.map((b) => ({ ...b, team: i.bowlingTeam })));
  const topBat = leader(allBat, 'runs', (a, b) => a.balls - b.balls);
  const topBowl = leader(allBowl, 'wickets', (a, b) => a.runs - b.runs);
  return {
    match: match.title,
    teams: Object.values(state.teams).map((t) => t.name),
    format: `${state.maxOvers} overs per side`,
    maxOvers: state.maxOvers,
    status: state.status === 'complete' ? 'complete' : 'live',
    result: state.result,
    currentInnings: state.currentInnings,
    innings,
    leaders: {
      topScorer: topBat && topBat.runs > 0 ? { name: topBat.name, team: topBat.team, runs: topBat.runs, balls: topBat.balls } : null,
      bestBowler: topBowl && topBowl.wickets > 0 ? { name: topBowl.name, team: topBowl.team, wickets: topBowl.wickets, runs: topBowl.runs, overs: topBowl.overs } : null,
      mostSixes: (() => {
        const l = leader(allBat, 'sixes');
        return l && l.sixes > 0 ? { name: l.name, sixes: l.sixes } : null;
      })(),
      mostFours: (() => {
        const l = leader(allBat, 'fours');
        return l && l.fours > 0 ? { name: l.name, fours: l.fours } : null;
      })(),
    },
  };
}
