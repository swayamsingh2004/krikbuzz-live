import { useEffect, useRef, useState } from 'react';
import { useMatch } from './lib/useMatch.js';
import { useAuth } from './lib/auth.jsx';
import Scoreboard from './components/Scoreboard.jsx';
import BallFeed from './components/BallFeed.jsx';
import Scorecard from './components/Scorecard.jsx';
import Predict from './components/Predict.jsx';
import Chat from './components/Chat.jsx';
import Ask from './components/Ask.jsx';
import AuthSheet from './components/AuthSheet.jsx';
import Header from './components/Header.jsx';
import Announcer from './components/Announcer.jsx';

const TABS = [
  { id: 'live', label: 'Live', icon: '●' },
  { id: 'card', label: 'Scorecard', icon: '▤' },
  { id: 'predict', label: 'Predict', icon: '◎' },
  { id: 'chat', label: 'Chat', icon: '✉' },
  { id: 'ask', label: 'Ask', icon: '?' },
];

const initialTab = () => {
  const h = location.hash.replace('#', '');
  return TABS.some((t) => t.id === h) ? h : 'live';
};

export default function App() {
  const matchId = new URLSearchParams(location.search).get('match') || 'demo';
  const feed = useMatch(matchId);
  const { sheet } = useAuth();
  const [tab, setTab] = useState(initialTab);
  const tabRefs = useRef({});

  useEffect(() => {
    history.replaceState(null, '', `${location.pathname}${location.search}#${tab}`);
    window.scrollTo({ top: 0 });
  }, [tab]);

  const onTabKey = (e) => {
    const i = TABS.findIndex((t) => t.id === tab);
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = TABS[(i + 1) % TABS.length];
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = TABS[(i - 1 + TABS.length) % TABS.length];
    if (e.key === 'Home') next = TABS[0];
    if (e.key === 'End') next = TABS[TABS.length - 1];
    if (next) {
      e.preventDefault();
      setTab(next.id);
      tabRefs.current[next.id]?.focus();
    }
  };

  const { data, status, error } = feed;

  return (
    <div className="app">
      <a className="skip" href="#panel">
        Skip to content
      </a>
      <Header status={status} data={data} matchId={matchId} />
      <Announcer event={feed.lastEvent} />

      {!data && status === 'loading' && <LoadingScreen />}
      {!data && status === 'error' && (
        <div className="screen-msg" role="alert">
          <h2>Can't load the match</h2>
          <p>{error?.message || 'Something went wrong.'}</p>
          <button className="btn primary" onClick={() => location.reload()}>
            Try again
          </button>
        </div>
      )}

      {data && (
        <div className="layout">
          <aside className={`score-col ${tab === 'live' ? '' : 'compact'}`}>
            <Scoreboard data={data} status={status} />
          </aside>
          <main className="panel-col">
            <div className="tabs" role="tablist" aria-label="Match sections" onKeyDown={onTabKey}>
              {TABS.map((t) => (
                <button
                  key={t.id}
                  ref={(el) => (tabRefs.current[t.id] = el)}
                  role="tab"
                  id={`tab-${t.id}`}
                  aria-selected={tab === t.id}
                  aria-controls="panel"
                  tabIndex={tab === t.id ? 0 : -1}
                  className={`tab ${tab === t.id ? 'active' : ''}`}
                  onClick={() => setTab(t.id)}
                >
                  <span className="tab-icon" aria-hidden="true">
                    {t.icon}
                  </span>
                  <span className="tab-label">{t.label}</span>
                </button>
              ))}
            </div>
            <section id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel" tabIndex={-1}>
              {tab === 'live' && <BallFeed data={data} />}
              {tab === 'card' && <Scorecard data={data} />}
              {tab === 'predict' && <Predict data={data} matchId={matchId} subscribe={feed.subscribe} />}
              {tab === 'chat' && <Chat matchId={matchId} subscribe={feed.subscribe} online={status === 'live'} />}
              {tab === 'ask' && <Ask matchId={matchId} />}
            </section>
          </main>
        </div>
      )}
      {sheet && <AuthSheet />}
    </div>
  );
}

function LoadingScreen() {
  return (
    <div className="layout" aria-busy="true" aria-label="Loading the match">
      <aside className="score-col">
        <div className="card skeleton" style={{ height: 260 }} />
      </aside>
      <main className="panel-col">
        <div className="card skeleton" style={{ height: 48, marginBottom: 12 }} />
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="card skeleton" style={{ height: 64, marginBottom: 8 }} />
        ))}
      </main>
    </div>
  );
}
