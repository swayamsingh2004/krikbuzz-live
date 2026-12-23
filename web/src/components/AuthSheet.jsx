import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../lib/auth.jsx';

// Native <dialog> gives a real modal: focus is trapped, Esc closes it, and
// the rest of the page is inert for screen readers.
export default function AuthSheet() {
  const { sheet, openSheet, closeSheet, login, signup } = useAuth();
  const ref = useRef(null);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const isSignup = sheet === 'signup';

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    const onClose = () => closeSheet();
    d?.addEventListener('close', onClose);
    return () => d?.removeEventListener('close', onClose);
  }, [closeSheet]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      if (isSignup) await signup(form.name, form.email, form.password);
      else await login(form.email, form.password);
    } catch (error) {
      setErr(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="auth-title" onClick={(e) => e.target === ref.current && ref.current.close()}>
      <form onSubmit={submit} className="sheet-body">
        <div className="sheet-head">
          <h2 id="auth-title">{isSignup ? 'Join Krikbuzz Live' : 'Welcome back'}</h2>
          <button type="button" className="btn icon ghost" aria-label="Close" onClick={() => ref.current.close()}>
            ✕
          </button>
        </div>
        <p className="muted">{isSignup ? 'Predict overs, climb the leaderboard and chat with fans.' : 'Sign in to predict and chat.'}</p>
        {isSignup && (
          <label className="field">
            <span>Display name</span>
            <input value={form.name} onChange={set('name')} required maxLength={40} autoComplete="nickname" />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input type="email" value={form.email} onChange={set('email')} required autoComplete="email" inputMode="email" />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" value={form.password} onChange={set('password')} required minLength={6} autoComplete={isSignup ? 'new-password' : 'current-password'} />
          {isSignup && <small className="muted">At least 6 characters.</small>}
        </label>
        {err && (
          <p className="err-text" role="alert">
            {err}
          </p>
        )}
        <button className="btn primary block" disabled={busy}>
          {busy ? 'Please wait…' : isSignup ? 'Create account' : 'Sign in'}
        </button>
        <p className="muted center">
          {isSignup ? 'Already have an account? ' : 'New here? '}
          <button type="button" className="link" onClick={() => { setErr(null); openSheet(isSignup ? 'login' : 'signup'); }}>
            {isSignup ? 'Sign in' : 'Create one'}
          </button>
        </p>
      </form>
    </dialog>
  );
}
