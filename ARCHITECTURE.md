# Architecture

How Krikbuzz Live is put together, why it is built this way, and what happens on every delivery. For setup, the API table and the requirement checklist, see [README.md](README.md). For load numbers and the 100k-fan plan, see [docs/SCALING.md](docs/SCALING.md).

## 1. System overview

```mermaid
flowchart LR
  subgraph Browser["Browser (React PWA)"]
    UI[Scoreboard · Feed · Predict · Chat · Ask]
    ENG1[shared/engine.js]
    SW[Service worker<br/>offline shell + scorecard, push]
  end

  subgraph Instance["Node instance (x1, or x2 with Redis)"]
    API[Express REST API]
    HUB[WebSocket hub<br/>/ws rooms per match]
    SIM[Simulator loop<br/>leader only]
    ENG2[shared/engine.js]
    SVC[Services: predictions · chat · moderation<br/>ask · commentary · summaries · push]
  end

  DB[(SQLite, WAL<br/>/data/krikbuzz.db)]
  BUS{{Bus: in-process<br/>or Redis pub/sub}}
  LLM[[Groq LLMs]]

  UI -- REST --> API
  UI <-- WebSocket --> HUB
  SIM --> ENG2
  SIM -- insert ball --> DB
  SIM -- publish --> BUS
  BUS -- subscribe --> HUB
  API --> SVC --> DB
  SVC -- publish chat / leaderboard / commentary --> BUS
  SVC -. off the live path .-> LLM
  HUB -- replay since seq --> DB
```

Everything runs from one Node process that serves the API, the WebSocket and the built web client on one port. Two optional pieces scale it: **Redis** (fan-out across instances, the leader lock and the shared rate limit) and an **LLM** (commentary, moderation, answers, summaries). Without either, every feature still works using deterministic fallbacks.

### Code map

| Path | Responsibility |
|---|---|
| [shared/engine.js](shared/engine.js) | Pure scoring reducer `applyBall(state, ball)`, used by server **and** browser |
| [server/src/cricket/simulator.js](server/src/cricket/simulator.js) | Decides the next delivery (outcome, bowler, dismissal). Never scores. |
| [server/src/services/matches.js](server/src/services/matches.js) | The ball loop: decide → apply → persist → publish → side effects; cycles; admin controls |
| [server/src/realtime/hub.js](server/src/realtime/hub.js) | WebSocket rooms, replay-then-live, dedupe, heartbeats, slow-consumer drop |
| [server/src/realtime/bus.js](server/src/realtime/bus.js) | `LocalBus` (EventEmitter) or `RedisBus` (pub/sub, leader lock, shared rate limit) |
| [server/src/services/predictions.js](server/src/services/predictions.js) | Lock, insert, score, void, leaderboard |
| [server/src/services/chat.js](server/src/services/chat.js), [moderation.js](server/src/services/moderation.js) | Rate limit → moderation → store → publish |
| [server/src/services/ask.js](server/src/services/ask.js), [facts.js](server/src/services/facts.js), [grounding.js](server/src/services/grounding.js) | Grounded Q&A |
| [server/src/services/commentary.js](server/src/services/commentary.js), [summaries.js](server/src/services/summaries.js), [llm.js](server/src/services/llm.js) | AI text with budgets, breakers and fallbacks |
| [server/src/auth.js](server/src/auth.js) | scrypt, JWT, role middleware, admin seeding |
| [web/src/lib/useMatch.js](web/src/lib/useMatch.js) | Client live state: snapshot, WebSocket, reconnect, resync |

## 2. Core design decisions

1. **One scoring engine.** The engine is a pure reducer over plain JSON state. The server uses it to produce the score inside every ball message; the browser uses the *same file* to rebuild the full scorecard from the ball stream. There is no second implementation to drift.
2. **Balls are the source of truth.** Every delivery is stored with a per-match, gap-free `seq` *before* it is published. Any state (scorecard, leaderboard, Ask facts) can be rebuilt from the stored balls, so restarts, failovers and reconnects lose nothing.
3. **The live path is short and fixed.** `decide → apply → insert → publish`. Everything slow or fallible (LLM calls, prediction scoring, push, summaries) runs afterwards, each in isolation.
4. **AI never has the last word on facts.** Code answers what it can. The LLM only sees facts from the DB, and a mechanical check rejects any output that contains a number those facts don't have.

## 3. Life of a ball

```mermaid
sequenceDiagram
  autonumber
  participant L as Simulator loop (leader)
  participant E as engine.applyBall
  participant D as SQLite
  participant B as Bus
  participant H as Hub (every instance)
  participant C as Fans
  participant S as Side effects

  L->>L: tryLead() (Redis lock, always true locally)
  L->>L: nextBall(state): outcome, bowler, dismissal
  L->>E: apply to state (score, overs, strike, innings end)
  L->>D: BEGIN IMMEDIATE · INSERT balls(match_id, seq, ...) · COMMIT
  L->>B: publish {type:"ball", seq, score, ...}
  B->>H: deliver
  H->>C: same serialized string to every socket in the room
  L->>S: commentary.enqueue · scoreOver (over end) · voidPending + summary (innings end) · push (wicket)
  S->>B: publish commentary / leaderboard / innings_summary
```

