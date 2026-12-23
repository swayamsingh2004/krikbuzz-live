// G2: an AI innings summary with 3 highlights when an innings ends.
// The highlights are picked by code (top scorer, best bowler, biggest over
// or key partnership); the LLM may only re-word them, and its wording has to
// pass the same no-invented-numbers check as everything else.

import { checkGrounded } from './grounding.js';
import { inningsFacts } from './facts.js';
import { parseJsonReply } from './llm.js';

const clean = (n) => String(n).replace(/\s*\(wk\)$/, '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : w.endsWith('x') ? 'es' : 's'}`;

export function deterministicSummary(state, inningsNumber) {
  const inn = state.innings[inningsNumber - 1];
  const f = inningsFacts(state, inn);
  const top = [...f.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const bowl = [...f.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const bigOver = [...f.overByOver].sort((a, b) => b.runs - a.runs)[0];
  const highlights = [];
  if (top) highlights.push(`${clean(top.name)} top-scored with ${top.runs} off ${plural(top.balls, 'ball')} (${plural(top.fours, 'four')}, ${plural(top.sixes, 'six')}).`);
  if (bowl) highlights.push(`${clean(bowl.name)} led the ${f.bowlingTeam} attack with ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs.`);
  if (bigOver) highlights.push(`Over ${bigOver.over} from ${clean(bigOver.bowler)} was the most expensive, going for ${plural(bigOver.runs, 'run')} (${bigOver.balls}).`);
  while (highlights.length < 3) highlights.push(`${f.battingTeam} hit ${plural(f.boundaries.fours, 'four')} and ${plural(f.boundaries.sixes, 'six')}; extras added ${f.extras.total}.`);

  let summary = `${f.battingTeam} finished on ${f.score} in ${f.overs} overs (${inn.endReason}), a run rate of ${f.runRate}.`;
  if (inningsNumber === 1) summary += ` ${state.teams[inn.bowlingTeam].name} need ${inn.runs + 1} to win.`;
  else if (state.result) summary += ` ${state.result}.`;
  return { summary, highlights: highlights.slice(0, 3), facts: { ...f, result: state.result } };
}

const SYSTEM = `You write the end-of-innings wrap for a cricket app.
Rewrite the given draft summary and its 3 highlights in lively broadcast English.
Use only facts from the JSON. Do not add, change or compute any number. Keep each highlight to one sentence.
Reply with JSON only: {"summary": "...", "highlights": ["...", "...", "..."]}`;

export function createSummaries({ db, bus, llm, log }) {
  async function generate(matchId, state, inningsNumber) {
    const base = deterministicSummary(state, inningsNumber);
    let out = { summary: base.summary, highlights: base.highlights, source: 'template' };
    if (llm.enabled) {
      const text = await llm.complete({
        system: SYSTEM,
        user: JSON.stringify({ draft: { summary: base.summary, highlights: base.highlights }, facts: base.facts }),
        feature: 'summary',
        maxTokens: 300,
        temperature: 0.6,
        json: true,
        timeoutMs: 8000,
      });
      const p = parseJsonReply(text);
      const ok =
        p &&
        typeof p.summary === 'string' &&
        Array.isArray(p.highlights) &&
        p.highlights.length === 3 &&
        p.highlights.every((h) => typeof h === 'string' && h.length < 300) &&
        checkGrounded([p.summary, ...p.highlights].join(' '), base.facts).ok;
      if (ok) out = { summary: p.summary.trim(), highlights: p.highlights.map((h) => h.trim()), source: 'ai' };
      else if (text) log.info({ matchId }, 'innings summary from LLM rejected by grounding check');
    }
    db.run(
      'INSERT OR REPLACE INTO innings_summaries (match_id, cycle, innings, summary, highlights, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      matchId, state.cycle, inningsNumber, out.summary, JSON.stringify(out.highlights), out.source, Date.now(),
    );
    const msg = { type: 'innings_summary', matchId, cycle: state.cycle, innings: inningsNumber, ...out };
    await bus.publish(`match:${matchId}`, msg);
    return msg;
  }

  function list(matchId, cycle) {
    return db
      .all('SELECT * FROM innings_summaries WHERE match_id = ? AND cycle = ? ORDER BY innings', matchId, cycle)
      .map((r) => ({ cycle: r.cycle, innings: r.innings, summary: r.summary, highlights: JSON.parse(r.highlights), source: r.source }));
  }

  return { generate, list };
}
