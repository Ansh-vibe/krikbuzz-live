# Krikbuzz Live — Requirements checklist

Deadline: Sun 27 Dec 2026, 11:59 PM IST. Live link must stay up until 31 Jan.

## Contract (exact)
- [x] GET /api/health -> {"status":"ok"}
- [x] POST /api/auth/signup {email,password,name} / POST /api/auth/login -> {token,user}
- [x] GET /api/matches
- [x] GET /api/matches/:id/balls?since=<seq> -> {balls:[...]} ascending, seq>since
- [x] WS /ws?matchId=<id>&since=<seq>, ball messages {type:"ball",seq:int,...}
- [x] POST /api/matches/:id/predictions {innings,over,bucket}
- [x] GET /api/matches/:id/leaderboard
- [x] POST /api/matches/:id/chat {text}
- [x] POST /api/matches/:id/ask {question} -> {answer}
- [x] POST /api/matches/:id/simulate admin only

## Mandatory
- [x] M1 Auth + fan/admin roles server-enforced
- [x] M2 Sequenced persisted balls, correct scoreboard (legal balls only)
- [x] M3 WS fan-out <1s, reconnect replay in order before live
- [x] M4 Predictions lock/score 10-3-0/leaderboard, one per fan per over
- [x] M5 Chat realtime, 5/10s rate limit (429), AI moderation (422)
- [x] M6 AI commentary per ball (async, fallback), grounded Ask the Match
- [x] M7 Responsive mobile UI, loading/empty/error, a11y basics
- [x] Light 13-page UI (Poppins, hash routing, live strip, mobile bottom nav), verified live 23 Dec 2026
- [x] Live 50-client WS test: 50/50 connected, 0 errors, same ball to all, 38ms receipt spread
- [x] Demo match id `demo`, ball at least every 3s, loops forever

## Good to have / Bonus
- [ ] G1 Redis pub/sub multi-instance (documented design; implement only if core green)
- [x] G2 AI innings summary (3 highlights)
- [x] Bonus: PWA offline scorecard
- [x] Bonus: Voice Ask the Match
- [ ] Bonus: Push notifications for wickets

## Submission
- [x] Public GitHub repo (github.com/Ansh-vibe/krikbuzz-live, created 22 Dec 2026), secret scan clean; commits continue across build days
- [x] Live URL https://krikbuzz-live-dvl6.onrender.com verified public; 10-min keep-alive ping until 31 Jan 2027
- [x] README.md (setup, .env.example, test logins, feature status, AI usage log)
- [x] ARCHITECTURE.md (diagram, data model, trade-offs)
- [x] 3-line description drafted (507 chars, in submission pack)
