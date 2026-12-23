# Krikbuzz Live — Interview Prep

Ten likely questions with concise, spoken-style answers grounded in this codebase. Aim: explain the *why*, name the mechanism, admit the trade-off. Don't read code aloud.

---

**1. Walk me through the system in one minute.**

"One Node service — Express and TypeScript — serves the API, the WebSockets, and the built React frontend same-origin, with PostgreSQL behind Prisma. A simulator generates a ball every two and a half seconds for the demo match, looping T20 cycles forever. Each ball is persisted with a monotonic sequence number, then broadcast. Fans predict each over's runs bucket, chat under moderation, and every ball gets AI commentary asynchronously. Ask the Match answers from computed stats, not from the model's memory. It deploys as one container or a Render blueprint."

**2. A fan's phone drops connection mid-over. How do they catch up without missing or duplicating balls?**

"Every ball has a `seq` that only ever increases, even across match cycles. The client remembers the last seq it saw and reconnects to `/ws?matchId=demo&since=<lastSeq>`. The server replays everything after that in order, then streams live. Delivery is at-least-once, so the client just ignores any seq it has already seen — dedupe is one comparison. I'd rather have a harmless duplicate than a gap, so I deliberately didn't build exactly-once machinery."

**3. What's the race condition in that reconnect, and how did you close it?**

"If a ball is generated at the exact moment a client connects, it could fall between the replay query and joining the live subscriber list — missed forever, or delivered twice out of order. I close it with a per-match lock: ball generation holds it while persisting and broadcasting, and subscribing also happens under that lock, so a new client atomically gets its replay snapshot and joins the live set. Plus each connection tracks `lastSentSeq` and skips anything at or below it. A client that reconnects with a `since` ahead of the real max seq gets clamped to that max, so publish never skips its future balls forever — a bug the live 50-client test caught. The unique `(matchId, seq)` constraint in Postgres is the backstop."

**4. How do predictions lock, and how do you stop double-scoring?**

"A prediction is for a specific over, bucket 0–5, 6–10, or 11+. It's only accepted before the first ball of that over — checked against persisted ball state, so there's no race with the simulator tick. One per fan per over is a database unique constraint, not just app logic, so you can't change your pick. Scoring is 10 for exact bucket, 3 for adjacent, 0 otherwise. Settlement runs when the over completes and only updates rows still marked pending — so if settlement runs twice, say after a restart, the second run is a no-op. Points can't be awarded twice."

**5. How do you prevent the AI from hallucinating match facts?**

"Two places. Commentary is generated from the persisted ball record — runs, wicket, batter, bowler — so it's anchored to facts, and it runs async so it never delays the ball. Ask the Match is stricter: a deterministic stats engine computes the facts first, the LLM only phrases them, and then I validate that every number in the answer exists in the computed fact set — if not, the answer is replaced with a template. Questions the data can't support get an explicit refusal. The model never answers from its own memory of the match, because it has none in the loop."

**6. What happens when the AI provider is down or you have no API key?**

"The match doesn't care. Commentary falls through Gemini to Groq to a deterministic template, so every ball still gets a line — and I store `commentarySource` so it's honest about which. Chat moderation always runs a lexicon check; the LLM is an extra layer when available, so if it's down moderation gets narrower but never disappears. Ask answers get template phrasing. The demo runs fully with zero AI keys — that was a requirement I set myself, because a judge shouldn't see a broken app due to a third-party outage."

**7. How does chat moderation and rate limiting work?**

"Rate limit first: five messages per ten seconds per user, sliding window, HTTP 429 beyond that. Then moderation: a lexicon check always, plus an LLM check when configured for context the lexicon misses. Flagged means 422 — not stored, not broadcast. Honestly, the rate limiter is in-process memory, so it's per-instance and resets on restart. For this scale that's a fairness control; at scale it moves to Redis counters. I'd rather state that limitation than pretend it's distributed."

**8. Why a single service instead of microservices / separate frontend hosting?**

"Because the hard problems here are ordering and consistency, not independent scaling. Same-origin serving kills CORS, one deployable kills a class of 'which version is live' bugs, and the per-match lock is trivially correct in one process. Microservices would have bought me network failure modes I didn't need. The trade-off is real though: it's single-instance — two copies would double-simulate and split chat state. I documented exactly how it evolves instead of building that prematurely."

**9. 100,000 fans show up. What breaks first and what's your path?**

"WebSocket fan-out in one process breaks first — a hundred thousand sockets and serialising every ball to all of them. Then the in-memory state: rate limits, subscriber registry, the simulator itself. Then Postgres connections from leaderboard and snapshot reads. The path: multiple stateless WS/API instances behind a load balancer — replay is database-backed so any instance can serve a reconnect — Redis pub/sub so the ball-writer publishes once and each instance forwards to its sockets, a leader-elected single writer for seq assignment, PgBouncer plus read replicas, caching for leaderboard and snapshot, and AI work moved to a job queue with workers. The contracts don't change: seq, replay, dedupe, persist-before-broadcast. That's the point of designing them that way."

**10. What would you do differently / what's the weakest part?**

"Three honest things. One: the data is simulated — a real provider feed would slot into the same ball-generation point, but I haven't proven that integration. Two: moderation quality — lexicon plus optional LLM is best-effort, and I'd want evaluation data before claiming more. Three: single-instance state — rate limiting and the commentary queue are in-memory, fine here, first thing to move out at scale. If I had another week: Redis pub/sub multi-instance, a real load test at higher client counts with measured numbers, and push notifications for wickets. And I'd keep the rule that nothing in the README claims a number I didn't measure."

**11. Why 13 pages, and how do they stay consistent?**

"One hash-routed React app, thirteen pages, one shared live state fed by the same WebSocket. Scorecard, Teams, Stats and Stories derive everything client-side from the same persisted ball list, so no page can disagree with the scoreboard. Hash routing means the server contract did not change at all. Fixtures and Points are labelled demo content because inventing real-looking data would be dishonest."

**12. Which AI provider actually answers in production?**

"The chain in code is Groq first, then Gemini, then a deterministic template. Groq's free tier rate-limits us with 429s, so Gemini `gemini-3.5-flash-lite` serves most LLM commentary live, and the template covers any gap. Every ball records its `commentarySource`, so I can prove which path produced each line instead of claiming AI everywhere."
