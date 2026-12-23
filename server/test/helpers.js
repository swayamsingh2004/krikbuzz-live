import WebSocket from 'ws';
import { createServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';

process.env.LOG_LEVEL ||= 'silent';

let n = 0;
export const uniqueEmail = (p = 'fan') => `${p}${Date.now()}${++n}@test.dev`;

export async function startServer(overrides = {}, opts = {}) {
  const config = loadConfig({
    dbPath: ':memory:',
    port: 0,
    runSimulator: false,
    redisUrl: '',
    jwtSecret: 'test-secret-test-secret-test-secret',
    adminEmail: 'admin@test.dev',
    adminPassword: 'admin-pass-123',
    llm: { apiKey: '', baseUrl: '', model: '' },
    ...overrides,
  });
  const srv = await createServer(config, opts);
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const { port } = srv.server.address();
  const base = `http://127.0.0.1:${port}`;

  async function api(method, path, { body, token } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, body: json, headers: res.headers };
  }

  async function fan(name = 'Fan') {
    const r = await api('POST', '/api/auth/signup', { body: { email: uniqueEmail(), password: 'secret123', name } });
    return { token: r.body.token, user: r.body.user };
  }

  async function admin() {
    const r = await api('POST', '/api/auth/login', { body: { email: 'admin@test.dev', password: 'admin-pass-123' } });
    return r.body.token;
  }

  /** Collects every message; `waitFor(pred)` resolves when one matches. */
  function connect(query) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${query}`);
    const messages = [];
    const waiters = [];
    ws.on('message', (d) => {
      const msg = JSON.parse(String(d));
      msg._at = Date.now();
      messages.push(msg);
      for (const w of [...waiters]) if (w.pred(msg, messages)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    });
    const opened = new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    const waitFor = (pred, timeoutMs = 3000) => {
      const found = messages.find((m) => pred(m, messages));
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) {
            waiters.splice(i, 1);
            reject(new Error(`timed out waiting for message; got ${messages.map((m) => m.type + (m.seq ?? '')).join(',')}`));
          }
        }, timeoutMs);
      });
    };
    return { ws, messages, opened, waitFor, close: () => ws.close() };
  }

  const bowl = (forced) => srv.services.matches.bowl('demo', { forced });

  return { srv, base, port, api, fan, admin, connect, bowl, close: () => srv.close() };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
