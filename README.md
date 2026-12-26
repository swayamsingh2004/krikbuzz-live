# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed with AI commentary, over predictions with a live leaderboard, moderated fan chat, and "Ask the match", which answers from stored data and refuses what that data can't answer.

An always-live demo match (`demo`) is driven by a built-in ball simulator: one delivery every 2 s, looping forever.

**Live:** https://krikbuzz-production-3c2feba6.up.railway.app · WebSocket `wss://krikbuzz-production-3c2feba6.up.railway.app/ws?matchId=demo&since=0`

| Live | Predict | Chat | Ask |
|---|---|---|---|
| ![Live feed](docs/screenshots/m-live.png) | ![Predict](docs/screenshots/m-predict.png) | ![Chat with moderation](docs/screenshots/m-chat.png) | ![Ask the match](docs/screenshots/m-ask.png) |

Offline (PWA), the last scorecard is served from cache:

![Offline scorecard](docs/screenshots/d-offline.png)

---

## Quick start

Requires **Node 22.13+** (uses the built-in `node:sqlite`, so there is no native build step).

```bash
npm install
npm run build          # builds the web client into web/dist
npm start              # http://localhost:8080
```

- Admin login in development: `admin@krikbuzz.local` / `admin12345`. In production, set `ADMIN_EMAIL` and `ADMIN_PASSWORD`; without them no admin is created.
- No LLM key is needed to run. Add one of `GROQ_API_KEY`, `GEMINI_API_KEY` or `OPENROUTER_API_KEY` to `.env` (see [.env.example](.env.example)) to switch on AI commentary, AI moderation and AI answers for open-ended questions.
- For frontend development with hot reload, run `npm run dev` (API on :8080) and `npm run dev:web` (Vite on :5173, which proxies `/api` and `/ws`).

```bash
npm test                                         # unit + contract tests
TEST_REDIS_URL=redis://localhost:6379 npm test   # + the Redis scale-out test
npm run loadtest -- http://localhost:8080 50 20  # 50 WS clients, latency + reconnect replay
docker compose up --build                        # G1: 2 instances + Redis + nginx on :8080
```

G1 without Docker (two instances, one Redis, one shared DB file):

```bash
REDIS_URL=redis://localhost:6379 INSTANCE_ID=a PORT=8101 npm start
REDIS_URL=redis://localhost:6379 INSTANCE_ID=b PORT=8102 npm start
npm run g1-check -- http://localhost:8101 http://localhost:8102
```

---

## Required contract

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/api/health` | | `{ "status": "ok" }` |
| POST | `/api/auth/signup` `{email,password,name}` | | `201 { token, user }` |
| POST | `/api/auth/login` `{email,password}` | | `{ token, user }` |
| GET | `/api/auth/me` | Bearer | `{ user }` |
| GET | `/api/matches` | | `{ matches: [...] }` |
| GET | `/api/matches/:id` | | `{ match, state, lastSeq, predictionWindow, summaries, recentBalls }` |
| GET | `/api/matches/:id/balls?since=<seq>` | | `{ balls: [...] }`: every ball with `seq > since`, in order |
| POST | `/api/matches/:id/predictions` `{innings, over, bucket}` | Bearer | `201 { prediction }`; `409 already_predicted` / `409 prediction_locked`; `400` on bad input |
| GET | `/api/matches/:id/predictions/me` | Bearer | `{ predictions }` |
| GET | `/api/matches/:id/leaderboard` | optional | `{ leaderboard: [{rank,userId,name,points,exact,predictions}], me, total }` |
| GET | `/api/matches/:id/chat` | | `{ messages }` |
| POST | `/api/matches/:id/chat` `{text}` | Bearer | `201 { message }`; `429` over 5 per 10 s; `422 message_blocked` |
| POST | `/api/matches/:id/ask` `{question}` | optional | `{ answer, source: "data" \| "ai" \| "refusal", asOf }` |
| POST | `/api/matches/:id/simulate` | **admin** | `401` no token, `403` fan. Body `{action}`: `ball` (with optional `count` and forced `outcome`), `pause`, `resume`, `speed`, `reset` |
| GET | `/api/push/public-key`, POST `/api/push/subscribe`, `/api/push/unsubscribe` | optional | Web Push (bonus) |

**Conventions.** `innings` is 1 or 2. `over` is the **0-based** over index, the same number as `ball.over` (a ball shown as `12.3` has `over: 12`). The UI labels it "Over 13". `bucket` is one of `0-5`, `6-10`, `11+`.

### WebSocket: `/ws?matchId=<id>&since=<seq>`

Every ball is one JSON message with `"type": "ball"` and an increasing, gap-free integer `seq`:

```json
{ "type": "ball", "matchId": "demo", "seq": 412, "cycle": 2, "innings": 1, "over": 12, "ball": 3,
  "batter": "Kabir Rao", "nonStriker": "Arjun Mehra", "bowler": "Suraj Poojary",
  "runsBat": 4, "extras": { "type": null, "runs": 0 }, "wicket": null, "legal": true, "label": "4",
  "score": { "runs": 102, "wickets": 3, "legalBalls": 75, "overs": "12.3", "runRate": 8.16, "target": null },
  "endsOver": false, "endsInnings": false, "endsMatch": false, "ts": 1798061011746, "commentary": null }
