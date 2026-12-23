# Krikbuzz Live — Architecture

One Node service does everything: Express API + `ws` WebSockets + in-process match simulator + static serving of the built React client, backed by PostgreSQL via Prisma. This is a deliberate single-instance design for a competition demo; the scaling section at the end is explicit about what breaks first and how it would evolve.

## System diagram

```mermaid
flowchart TB
    subgraph Browser["Browser (React PWA, same-origin)"]
        UI[Scorecard / predictions / chat / Ask]
        WSC[WS client: since=lastSeq, dedupe by seq]
    end

    subgraph Server["Single Node service (Express + TypeScript)"]
        API[REST API /api/*]
        WS[WS hub /ws?matchId=&since=]
        SIM[Simulator: ball every ~2.5s]
        LOCK[Per-match lock]
        QUEUE[Async commentary queue]
        STATS[Grounded stats engine]
        MOD[Chat moderation: lexicon + LLM]
        STATIC[Static dist-client/]
    end

    subgraph AI["LLM providers (optional)"]
        GEM[Gemini fallback]
        GROQ[Groq primary]
        TPL[Deterministic template fallback]
    end

    DB[(PostgreSQL via Prisma)]

    UI -->|HTTPS JSON| API
    WSC <-->|WebSocket| WS
    UI --> STATIC
    SIM -->|generate ball under lock| LOCK
    LOCK -->|persist ball, assign seq| DB
    LOCK -->|broadcast after persist| WS
    API --> DB
    API --> STATS
    STATS --> DB
    API --> MOD
    MOD --> GEM
    QUEUE --> GEM
    GEM -.->|on failure| GROQ
    GROQ -.->|on failure| TPL
    QUEUE -->|attach commentary| DB
    LOCK -->|enqueue ball| QUEUE
```

Key property: **persist before broadcast**. A ball is written to Postgres (with its `seq`) before any client hears about it, so the database is always the replay source of truth and a crash never leaves clients ahead of storage.

## Frontend pages and routing

The React client is a hash-routed single-page app (no server route changes needed; Express serves the same `index.html` and the client reads `location.hash`). Thirteen pages share one live state store fed by the WebSocket: Home, Live, Scorecard, Commentary, Predictions, Fan zone, Ask AI, Teams, Stats, Fixtures, Points, Stories, About. Scorecard, Teams, Stats and Stories derive their tables and charts client-side from the same persisted ball list the feed uses, so every page agrees with the scoreboard. Fixtures and Points are clearly labelled simulated or illustrative demo content. The design is a light theme (cream background, white rounded cards, deep green and lime accents) in Poppins, with a sticky blurred header, a live score strip on every page, and a mobile bottom nav.


## Data model

Prisma schema (`prisma/schema.prisma`), PostgreSQL:

| Model | Purpose | Notable fields / constraints |
|-------|---------|------------------------------|
| `User` | Fans and admins | `email` unique, `passwordHash` (bcryptjs), `role` = `fan` \| `admin` |
| `Match` | A match (demo id `demo`) | `innings`, `cycle` (T20 loop counter), `target`, `status` |
| `Ball` | One delivery, the core event log | `seq` (monotonic per match, never resets across cycles), `cycle`, `innings`, `over` (1-based), `ballInOver` (legal-ball count *after* this delivery), `isLegal`, `batter`, `bowler`, `batterRuns`, `extraRuns`, `extraType` (`wide`/`noball`/`bye`/`legbye`), `totalRuns`, `isWicket`, `wicketType`, `commentary`, `commentarySource` (`llm`/`fallback`), `createdAt`. **Unique `(matchId, seq)`** |
| `Prediction` | One fan's bucket pick for one over | `cycle`, `innings`, `over`, `bucket` (`0-5`/`6-10`/`11+`), `awardedPoints` (null until settled), `status` (`pending`/`settled`/`void`). **Unique `(userId, matchId, cycle, innings, over)`** — one prediction per fan per over, enforced by the database, not just app code |
| `ChatMessage` | Accepted chat messages | `text`, `status`, `createdAt`; indexed `(matchId, createdAt)` |

