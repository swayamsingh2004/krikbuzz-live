import { chipKind, chipLabel } from '../lib/format.js';

export default function BallFeed({ data }) {
  const { feed, summaries, state } = data;
  const teams = state.teams;
  return (
    <div className="feed">
      {[...summaries].reverse().map((s) => (
        <article key={`${s.cycle}-${s.innings}`} className="card summary">
          <h3>
            Innings {s.innings} wrap <span className={`src ${s.source}`}>{s.source === 'ai' ? 'AI · checked' : 'From data'}</span>
          </h3>
          <p>{s.summary}</p>
          <ol>
            {s.highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ol>
        </article>
      ))}
      {feed.length === 0 ? (
        <div className="empty">
          <p className="pulse" aria-hidden="true">
            🏏
          </p>
          <p>Waiting for the first ball…</p>
        </div>
      ) : (
        <ol className="balls" aria-label="Ball by ball, newest first">
          {feed.map((b) => (
            <li key={b.seq} className={`ball-row ${b.wicket ? 'is-wicket' : ''}`}>
              {b.endsOver && (
                <div className="over-end" role="separator">
                  End of over {b.over + 1} · {teams[b.battingTeam]?.short} {b.score.runs}/{b.score.wickets}
                </div>
              )}
              <div className="ball-line">
                <span className="ball-no">
                  {b.over}.{b.ball}
                </span>
                <span className={`chip ${chipKind(b.label)}`} aria-label={chipLabel(b.label)}>
                  {b.label}
                </span>
                <p className="commentary">
                  {b.commentary ? (
                    <>
                      {b.commentary}
                      {b.commentarySource === 'ai' && (
                        <span className="ai-tag" title="AI commentary, generated from this ball's data">
                          AI
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="typing" aria-label="Commentary on the way">
                      <i />
                      <i />
                      <i />
                    </span>
                  )}
                </p>
              </div>
              {b.endsMatch && b.result && <div className="result-row">{b.result}</div>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