```

Other message types never carry `seq`, so a client can check ball order without filtering:

| type | when |
|---|---|
| `hello` | on connect: `{ since, lastSeq }` |
| `live` | the replay is done and live balls follow |
| `commentary` | `{ ballSeq, text, source }`, sent shortly after its ball |
| `leaderboard` | after every over is scored |
| `chat` | `{ message }` |
| `innings_summary` | G2: `{ summary, highlights[3] }` |
| `cycle` | an admin reset started a new match |

The client may send `{"type":"ping"}` (the server answers `pong`) or `{"type":"resume","since":N}`. Add `&types=ball` to receive only balls.

---

## How it is built

Full design, diagrams and data flow: **[ARCHITECTURE.md](ARCHITECTURE.md)**.

```
        ┌──────────── web (React PWA) ────────────┐
        │ shared/engine.js applies every ball      │
        │ reconnect: /ws?since=<lastSeq>           │
        └───────┬───────────────────────▲──────────┘
         REST   │                       │  WebSocket
        ┌───────▼───────────────────────┴──────────┐
        │ Express API          WS hub (rooms)       │  × N instances
        │ auth · predictions · chat · ask           │
        │        ▲ subscribe            ▲ publish   │
        └────────┼──────────────────────┼───────────┘
                 │   bus: in-process  or  Redis pub/sub (G1)
        ┌────────┴───────────┐   ┌──────┴─────────────────────────┐
        │ SQLite (WAL)        │◄──│ simulator loop (leader only)   │
        │ users balls preds   │   │ decide → apply → persist(seq)  │
        │ chat summaries push │   │ → publish → side effects       │
        └────────────────────┘   └──────┬─────────────────────────┘
                                         │ async, off the live path
                          commentary · prediction scoring · push · innings summary
                                         │
                                  LLM (Groq / Gemini / OpenRouter)