Design notes:

- **Balls are an append-only event log.** Scoreboard, stats, commentary context, and replay are all derived from `Ball` rows ordered by `seq`. Nothing is updated in place except `commentary` being attached asynchronously.
- **Extras don't advance the over.** `ballInOver` counts legal deliveries only; a wide/no-ball is still a sequenced, persisted, broadcast ball with `isLegal=false`. Scoreboard overs therefore read correctly (e.g. `4.3` means 4 overs + 3 legal balls, however many wides happened).
- **`cycle` separates loop iterations** so predictions/stats for "innings 1, over 5" don't collide when the T20 simulation restarts, while `seq` keeps increasing forever so replay math never wraps.

## Sequence numbers and replay race-safety

The hard problem: a client reconnects with `since=N` while new balls are being generated. It must receive every ball with `seq > N`, in order, exactly covering the gap, then live balls — no misses, no reordering. (Duplicates are acceptable; see below.)

Mechanisms:

1. **Per-match lock.** Ball generation (simulator tick or admin `simulate`) runs under a per-match async mutex: read match state → generate delivery → assign `seq = lastSeq + 1` → persist → broadcast → release. Two balls for the same match can never interleave or share a `seq` (the unique `(matchId, seq)` constraint is the backstop).
2. **Subscribe-under-lock.** When a WS client connects with `since=N`, registration happens under the same per-match lock: the server snapshots the replay set (`balls where seq > N`, ascending) and adds the client to the live subscriber set atomically with respect to ball generation. A ball generated "during" connect is therefore either in the replay snapshot or delivered live after it — never neither, never out of order.
3. **Per-client `lastSentSeq`.** Each connection tracks the highest `seq` sent to it. Live broadcast skips any ball with `seq <= lastSentSeq` for that client, which closes the overlap window between replay and live delivery.
4. **At-least-once + client dedupe.** The contract is at-least-once, in-order per connection. The client keeps its own `lastSeq`, ignores `seq <= lastSeq`, and reconnects with `since=lastSeq` after any drop. This is simpler and safer than exactly-once machinery: a duplicate is harmless, a gap is not.
5. **REST replay parity.** `GET /api/matches/:id/balls?since=N` exposes the same primitive over HTTP for clients that prefer polling or need to backfill.

Failure case: if the server restarts, in-memory subscriber state is gone but balls are persisted; clients reconnect with their `lastSeq` and replay from Postgres. The simulator resumes from persisted match state and continues `seq` where it left off.

## Predictions: locking and settlement

- A prediction targets `(cycle, innings, over)` with a runs bucket: `0-5`, `6-10`, or `11+` (total runs in that over, extras included).
- **Locking:** a prediction is accepted only before the first ball of that over is bowled. The check is done against persisted ball state under the same per-match discipline as ball generation, so a prediction can't slip in after the over has started due to a race with the simulator tick. Late predictions are rejected, not silently voided.
- **One per fan per over** is enforced by the unique constraint; a second submission for the same over is rejected rather than overwriting (no changing your pick after seeing team news mid-over).
- **Scoring:** exact bucket = **10 points**; adjacent bucket (off by one, e.g. predicted `6-10`, actual `11+`) = **3 points**; otherwise **0**.
- **Settlement idempotency:** when an over completes (6 legal balls), pending predictions for that over are settled by computing actual over runs from `Ball` rows and writing `awardedPoints` + `status=settled` only where `status='pending'`. Re-running settlement (retry, restart, double-trigger) is a no-op for already-settled rows — points can never be awarded twice. Leaderboard is a sum over settled `awardedPoints`, so it is always consistent with the prediction rows.

## Chat: rate limiting and moderation

