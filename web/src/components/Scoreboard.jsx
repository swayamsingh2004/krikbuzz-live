import { scoreOf } from '@shared/engine.js';
import { chipKind, chipLabel, clean, ordinal, sr, econ, oversOf } from '../lib/format.js';

export default function Scoreboard({ data }) {
  const { state, match } = data;
  const inn = state.innings[state.currentInnings - 1];
  const live = scoreOf(state, inn.number);
  const teams = state.teams;
  const bat = teams[inn.battingTeam];
  const bowlTeam = teams[inn.bowlingTeam];
  const first = state.innings[0];
  const overIdx = Math.floor(inn.legalBalls / 6);
  const thisOver = inn.overs[overIdx]?.balls?.length ? inn.overs[overIdx] : inn.overs[overIdx - 1];
  const bowlerName = thisOver?.bowler;
  const bowler = bowlerName ? inn.bowlers[bowlerName] : null;
  const striker = inn.striker && inn.batters[inn.striker];
  const nonStriker = inn.nonStriker && inn.batters[inn.nonStriker];

  return (
    <div className="card scoreboard">
      <div className="sb-top">
        <span className="sb-title">{match.title}</span>
        <span className="sb-meta">
          {state.maxOvers} overs · match #{state.cycle}
        </span>
      </div>

      <div className="sb-main" aria-label={`${bat.name} ${live.runs} for ${live.wickets} in ${live.overs} overs`}>
        <div className="team-tag" style={{ '--team': bat.color }}>
          {bat.short}
        </div>
        <div className="sb-score">
          <span className="runs">
            {live.runs}/{live.wickets}
          </span>
          <span className="overs">({live.overs})</span>
        </div>
        <div className="sb-rates">
          <span>
            CRR <b>{live.runRate.toFixed(2)}</b>
          </span>
          {live.requiredRate != null && state.status !== 'complete' && (
            <span>
              RRR <b>{live.requiredRate.toFixed(2)}</b>
            </span>
          )}
        </div>
      </div>

      {state.status === 'complete' ? (
        <p className="sb-result" role="status">
          {state.result}. Next match starts in a moment.
        </p>
      ) : inn.target != null ? (
        <p className="sb-line">
          {bat.short} need <b>{live.runsNeeded}</b> off <b>{live.ballsRemaining}</b> balls · target {inn.target}
        </p>
      ) : (
        <p className="sb-line">
          {ordinal(inn.number)} innings · {bowlTeam.short} to bowl next
        </p>
      )}
      {inn.number === 2 && (
        <p className="sb-prev">
          {teams[first.battingTeam].short} {first.runs}/{first.wickets} ({oversOf(first.legalBalls)})
        </p>
      )}

      {!inn.complete && (striker || nonStriker) && (
        <table className="mini">
          <caption className="sr-only">At the crease</caption>
          <thead>
            <tr>
              <th scope="col">Batter</th>
              <th scope="col">R</th>
              <th scope="col">B</th>
              <th scope="col">SR</th>
            </tr>
          </thead>
          <tbody>
            {[striker, nonStriker].filter(Boolean).map((b) => (
              <tr key={b.name}>
                <th scope="row">
                  {clean(b.name)}
                  {b.name === inn.striker && <span aria-label=" on strike"> *</span>}
                </th>
                <td>{b.runs}</td>
                <td>{b.balls}</td>
                <td>{sr(b.runs, b.balls)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {bowler && !inn.complete && (
        <p className="sb-bowler">
          <span className="muted">Bowling</span> {clean(bowler.name)}{' '}
          <b>
            {bowler.wickets}/{bowler.runs}
          </b>{' '}
          ({oversOf(bowler.balls)}) · econ {econ(bowler.runs, bowler.balls)}
        </p>
      )}

      {thisOver && (
        <div className="this-over">
          <span className="muted">Over {thisOver.over + 1}</span>
          <ol className="chips" aria-label={`Over ${thisOver.over + 1}: ${thisOver.balls.map(chipLabel).join(', ')}`}>
            {thisOver.balls.map((l, i) => (
              <li key={i} className={`chip ${chipKind(l)}`} aria-hidden="true">
                {l}
              </li>
            ))}
          </ol>
          <span className="over-runs">{thisOver.runs}</span>
        </div>
      )}
    </div>
  );
}
