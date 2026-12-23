// Composition root: builds every service and the HTTP + WebSocket server.
// `createServer` is used by both index.js and the tests.

import express from 'express';
import helmet from 'helmet';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { createAuth } from './auth.js';
import { openDb, rowToBall } from './db.js';
import { HttpError, ah, errorHandler } from './lib/http.js';
import { createLogger } from './lib/log.js';
import { createRateLimiter } from './lib/rateLimit.js';
import { createBus } from './realtime/bus.js';
import { createHub } from './realtime/hub.js';
import { createAsk } from './services/ask.js';
import { createChat } from './services/chat.js';
import { createCommentary } from './services/commentary.js';
import { createLlm } from './services/llm.js';
import { createMatchService } from './services/matches.js';
import { createModerator } from './services/moderation.js';
import { createPredictions } from './services/predictions.js';
import { createPush } from './services/push.js';
import { createSummaries } from './services/summaries.js';

export async function createServer(config, { fetchImpl } = {}) {
  const log = createLogger({ instance: config.instanceId });
  const db = openDb(config.dbPath);
  const bus = await createBus({ config, log });
  const rateLimiter = createRateLimiter({ bus });
  const llm = createLlm({ config, log, fetchImpl });
  const auth = createAuth({ db, config });
  await auth.seedAdmin();

  const hooks = {};
  const matches = createMatchService({ db, bus, log, config, hooks });
  const predictions = createPredictions({ db, matches });
  // hub is created further down; with Redis, "watching" means watched on
  // this instance, which is the one bowling (good enough for budgeting).
  let hub = null;
  const commentary = createCommentary({ db, bus, llm, log, config, watching: (id) => Boolean(hub?.watching(id)) });
  const summaries = createSummaries({ db, bus, llm, log });
  const push = createPush({ db, config, log });
  const chat = createChat({ db, bus, rateLimiter, moderate: createModerator({ llm }), config });
  const ask = createAsk({ matches, llm });

  hooks.onBall = (ball) => commentary.enqueue(ball);
  hooks.onOverEnd = async (ball, state, fx) => {
    predictions.scoreOver(ball.matchId, ball.cycle, ball.innings, fx.overIndex, fx.overRuns);
    const lb = predictions.leaderboard(ball.matchId, { limit: 20 });
    await bus.publish(`match:${ball.matchId}`, {
      type: 'leaderboard',
      matchId: ball.matchId,
      scoredOver: { cycle: ball.cycle, innings: ball.innings, over: fx.overIndex, runs: fx.overRuns },
      leaderboard: lb.leaderboard,
      total: lb.total,
    });
  };
  hooks.onInningsEnd = (ball, stateCopy) => {
    predictions.voidPending(ball.matchId, ball.cycle, ball.innings);
    return summaries.generate(ball.matchId, stateCopy, ball.innings);
  };
  hooks.onWicket = (ball) => push.notifyWicket(ball);
  hooks.onCycleAbandoned = (matchId, cycle) => predictions.voidPending(matchId, cycle);

  matches.ensureDemo();

  // ---------------------------------------------------------------- HTTP
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          imgSrc: ["'self'", 'data:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          workerSrc: ["'self'"],
          manifestSrc: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(express.json({ limit: '16kb' }));

  const limit = (name, max, windowMs, keyFn) =>
    ah(async (req, _res, next) => {
      const r = await rateLimiter.hit(`${name}:${keyFn(req)}`, max, windowMs);
      if (!r.ok) throw new HttpError(429, 'rate_limited', 'Too many requests, try again shortly', { retryAfterSec: Math.ceil(r.retryAfterMs / 1000) });
      next();
    });

  const api = express.Router();

  api.get('/health', (_req, res) => res.json({ status: 'ok' }));

  api.get('/stats', (_req, res) =>
    res.json({
      instance: config.instanceId,
      bus: bus.kind,
      ws: hub.stats(),
      llm: { provider: llm.provider, models: llm.models, commentaryMode: config.llm.commentaryMode, ...llm.stats() },
      commentary: commentary.stats(),
      push: push.stats(),
      uptimeSec: Math.round(process.uptime()),
    }),
  );

  // Auth
  api.post('/auth/signup', limit('signup', 200, 10 * 60_000, (r) => r.ip), ah(async (req, res) => res.status(201).json(await auth.signup(req.body || {}))));
  api.post(
    '/auth/login',
    limit('login', 20, 60_000, (r) => `${r.ip}:${String(r.body?.email || '').toLowerCase()}`),
    ah(async (req, res) => res.json(await auth.login(req.body || {}))),
  );
  api.get('/auth/me', auth.required, (req, res) => res.json({ user: req.user }));

  // Matches
  const matchParam = (req) => {
    const id = req.params.id;
    if (!matches.exists(id)) throw new HttpError(404, 'match_not_found', `No match with id ${id}`);
    return id;
  };

  api.get('/matches', (_req, res) => res.json({ matches: matches.list() }));

  api.get('/matches/:id', (req, res) => {
    const id = matchParam(req);
    const m = matches.get(id);
    const recent = db
      .all('SELECT data, commentary, commentary_source FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq DESC LIMIT 60', id, m.state.cycle)
      .map(rowToBall)
      .reverse();
    res.json({
      match: matches.summary(id),
      state: m.state,
      lastSeq: m.lastSeq,
      predictionWindow: matches.predictionWindow(id),
      summaries: summaries.list(id, m.state.cycle),
      recentBalls: recent,
      simulator: matches.simSettings(id),
    });
  });

  api.get('/matches/:id/balls', (req, res) => {
    const id = matchParam(req);
    const since = req.query.since === undefined ? 0 : Number.parseInt(String(req.query.since), 10);
    if (!Number.isFinite(since) || since < 0) throw new HttpError(400, 'invalid_since', 'since must be a non-negative integer');
    const lim = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? 10000), 10) || 10000, 1), 10000);
    const balls = db
      .all('SELECT data, commentary, commentary_source FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq LIMIT ?', id, since, lim)
      .map(rowToBall);
    const out = { balls };
    if (balls.length === lim) out.nextSince = balls[balls.length - 1].seq;
    res.json(out);
  });

  api.post('/matches/:id/predictions', auth.required, (req, res) => {
    const prediction = predictions.create(req.user, matchParam(req), req.body || {});
    res.status(201).json({ prediction });
  });
  api.get('/matches/:id/predictions/me', auth.required, (req, res) => res.json({ predictions: predictions.mine(req.user, matchParam(req)) }));

  api.get('/matches/:id/leaderboard', auth.optional, (req, res) => {
    const lim = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? 20), 10) || 20, 1), 100);
    res.json(predictions.leaderboard(matchParam(req), { limit: lim, userId: req.user?.id }));
  });

  api.get('/matches/:id/chat', (req, res) => res.json({ messages: chat.history(matchParam(req), { before: req.query.before, limit: req.query.limit }) }));
  api.post('/matches/:id/chat', auth.required, ah(async (req, res) => res.status(201).json({ message: await chat.post(req.user, matchParam(req), req.body || {}) })));

  api.post(
    '/matches/:id/ask',
    auth.optional,
    limit('ask', 60, 60_000, (r) => (r.user ? `u${r.user.id}` : `ip${r.ip}`)),
    ah(async (req, res) => {
      const id = matchParam(req);
      const q = req.body?.question;
      if (typeof q !== 'string' || !q.trim()) throw new HttpError(400, 'invalid_question', 'question is required');
      if (q.length > 300) throw new HttpError(400, 'invalid_question', 'question must be at most 300 characters');
      res.json(await ask(id, q));
    }),
  );

  api.post('/matches/:id/simulate', ...auth.role('admin'), ah(async (req, res) => res.json(await matches.control(matchParam(req), req.body || {}))));

  // Push (bonus)
  api.get('/push/public-key', (_req, res) => res.json({ publicKey: push.publicKey }));
  api.post('/push/subscribe', auth.optional, limit('push', 20, 60_000, (r) => r.ip), (req, res) => res.status(201).json(push.subscribe(req.user, req.body || {})));
  api.post('/push/unsubscribe', (req, res) => res.json(push.unsubscribe(req.body || {})));

  api.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'No such endpoint')));
  app.use('/api', api);

  // Web client (built by Vite) with SPA fallback.
  if (existsSync(join(config.webDist, 'index.html'))) {
    app.get('/sw.js', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(join(config.webDist, 'sw.js'));
    });
    app.use(express.static(config.webDist, { index: false, maxAge: '1h', setHeaders: (res, p) => /\/assets\//.test(p) && res.set('Cache-Control', 'public, max-age=31536000, immutable') }));
    app.get(/^\/(?!api\/|ws).*/, (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(join(config.webDist, 'index.html'));
    });
  }

  app.use(errorHandler(log));

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  hub = createHub({ server, db, bus, log, matchExists: matches.exists });

  return {
    app,
    server,
    db,
    bus,
    log,
    services: { matches, predictions, chat, ask, commentary, summaries, push, llm, auth },
    async close() {
      await matches.stopAll();
      commentary.stop();
      hub.close();
      rateLimiter.close();
      await new Promise((r) => server.close(() => r()));
      await bus.close();
      db.close();
    },
  };
}