- **Rate limit:** 5 messages per 10 seconds per user, sliding window in process memory; excess → HTTP **429**. Honest scope: this is per-instance and resets on restart. It stops casual flooding in the demo; it is not a distributed abuse defence.
- **Moderation:** every message passes a deterministic **lexicon check first** (always on, no external dependency). If an LLM provider is configured and reachable, an LLM check runs additionally for context the lexicon misses (e.g. coded abuse). A flagged message → HTTP **422**, not persisted, not broadcast.
- **Honest degradation:** if the LLM is down or unconfigured, moderation is lexicon-only. The system never fails open to *no* moderation, and never blocks chat entirely because an AI provider is unavailable. The trade-off is stated plainly: lexicon-only catches less.
- Accepted messages are persisted (`ChatMessage`) and broadcast to the match's WS subscribers.

## AI commentary: async queue with fallback chain

Commentary must never delay the ball. The flow:

1. Ball is persisted and broadcast immediately (score first, words second).
2. The ball is enqueued on an in-process async queue; a worker generates commentary from the ball record + match context.
3. Provider chain: **Groq (`openai/gpt-oss-20b`) → Gemini (`gemini-3.5-flash-lite`) → deterministic template**. In production Groq free tier returns HTTP 429 under load, so Gemini serves most LLM lines; the template guarantees a line for every ball regardless. Each step has a timeout; any failure falls through. The template always succeeds, so every ball eventually gets a line.
4. Commentary is written back to `Ball.commentary` with `commentarySource` (`llm` or `fallback`) and pushed to clients as an update.

Because commentary is generated *from* the persisted ball, it can be stylistically wrong but is anchored to real facts (runs, wicket, batter/bowler). `commentarySource` makes provenance auditable instead of pretending every line is AI-written.

## Ask the Match: grounded stats, refusal over hallucination

The LLM is never asked "what happened in the match?" from memory. Instead:

1. **Facts first.** A deterministic stats engine computes the answerable facts from `Ball` rows: scores, top scorer, best bowler, run rate, required rate, wickets, boundaries, per-over breakdown, etc.
2. **Question routing.** The question is matched to a supported stat intent; the relevant computed facts are assembled.
3. **Constrained phrasing.** If an LLM is available, it only *phrases* the supplied facts into a sentence. If not, a template phrases them.
4. **Numeric validation.** Numbers in the generated answer are checked against the computed fact set; an answer containing a number that isn't in the facts is rejected and replaced with the template phrasing.
5. **Refusal.** Questions the data cannot support (predictions about the future, players not in the match, off-topic) get an explicit "I can't answer that from this match's data" instead of an invented answer.

This makes hallucination structurally difficult: the model has no facts of its own in the loop, and anything it invents numerically is caught before reaching the user.

## Auth and roles

- Signup/login return `{token, user}`; passwords hashed with bcryptjs, tokens are JWTs signed with `JWT_SECRET`.
- Roles `fan` and `admin` are checked **server-side on every protected route** (e.g. `POST /api/matches/:id/simulate` is admin-only; a fan token gets 403, no token gets 401). The UI hiding a button is cosmetic; the API is the enforcement point.

## Failure modes

| Failure | Behaviour |
|---------|-----------|
| LLM providers down / no keys | Template commentary, lexicon-only moderation, template-phrased Ask answers. Core match flow unaffected |
| Client disconnects mid-over | Reconnect with `since=lastSeq` → ordered replay, then live; dedupe by `seq` |
| Server restart | Balls/predictions/chat persisted; simulator resumes, `seq` continues; clients replay from DB |
| Database unavailable | API/health fail loudly rather than serving invented state; no balls are broadcast that weren't persisted |
| Duplicate prediction submit | Unique constraint rejects; original pick stands |
| Settlement re-run | No-op on settled rows (`status='pending'` guard) |
| Chat flood | 429 after 5/10s per user |
| Abusive chat | 422, not persisted/broadcast; lexicon still active if LLM down |
| Slow AI commentary | Ball already broadcast; commentary attaches when ready, template caps worst case |

