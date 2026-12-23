# Krikbuzz Live

Live cricket match centre: ball-by-ball WebSocket feed with reconnect replay, per-over predictions with a leaderboard, moderated realtime chat, AI commentary on every ball, and a grounded "Ask the Match" Q&A — in one Node service.

- **Live:** https://krikbuzz-live-dvl6.onrender.com
- **GitHub:** https://github.com/Ansh-vibe/krikbuzz-live
- **Demo logins:** `fan@krikbuzz.live` / `Fan@12345` (fan) · `admin@krikbuzz.live` / `Admin@12345` (admin)

> The demo match (id `demo`) is simulated: a new ball is generated roughly every 2.5 seconds, looping through T20 cycles forever. Sequence numbers (`seq`) increase monotonically across cycles and never reset, so reconnect/replay logic is exercised continuously. This is simulated data, not a real match feed.

## Submission description (3 lines, ≤600 chars)

```
Krikbuzz Live is a real-time cricket match centre: a simulated T20 feed streams sequenced balls over WebSockets with gap-free reconnect replay, while fans predict each over's runs, chat under AI moderation, and climb a live leaderboard.
Every ball gets async AI commentary (Groq → Gemini → template fallback), and Ask the Match answers only from computed match facts, refusing what the data cannot support.
One Node/Express + PostgreSQL service serves the React PWA same-origin; it deploys via Render blueprint or Docker.
```

## Pages (light new-gen UI, Poppins)

Hash-routed single-page app, 13 pages, live score strip on every page, mobile bottom nav:

| Page | Route | What it shows |
|---|---|---|
| Home | `#/` | Hero, live score card, feature cards, FAQ |
| Live | `#/live` | Big scoreboard, this-over chips, predictions, chat and Ask previews |
| Scorecard | `#/scorecard` | Batting and bowling tables, fall of wickets, extras — derived from stored balls |
| Commentary | `#/commentary` | Full ball feed with AI or match-desk source badges and filters |
| Predictions | `#/predictions` | Bucket picker, my predictions, full leaderboard, scoring explainer |
| Fan zone | `#/fanzone` | Moderated realtime chat and house rules |
| Ask AI | `#/ask` | Grounded Ask the Match with suggestions and voice input |
| Teams | `#/teams` | Top scorer and wicket taker cards derived live |
| Stats | `#/stats` | Runs per over chart, phase split, boundary and dot ball percentages, scoring worm |
| Fixtures | `#/fixtures` | Live match card plus clearly labelled simulated demo schedule |
| Points | `#/points` | Clearly labelled illustrative points table and NRR explainer |
| Stories | `#/stories` | Innings summary, wicket and six moments, AI commentary highlights |
| About | `#/about` | How it works, tech stack, honest limitations, FAQ |


## Features

| ID | Feature | Status |
|----|---------|--------|
| M1 | Auth (JWT + bcryptjs), fan/admin roles enforced server-side | Implemented |
| M2 | Sequenced, persisted balls; correct scoreboard (only legal balls advance the over) | Implemented |
| M3 | WebSocket fan-out, reconnect replay in order before live balls, client dedupe by `seq` | Implemented |
| M4 | Predictions: one per fan per over, locked before the over starts, 10/3/0 scoring, leaderboard | Implemented |
| M5 | Realtime chat, 5 messages / 10s rate limit (HTTP 429), moderation (lexicon + LLM, HTTP 422) | Implemented |
| M6 | Async AI commentary per ball with fallback chain; grounded Ask the Match | Implemented |
| M7 | Responsive mobile UI, loading/empty/error states, accessibility basics | Implemented |
| Bonus | PWA (installable, offline scorecard shell) | Implemented |
| Bonus | Voice Ask the Match (browser speech recognition, where supported) | Implemented |
| G2 | Innings summary with 3 data-generated highlights (in match snapshot) | Implemented |
| Bonus | Push notifications for wickets / Redis multi-instance (G1) | Not implemented — design documented in [ARCHITECTURE.md](ARCHITECTURE.md) |

"Implemented" means the code path exists in this repo; see the test-results section below for what was actually verified, and Limitations for honest caveats.

