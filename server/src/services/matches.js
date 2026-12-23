// Match orchestration: the ball loop for every match.
//
// Order on every delivery, by design:
//   decide -> apply (shared engine) -> persist with next seq -> publish
//   ... and only then the side effects (prediction scoring, commentary,
//   push, innings summary), none of which can delay the ball itself.
//
// State lives in memory but is always derivable from the DB: `refresh`
// applies any balls newer than what we hold, so a follower instance (G1)
// or a restarted leader converges on the same scorecard.

import {
  applyBall,
  ballLabel,
  createMatchState,
  nextOpenOver,
  scoreOf,
} from '../../../shared/engine.js';
import { nextBall } from '../cricket/simulator.js';
import { DEMO_TEAMS } from '../cricket/teams.js';
import { HttpError } from '../lib/http.js';
import { rowToBall } from '../db.js';

export const DEMO_ID = 'demo';

export function createMatchService({ db, bus, log, config, hooks = {} }) {
  const matches = new Map();
  let stopped = false;

  function cycleRow(id, cycle) {
    return db.get('SELECT * FROM match_cycles WHERE match_id = ? AND cycle = ?', id, cycle);
  }

  function initialState(m, cycle) {
    const row = cycleRow(m.id, cycle);
    return createMatchState({ matchId: m.id, cycle, maxOvers: m.config.maxOvers, teams: m.config.teams, battingFirst: row?.batting_first });
  }

  function startCycle(m, { reason } = {}) {
    const prev = m.state?.cycle || 0;
    if (m.state && m.state.status !== 'complete') {
      db.run('UPDATE match_cycles SET result = ?, ended_at = ? WHERE match_id = ? AND cycle = ? AND ended_at IS NULL', reason || 'Abandoned', Date.now(), m.id, prev);
      hooks.onCycleAbandoned?.(m.id, prev);
    }
    const cycle = prev + 1;
    const codes = Object.keys(m.config.teams);
    const battingFirst = codes[Math.floor(Math.random() * codes.length)];
    db.run('INSERT OR IGNORE INTO match_cycles (match_id, cycle, batting_first, started_at) VALUES (?, ?, ?, ?)', m.id, cycle, battingFirst, Date.now());
    m.state = initialState(m, cycle);
    log.info({ matchId: m.id, cycle, battingFirst: cycleRow(m.id, cycle).batting_first }, 'new match cycle');
  }

  /** Bring in-memory state up to date with the DB (cheap when nothing changed). */
  function refresh(m) {
    const rows = db.all('SELECT data, commentary, commentary_source FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq', m.id, m.lastSeq);
    for (const row of rows) {
      const ball = rowToBall(row);
      if (!m.state || ball.cycle !== m.state.cycle) m.state = initialState(m, ball.cycle);
      applyBall(m.state, ball);
      m.lastSeq = ball.seq;
    }
    if (!m.state) {
      const latest = db.get('SELECT MAX(cycle) AS c FROM match_cycles WHERE match_id = ?', m.id)?.c;
      if (latest) m.state = initialState(m, latest);
      else startCycle(m);
    }
    // Another instance may have opened a newer cycle that has no balls yet.
    const latest = db.get('SELECT MAX(cycle) AS c FROM match_cycles WHERE match_id = ?', m.id)?.c;
    if (latest && latest > m.state.cycle) m.state = initialState(m, latest);
    return m;
  }

  function load(id) {
    const row = db.get('SELECT * FROM matches WHERE id = ?', id);
    if (!row) return null;
    const m = { id, title: row.title, config: JSON.parse(row.config), state: null, lastSeq: 0, timer: null };
    // Rebuild the live cycle by replaying its balls; older cycles only
    // matter for seq continuity.
    const cyc = db.get('SELECT MAX(cycle) AS c FROM match_cycles WHERE match_id = ?', id)?.c;
    if (cyc) {
      m.state = initialState(m, cyc);
      const first = db.get('SELECT MIN(seq) AS s FROM balls WHERE match_id = ? AND cycle = ?', id, cyc)?.s;
      m.lastSeq = first ? first - 1 : db.get('SELECT MAX(seq) AS s FROM balls WHERE match_id = ?', id)?.s ?? 0;
    }
    matches.set(id, refresh(m));
    return m;
  }

  function ensureDemo() {
    if (!db.get('SELECT 1 FROM matches WHERE id = ?', DEMO_ID)) {
      const cfg = { teams: DEMO_TEAMS, maxOvers: config.demoOvers, venue: null };
      db.run('INSERT OR IGNORE INTO matches (id, title, config, created_at) VALUES (?, ?, ?, ?)', DEMO_ID, `${DEMO_TEAMS.MUM.name} vs ${DEMO_TEAMS.BLR.name}`, JSON.stringify(cfg), Date.now());
    }
    return load(DEMO_ID);
  }

  function get(id) {
    const m = matches.get(id) || load(id);
    if (!m) throw new HttpError(404, 'match_not_found', `No match with id ${id}`);
    return refresh(m);
  }

  const exists = (id) => matches.has(id) || Boolean(db.get('SELECT 1 FROM matches WHERE id = ?', id));

  function simSettings(id) {
    const raw = db.getSetting(`sim:${id}`);
    const s = raw ? JSON.parse(raw) : {};
    return { paused: Boolean(s.paused), intervalMs: s.intervalMs || config.ballIntervalMs };
  }

  /** Bowl one delivery. Returns the ball message. */
  async function bowl(id, { forced = null } = {}) {
    const m = get(id);
    if (m.state.status === 'complete') startCycle(m);
    const decision = nextBall(m.state, { forced });
    const seq = m.lastSeq + 1;
    const ball = { type: 'ball', matchId: id, seq, cycle: m.state.cycle, ...decision };
    const before = structuredClone(m.state);
    let effects;
    try {
      effects = applyBall(m.state, ball);
      ball.label = ballLabel(ball);
      ball.score = scoreOf(m.state, ball.innings);
      ball.endsOver = effects.endsOver;
      ball.endsInnings = effects.endsInnings;
      ball.endsMatch = effects.endsMatch;
      if (effects.endsMatch) ball.result = m.state.result;
      ball.ts = Date.now();
      ball.commentary = null;
      const { commentary: _c, ...stored } = ball;
      db.tx(() => {
        db.run(
          'INSERT INTO balls (match_id, seq, cycle, innings, over_no, ends_innings, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          id, seq, ball.cycle, ball.innings, ball.over, effects.endsInnings ? 1 : 0, JSON.stringify(stored), ball.ts,
        );
        if (effects.endsMatch) db.run('UPDATE match_cycles SET result = ?, ended_at = ? WHERE match_id = ? AND cycle = ?', m.state.result, ball.ts, id, ball.cycle);
      });
      m.lastSeq = seq;
    } catch (err) {
      // Most likely another instance wrote this seq first: resync and move on.
      m.state = before;
      refresh(m);
      throw err;
    }

    // 1) Fan out first: nothing below may delay the ball.
    await bus.publish(`match:${id}`, ball);

    // 2) Side effects, each isolated so one failure cannot affect another.
    const safe = (name, fn) => {
      try {
        const r = fn();
        if (r?.catch) r.catch((err) => log.warn({ err: String(err), hook: name }, 'hook failed'));
      } catch (err) {
        log.warn({ err: String(err), hook: name }, 'hook failed');
      }
    };
    safe('onBall', () => hooks.onBall?.(ball, m.state, effects));
    if (effects.endsOver) safe('onOverEnd', () => hooks.onOverEnd?.(ball, m.state, effects));
    if (effects.endsInnings) safe('onInningsEnd', () => hooks.onInningsEnd?.(ball, structuredClone(m.state), effects));
    if (effects.wicketFell) safe('onWicket', () => hooks.onWicket?.(ball, m.state));
    return ball;
  }

  // Always-live loop. With Redis, only the instance holding the leader lock
  // bowls; the others just fan out what it publishes.
  function startLoop(id) {
    const m = get(id);
    let leading = false;
    const tick = async () => {
      const { paused, intervalMs } = simSettings(id);
      try {
        // TTL ~2 ticks: a crashed leader is replaced within about 3 s.
        const lead = await bus.tryLead(`sim:${id}`, Math.max(intervalMs * 2, 2500));
        if (lead !== leading) log.info({ matchId: id, leading: lead }, lead ? 'simulator leader' : 'simulator follower');
        leading = lead;
        m.leading = lead;
        if (lead && !paused) await bowl(id);
      } catch (err) {
        log.warn({ err: String(err?.message || err) }, 'tick failed');
      }
      if (!stopped) m.timer = setTimeout(tick, intervalMs);
    };
    m.timer = setTimeout(tick, 500);
  }

  async function stopAll() {
    stopped = true;
    for (const m of matches.values()) clearTimeout(m.timer);
    await Promise.allSettled([...matches.values()].filter((m) => m.leading).map((m) => bus.releaseLead(`sim:${m.id}`)));
  }

  async function control(id, body = {}) {
    const action = body.action || 'ball';
    const settings = simSettings(id);
    const save = (s) => db.setSetting(`sim:${id}`, JSON.stringify(s));
    switch (action) {
      case 'ball': {
        const count = Math.min(Math.max(Number.parseInt(body.count ?? 1, 10) || 1, 1), 300);
        const balls = [];
        for (let i = 0; i < count; i++) balls.push(await bowl(id, { forced: i === 0 ? normaliseForced(body.outcome) : null }));
        return { ok: true, action, balls: balls.map((b) => ({ seq: b.seq, label: b.label, score: b.score })) };
      }
      case 'pause':
        save({ ...settings, paused: true });
        return { ok: true, action, ...simSettings(id) };
      case 'resume':
        save({ ...settings, paused: false });
        return { ok: true, action, ...simSettings(id) };
      case 'speed': {
        const ms = Number.parseInt(body.intervalMs, 10);
        if (!Number.isFinite(ms) || ms < 200 || ms > 3000)
          throw new HttpError(400, 'invalid_interval', 'intervalMs must be between 200 and 3000 (a ball at least every 3 s)');
        save({ ...settings, intervalMs: ms });
        return { ok: true, action, ...simSettings(id) };
      }
      case 'reset': {
        const m = get(id);
        startCycle(m, { reason: 'Reset by admin' });
        await bus.publish(`match:${id}`, { type: 'cycle', matchId: id, cycle: m.state.cycle, battingFirst: m.state.innings[0].battingTeam });
        return { ok: true, action, cycle: m.state.cycle };
      }
      default:
        throw new HttpError(400, 'invalid_action', 'action must be one of ball, pause, resume, speed, reset');
    }
  }

  function summary(id) {
    const m = get(id);
    const s = m.state;
    return {
      id: m.id,
      title: m.title,
      status: s.status === 'complete' ? 'complete' : 'live',
      cycle: s.cycle,
      teams: Object.fromEntries(Object.entries(m.config.teams).map(([k, t]) => [k, { code: t.code, name: t.name, short: t.short, color: t.color }])),
      maxOvers: m.config.maxOvers,
      currentInnings: s.currentInnings,
      score: s.innings.filter((i) => i.legalBalls || i.runs || i.number === s.currentInnings).map((i) => scoreOf(s, i.number)),
      result: s.result,
      lastSeq: m.lastSeq,
    };
  }

  return {
    ensureDemo,
    get,
    exists,
    bowl,
    control,
    startLoop,
    stopAll,
    summary,
    simSettings,
    list: () => db.all('SELECT id FROM matches ORDER BY created_at').map((r) => summary(r.id)),
    predictionWindow: (id) => nextOpenOver(get(id).state),
  };
}

function normaliseForced(o) {
  if (!o || typeof o !== 'object') return null;
  const f = {};
  if (o.wicket) f.wicket = typeof o.wicket === 'string' && ['bowled', 'caught', 'lbw', 'run out', 'stumped'].includes(o.wicket) ? o.wicket : true;
  if (['wd', 'nb', 'b', 'lb'].includes(o.extra)) f.extra = o.extra;
  const r = Number(o.runs);
  if ([0, 1, 2, 3, 4, 6].includes(r)) f.runs = r;
  const xr = Number(o.extraRuns);
  if (Number.isInteger(xr) && xr >= 1 && xr <= 5) f.extraRuns = xr;
  return Object.keys(f).length ? f : null;
}
