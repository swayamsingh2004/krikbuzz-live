import { useState } from 'react';
import { clean, econ, oversOf, sr } from '../lib/format.js';

export default function Scorecard({ data }) {
  const { state } = data;
  const started = state.innings.filter((i) => i.number <= state.currentInnings);
  const [sel, setSel] = useState(state.currentInnings);
  const inn = state.innings[Math.min(sel, started.length) - 1];
  const teams = state.teams;
  const extras = inn.extras.wd + inn.extras.nb + inn.extras.b + inn.extras.lb;
  const yet = teams[inn.battingTeam].players.filter((p) => !inn.battingOrder.includes(p));

  return (
    <div className="scorecard">
      <div className="segmented" role="radiogroup" aria-label="Innings">
        {started.map((i) => (
          <button key={i.number} role="radio" aria-checked={inn.number === i.number} className={inn.number === i.number ? 'on' : ''} onClick={() => setSel(i.number)}>
            {teams[i.battingTeam].short} {i.runs}/{i.wickets}
          </button>
        ))}
      </div>

      <div className="card table-card">
        <table className="grid">
          <caption>
            {teams[inn.battingTeam].name} batting · {inn.runs}/{inn.wickets} ({oversOf(inn.legalBalls)} ov)
          </caption>
          <thead>
            <tr>
              <th scope="col" className="left">Batter</th>
              <th scope="col">R</th>
              <th scope="col">B</th>
              <th scope="col">4s</th>
              <th scope="col">6s</th>
              <th scope="col">SR</th>
            </tr>
          </thead>
          <tbody>
            {inn.battingOrder.map((n) => {
              const b = inn.batters[n];
              const atCrease = !b.out && !inn.complete && (n === inn.striker || n === inn.nonStriker);
              return (
                <tr key={n} className={atCrease ? 'hl' : ''}>
                  <th scope="row" className="left">
                    <span className="name">
                      {clean(n)}
                      {n === inn.striker && !inn.complete ? ' *' : ''}
                    </span>
                    <small className="how">{b.out ? b.dismissal : 'not out'}</small>
                  </th>
                  <td className="strong">{b.runs}</td>
                  <td>{b.balls}</td>
                  <td>{b.fours}</td>
                  <td>{b.sixes}</td>
                  <td>{sr(b.runs, b.balls)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="left">
                Extras <small className="how">wd {inn.extras.wd}, nb {inn.extras.nb}, b {inn.extras.b}, lb {inn.extras.lb}</small>
              </th>
              <td className="strong">{extras}</td>
              <td colSpan={4} />
            </tr>
            <tr>
              <th scope="row" className="left">Total</th>
              <td className="strong" colSpan={5}>
                {inn.runs}/{inn.wickets} ({oversOf(inn.legalBalls)} overs, RR {inn.legalBalls ? ((inn.runs * 6) / inn.legalBalls).toFixed(2) : '0.00'})
              </td>
            </tr>
          </tfoot>
        </table>
        {yet.length > 0 && (
          <p className="yet">
            <span className="muted">Yet to bat:</span> {yet.map(clean).join(', ')}
          </p>
        )}
        {inn.fow.length > 0 && (
          <p className="yet">
            <span className="muted">Fall of wickets:</span> {inn.fow.map((f) => `${f.runs}-${f.wicket} (${clean(f.player)}, ${f.overs})`).join(', ')}
          </p>
        )}
      </div>

      <div className="card table-card">
        <table className="grid">
          <caption>{teams[inn.bowlingTeam].name} bowling</caption>
          <thead>
            <tr>
              <th scope="col" className="left">Bowler</th>
              <th scope="col">O</th>
              <th scope="col">M</th>
              <th scope="col">R</th>
              <th scope="col">W</th>
              <th scope="col">Econ</th>
            </tr>
          </thead>
          <tbody>
            {inn.bowlerOrder.length === 0 && (
              <tr>
                <td colSpan={6} className="muted center">
                  No overs bowled yet
                </td>
              </tr>
            )}
            {inn.bowlerOrder.map((n) => {
              const b = inn.bowlers[n];
              return (
                <tr key={n}>
                  <th scope="row" className="left">
                    {clean(n)}
                  </th>
                  <td>{oversOf(b.balls)}</td>
                  <td>{b.maidens}</td>
                  <td>{b.runs}</td>
                  <td className="strong">{b.wickets}</td>
                  <td>{econ(b.runs, b.balls)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
