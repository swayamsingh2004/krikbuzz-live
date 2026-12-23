// Pure cricket scoring engine, shared by the server and the web client.
//
// The match state is plain JSON and is only ever changed by `applyBall`, so
// replaying the stored balls of a cycle through the reducer always rebuilds
// exactly the same scorecard: on the server after a restart, and in the
// browser after a reconnect. Overs are counted from legal balls only.

export const BUCKETS = ['0-5', '6-10', '11+'];
export const BALLS_PER_OVER = 6;

export function bucketFor(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 points for the right bucket, 3 for the neighbouring bucket, else 0. */
export function scorePrediction(predictedBucket, actualRuns) {
  const p = BUCKETS.indexOf(predictedBucket);
  const a = BUCKETS.indexOf(bucketFor(actualRuns));
  if (p < 0) return 0;
  if (p === a) return 10;
  if (Math.abs(p - a) === 1) return 3;
  return 0;
}

export const round2 = (n) => Math.round(n * 100) / 100;

export function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

export function runRate(runs, legalBalls) {
  return legalBalls ? round2((runs * BALLS_PER_OVER) / legalBalls) : 0;
}

export function isLegal(extraType) {
  return extraType !== 'wd' && extraType !== 'nb';
}

function newBatter(name) {
  return { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: null };
}

function newInnings(number, battingTeam, bowlingTeam, teams) {
  const order = teams[battingTeam].players;
  return {
    number,
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wd: 0, nb: 0, b: 0, lb: 0 },
    batters: { [order[0]]: newBatter(order[0]), [order[1]]: newBatter(order[1]) },
    battingOrder: [order[0], order[1]],
    striker: order[0],
    nonStriker: order[1],
    nextBatterIndex: 2,
    bowlers: {},
    bowlerOrder: [],
    overs: [],
    fow: [],
    partnership: { runs: 0, balls: 0, batters: [order[0], order[1]] },
    target: null,
    complete: false,
    endReason: null,
  };
}

export function createMatchState({ matchId, cycle, maxOvers, teams, battingFirst }) {
  const codes = Object.keys(teams);
  const first = battingFirst || codes[0];
  const second = codes.find((c) => c !== first);
  return {
    matchId,
    cycle,
    maxOvers,
    teams,
    status: 'live',
    currentInnings: 1,
    result: null,
    lastSeq: 0,
    innings: [newInnings(1, first, second, teams), newInnings(2, second, first, teams)],
  };
}

export function currentInnings(state) {
  return state.innings[state.currentInnings - 1];
}

export function ballLabel(ball) {
  const t = ball.extras?.type;
  const xr = ball.extras?.runs || 0;
  let label;
  if (t === 'wd') label = xr > 1 ? `${xr}wd` : 'wd';
  else if (t === 'nb') label = ball.runsBat ? `nb+${ball.runsBat}` : 'nb';
  else if (t === 'b' || t === 'lb') label = `${xr}${t}`;
  else label = ball.runsBat === 0 ? '•' : String(ball.runsBat);
  return ball.wicket ? (label === '•' ? 'W' : `${label}W`) : label;
}

export function dismissalText(wicket, bowler) {
  switch (wicket.kind) {
    case 'bowled':
      return `b ${bowler}`;
    case 'lbw':
      return `lbw b ${bowler}`;
    case 'caught':
      return wicket.fielder === bowler ? `c & b ${bowler}` : `c ${wicket.fielder} b ${bowler}`;
    case 'stumped':
      return `st ${wicket.fielder} b ${bowler}`;
    case 'run out':
      return `run out (${wicket.fielder})`;
    default:
      return wicket.kind;
  }
}

const BOWLER_WICKETS = new Set(['bowled', 'lbw', 'caught', 'stumped']);

/**
 * Apply one delivery to the state (mutates it) and return what changed.
 * Throws on a ball that does not fit the state, so corrupt input is loud.
 */
