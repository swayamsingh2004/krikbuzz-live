import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkGrounded, numbersIn } from '../src/services/grounding.js';
import { localModeration } from '../src/services/moderation.js';
import { templateCommentary, ballFacts } from '../src/services/commentary.js';
import { answerFromData } from '../src/services/ask.js';
import { matchFacts } from '../src/services/facts.js';
import { applyBall, createMatchState } from '../../shared/engine.js';
import { nextBall } from '../src/cricket/simulator.js';
import { DEMO_TEAMS } from '../src/cricket/teams.js';

test('numbersIn finds digits and number words', () => {
  assert.deepEqual(numbersIn('Hit 4 then six, rate 8.25'), ['4', '8.25', '6']);
});

test('grounding rejects any number not present in the facts', () => {
  const facts = { score: '102/3', overs: '12.3', batter: { runs: 45, balls: 30 } };
  assert.equal(checkGrounded('Mehra has 45 off 30, team 102/3 in 12.3', facts).ok, true);
  const bad = checkGrounded('Mehra has 47 off 30', facts);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.invented, ['47']);
  assert.equal(checkGrounded('Over 7 was huge', facts, 'what about over 7').ok, true, 'numbers from the question are allowed');
});

test('moderation blocks abuse, slurs, threats and obfuscation; allows banter', () => {
  for (const bad of ['you are an idiot', 'f.u.c.k this umpire', 'b1tch', 'kys', 'go die loser', 'chuuutiya hai tu', 'ur a total clown']) {
    assert.equal(localModeration(bad).allow, false, bad);
  }
  for (const ok of ['What a shot!', 'that was a stupid shot by Mehra', 'Bowling is pathetic today', 'Come on BLR!', 'bc that was close', 'Scunthorpe classic']) {
    assert.equal(localModeration(ok).allow, true, ok);
  }
});

function playedState(n = 80) {
  const s = createMatchState({ matchId: 't', cycle: 1, maxOvers: 20, teams: DEMO_TEAMS, battingFirst: 'MUM' });
  for (let i = 1; i <= n && s.status !== 'complete'; i++) {
    const b = nextBall(s);
    b.seq = i;
    b.cycle = 1;
    applyBall(s, b);
  }
  return s;
}

test('template commentary only uses numbers from the ball', () => {
  const s = createMatchState({ matchId: 't', cycle: 1, maxOvers: 20, teams: DEMO_TEAMS, battingFirst: 'MUM' });
  for (let i = 1; i < 200 && s.status !== 'complete'; i++) {
    const b = nextBall(s);
    Object.assign(b, { seq: i, cycle: 1 });
    const fx = applyBall(s, b);
    b.score = { runs: s.innings[b.innings - 1].runs, wickets: s.innings[b.innings - 1].wickets, overs: '0.0' };
    b.endsInnings = fx.endsInnings;
    const line = templateCommentary(b);
    assert.ok(line.length > 5);
    assert.equal(checkGrounded(line, ballFacts(b)).ok, true, line);
  }
});

test('deterministic answers are grounded in the facts', () => {
  const s = playedState(150);
  const facts = matchFacts({ title: 'Test' }, s);
  const qs = [
    'who is the top scorer?',
    'best bowler?',
    'what is the score',
    'current run rate',
    'how many extras',
    'who is batting',
    'who is bowling',
    'last wicket?',
    'most expensive over',
    'how many sixes in total',
    'what is the required run rate',
    'partnership',
    'runs in over 3',
    'how many runs has Mehra scored',
    'balls remaining',
  ];
  for (const q of qs) {
    const a = answerFromData(q, facts, s);
    assert.ok(a, `no deterministic answer for: ${q}`);
    assert.equal(checkGrounded(a.answer, facts, q).ok, true, `${q} -> ${a.answer}`);
  }
});

test('top scorer answer matches the real top scorer', () => {
  const s = playedState(100);
  const facts = matchFacts({ title: 'Test' }, s);
  const all = s.innings.flatMap((i) => Object.values(i.batters));
  const max = Math.max(...all.map((b) => b.runs));
  const a = answerFromData('Who is the top scorer?', facts, s);
  assert.match(a.answer, new RegExp(`with ${max} off`));
});