## Stack

- **Server:** Node.js ≥20, Express 4, TypeScript, `ws` WebSockets, Zod validation, Helmet, CORS
- **Database:** PostgreSQL via Prisma 6 (migrations in `prisma/migrations/`)
- **Auth:** JWT (`jsonwebtoken`) + `bcryptjs` password hashing
- **Client:** React 19 + Vite, built to `dist-client/` and served same-origin by Express (no separate frontend host, no CORS in production)
- **AI:** Groq `openai/gpt-oss-20b` (primary) → Google Gemini `gemini-3.5-flash-lite` (fallback) → deterministic template (final fallback). In production Groq free tier rate-limits (HTTP 429), so Gemini serves most LLM commentary; every ball still gets a line via the template if both providers fail. The app works with **no** AI keys: commentary, moderation assist, and Ask phrasing degrade to deterministic behaviour.
- **Tests:** Vitest + Supertest

## Local setup

Prerequisites: Node ≥20, npm, and a PostgreSQL database.

**Local Postgres note:** if you don't have Postgres installed, the quickest option is Docker:

```bash
docker run -d --name krikbuzz-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=krikbuzz -p 5432:5432 postgres:16
# DATABASE_URL=postgresql://postgres:postgres@localhost:5432/krikbuzz
```

Or use any hosted Postgres (Render, Neon, Supabase) and paste its connection string as `DATABASE_URL`. Tests need a **separate** test database (they write data) — create e.g. `krikbuzz_test` and point `DATABASE_URL` at it when running tests.

```bash
git clone https://github.com/Ansh-vibe/krikbuzz-live
cd krikbuzz-live
npm ci
cp .env.example .env   # then fill in DATABASE_URL and JWT_SECRET at minimum
npm run db:deploy      # apply Prisma migrations
npm run db:seed        # seed demo match + fan/admin users
npm run build          # prisma generate + tsc (server) + vite build (client)
npm start              # node dist/server.js → http://localhost:3000
```

For development with hot reload: `npm run dev` (API on :3000) and `npm run dev:client` (Vite on :5173, proxies `/api` and `/ws`).

Open http://localhost:3000, log in with a demo account above, and watch the demo match. Balls arrive every ~2.5s.

## Environment variables

| Variable | Required | Default / example | Purpose |
|----------|----------|-------------------|---------|
| `DATABASE_URL` | Yes | `postgresql://postgres:postgres@localhost:5432/krikbuzz` | PostgreSQL connection string (Prisma) |
| `PORT` | No | `3000` | HTTP/WebSocket listen port |
| `JWT_SECRET` | Yes (prod) | long random string | Signs auth tokens. Never commit a real value |
| `ADMIN_EMAIL` | No | `admin@krikbuzz.live` | Seeded admin login |
| `ADMIN_PASSWORD` | No | `Admin@12345` | Seeded admin password (change in prod) |
| `FAN_EMAIL` | No | `fan@krikbuzz.live` | Seeded fan login |
| `FAN_PASSWORD` | No | `Fan@12345` | Seeded fan password (change in prod) |
| `GEMINI_API_KEY` | No | — | Primary LLM (commentary/moderation/ask phrasing) |
| `GROQ_API_KEY` | No | — | Primary LLM (commentary, moderation assist, Ask phrasing) |
| `GEMINI_API_KEY` | No | — | Fallback LLM if Groq is unavailable or rate-limited |
| `SIMULATOR_ENABLED` | No | `true` | Run the demo-match ball simulator |
| `SIMULATOR_INTERVAL_MS` | No | `2500` | Milliseconds between simulated balls |
| `CORS_ORIGINS` | No | same-origin only | Comma-separated allowed origins for cross-origin API use |

## Scripts

| Command | What it does |
|---------|--------------|
| `npm run build` | `prisma generate` + TypeScript server build + Vite client build |
| `npm start` | `node dist/server.js` |
| `npm test` | Vitest suite (needs `DATABASE_URL` pointing at a **test** database, migrated) |
| `npm run typecheck` | Type-check server + client |
| `npm run db:deploy` | `prisma migrate deploy` (apply migrations) |
| `npm run db:seed` | Seed demo match + fan/admin users |
| `npm run smoke` | Smoke checks against `BASE_URL` (default `http://localhost:3000`) |
| `npm run loadtest` | WebSocket fan-out latency measurement (`BASE_URL`, `CLIENTS`, default 50) |