export function applyBall(state, ball) {
  if (state.status === 'complete') throw new Error('match already complete');
  if (ball.innings !== state.currentInnings) {
    throw new Error(`ball for innings ${ball.innings} while innings ${state.currentInnings} is live`);
  }
  const inn = currentInnings(state);
  const type = ball.extras?.type || null;
  const extraRuns = ball.extras?.runs || 0;
  const runsBat = ball.runsBat || 0;
  const legal = isLegal(type);
  const total = runsBat + extraRuns;

  // Team total and extras
  inn.runs += total;
  if (type) inn.extras[type] += extraRuns;

  // Batter: a wide is not a ball faced
  const batter = (inn.batters[ball.batter] ||= newBatter(ball.batter));
  if (type !== 'wd') {
    batter.balls += 1;
    batter.runs += runsBat;
    if (runsBat === 4) batter.fours += 1;
    if (runsBat === 6) batter.sixes += 1;
  }

  // Bowler: byes and leg byes are not charged to the bowler
  if (!inn.bowlers[ball.bowler]) {
    inn.bowlers[ball.bowler] = { name: ball.bowler, balls: 0, runs: 0, wickets: 0, maidens: 0, wides: 0, noBalls: 0 };
    inn.bowlerOrder.push(ball.bowler);
  }
  const bowler = inn.bowlers[ball.bowler];
  bowler.runs += runsBat + (type === 'wd' || type === 'nb' ? extraRuns : 0);
  if (type === 'wd') bowler.wides += extraRuns;
  if (type === 'nb') bowler.noBalls += 1;
  if (legal) bowler.balls += 1;

  inn.partnership.runs += total;
  if (legal) {
    inn.legalBalls += 1;
    inn.partnership.balls += 1;
  }

  // Over record (over index is 0-based and matches the "12.3" display)
  const over = (inn.overs[ball.over] ||= {
    over: ball.over,
    bowler: ball.bowler,
    runs: 0,
    bowlerRuns: 0,
    wickets: 0,
    balls: [],
  });
  over.runs += total;
  over.bowlerRuns += runsBat + (type === 'wd' || type === 'nb' ? extraRuns : 0);
  over.balls.push(ballLabel(ball));

  // Strike rotation on runs physically run
  const ran = runsBat + (type === 'b' || type === 'lb' ? extraRuns : 0) + (type === 'wd' ? Math.max(0, extraRuns - 1) : 0);
  const boundaryExtra = (type === 'b' || type === 'lb' || type === 'wd') && (extraRuns === 4 || extraRuns === 5);
  if (ran % 2 === 1 && !boundaryExtra && !(runsBat === 4 || runsBat === 6)) {
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
  }

  // Wicket
  let wicketFell = false;
  if (ball.wicket) {
    wicketFell = true;
    inn.wickets += 1;
    over.wickets += 1;
    const outName = ball.wicket.playerOut || ball.batter;
    const out = (inn.batters[outName] ||= newBatter(outName));
    out.out = true;
    out.dismissal = dismissalText(ball.wicket, ball.bowler);
    if (BOWLER_WICKETS.has(ball.wicket.kind)) bowler.wickets += 1;
    inn.fow.push({ wicket: inn.wickets, runs: inn.runs, overs: formatOvers(inn.legalBalls), player: outName });
    const order = state.teams[inn.battingTeam].players;
    const incoming = inn.wickets < 10 ? order[inn.nextBatterIndex] : null;
    if (incoming) {
      inn.nextBatterIndex += 1;
      inn.batters[incoming] = newBatter(incoming);
      inn.battingOrder.push(incoming);
    }
    if (inn.striker === outName) inn.striker = incoming;
    else if (inn.nonStriker === outName) inn.nonStriker = incoming;
    inn.partnership = { runs: 0, balls: 0, batters: [inn.striker, inn.nonStriker].filter(Boolean) };
  }

  // End of over: change ends
  const endsOver = legal && inn.legalBalls % BALLS_PER_OVER === 0;
  if (endsOver) {
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
    if (over.bowlerRuns === 0 && over.balls.length >= BALLS_PER_OVER) bowler.maidens += 1;
  }

  // End of innings / match
  let endsInnings = false;
  if (inn.wickets >= 10) inn.endReason = 'all out';
  else if (inn.legalBalls >= state.maxOvers * BALLS_PER_OVER) inn.endReason = 'overs complete';
  else if (inn.target != null && inn.runs >= inn.target) inn.endReason = 'target reached';
  if (inn.endReason) {
    inn.complete = true;
    endsInnings = true;
  }

  let endsMatch = false;
  if (endsInnings) {
    if (inn.number === 1) {
      state.currentInnings = 2;
      state.innings[1].target = inn.runs + 1;
    } else {
      state.status = 'complete';
      state.result = resultText(state);
      endsMatch = true;
    }
  }

  state.lastSeq = ball.seq ?? state.lastSeq;
  return { endsOver: endsOver || endsInnings, endsInnings, endsMatch, wicketFell, overRuns: over.runs, overIndex: ball.over };
}

export function resultText(state) {
  const [i1, i2] = state.innings;
  const t1 = state.teams[i1.battingTeam].name;
  const t2 = state.teams[i2.battingTeam].name;
  if (i2.runs >= i2.target) {
    const w = 10 - i2.wickets;
    return `${t2} won by ${w} wicket${w === 1 ? '' : 's'}`;
  }
  if (i2.runs === i2.target - 1) return 'Match tied';
  const r = i2.target - 1 - i2.runs;
  return `${t1} won by ${r} run${r === 1 ? '' : 's'}`;
}

/** Scoreboard snapshot for an innings, after the latest ball. */
export function scoreOf(state, inningsNumber = state.currentInnings) {
  const inn = state.innings[inningsNumber - 1];
  const s = {
    innings: inn.number,
    battingTeam: inn.battingTeam,
    runs: inn.runs,
    wickets: inn.wickets,
    legalBalls: inn.legalBalls,
    overs: formatOvers(inn.legalBalls),
    runRate: runRate(inn.runs, inn.legalBalls),
    target: inn.target,
  };
  if (inn.target != null) {
    const ballsLeft = state.maxOvers * BALLS_PER_OVER - inn.legalBalls;
    const need = Math.max(0, inn.target - inn.runs);
    s.runsNeeded = need;
    s.ballsRemaining = ballsLeft;
    s.requiredRate = ballsLeft > 0 ? round2((need * BALLS_PER_OVER) / ballsLeft) : null;
  }
  return s;
}

/**
 * The next over fans can still predict: the first over of the live innings
 * that has not had a single delivery yet. Null when nothing is open.
 */
export function nextOpenOver(state) {
  if (state.status === 'complete') return null;
  const inn = currentInnings(state);
  const idx = Math.floor(inn.legalBalls / BALLS_PER_OVER);
  const started = Boolean(inn.overs[idx] && inn.overs[idx].balls.length);
  const over = started ? idx + 1 : idx;
  if (over < state.maxOvers) return { cycle: state.cycle, innings: inn.number, over };
  if (inn.number === 1) return { cycle: state.cycle, innings: 2, over: 0 };
  return null;
}

/** Rebuild the state of one cycle from its stored balls. */
export function replay(initial, balls) {
  const state = structuredClone(initial);
  for (const b of balls) applyBall(state, b);
  return state;
}