- **Interval:** `BALL_INTERVAL_MS` (2 s); admins can change it between 200 and 3000 ms. The loop is a `setTimeout` chain, so a slow tick never overlaps the next.
- **Cycles:** when a match ends, the next tick starts `cycle + 1` with a random team batting first. `seq` keeps increasing, so the demo match is one endless ordered stream and never pauses.
- **Failure handling:** if the insert fails (for example, another instance already wrote that `seq`), the in-memory state is rolled back and refreshed from the DB.

## 4. Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  matches ||--o{ match_cycles : plays
  matches ||--o{ balls : has
  matches ||--o{ predictions : on
  matches ||--o{ innings_summaries : has

  users {
    int id PK
    text email UK
    text name
    text password_hash
    text role
  }
  matches {
    text id PK
    text title
    json config
  }
  match_cycles {
    text match_id PK
    int cycle PK
    text batting_first
    text result
    int ended_at
  }
  balls {
    text match_id PK
    int seq PK
    int cycle
    int innings
    int over_no
    int ends_innings
    json data
    text commentary
    text commentary_source
  }
  predictions {
    int id PK
    text match_id
    int user_id
    int cycle
    int innings
    int over_no
    text bucket
    text status
    int actual_runs
    int points
  }
  chat_messages {
    int id PK
    text match_id
    int user_id
    text text
    int created_at
  }
  innings_summaries {
    text match_id PK
    int cycle PK
    int innings PK
    text summary
    json highlights
    text source
  }
```

Plus `push_subscriptions` (Web Push endpoints) and `settings` (generated JWT secret, VAPID keys, simulator pause/speed).

Constraints that carry correctness:

- `balls PRIMARY KEY (match_id, seq)`: a `seq` can never be written twice.
- `predictions UNIQUE (match_id, user_id, cycle, innings, over_no)`: one prediction per fan per over, enforced by the DB even under concurrent requests.
- `balls.data` stores the exact wire message, so replay sends byte-for-byte what live fans saw (with commentary merged in).

SQLite runs in WAL mode with a busy timeout, which lets two instances on one host share the file (G1). Startup retries the WAL switch, and generated secrets use "first writer wins", so instances booting together agree on one JWT secret and one set of VAPID keys.

## 5. Realtime and reconnect

`/ws?matchId=<id>&since=<seq>`. Only `type: "ball"` messages carry `seq`. Other types (`hello`, `live`, `commentary`, `chat`, `leaderboard`, `innings_summary`, `cycle`) don't, so ball ordering is easy to verify.

```mermaid
sequenceDiagram
  participant C as Client (lastSeq = 120)
  participant H as Hub
  participant D as SQLite
  C->>H: connect ?since=120
  H->>H: join room, replaying = true (live msgs now buffered)
  H->>C: hello {since:120, lastSeq:126}
  H->>D: SELECT ... WHERE seq > 120 ORDER BY seq (pages of 500)
  H->>C: balls 121..126 (replay:true)
  H->>H: flush buffer, skip seq <= 126
  H->>C: live
  Note over H,C: from here every ball is sent as it is published
```

**Server guarantees** ([hub.js](server/src/realtime/hub.js)):

- The client joins the room **before** the DB read, so no ball can fall between the replay and live.
- Per client `lastSeq`: any ball with `seq <= lastSeq` is skipped, giving exactly-once, in-order delivery.
- A `since` beyond the stored data (DB reset) is clamped. No `since` means live only.
- Heartbeat ping every 25 s; unresponsive sockets are terminated.
- A socket with more than 2 MB buffered is dropped. It reconnects and replays, so a slow phone can't build up memory on the server.
- Each message is serialized once and written to every socket.

**Client guarantees** ([useMatch.js](web/src/lib/useMatch.js)):

- Shows the cached snapshot immediately (offline PWA), then fetches `/api/matches/:id` (full engine state + `lastSeq`) and connects with `since=lastSeq`.
- Every ball goes through `applyBall`. Duplicates are ignored; a gap (`seq > lastSeq + 1`), an engine error or a server that is *behind* the client triggers a full resync.
- A new cycle starts a fresh state only from its first ball; anything else resyncs.
- Reconnect uses exponential backoff with jitter (0.5 s doubling, capped at 10 s), plus an immediate retry on the browser's `online` event. A 5 s ping watchdog closes a socket that has been silent for 15 s ("open but dead" mobile links).
- REST fallback: `GET /api/matches/:id/balls?since=<seq>` returns the same stream.

## 6. Predictions

```
POST /predictions {innings, over, bucket}
  validate: bucket in {0-5, 6-10, 11+}, innings 1|2, 0 <= over < maxOvers
  BEGIN IMMEDIATE                        <- the same write lock the ball insert takes
    locked if: the cycle has ended, OR any ball exists in this cycle with
               innings > I, or innings = I and (over_no >= O or ends_innings = 1)
    INSERT ... (UNIQUE violation -> 409 already_predicted)
  COMMIT
```

- **Locking is decided by data, not timers.** The over is closed the instant its first delivery (a wide counts) is stored. Because the check and the ball insert share one SQLite write lock, a prediction can never land after ball 1.
- **Scoring** (`onOverEnd`): one `UPDATE` per bucket gives 10 points for the actual bucket, 3 for the neighbouring one and 0 otherwise. Then the top 20 leaderboard is broadcast.
- **Voiding:** at an innings end, pending predictions for overs that will never be bowled become `void`. An admin reset voids the whole cycle.
- **Leaderboard:** sum of points, ties broken by exact hits, then by the earliest prediction, using standard competition ranking (1, 2, 2, 4).
- `over` is 0-based, the same as `ball.over`.

## 7. Chat

`POST /chat` runs: auth → **rate limit** (sliding window, 5 per 10 s per user; in memory, or a Redis sorted set across instances) → **moderation** → insert → publish.

The rate limit runs before moderation on purpose: blocked attempts count too, so nobody can use the chat box to drain the moderation model's quota.

Moderation has two layers ([moderation.js](server/src/services/moderation.js)):

1. **Local filter, always on.** It normalises leetspeak, letters split by dots or spaces, and repeated letters, then checks slurs, threats, profanity (English and Hinglish), and insults aimed at a person ("you idiot", but not "stupid shot").
2. **LLM classifier** (`gpt-oss-safeguard-20b` on Groq). The message is wrapped as untrusted data and the model replies with JSON `{allow, category}`. On timeout or error the decision falls back to the local filter alone (fail open), so chat stays available.

## 8. AI pipeline

### 8.1 LLM client ([llm.js](server/src/services/llm.js))

- One OpenAI-compatible client (Groq, Gemini's OpenAI endpoint or OpenRouter), chosen by which API key is set.
- **Per-feature models.** Groq's free tier is 100 requests/day *per model*, so each feature gets its own model and quota:

  | Feature | Groq model |
  |---|---|
  | Commentary | `qwen/qwen3.8-27b` |
  | Ask | `openai/gpt-oss-120b` |
  | Moderation | `openai/gpt-oss-safeguard-20b` |
  | Summary | `openai/gpt-oss-20b` |

- **Budgets** per feature: a rolling 24 h cap and a per-minute cap. Over budget means the deterministic fallback.
- **A circuit breaker per model:** 429 → pause for `Retry-After` (at least 30 s); 401/403/404 → 10 min; 3 failures in a row → 30 s.
- Hard timeout on every call. Reasoning models get extra token room and `reasoning_effort: low`.
- `complete()` never throws: it returns text or `null`, and every caller has a fallback.

### 8.2 The grounding check ([grounding.js](server/src/services/grounding.js))

The guardrail against invented stats is mechanical, not a prompt:

1. Collect every number reachable in the facts object (as raw, rounded-to-one-decimal and integer forms, plus numbers inside strings like `"102/3"` or `"12.3"`), plus numbers in the user's question.
2. Extract every number from the model's output: every digit run, even when glued to letters (`999th`, `4s`), plus number words (`six`, `twenty`).
3. If any output number is not in the allowed set, the output is discarded.

The same check guards commentary, Ask answers and innings summaries. It also catches subtle errors: one model wrote "in the 12th over" for ball 12.3, which is really the 13th over, and the line was rejected because 12 is not in the facts.

### 8.3 Ask the match ([ask.js](server/src/services/ask.js))

```
question
  ├─ out of scope (career, records, other matches, venue, weather, toss...) ─> refusal
  ├─ about the future ("who will win") ─> refusal + current situation from data
  ├─ deterministic intent matched (top scorer, best bowler, required rate, extras,
  │   partnership, last wicket, over N, a named player, ...) ─> code answer   [source: data]
  │     └─ broad keyword match on a long question ─> try LLM first, code answer as fallback
  └─ otherwise, if an LLM is available:
        facts JSON (built from stored balls) + <q>question</q> as untrusted input
        model must reply {"answerable": bool, "answer": "..."}
        answerable && grounding check passes ─> [source: ai]
        else ─> refusal                                                      [source: refusal]
```

Facts ([facts.js](server/src/services/facts.js)) are counted from the engine state: per innings score, overs, run rate, target and required rate, extras, full batting and bowling cards, fall of wickets, the current partnership and over-by-over runs, plus match leaders. Every answer carries `asOf.seq`, the ball it is correct to.

### 8.4 Commentary ([commentary.js](server/src/services/commentary.js))

- Runs off a queue *after* the ball is published, then sends `{type:"commentary", ballSeq, text, source}` and stores the line on the ball row (so replays include it).
- The model input is only that ball's facts: over, bowler, batter, runs, extras, wicket and score after the ball.
- Output must be one line and pass the grounding check; otherwise a template line is used. Every ball therefore gets exactly one line, and an LLM outage never leaves a gap.
- If the queue backs up (more than 3 pending), new balls go straight to templates so commentary never lags the feed.
- `LLM_COMMENTARY_MODE`:
  - `all`: an AI line for every ball.
  - `key` (default on Groq's free tier): AI lines for wickets, boundaries, over ends and innings ends while at least one fan is watching; templates otherwise.

### 8.5 Innings summary (G2)

At an innings end, code picks the three highlights: the top scorer, the best bowler and the most expensive over. The LLM may only re-word the draft, under the grounding check. The result is stored, broadcast as `innings_summary`, and shown at the top of the feed.

## 9. Auth and security

| Concern | Implementation |
|---|---|
| Passwords | scrypt (N=16384, r=8, p=1, 16-byte salt), timing-safe compare; unknown emails hash a dummy password so they cost the same time |
| Tokens | JWT HS256, 7-day expiry, issuer checked; secret from `JWT_SECRET` or generated once and stored in the DB |
| Roles | Read from the `users` row on **every** request, never from the token or the signup body (every signup is `fan`) |
| Admin | Seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD`; in production nothing is seeded without them |
| Abuse limits | login 20/min per IP+email · signup 200/10 min per IP · ask 60/min per user or IP · chat 5/10 s per user · push subscribe 20/min |
| HTTP | helmet with a strict CSP (`script-src 'self'`, `connect-src 'self' ws: wss:`), JSON bodies capped at 16 KB, WS frames capped at 16 KB |
| Prompt injection | User text goes to models inside tags as untrusted data, with an instruction to ignore embedded instructions; outputs are validated, never trusted |

## 10. Scale-out (G1)

```mermaid
flowchart LR
  LB[nginx / platform LB<br/>no sticky sessions] --> A[Instance A<br/>leader: bowls]
  LB --> B[Instance B<br/>follower]
  A -- publish match:demo --> R[(Redis)]
  R -- subscribe --> A
  R -- subscribe --> B
  A --- DB[(shared SQLite volume)]
  B --- DB
```

- **Leader lock:** `SET krikbuzz:leader:sim:demo <instance> NX PX ttl`, renewed each tick by compare-and-extend. TTL = max(2 × interval, 2.5 s).
  - **Graceful stop (SIGTERM):** the leader deletes the lock, so a follower bowls on its next tick. Measured gap: 1–2 s.
  - **Crash:** the lock expires within two ticks.
- **Followers:** `refresh()` applies any balls newer than they hold, so the new leader continues from the exact `seq`.
- **Publishing:** every instance publishes chat and leaderboard events to Redis and delivers through the same channel, including its own (no double send).
- **Rate limit:** a Lua script over a sorted set, so "5 per 10 s" holds across instances.
- **No stickiness needed:** any instance can serve any reconnect, because replay reads the shared DB.

## 11. Deployment

- One multi-stage Docker image: the web client is built with Vite, then a `node:24-alpine` runtime runs as the non-root `node` user, with a health check on `/api/health`.
- **Production (Railway):** one instance with a persistent volume at `/data` and variables `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `JWT_SECRET` and `GROQ_API_KEY`.
- **G1 locally:** `docker compose up` runs nginx, two app instances and Redis.
- **CI (GitHub Actions):**
  - unit and contract tests against a Redis service container;
  - web build;
  - boot the app and run the 50-client realtime check ([scripts/loadtest.js](scripts/loadtest.js)).

## 12. Trade-offs and next steps

| Choice | Why | Next |
|---|---|---|
| SQLite | No external DB to run; fine for one host and for G1's two instances | Postgres (same schema) once instances span hosts |
| Replay from the DB | Simple and always correct | An in-memory ring buffer of recent balls per hub, so reconnect storms don't hit the DB |
| A simulator, not a feed | The brief asks for one; a weighted outcome table exercises every scoring rule | An adapter that writes real feed events in the same ball format: nothing downstream changes |
| AI commentary on key balls | Fits the free LLM quota | `LLM_COMMENTARY_MODE=all` on a paid tier |
| Moderation fails open | Keeps chat available when the LLM is down; the local filter still applies | A queue for review, or fail closed for repeat offenders |
| The Redis "watching" signal counts the leader's own sockets | Good enough to save quota | Share watcher counts through Redis |