## Tests

```bash
# one-time: create a test database, then
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/krikbuzz_test npm run db:deploy
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/krikbuzz_test npm test
npm run typecheck
BASE_URL=http://localhost:3000 npm run smoke      # against a running server
BASE_URL=http://localhost:3000 CLIENTS=50 npm run loadtest
```

### Test results

<!-- Measured locally on 22 Dec 2026 against local PostgreSQL 16. -->

Measured locally on 22 Dec 2026 (Node 24, local PostgreSQL 16):

- `npm test` — **26 passed, 0 failed** (14 unit + 12 integration/WebSocket/contract, isolated test DB).
- `npm run build` — passes (Prisma generate + `tsc` server + Vite client); `npm run typecheck` passes for server and client.
- `BASE_URL=http://localhost:3100 node scripts/smoke.mjs` against the production build — **10/10 checks passed** (health, matches, snapshot, balls?since, signup, login, prediction 401, simulate-as-fan 403, ask, WS replay ordered).
- `BASE_URL=http://localhost:3100 CLIENTS=50 node scripts/loadtest.mjs` — **50/50 clients received the next ball**; latency receipt−createdAt min 16ms, p50 17ms, p95 18ms, max 18ms; receipt spread across clients 2ms. Localhost numbers. Live re-run 22 Dec 2026 against the Render URL: **50/50 clients connected, 0 errors, all 50 received the same live ball, receipt spread across clients 38ms** (absolute latency not quoted: server/client clock skew).

## API examples

Base URL below is `http://localhost:3000`; substitute the live URL when deployed.

```bash
# Health
curl http://localhost:3000/api/health
# {"status":"ok"}

# Sign up / log in → {token, user}
curl -X POST http://localhost:3000/api/auth/signup \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"secret123","name":"You"}'

TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"fan@krikbuzz.live","password":"Fan@12345"}' | jq -r .token)

# Matches + demo snapshot
curl http://localhost:3000/api/matches
curl http://localhost:3000/api/matches/demo

# Balls after a sequence number (ascending, seq > since) — the replay primitive
curl 'http://localhost:3000/api/matches/demo/balls?since=0'

# Predict next over's runs bucket: "0-5" | "6-10" | "11+" (auth; locks when the over starts)
curl -X POST http://localhost:3000/api/matches/demo/predictions \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"innings":1,"over":5,"bucket":"6-10"}'

# Leaderboard
curl http://localhost:3000/api/matches/demo/leaderboard

# Chat (auth; 5 per 10s → 429; moderated → 422)
curl -X POST http://localhost:3000/api/matches/demo/chat \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"What a shot!"}'

# Ask the Match (grounded in computed stats; refuses unsupported questions)
curl -X POST http://localhost:3000/api/matches/demo/ask \
  -H 'Content-Type: application/json' \
  -d '{"question":"Who is the top scorer so far?"}'
# {"answer":"..."}

# Admin only: trigger a simulated ball immediately (fan token → 403)
curl -X POST http://localhost:3000/api/matches/demo/simulate \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

### WebSocket replay example

Connect with the last `seq` you have seen; the server replays every missed ball in order, then streams live balls. Reconnect with your updated `since` after any drop — delivery is at-least-once, so dedupe by `seq` on the client.

```js
let lastSeq = 0;
function connect() {
  const ws = new WebSocket(`ws://localhost:3000/ws?matchId=demo&since=${lastSeq}`);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'ball') {
      if (msg.seq <= lastSeq) return;      // dedupe (at-least-once delivery)
      lastSeq = msg.seq;
      console.log('ball', msg.seq, msg);
    }
  };
  ws.onclose = () => setTimeout(connect, 1000); // reconnect → server replays from lastSeq
}
connect();
```

## Deployment

### Render + Neon (actual production deployment)

Production runs as one Render free web service (Singapore) serving the API, WebSocket hub and built React client same-origin, backed by a Neon free PostgreSQL database (chosen because Render free Postgres expires before the 31 Jan retention date):

1. Create a Neon Postgres project; copy its direct connection string.
2. In Render: **New → Web Service**, select this repo, branch `main`, Free instance.
3. Build command: `npm install --include=dev && npm run build` (dev deps are needed for `tsc`/Vite; `NODE_ENV=production` would otherwise skip them). Start command: `npx prisma migrate deploy && npm start`. Health check path: `/api/health`.
4. Environment: `DATABASE_URL` (Neon direct string, `sslmode=require`), `JWT_SECRET`, `NODE_ENV=production`, `SIMULATOR_ENABLED=true`, `SIMULATOR_INTERVAL_MS=2500`, `ADMIN_EMAIL`/`ADMIN_PASSWORD`, `FAN_EMAIL`/`FAN_PASSWORD`, `GROQ_API_KEY`. The server auto-seeds the demo match and demo logins on boot — no shell seed step.
5. `render.yaml` in the repo root mirrors these settings for blueprint deploys.

**Free-tier caveat:** Render free web services sleep after ~15 minutes without inbound traffic (simulator pauses; `seq` continues on wake). A keep-alive ping to `/api/health` every 10 minutes keeps the demo live until 31 Jan 2027 within the free instance-hours budget.

### Docker

```bash
docker build -t krikbuzz-live .
docker run -p 3000:3000 \
  -e DATABASE_URL=postgresql://user:pass@host:5432/krikbuzz \
  -e JWT_SECRET=change-me \
  krikbuzz-live
