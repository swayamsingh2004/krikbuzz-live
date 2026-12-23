import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { timeAgo } from '../lib/format.js';

const STATUS = {
  live: { text: 'Live', cls: 'ok' },
  connecting: { text: 'Reconnecting…', cls: 'warn' },
  loading: { text: 'Connecting…', cls: 'warn' },
  offline: { text: 'Offline', cls: 'bad' },
  stale: { text: 'Offline copy', cls: 'bad' },
  error: { text: 'Error', cls: 'bad' },
};

export default function Header({ status, data, matchId }) {
  const { user, openSheet, logout, checking } = useAuth();
  const [menu, setMenu] = useState(false);
  const menuRef = useRef(null);
  const s = STATUS[status] || STATUS.loading;

  useEffect(() => {
    if (!menu) return;
    const close = (e) => {
      if (e.type === 'keydown' && e.key !== 'Escape') return;
      if (e.type === 'pointerdown' && menuRef.current?.contains(e.target)) return;
      setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <span className="brand-ball" aria-hidden="true" />
          <span>
            Krikbuzz <b>Live</b>
          </span>
        </div>
        <div className="topbar-right">
          <span className={`pill ${s.cls}`} role="status" aria-live="polite">
            <span className="dot" aria-hidden="true" />
            {s.text}
          </span>
          {checking ? null : user ? (
            <div className="menu-wrap" ref={menuRef}>
              <button className="avatar" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} aria-label={`Account: ${user.name}`}>
                {user.name.slice(0, 1).toUpperCase()}
              </button>
              {menu && (
                <div className="menu" role="menu">
                  <div className="menu-head">
                    <b>{user.name}</b>
                    <small>
                      {user.email} · {user.role}
                    </small>
                  </div>
                  <PushToggle matchId={matchId} />
                  {user.role === 'admin' && <AdminControls matchId={matchId} />}
                  <button role="menuitem" className="menu-item" onClick={logout}>
                    Sign out
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button className="btn small primary" onClick={() => openSheet('login')}>
              Sign in
            </button>
          )}
        </div>
      </header>
      {(status === 'offline' || status === 'stale') && data && (
        <div className="banner" role="status">
          You're offline. Showing the last scorecard{data.savedAt ? ` from ${timeAgo(data.savedAt)}` : ''}. It will catch up ball by ball when you reconnect.
        </div>
      )}
    </>
  );
}

const urlB64ToUint8 = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

function PushToggle({ matchId }) {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription().then((s) => setOn(Boolean(s))));
  }, [supported]);

  if (!supported) return <p className="menu-note">Wicket alerts need a browser with push support (install the app on iPhone).</p>;

  async function toggle() {
    setBusy(true);
    setMsg('');
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: existing.endpoint } });
        await existing.unsubscribe();
        setOn(false);
        return;
      }
      if ((await Notification.requestPermission()) !== 'granted') {
        setMsg('Notifications are blocked for this site.');
        return;
      }
      const { publicKey } = await api('/api/push/public-key');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(publicKey) });
      await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), matchId } });
      setOn(true);
    } catch (err) {
      setMsg(err.message || 'Could not change alerts.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button role="menuitemcheckbox" aria-checked={on} className="menu-item" onClick={toggle} disabled={busy}>
        {on ? '🔔 Wicket alerts on' : '🔕 Turn on wicket alerts'}
      </button>
      {msg && <p className="menu-note">{msg}</p>}
    </>
  );
}

function AdminControls({ matchId }) {
  const [note, setNote] = useState('');
  const run = async (body, label) => {
    setNote('…');
    try {
      await api(`/api/matches/${matchId}/simulate`, { method: 'POST', body });
      setNote(`${label} ✓`);
    } catch (err) {
      setNote(err.message);
    }
  };
  return (
    <div className="admin" role="group" aria-label="Admin simulator controls">
      <small>Admin · simulator</small>
      <div className="admin-row">
        <button className="btn tiny" onClick={() => run({ action: 'ball' }, 'Ball')}>+1 ball</button>
        <button className="btn tiny" onClick={() => run({ action: 'ball', outcome: { wicket: true } }, 'Wicket')}>Wicket</button>
        <button className="btn tiny" onClick={() => run({ action: 'ball', outcome: { runs: 6 } }, 'Six')}>Six</button>
        <button className="btn tiny" onClick={() => run({ action: 'pause' }, 'Paused')}>Pause</button>
        <button className="btn tiny" onClick={() => run({ action: 'resume' }, 'Resumed')}>Resume</button>
        <button className="btn tiny danger" onClick={() => confirm('Start a new match? Pending predictions are voided.') && run({ action: 'reset' }, 'Reset')}>Reset</button>
      </div>
      {note && <small aria-live="polite">{note}</small>}
    </div>
  );
}