```

- **One scoring engine** ([shared/engine.js](shared/engine.js)) is a pure reducer used by both the server and the browser. The scoreboard is never computed in two places, so it can't disagree with itself. Overs count legal balls only; wides and no-balls add runs and extras but not balls; byes and leg byes go to the team, not the batter or bowler; strike rotates on runs run and at the end of an over; innings end at 10 wickets, at the overs limit, or when the target is reached.
- **Balls are the source of truth.** Each delivery is stored with its `seq` before it is published. The live state is rebuilt by replaying the current cycle's balls through the engine, so a restart (or a new leader) loses nothing and never renumbers.
- **The live path is short and fixed:** decide → apply → insert → publish. Commentary, prediction scoring, push and summaries all run afterwards, each isolated, so none of them can delay or break a ball.
- **The demo match loops as "cycles".** When a match ends, the next tick starts a new one (`cycle + 1`) while `seq` keeps increasing, so there is never a pause longer than one ball interval.

### Requirement map

| | Where | Notes |
|---|---|---|
| **M1** Auth and roles | [server/src/auth.js](server/src/auth.js) | scrypt hashes, HS256 JWT (7 d). The role is read from the DB on every request, never from the token or the signup body. Admin is seeded from env. Login is rate-limited; unknown emails cost the same time as wrong passwords. |
| **M2** Live feed | [shared/engine.js](shared/engine.js), [services/matches.js](server/src/services/matches.js) | `(match_id, seq)` is the primary key. The score snapshot in every ball is correct to that ball (tested by replaying). |
| **M3** Realtime | [realtime/hub.js](server/src/realtime/hub.js) | Each message is serialized once per ball and written to every socket. Replay-then-live with buffering and seq dedupe (below). Heartbeats drop dead links; slow consumers are dropped and replay on reconnect. |
| **M4** Predictions | [services/predictions.js](server/src/services/predictions.js) | Locking is a DB check inside the same `BEGIN IMMEDIATE` lock the ball insert takes. `UNIQUE(match, user, cycle, innings, over)` gives one prediction per fan per over, even under concurrency (tested with 8 parallel requests). Scored when the over ends: 10 exact, 3 for the neighbouring bucket. Overs never bowled are voided. |
| **M5** Chat | [services/chat.js](server/src/services/chat.js), [moderation.js](server/src/services/moderation.js) | Sliding-window limit of 5 per 10 s (in memory, or Redis when scaled out), checked *before* moderation. Local filter for English and Hinglish abuse that undoes obfuscation (`f.u.c.k`, `b1tch`, `chuuutiya`), then an LLM classifier when configured. Blocked messages get `422`. |
| **M6a** Commentary | [services/commentary.js](server/src/services/commentary.js) | The LLM sees only that ball's JSON. Its output must pass the number check; otherwise (or on timeout or rate limit) a template line is used. Every ball gets exactly one line. On Groq's free tier (100 requests/day per model) the AI line is spent on wickets, boundaries and over ends while someone is watching (`LLM_COMMENTARY_MODE=key`); with a bigger quota, `all` gives every ball an AI line. |
| **M6b** Ask the match | [services/ask.js](server/src/services/ask.js), [facts.js](server/src/services/facts.js), [grounding.js](server/src/services/grounding.js) | See "How the AI is stopped from inventing stats". |
| **M7** Product quality | [web/src](web/src) | Mobile-first with a two-column desktop layout. Skeleton loading, empty and error states, offline banner. Arrow-key tabs with ARIA roles, native `<dialog>` sign-in, labelled form controls, an `aria-live` announcer for wickets and boundaries, a `role="log"` chat, visible focus rings, `prefers-reduced-motion`. |
| **G1** 2 instances + Redis | [realtime/bus.js](server/src/realtime/bus.js), [docker-compose.yml](docker-compose.yml) | Redis pub/sub fan-out, a leader lock so exactly one instance bowls (released on graceful shutdown, so the handover takes one tick; after a crash, the lock expires in two ticks), and a shared rate limit. Verified: cross-instance balls and chat, shared limit, failover with contiguous `seq`. |
| **G2** Innings summary | [services/summaries.js](server/src/services/summaries.js) | Code picks the 3 highlights (top scorer, best bowler, most expensive over); the LLM may only re-word them, under the same number check. |
| **Bonus** | [web/public/sw.js](web/public/sw.js), [push.js](server/src/services/push.js), [Ask.jsx](web/src/components/Ask.jsx) | Installable PWA with an offline scorecard. Web Push for wickets (VAPID keys auto-generated). Voice "Ask the match" (speech in, spoken answer out). |

---

## Walkthrough answers

### 1. How does a reconnecting fan get missed balls?

1. Every ball is written to the DB with its `seq` **before** it is published, so anything a fan could have missed is already stored.
2. The client always knows the last `seq` it applied and reconnects to `/ws?matchId=demo&since=<lastSeq>`. It retries with exponential backoff and jitter, and immediately on the browser's `online` event. A ping watchdog catches "open but dead" mobile sockets.
3. The hub adds the socket to the match room **first**, then reads `seq > since` from the DB in pages and sends it in order. Live balls that arrive meanwhile are buffered. After the replay the buffer is flushed, skipping any `seq` already sent, and a `live` marker follows. Result: every missed ball, in order, exactly once, then live ones.
4. The client drops anything with `seq <= lastSeq`. If it ever sees a gap (`seq > lastSeq + 1`) or a ball the engine rejects, it refetches the snapshot and reconnects. It replays balls through the same engine as the server, so the scorecard is correct to the ball.
5. No socket at all? `GET /api/matches/:id/balls?since=<seq>` gives the same stream over REST, and the PWA shows the last cached scorecard while offline.

Covered by `contract.test.js` (replay order, reconnect without gaps or duplicates) and `scripts/loadtest.js` (drops 10 of 50 clients and checks each resumes at `lastSeq + 1`).

### 2. How do you stop the AI from inventing stats?

There are three layers, and the important ones don't rely on the model behaving:

1. **Scope guard.** Questions about careers, records, other matches, the future, venue or weather are refused before anything else runs: "I can only answer from this match's ball-by-ball data…".
2. **Code answers the common questions.** Top scorer, best bowler, score, run rate, required rate, partnership, extras, last wicket, a given over, a named player's figures and more are computed from the stored balls. No LLM is involved, so nothing can be hallucinated. These answers say `source: "data"`.
3. **The LLM only sees facts, and its output is checked mechanically.** Anything else goes to the LLM with a facts JSON built from the DB (scorecards, over-by-over, fall of wickets). It must reply `{answerable, answer}`. Then [grounding.js](server/src/services/grounding.js) extracts **every number** in the answer (digits, number words, even `999th`) and rejects the answer if any number isn't in the facts or the question. A failed check means a refusal, never a guess.

The same number check guards AI commentary (input: one ball's JSON) and innings summaries. A fake-LLM test suite ([llm-grounding.test.js](server/test/llm-grounding.test.js)) proves that invented numbers are discarded.

### 3. What breaks first at 100,000 fans?

Short version (details and numbers in [docs/SCALING.md](docs/SCALING.md)):

1. **One Node process's socket fan-out.** Locally, one instance handled 2,000 sockets at p99 39 ms per ball. At 100k, a single event loop would need roughly 50k socket writes per second (one write per fan every 2 s), plus TLS and heartbeats, and that saturates it. Fix: more instances behind the Redis bus (already built), ~10–20k sockets each, and a gateway tier.
2. **Reconnect storms.** A mobile network blip makes tens of thousands of clients replay from the DB at the same moment. Fix: serve replays from an in-memory ring buffer of recent balls per match (the DB only for older history), plus the jittered backoff the client already uses.
3. **SQLite as a shared writer.** Fine for one host; past that, move to Postgres (same schema) with a single writer for balls.
4. **Redis pub/sub as one channel.** It can be sharded by match, or replaced with NATS or Redis Streams.
5. **The LLM.** Groq's free tier is 100 requests per day per model. Each feature uses its own model with its own daily and per-minute budget and its own circuit breaker, so they degrade to templates or code answers instead of failing. Ask is deterministic-first, so most questions never reach the LLM.

---

## Configuration

| Variable | Default | |
|---|---|---|
| `PORT` | `8080` | |
| `DB_PATH` | `./data/krikbuzz.db` | SQLite file (`:memory:` in tests) |
| `JWT_SECRET` | generated, stored in DB | set it in production |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | dev defaults | required in production |
| `GROQ_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | | any one enables the LLM; `LLM_MODEL`, `LLM_BASE_URL`, `LLM_TIMEOUT_MS` override it |
| `LLM_MODEL_COMMENTARY` / `_ASK` / `_MODERATION` / `_SUMMARY` | Groq: qwen3.8-27b / gpt-oss-120b / gpt-oss-safeguard-20b / gpt-oss-20b | one model per feature, so each feature has its own free quota |
| `LLM_DAILY_<FEATURE>` | `95` on Groq | rolling 24 h budget per feature; over budget means the deterministic fallback |
| `LLM_COMMENTARY_MODE` | `key` on Groq, else `all` | `key`: AI lines on wickets, boundaries and over ends while watched; `all`: every ball |
| `BALL_INTERVAL_MS` | `2000` | must stay ≤ 3000 |
| `DEMO_OVERS` | `20` | overs per side |
| `REDIS_URL` | | enables G1 scale-out |
| `CHAT_RATE_MAX` / `CHAT_RATE_WINDOW_MS` | `5` / `10000` | |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated, stored in DB | Web Push |

