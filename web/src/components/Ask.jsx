import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';

const SUGGESTIONS = ['Who is the top scorer?', 'Who has the most wickets?', 'What is the required run rate?', 'How many extras so far?', 'What happened in the last over?', 'Who is batting?'];

const SOURCE = {
  data: 'From match data',
  ai: 'AI, checked against data',
  refusal: "Data can't answer",
};

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export default function Ask({ matchId }) {
  const [q, setQ] = useState('');
  const [thread, setThread] = useState([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [err, setErr] = useState(null);
  const recRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => {
    // Block body on purpose: scrollIntoView returns a Promise in newer
    // browsers, and an effect must not return anything but a cleanup.
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [thread]);
  useEffect(() => () => recRef.current?.abort(), []);

  async function ask(question) {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setErr(null);
    setQ('');
    const id = Date.now();
    setThread((t) => [...t, { id, question: text, pending: true }]);
    try {
      const r = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: text } });
      setThread((t) => t.map((x) => (x.id === id ? { ...x, pending: false, ...r } : x)));
      if (speak && 'speechSynthesis' in window) {
        speechSynthesis.cancel();
        speechSynthesis.speak(new SpeechSynthesisUtterance(r.answer));
      }
    } catch (error) {
      setThread((t) => t.filter((x) => x.id !== id));
      setErr(error.status === 429 ? 'Too many questions. Give it a minute.' : error.message);
      setQ(text);
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    if (!Recognition) return;
    if (listening) return recRef.current?.stop();
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    recRef.current = rec;
    let finalText = '';
    rec.onresult = (e) => {
      const t = Array.from(e.results).map((r) => r[0].transcript).join(' ');
      setQ(t);
      if (e.results[e.results.length - 1].isFinal) finalText = t;
    };
    rec.onerror = (e) => {
      setErr(e.error === 'not-allowed' ? 'Microphone access is blocked.' : "Didn't catch that, try again.");
    };
    rec.onend = () => {
      setListening(false);
      if (finalText) {
        setSpeak(true);
        ask(finalText);
      }
    };
    setErr(null);
    setListening(true);
    rec.start();
  }

  return (
    <div className="ask">
      <div className="card">
        <h2 className="h2">Ask the match</h2>
        <p className="muted">Answers come only from this match's ball-by-ball data. If the data can't answer, it says so instead of guessing.</p>
        <div className="suggest" role="list" aria-label="Suggested questions">
          {SUGGESTIONS.map((s) => (
            <button key={s} role="listitem" className="chip-btn" onClick={() => ask(s)} disabled={busy}>
              {s}
            </button>
          ))}
        </div>
      </div>

      <div className="thread" aria-live="polite">
        {thread.length === 0 && <p className="muted center">Your questions and answers appear here.</p>}
        {thread.map((x) => (
          <div key={x.id} className="qa">
            <p className="q">{x.question}</p>
            {x.pending ? (
              <p className="a">
                <span className="typing" aria-label="Thinking">
                  <i />
                  <i />
                  <i />
                </span>
              </p>
            ) : (
              <div className={`a ${x.source}`}>
                <p>{x.answer}</p>
                <small className={`src ${x.source}`}>
                  {SOURCE[x.source] || x.source}
                  {x.asOf ? ` · as of ball #${x.asOf.seq}` : ''}
                </small>
              </div>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form
        className="ask-form card"
        onSubmit={(e) => {
          e.preventDefault();
          ask(q);
        }}
      >
        <label htmlFor="ask-input" className="sr-only">
          Your question
        </label>
        <input id="ask-input" value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} placeholder={listening ? 'Listening…' : 'e.g. How many sixes has Mehra hit?'} autoComplete="off" />
        {Recognition && (
          <button type="button" className={`btn icon ${listening ? 'rec' : ''}`} onClick={listen} aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Ask by voice'}>
            🎤
          </button>
        )}
        <button className="btn primary" disabled={busy || !q.trim()}>
          Ask
        </button>
      </form>
      <label className="speak-toggle">
        <input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} /> Read answers aloud
      </label>
      {err && (
        <p className="err-text" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}
