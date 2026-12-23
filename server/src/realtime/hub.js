// WebSocket hub: /ws?matchId=<id>&since=<seq>
//
// Reconnect contract: a client sends the last seq it has. We first send
// every stored ball with seq > since, in order, then switch it to live.
// Live messages that arrive while the replay is being sent are buffered and
// flushed afterwards, skipping anything the replay already covered, so the
// client sees each ball exactly once and in order.

import { WebSocketServer } from 'ws';
import { rowToBall } from '../db.js';

const MAX_BUFFERED_BYTES = 2 * 1024 * 1024; // slow consumer -> drop it; it reconnects and replays
const REPLAY_PAGE = 500;

export function createHub({ server, db, bus, log, matchExists }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });
  const rooms = new Map(); // matchId -> Set<client>
  const subscribed = new Set();
  const stats = { connections: 0, messagesOut: 0 };

  async function ensureSubscribed(matchId) {
    if (subscribed.has(matchId)) return;
    subscribed.add(matchId);
    await bus.subscribe(`match:${matchId}`, (msg) => fanOut(matchId, msg));
  }

  function send(client, data) {
    const ws = client.ws;
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      log.warn({ matchId: client.matchId }, 'dropping slow websocket consumer');
      ws.terminate();
      return;
    }
    ws.send(data);
    stats.messagesOut += 1;
  }

  function deliver(client, msg, raw) {
    if (msg.type === 'ball') {
      if (msg.seq <= client.lastSeq) return; // already delivered (replay overlap)
      client.lastSeq = msg.seq;
    }
    if (client.types && !client.types.has(msg.type)) return;
    send(client, raw ?? JSON.stringify(msg));
  }

  // Serialize once per message, write the same string to every socket.
  function fanOut(matchId, msg) {
    const room = rooms.get(matchId);
    if (!room || !room.size) return;
    const raw = JSON.stringify(msg);
    for (const client of room) {
      if (client.replaying) client.buffer.push(msg);
      else deliver(client, msg, raw);
    }
  }

  function replay(client) {
    let since = client.lastSeq;
    for (;;) {
      const rows = db.all(
        'SELECT data, commentary, commentary_source FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq LIMIT ?',
        client.matchId,
        since,
        REPLAY_PAGE,
      );
      for (const row of rows) {
        const ball = rowToBall(row);
        ball.replay = true;
        deliver(client, ball);
      }
      if (rows.length < REPLAY_PAGE) break;
      since = client.lastSeq;
    }
  }

  function goLive(client) {
    replay(client);
    // Anything published during the replay: flush in order, deduped by seq.
    while (client.buffer.length) {
      const pending = client.buffer;
      client.buffer = [];
      for (const msg of pending) deliver(client, msg);
    }
    client.replaying = false;
    send(client, JSON.stringify({ type: 'live', matchId: client.matchId, lastSeq: client.lastSeq }));
  }

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') return; // not ours; let others (or nothing) handle it
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, url));
  });

  wss.on('connection', async (ws, _req, url) => {
    const matchId = url.searchParams.get('matchId') || '';
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw === null || sinceRaw === '' ? null : Number.parseInt(sinceRaw, 10);
    if (!matchExists(matchId)) {
      ws.send(JSON.stringify({ type: 'error', error: 'match_not_found', matchId }));
      return ws.close(4404, 'match not found');
    }
    if (since !== null && (!Number.isFinite(since) || since < 0)) {
      ws.send(JSON.stringify({ type: 'error', error: 'invalid_since' }));
      return ws.close(4400, 'invalid since');
    }
    const lastStored = db.get('SELECT MAX(seq) AS s FROM balls WHERE match_id = ?', matchId)?.s ?? 0;
    const typesParam = url.searchParams.get('types');
    const client = {
      ws,
      matchId,
      // No since given -> live only. A since beyond what we have (e.g. the
      // DB was reset) is clamped, or the client would wait forever.
      lastSeq: since === null ? lastStored : Math.min(since, lastStored),
      replaying: true,
      buffer: [],
      alive: true,
      types: typesParam ? new Set(typesParam.split(',').map((s) => s.trim()).filter(Boolean)) : null,
    };
    // Join the room *before* reading the replay so nothing falls in between.
    await ensureSubscribed(matchId);
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    rooms.get(matchId).add(client);
    stats.connections += 1;

    ws.on('pong', () => (client.alive = true));
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg?.type === 'ping') send(client, JSON.stringify({ type: 'pong', t: msg.t ?? Date.now() }));
      // In-band resume: the client asks again for everything after `since`.
      if (msg?.type === 'resume' && Number.isInteger(msg.since) && msg.since >= 0 && !client.replaying) {
        client.replaying = true;
        client.lastSeq = Math.min(client.lastSeq, msg.since);
        goLive(client);
      }
    });
    ws.on('close', () => {
      rooms.get(matchId)?.delete(client);
      stats.connections -= 1;
    });
    ws.on('error', () => {});

    send(client, JSON.stringify({ type: 'hello', matchId, since: client.lastSeq, lastSeq: lastStored }));
    try {
      goLive(client);
    } catch (err) {
      log.error({ err: String(err) }, 'replay failed');
      ws.close(1011, 'replay failed');
    }
  });

  // Heartbeat: drop sockets that stopped answering pings (dead mobile links).
  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const client of room) {
        if (!client.alive) {
          client.ws.terminate();
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          /* closing */
        }
      }
    }
  }, 25_000);
  heartbeat.unref();

  return {
    watching: (matchId) => (rooms.get(matchId)?.size || 0) > 0,
    stats: () => ({ ...stats, rooms: [...rooms].map(([id, s]) => ({ matchId: id, clients: s.size })) }),
    close() {
      clearInterval(heartbeat);
      for (const room of rooms.values()) for (const c of room) c.ws.terminate();
      wss.close();
    },
  };
}