## Deploying

The app is a single Docker image ([Dockerfile](Dockerfile)) serving the API, the WebSocket and the built web client on one port. Any host that runs a container with a persistent volume at `/data` works: Railway, Fly.io, Render (with a disk), or a VM. Set `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `JWT_SECRET` and optionally an LLM key. The host must allow WebSocket upgrades on the same origin (all of the above do). For G1, run `docker compose up` on a VM, or point two instances at the same Redis and volume.

## Project layout

```
shared/engine.js          scoring engine shared by server and client
server/src/
  app.js                  composition root (HTTP + WS)
  auth.js db.js config.js
  cricket/                teams, ball simulator
  realtime/               bus (local/Redis), WebSocket hub
  services/               matches, predictions, chat, moderation, ask, facts,
                          grounding, commentary, summaries, llm, push
server/test/              node:test unit + contract tests
web/src/                  React client (components/, lib/useMatch.js, sw.js in public/)
scripts/                  loadtest.js, g1-check.js
```

## Known trade-offs

- SQLite keeps the project zero-dependency and works for one host (and for G1's two instances on one host). Many hosts need Postgres.
- The simulator chooses outcomes from weighted tables. It is realistic enough to exercise every scoring rule, not a cricket model.
- The local moderation list is a floor. Subtle abuse is caught only when an LLM key is configured, and if the LLM is down, chat fails open to the local filter so it stays available.
- Without an LLM key, open-ended questions get an honest refusal rather than an AI answer.
