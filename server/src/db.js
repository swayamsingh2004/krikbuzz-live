// Persistent storage on SQLite (node:sqlite, no native build step).
// WAL mode lets two app instances on one host share the file (G1 demo);
// see docs/SCALING.md for the Postgres path beyond that.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  config     TEXT NOT NULL,           -- JSON: teams, maxOvers
  created_at INTEGER NOT NULL
);

-- A looping demo match plays "cycles": one full match each. seq keeps
-- increasing across cycles so replay is a single ordered stream.
CREATE TABLE IF NOT EXISTS match_cycles (
  match_id      TEXT NOT NULL REFERENCES matches(id),
  cycle         INTEGER NOT NULL,
  batting_first TEXT NOT NULL,
  result        TEXT,
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  PRIMARY KEY (match_id, cycle)
);

CREATE TABLE IF NOT EXISTS balls (
  match_id          TEXT NOT NULL REFERENCES matches(id),
  seq               INTEGER NOT NULL,
  cycle             INTEGER NOT NULL,
  innings           INTEGER NOT NULL,
  over_no           INTEGER NOT NULL,
  ends_innings      INTEGER NOT NULL DEFAULT 0,
  data              TEXT NOT NULL,     -- the exact "ball" message, minus commentary
  commentary        TEXT,
  commentary_source TEXT,
  created_at        INTEGER NOT NULL,
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_over ON balls (match_id, cycle, innings, over_no);

CREATE TABLE IF NOT EXISTS predictions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id    TEXT NOT NULL REFERENCES matches(id),
  user_id     INTEGER NOT NULL REFERENCES users(id),
  cycle       INTEGER NOT NULL,
  innings     INTEGER NOT NULL,
  over_no     INTEGER NOT NULL,
  bucket      TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','scored','void')),
  actual_runs INTEGER,
  points      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  scored_at   INTEGER,
  UNIQUE (match_id, user_id, cycle, innings, over_no)
);
CREATE INDEX IF NOT EXISTS predictions_over ON predictions (match_id, cycle, innings, over_no, status);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_match ON chat_messages (match_id, id);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id   TEXT NOT NULL,
  cycle      INTEGER NOT NULL,
  innings    INTEGER NOT NULL,
  summary    TEXT NOT NULL,
  highlights TEXT NOT NULL,           -- JSON array of 3 strings
  source     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (match_id, cycle, innings)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint   TEXT NOT NULL UNIQUE,
  keys       TEXT NOT NULL,
  match_id   TEXT NOT NULL,
  user_id    INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  // busy timeout first: two instances booting together must wait for each
  // other's schema/WAL setup instead of failing with "database is locked".
  // Switching to WAL needs an exclusive lock and does not honour the busy
  // timeout, so retry the setup briefly.
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec('PRAGMA busy_timeout = 5000;');
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;');
      db.exec(SCHEMA);
      break;
    } catch (err) {
      if (!/locked|busy/i.test(String(err.message)) || attempt >= 50) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + Math.random() * 100);
    }
  }

  // Prepared statements are cached so hot paths never re-parse SQL.
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };

  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  return {
    raw: db,
    tx,
    get: (sql, ...p) => stmt(sql).get(...p),
    all: (sql, ...p) => stmt(sql).all(...p),
    run: (sql, ...p) => stmt(sql).run(...p),
    close: () => db.close(),

    getSetting(key) {
      return stmt('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
    },
    /** First writer wins, so instances booting together agree on one value. */
    getOrInitSetting(key, make) {
      const existing = stmt('SELECT value FROM settings WHERE key = ?').get(key)?.value;
      if (existing != null) return existing;
      stmt('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(key, make());
      return stmt('SELECT value FROM settings WHERE key = ?').get(key).value;
    },
    setSetting(key, value) {
      stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        key,
        value,
      );
    },
  };
}

/** Turn a stored ball row into the wire message. */
export function rowToBall(row) {
  const ball = JSON.parse(row.data);
  ball.commentary = row.commentary ?? null;
  ball.commentarySource = row.commentary_source ?? null;
  return ball;
}
