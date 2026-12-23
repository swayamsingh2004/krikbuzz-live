import { useCallback, useEffect, useState } from 'react';
import { BUCKETS, nextOpenOver } from '@shared/engine.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';

export default function Predict({ data, matchId, subscribe }) {
  const { user, openSheet } = useAuth();
  const { state } = data;
  const win = nextOpenOver(state);
  const [mine, setMine] = useState([]);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [board, setBoard] = useState({ status: 'loading', rows: [], me: null, total: 0 });

  const loadBoard = useCallback(() => {
    api(`/api/matches/${matchId}/leaderboard?limit=20`)
      .then((r) => setBoard({ status: 'ready', rows: r.leaderboard, me: r.me, total: r.total }))
      .catch((err) => setBoard((b) => ({ ...b, status: b.rows.length ? 'ready' : 'error', error: err.message })));
  }, [matchId]);

  const loadMine = useCallback(() => {
    if (!user) return setMine([]);
    api(`/api/matches/${matchId}/predictions/me`)
      .then((r) => setMine(r.predictions))
      .catch(() => {});
  }, [matchId, user]);

  useEffect(() => {
    loadBoard();
    loadMine();
  }, [loadBoard, loadMine]);

  useEffect(
    () =>
      subscribe((m) => {
        if (m.type !== 'leaderboard') return;
        setBoard((b) => ({ ...b, status: 'ready', rows: m.leaderboard, total: m.total }));
        const so = m.scoredOver;
        if (user && mine.some((p) => p.status === 'pending' && p.innings === so.innings && p.over === so.over && p.cycle === so.cycle)) {
          loadMine();
          loadBoard();
        }
      }),
    [subscribe, user, mine, loadMine, loadBoard],
  );

  const existing = win && mine.find((p) => p.cycle === win.cycle && p.innings === win.innings && p.over === win.over);
  const winKey = win ? `${win.cycle}-${win.innings}-${win.over}` : 'none';
  useEffect(() => {
    setPick(null);
    setMsg(null);
  }, [winKey]);

  async function submit(e) {
    e.preventDefault();
    if (!pick || !win) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api(`/api/matches/${matchId}/predictions`, { method: 'POST', body: { innings: win.innings, over: win.over, bucket: pick } });
      setMine((m) => [r.prediction, ...m]);
      setMsg({ ok: true, text: `Locked in: ${pick} runs in over ${win.over + 1}.` });
      loadBoard();
    } catch (err) {
      setMsg({ ok: false, text: err.code === 'prediction_locked' ? 'Too late, that over has started. Try the next one.' : err.message });
    } finally {
      setBusy(false);
    }
  }

  const battingShort = win ? state.teams[state.innings[win.innings - 1].battingTeam].short : '';

  return (
    <div className="predict">
      <form className="card predict-card" onSubmit={submit} aria-describedby="predict-help">
        <h2 className="h2">Predict the next over</h2>
        {!win ? (
          <p className="muted">Predictions open again when the next match starts.</p>
        ) : (
          <>
            <p id="predict-help" className="muted">
              Innings {win.innings} · <b>Over {win.over + 1}</b> · {battingShort} batting. How many runs? Locks at the first ball. 10 points for the right bucket, 3
              for the one next to it.
            </p>
            {!user ? (
              <button type="button" className="btn primary block" onClick={() => openSheet('signup')}>
                Sign up to predict
              </button>
            ) : existing ? (
              <p className="locked" role="status">
                Your pick for over {win.over + 1}: <b>{existing.bucket}</b> runs. Waiting for the over…
              </p>
            ) : (
              <>
                <fieldset className="buckets">
                  <legend className="sr-only">Runs in over {win.over + 1}</legend>
                  {BUCKETS.map((b) => (
                    <label key={b} className={`bucket ${pick === b ? 'on' : ''}`}>
                      <input type="radio" name="bucket" value={b} checked={pick === b} onChange={() => setPick(b)} />
                      <span className="b-val">{b}</span>
                      <span className="b-sub">runs</span>
                    </label>
                  ))}
                </fieldset>
                <button className="btn primary block" disabled={!pick || busy}>
                  {busy ? 'Locking…' : pick ? `Lock in ${pick}` : 'Pick a bucket'}
                </button>
              </>
            )}
          </>
        )}
        {msg && (
          <p className={msg.ok ? 'ok-text' : 'err-text'} role={msg.ok ? 'status' : 'alert'}>
            {msg.text}
          </p>
        )}
      </form>

      {user && mine.length > 0 && (
        <div className="card">
          <h3 className="h3">Your predictions</h3>
          <ul className="my-preds">
            {mine.slice(0, 8).map((p) => (
              <li key={p.id}>
                <span>
                  #{p.cycle} · Inn {p.innings} · Over {p.over + 1}
                </span>
                <span className="mono">{p.bucket}</span>
                <span className={`pts ${p.status}`}>
                  {p.status === 'pending' ? 'pending' : p.status === 'void' ? 'void' : `${p.actualRuns} runs · +${p.points}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card">
        <h3 className="h3">Leaderboard</h3>
        {board.status === 'loading' && <div className="skeleton" style={{ height: 120 }} aria-label="Loading leaderboard" />}
        {board.status === 'error' && (
          <p className="err-text" role="alert">
            Couldn't load the leaderboard. <button className="link" onClick={loadBoard}>Retry</button>
          </p>
        )}
        {board.status === 'ready' && board.rows.length === 0 && <p className="muted">No predictions yet. Be the first on the board.</p>}
        {board.status === 'ready' && board.rows.length > 0 && (
          <table className="grid lb">
            <caption className="sr-only">Prediction leaderboard</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col" className="left">Fan</th>
                <th scope="col">Exact</th>
                <th scope="col">Pts</th>
              </tr>
            </thead>
            <tbody>
              {board.rows.map((r) => (
                <tr key={r.userId} className={user && r.userId === user.id ? 'hl' : ''}>
                  <td>{r.rank}</td>
                  <th scope="row" className="left">
                    {r.name}
                    {user && r.userId === user.id ? ' (you)' : ''}
                  </th>
                  <td>{r.exact}</td>
                  <td className="strong">{r.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {board.me && !board.rows.some((r) => r.userId === board.me.userId) && (
          <p className="muted">
            You: #{board.me.rank} with {board.me.points} pts
          </p>
        )}
      </div>
    </div>
  );
}
