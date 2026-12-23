// One line of commentary per ball, generated from that ball's data only.
// It runs off the live path: the ball is already broadcast when we start, and
// a slow or failing LLM degrades to a template line, never to a missing one.

import { checkGrounded } from './grounding.js';

const surname = (n) => String(n || '').replace(/\s*\(wk\)$/, '').split(' ').slice(-1)[0];
const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];

/** The only facts the commentator may use. */
export function ballFacts(ball) {
  return {
    over: `${ball.over}.${ball.ball}`,
    bowler: ball.bowler,
    batter: ball.batter,
    runsOffBat: ball.runsBat,
    extra: ball.extras?.type ? { type: { wd: 'wide', nb: 'no-ball', b: 'byes', lb: 'leg byes' }[ball.extras.type], runs: ball.extras.runs } : null,
    wicket: ball.wicket ? { how: ball.wicket.kind, out: ball.wicket.playerOut, fielder: ball.wicket.fielder } : null,
    score: `${ball.score.runs}/${ball.score.wickets}`,
    oversBowled: ball.score.overs,
    target: ball.score.target ?? undefined,
    runsNeeded: ball.score.runsNeeded ?? undefined,
    endOfInnings: ball.endsInnings || undefined,
  };
}

export function templateCommentary(ball) {
  const s = ball.seq || 0;
  const bat = surname(ball.batter);
  const bowl = surname(ball.bowler);
  const lead = `${bowl} to ${bat}`;
  const t = ball.extras?.type;
  const xr = ball.extras?.runs || 0;
  let options;
  if (ball.wicket) {
    const out = surname(ball.wicket.playerOut);
    const f = surname(ball.wicket.fielder);
    options = {
      bowled: [`OUT! Bowled him, the stumps are a mess.`, `OUT! Through the gate and ${out} has to go.`],
      lbw: [`OUT! Struck in front, the finger goes up. ${out} is lbw.`],
      caught:
        ball.wicket.fielder === ball.bowler
          ? [`OUT! Caught and bowled, ${bowl} takes a sharp return catch.`]
          : [`OUT! Up in the air and ${f} holds on. ${out} departs.`, `OUT! Edged and taken by ${f}.`],
      stumped: [`OUT! Beaten in the flight and ${f} whips the bails off.`],
      'run out': [`OUT! Mix-up in the middle and ${out} is run out by ${f}.`],
    }[ball.wicket.kind] || [`OUT! ${out} has to go.`];
  } else if (t === 'wd') {
    options = xr > 1 ? [`wide, and it races away for ${xr} wides.`] : [`drifts down leg, wide called.`, `too wide outside off, the umpire signals wide.`];
  } else if (t === 'nb') {
    options = ball.runsBat ? [`no-ball! And ${bat} cashes in for ${ball.runsBat} off it.`] : [`overstepped, that is a no-ball.`];
  } else if (t === 'b' || t === 'lb') {
    const word = t === 'b' ? 'bye' : 'leg bye';
    options = [`${xr} ${word}${xr > 1 ? 's' : ''}, they scamper through.`];
  } else {
    options = {
      0: [`defended solidly, no run.`, `beaten outside off! Dot ball.`, `straight to the fielder, dot.`],
      1: [`nudged into the gap for a single.`, `worked off the pads for one.`, `tapped and run, one more.`],
      2: [`driven into the deep, they come back for two.`, `placed into the gap for a couple.`],
      3: [`superb running, three taken.`],
      4: [`FOUR! Cracked through the covers.`, `FOUR! Pulled hard and it beats the man in the deep.`, `FOUR! Late cut, exquisite.`],
      6: [`SIX! Launched over long-on.`, `SIX! Into the stands, what a hit.`, `SIX! Clean strike over midwicket.`],
    }[ball.runsBat] || [`${ball.runsBat} runs.`];
  }
  let line = `${lead}, ${pick(options, s)}`;
  if (ball.endsInnings) line += ` That ends the innings at ${ball.score.runs}/${ball.score.wickets}.`;
  return line;
}

const SYSTEM = `You are a lively cricket commentator.
Write exactly ONE line (at most 25 words) of live commentary for the single delivery described in the JSON.
Rules: use only the facts in the JSON; never state a number that is not in the JSON; do not guess shot direction or fielding positions beyond what is given; no hashtags, no emojis, no quotes.
Refer to players by surname. Output only the line.`;

// Balls worth spending scarce LLM quota on.
export const isKeyBall = (b) => Boolean(b.wicket || b.runsBat === 4 || b.runsBat === 6 || b.endsOver || b.endsInnings);

export function createCommentary({ db, bus, llm, log, config, watching = () => true }) {
  const queue = [];
  let running = false;
  let stopped = false;
  const stats = { ai: 0, template: 0, rejected: 0 };

  async function lineFor(ball) {
    const wanted = config.llm.commentaryMode === 'all' || (isKeyBall(ball) && watching(ball.matchId));
    if (wanted && llm.enabled && queue.length < 3) {
      const facts = ballFacts(ball);
      const text = await llm.complete({
        system: SYSTEM,
        user: JSON.stringify(facts),
        maxTokens: 60,
        temperature: 0.8,
        feature: 'commentary',
        timeoutMs: Math.min(config.llm.timeoutMs, 4000),
      });
      if (text) {
        const line = text.replace(/^["'\s]+|["'\s]+$/g, '').split('\n')[0].slice(0, 220);
        if (line.length > 8 && checkGrounded(line, facts).ok) return { text: line, source: 'ai' };
        stats.rejected += 1;
      }
    }
    return { text: templateCommentary(ball), source: 'template' };
  }

  async function work() {
    if (running) return;
    running = true;
    try {
      while (queue.length && !stopped) {
        const ball = queue.shift();
        let out;
        try {
          out = await lineFor(ball);
        } catch (err) {
          log.warn({ err: String(err) }, 'commentary failed');
          out = { text: templateCommentary(ball), source: 'template' };
        }
        if (stopped) break;
        stats[out.source] += 1;
        db.run('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?', out.text, out.source, ball.matchId, ball.seq);
        await bus.publish(`match:${ball.matchId}`, {
          type: 'commentary',
          matchId: ball.matchId,
          ballSeq: ball.seq,
          text: out.text,
          source: out.source,
        });
      }
    } finally {
      running = false;
    }
  }

  return {
    enqueue(ball) {
      if (stopped) return;
      queue.push(ball);
      setImmediate(() => work().catch((err) => log.warn({ err: String(err) }, 'commentary worker failed')));
    },
    stop() {
      stopped = true;
      queue.length = 0;
    },
    stats: () => ({ ...stats, queued: queue.length }),
  };
}
