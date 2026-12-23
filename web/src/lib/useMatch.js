// Live match state for the client.
//
// 1. Show the cached snapshot right away (works offline: PWA scorecard).
// 2. Fetch the snapshot (full engine state + lastSeq).
// 3. Open /ws?matchId&since=lastSeq. The server replays everything missed,
//    in order, then streams live. Every ball goes through the same engine
//    the server uses, so the scorecard is correct to the ball.
// 4. On any drop: reconnect with backoff + jitter, again sending lastSeq.
//    Duplicates are ignored by seq; a gap or an engine mismatch triggers a
//    full resync from the snapshot.

import { useCallback, useEffect, useRef, useState } from 'react';
import { applyBall, createMatchState } from '@shared/engine.js';
import { api, wsUrl } from './api.js';

const CACHE_KEY = (id) => `krikbuzz.snapshot.${id}`;
const FEED_MAX = 150;

function loadCache(id) {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY(id)) || 'null');
  } catch {
    return null;
  }
}

export function useMatch(matchId) {
  const cached = useRef(loadCache(matchId));
  const [data, setData] = useState(() =>
    cached.current ? { ...cached.current, fromCache: true } : null,
  );
  const [status, setStatus] = useState(cached.current ? 'stale' : 'loading'); // loading | live | connecting | offline | stale | error
  const [error, setError] = useState(null);
  const [lastEvent, setLastEvent] = useState(null);

  const ref = useRef({ data: data, lastSeq: data?.lastSeq ?? 0, ws: null, retry: 0, timer: null, alive: true, lastMsgAt: 0 });
  const listeners = useRef(new Set());

  const commit = useCallback((next) => {
    ref.current.data = next;
    ref.current.lastSeq = next.lastSeq;
    setData(next);
  }, []);

  const saveCache = useCallback(() => {
    const d = ref.current.data;
    if (!d) return;
    try {
      localStorage.setItem(CACHE_KEY(matchId), JSON.stringify({ ...d, feed: d.feed.slice(0, 40), fromCache: undefined, savedAt: Date.now() }));
    } catch {
      /* storage full */
    }
  }, [matchId]);

  const fetchSnapshot = useCallback(async () => {
    const r = await api(`/api/matches/${matchId}`);
    commit({
      match: r.match,
      state: r.state,
      feed: [...r.recentBalls].reverse(),
      summaries: r.summaries,
      lastSeq: r.lastSeq,
      fromCache: false,
      savedAt: Date.now(),
    });
    saveCache();
    return r;
  }, [matchId, commit, saveCache]);

  const emit = (msg) => listeners.current.forEach((fn) => fn(msg));

  const connectRef = useRef(null);

  const resync = useCallback(async () => {
    try {
      ref.current.ws?.close();
      await fetchSnapshot();
      connectRef.current?.();
    } catch {
      /* the reconnect loop will retry */
    }
  }, [fetchSnapshot]);

  const onBall = useCallback(
    (ball) => {
      const cur = ref.current.data;
      if (!cur || ball.seq <= ref.current.lastSeq) return; // duplicate
      if (ball.seq !== ref.current.lastSeq + 1) return void resync(); // gap
      let state;
      let feed = cur.feed;
      let summaries = cur.summaries;
      if (ball.cycle !== cur.state.cycle) {
        // A new match in the loop. Start clean only from its first ball.
        if (!(ball.innings === 1 && ball.over === 0 && ball.score.legalBalls <= 1)) return void resync();
        state = createMatchState({ matchId, cycle: ball.cycle, maxOvers: cur.state.maxOvers, teams: cur.state.teams, battingFirst: ball.battingTeam });
        feed = [];
        summaries = [];
      } else {
        state = structuredClone(cur.state);
      }
      try {
        applyBall(state, ball);
      } catch {
        return void resync();
      }
      commit({
        ...cur,
        state,
        feed: [ball, ...feed].slice(0, FEED_MAX),
        summaries,
        lastSeq: ball.seq,
        match: { ...cur.match, cycle: ball.cycle, status: state.status === 'complete' ? 'complete' : 'live', result: state.result },
        fromCache: false,
      });
      if (!ball.replay) setLastEvent(ball);
      if (ball.seq % 6 === 0 || ball.endsOver) saveCache();
    },
    [matchId, commit, resync, saveCache],
  );

  const onMessage = useCallback(
    (msg) => {
      ref.current.lastMsgAt = Date.now();
      const cur = ref.current.data;
      switch (msg.type) {
        case 'ball':
          return onBall(msg);
        case 'commentary':
          if (!cur) return;
          if (!cur.feed.some((b) => b.seq === msg.ballSeq)) return;
          return commit({ ...cur, feed: cur.feed.map((b) => (b.seq === msg.ballSeq ? { ...b, commentary: msg.text, commentarySource: msg.source } : b)) });
        case 'innings_summary':
          if (!cur || msg.cycle !== cur.state.cycle) return;
          commit({ ...cur, summaries: [...cur.summaries.filter((s) => s.innings !== msg.innings), msg] });
          return emit(msg);
        case 'cycle':
          return void resync();
        case 'hello':
          // Server is behind us (its data was reset): start over from its snapshot.
          if (msg.lastSeq < ref.current.lastSeq) return void resync();
          return;
        case 'live':
          setStatus('live');
          setError(null);
          ref.current.retry = 0;
          return;
        default:
          return emit(msg); // chat, leaderboard, ...
      }
    },
    [onBall, commit, resync],
  );

  const connect = useCallback(() => {
    const r = ref.current;
    if (!r.alive) return;
    clearTimeout(r.timer);
    if (r.ws && r.ws.readyState <= 1) r.ws.close();
    setStatus((s) => (s === 'live' ? 'connecting' : s === 'stale' ? 'stale' : 'connecting'));
    const ws = new WebSocket(wsUrl(matchId, r.lastSeq));
    r.ws = ws;
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch {
        /* ignore bad frame */
      }
    };
    ws.onclose = () => {
      if (r.ws !== ws || !r.alive) return;
      setStatus(navigator.onLine ? 'connecting' : 'offline');
      const delay = Math.min(10_000, 500 * 2 ** r.retry) * (0.5 + Math.random());
      r.retry += 1;
      r.timer = setTimeout(connect, delay);
    };
    ws.onerror = () => ws.close();
  }, [matchId, onMessage]);
  connectRef.current = connect;

  useEffect(() => {
    const r = ref.current;
    r.alive = true;
    let cancelled = false;
    (async () => {
      for (let attempt = 0; !cancelled; attempt++) {
        try {
          await fetchSnapshot();
          setError(null);
          break;
        } catch (err) {
          if (!ref.current.data) {
            setStatus('error');
            setError(err);
          } else setStatus('stale');
          await new Promise((res) => setTimeout(res, Math.min(10_000, 1000 * 2 ** attempt)));
        }
      }
      if (!cancelled) connect();
    })();

    // Dead-link watchdog: phones can keep a socket "open" that carries nothing.
    const ping = setInterval(() => {
      const ws = r.ws;
      if (ws?.readyState === 1) {
        ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
        if (r.lastMsgAt && Date.now() - r.lastMsgAt > 15_000) ws.close();
      }
    }, 5_000);
    const online = () => connect();
    const offline = () => setStatus('offline');
    const visible = () => document.visibilityState === 'visible' ? (r.ws?.readyState !== 1 && connect()) : saveCache();
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible);
    return () => {
      cancelled = true;
      r.alive = false;
      clearInterval(ping);
      clearTimeout(r.timer);
      r.ws?.close();
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [matchId, fetchSnapshot, connect, saveCache]);

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  return { data, status, error, lastEvent, subscribe, retry: resync };
}
