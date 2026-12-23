import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';

export default function Chat({ matchId, subscribe, online }) {
  const { user, openSheet } = useAuth();
  const [messages, setMessages] = useState([]);
  const [status, setStatus] = useState('loading');
  const [text, setText] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);
  const stick = useRef(true);

  useEffect(() => {
    api(`/api/matches/${matchId}/chat?limit=80`)
      .then((r) => {
        setMessages(r.messages);
        setStatus('ready');
      })
      .catch(() => setStatus('error'));
  }, [matchId]);

  useEffect(
    () =>
      subscribe((m) => {
        if (m.type !== 'chat') return;
        setMessages((list) => (list.some((x) => x.id === m.message.id) ? list : [...list, m.message].slice(-200)));
      }),
    [subscribe],
  );

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const el = listRef.current;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  async function send(e) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: { text: t } });
      setMessages((list) => (list.some((x) => x.id === r.message.id) ? list : [...list, r.message]));
      setText('');
      stick.current = true;
    } catch (error) {
      if (error.status === 429) setErr(`Slow down: 5 messages per 10 seconds. Try again in ${error.body.retryAfterSec || 'a few'}s.`);
      else if (error.status === 422) setErr('Message blocked: it breaks the chat rules (abuse, slurs or threats).');
      else setErr(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chat card">
      <div className="chat-list" ref={listRef} onScroll={onScroll} role="log" aria-label="Fan chat" aria-live="polite" aria-relevant="additions">
        {status === 'loading' && <div className="skeleton" style={{ height: 160 }} />}
        {status === 'error' && <p className="err-text">Couldn't load chat history.</p>}
        {status === 'ready' && messages.length === 0 && <p className="muted center">No messages yet. Say something about that last over!</p>}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${user && m.userId === user.id ? 'mine' : ''}`}>
            <span className="msg-name">
              {m.name}
              {m.role === 'admin' && <span className="badge">admin</span>}
            </span>
            <span className="msg-text">{m.text}</span>
          </div>
        ))}
      </div>
      {user ? (
        <form className="chat-form" onSubmit={send}>
          <label htmlFor="chat-input" className="sr-only">
            Message
          </label>
          <input
            id="chat-input"
            value={text}
            maxLength={280}
            onChange={(e) => setText(e.target.value)}
            placeholder={online ? 'Say something…' : 'Reconnecting…'}
            autoComplete="off"
            aria-describedby={err ? 'chat-err' : undefined}
          />
          <button className="btn primary" disabled={busy || !text.trim()}>
            Send
          </button>
        </form>
      ) : (
        <button className="btn primary block" onClick={() => openSheet('signup')}>
          Sign up to chat
        </button>
      )}
      {err && (
        <p id="chat-err" className="err-text" role="alert">
          {err}
        </p>
      )}
      {user && text.length > 240 && <small className="muted">{280 - text.length} characters left</small>}
    </div>
  );
}
