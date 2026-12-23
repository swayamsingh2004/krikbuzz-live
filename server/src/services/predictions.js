// Over predictions: before an over starts, fans pick the runs bucket.
//
// - Locking is decided by the database, not by a timer: an over is locked
//   as soon as any delivery of it is stored (or its innings has ended). The
//   check and the insert run in one IMMEDIATE transaction, the same lock the
//   ball insert takes, so a prediction can never slip in after ball 1.
// - "One per fan per over" is a UNIQUE constraint, so it holds even under
//   concurrent requests or across instances.
// - Scoring happens when the over ends: 10 for the right bucket, 3 for the
//   neighbouring bucket, 0 otherwise.

import { BUCKETS, scorePrediction } from '../../../shared/engine.js';
import { HttpError } from '../lib/http.js';

export function createPredictions({ db, matches }) {
  function create(user, matchId, body = {}) {
    const m = matches.get(matchId);
    const innings = Number(body.innings);
    const over = Number(body.over);
    const bucket = typeof body.bucket === 'string' ? body.bucket.trim() : body.bucket;
    if (!BUCKETS.includes(bucket)) throw new HttpError(400, 'invalid_bucket', `bucket must be one of ${BUCKETS.join(', ')}`);
    if (!Number.isInteger(innings) || innings < 1 || innings > 2) throw new HttpError(400, 'invalid_innings', 'innings must be 1 or 2');
    if (!Number.isInteger(over) || over < 0 || over >= m.config.maxOvers)
      throw new HttpError(400, 'invalid_over', `over must be an integer from 0 to ${m.config.maxOvers - 1} (0-based, same as ball.over)`);
    const cycle = m.state.cycle;

    return db.tx(() => {
      const ended = db.get('SELECT ended_at FROM match_cycles WHERE match_id = ? AND cycle = ?', matchId, cycle)?.ended_at;
      const started = db.get(
        `SELECT 1 FROM balls WHERE match_id = ? AND cycle = ?
           AND (innings > ? OR (innings = ? AND (over_no >= ? OR ends_innings = 1))) LIMIT 1`,
        matchId, cycle, innings, innings, over,
      );
      if (ended || started) {
        throw new HttpError(409, 'prediction_locked', `Predictions for innings ${innings}, over ${over} are locked: the over has started`, {
          window: matches.predictionWindow(matchId),
        });
      }
      try {
        const res = db.run(
          'INSERT INTO predictions (match_id, user_id, cycle, innings, over_no, bucket, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          matchId, user.id, cycle, innings, over, bucket, Date.now(),
        );
        return toApi(db.get('SELECT * FROM predictions WHERE id = ?', res.lastInsertRowid));
      } catch (err) {
        if (/UNIQUE/i.test(String(err.message))) {
          throw new HttpError(409, 'already_predicted', 'You already predicted this over');
        }
        throw err;
      }
    });
  }

  /** Score every pending prediction for an over that just ended. */
  function scoreOver(matchId, cycle, innings, over, runs) {
    const now = Date.now();
    let changed = 0;
    db.tx(() => {
      for (const b of BUCKETS) {
        changed += Number(
          db.run(
            "UPDATE predictions SET status = 'scored', actual_runs = ?, points = ?, scored_at = ? WHERE match_id = ? AND cycle = ? AND innings = ? AND over_no = ? AND bucket = ? AND status = 'pending'",
            runs, scorePrediction(b, runs), now, matchId, cycle, innings, over, b,
          ).changes,
        );
      }
    });
    return changed;
  }

  /** Overs that will never be bowled (innings ended early, or a reset). */
  function voidPending(matchId, cycle, innings = null) {
    if (innings == null)
      return db.run("UPDATE predictions SET status = 'void', scored_at = ? WHERE match_id = ? AND cycle = ? AND status = 'pending'", Date.now(), matchId, cycle).changes;
    return db.run("UPDATE predictions SET status = 'void', scored_at = ? WHERE match_id = ? AND cycle = ? AND innings = ? AND status = 'pending'", Date.now(), matchId, cycle, innings).changes;
  }

  function leaderboard(matchId, { limit = 20, userId = null } = {}) {
    const rows = db.all(
      `SELECT u.id AS userId, u.name AS name,
              COALESCE(SUM(p.points), 0) AS points,
              SUM(CASE WHEN p.status = 'scored' THEN 1 ELSE 0 END) AS scored,
              SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END) AS exact,
              COUNT(*) AS predictions
         FROM predictions p JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ? AND p.status != 'void'
        GROUP BY u.id
        ORDER BY points DESC, exact DESC, MIN(p.created_at) ASC`,
      matchId,
    );
    // Standard competition ranking (1, 2, 2, 4).
    let rank = 0;
    let prev = null;
    rows.forEach((r, i) => {
      if (prev === null || r.points !== prev) rank = i + 1;
      prev = r.points;
      r.rank = rank;
    });
    const me = userId ? rows.find((r) => r.userId === userId) || null : null;
    return { leaderboard: rows.slice(0, limit), me, total: rows.length };
  }

  function mine(user, matchId) {
    return db
      .all('SELECT * FROM predictions WHERE match_id = ? AND user_id = ? ORDER BY id DESC LIMIT 50', matchId, user.id)
      .map(toApi);
  }

  return { create, scoreOver, voidPending, leaderboard, mine };
}

function toApi(r) {
  return {
    id: r.id,
    matchId: r.match_id,
    cycle: r.cycle,
    innings: r.innings,
    over: r.over_no,
    bucket: r.bucket,
    status: r.status,
    actualRuns: r.actual_runs,
    points: r.points,
    createdAt: r.created_at,
  };
}