```

The image is multi-stage (`node:24-slim`): build stage compiles server + client, runtime stage copies only `dist/`, `dist-client/`, `node_modules/`, `prisma/`, and `package.json`. The container command runs `prisma migrate deploy` before starting the server, so a fresh database is migrated on boot. Seed separately with `docker exec <container> npm run db:seed` if needed. Any host that runs a container + Postgres works (Fly.io, Railway, a VPS).

## AI usage log

Honest disclosure:

- This project was **built with AI coding assistance** (an AI agent wrote and iterated on much of the code, tests, and these docs, under human direction).
- AI is also a **runtime feature**: Gemini/Groq generate per-ball commentary, assist chat moderation, and phrase Ask-the-Match answers — always with deterministic fallbacks, and Ask answers are constrained to computed facts (see [ARCHITECTURE.md](ARCHITECTURE.md)).
- Because AI wrote code here, a human must **review and understand** it before presenting it as their own work: be able to explain the seq/replay design, prediction locking, and grounding approach without reading the code aloud. [INTERVIEW_PREP.md](INTERVIEW_PREP.md) exists for exactly that.
- No AI-generated numbers are claimed in this README: test/load results are only reported where actually measured (see TEST_RESULTS above).

## Limitations

- **Simulated data only.** The demo match is generated in-process; there is no real cricket data provider integration.
- **Single instance.** WebSocket fan-out, chat rate limiting, and the simulator live in one process's memory. Running two instances would double-simulate and split chat/rate-limit state. The path to multi-instance (Redis pub/sub, leader-elected simulator) is documented, not implemented.
- **Chat rate limit is per-process** and resets on restart; it is a fairness control, not a security boundary.
- **Moderation is best-effort.** A lexicon always runs; LLM moderation only adds coverage when a provider key is configured and reachable. Neither catches everything.
- **AI commentary can be wrong in flavour, never in facts it is given** — it is generated from the persisted ball record and attached asynchronously; if all providers fail, a template line is used.
- **Ask the Match answers only supported stat questions** and refuses the rest by design.
- **Demo credentials are public** (above). Change `ADMIN_PASSWORD`/`FAN_PASSWORD` and `JWT_SECRET` for any non-demo deployment.
- Free-tier hosting sleep (see Deployment) can pause the simulator and delay first load.

## Docs

- [ARCHITECTURE.md](ARCHITECTURE.md) — design, data model, replay race-safety, scaling path
- [INTERVIEW_PREP.md](INTERVIEW_PREP.md) — walkthrough Q&A