## Trade-offs

- **Single service, same-origin frontend.** One deployable, no CORS in production, WS and API share auth. Cost: frontend and API scale together; fine at this size, wrong at large scale.
- **In-process simulator, lock, queue, rate limiter.** Simple, correct, and easy to reason about for one instance. Cost: none of it survives multi-instance deployment unchanged (see below).
- **Postgres as the event log** instead of a dedicated broker. Replay is a indexed range query on `(matchId, seq)`; at demo scale this is plenty and keeps one source of truth. Cost: ball writes + replay reads share the transactional DB.
- **At-least-once delivery** instead of exactly-once. Pushes a trivial dedupe (`seq <= lastSeq`) to the client and removes a whole class of server-side ack state.
- **Deterministic fallbacks everywhere AI is used.** The demo never depends on a third-party API being up or a key being funded. Cost: fallback commentary is plainer, lexicon moderation is narrower — both labelled honestly (`commentarySource`, docs).
- **Simulated match** instead of a real data feed. Guarantees a ball every ~2.5s for judges at any hour and exercises looping/replay continuously. Cost: no real-world data fidelity; the ingestion point (ball generation under lock) is where a real provider adapter would slot in.

## Scaling to 100k fans

What breaks first, in order:

1. **Single-process WebSocket fan-out.** One Node process holding 100k sockets and serialising every ball to all of them: memory per socket, event-loop time per broadcast, and a single point of failure. This is the first wall.
2. **In-memory per-instance state.** Chat rate limits, subscriber registry, commentary queue, and the simulator all assume one process. A second instance would double-simulate balls and split rate-limit/chat state.
3. **Postgres connection pressure.** Every API request + replay query through one Prisma pool; 100k fans polling leaderboard/snapshot would swamp it long before ball writes (1 write / 2.5s) matter.
4. **AI calls in the request path** (moderation, Ask phrasing) — provider latency/rate limits become user-facing.
5. **Uncached hot reads.** Leaderboard and match snapshot are identical for almost all readers but recomputed per request.

The path, step by step:

- **Horizontal WS tier:** multiple stateless API/WS instances behind a load balancer (sticky sessions not required if replay is DB-backed, which it already is — any instance can serve `since=N` replay).
- **Redis pub/sub (or NATS/Kafka) for ball/chat fan-out:** the single ball-writer publishes once; every WS instance forwards to its local sockets. Per-client `lastSentSeq` logic stays per-connection and unchanged.
- **Single-writer discipline:** simulator (or real feed ingester) becomes a leader-elected singleton (or a separate worker) so exactly one process assigns `seq`; the per-match lock becomes a distributed lock / DB advisory lock around seq assignment, with the unique `(matchId, seq)` constraint still as backstop.
- **Connection pooling:** PgBouncer (transaction mode) in front of Postgres; read replicas for replay/leaderboard/snapshot reads.
- **Caching:** CDN for the static client; short-TTL cache (Redis/in-process) for leaderboard and match snapshot, invalidated on ball/settlement; HTTP cache headers where safe.
- **Async AI workers:** commentary generation moves to a job queue (BullMQ/Redis or SQS) with worker autoscaling and provider rate-limit handling; moderation keeps a fast lexicon inline and moves LLM checks to a bounded-latency path with lexicon-only degradation under load.
- **Shared rate limiting:** Redis sliding-window counters for chat so limits hold across instances.
- **Backpressure:** per-socket send-buffer caps with slow-consumer disconnect (they can always reconnect and replay — that's what the seq design buys), plus ball-message coalescing for very slow clients.

The encouraging part: the core contracts survive scaling unchanged. `seq` + replay + dedupe, persist-before-broadcast, prediction locking/settlement idempotency, and facts-first Ask are the same design at 100 fans and 100k fans; what changes is where state lives (Redis/queue/replicas) and how many processes hold sockets.
