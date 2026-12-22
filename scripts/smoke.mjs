#!/usr/bin/env node
/**
 * Smoke checks for Krikbuzz Live against a running server.
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 node scripts/smoke.mjs
 *   npm run smoke
 *
 * Checks: health, matches list, demo snapshot, balls?since=0 shape,
 * signup + login of a temp user, prediction without auth -> 401,
 * simulate as fan -> 403, ask returns an answer, and WS replay
 * (connect with since=lastSeq-2, expect ordered balls).
 * Prints PASS/FAIL per check; exit code is non-zero if any check fails.
 */
import WebSocket from 'ws';

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
let failures = 0;

function report(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function req(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, body };
}

function findLastSeq(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of ['lastSeq', 'latestSeq', 'currentSeq', 'seq']) {
    if (Number.isInteger(obj[key])) return obj[key];
  }
  for (const value of Object.values(obj)) {
    const found = findLastSeq(value);
    if (found !== null) return found;
  }
  return null;
}

function checkWsReplay(lastSeq) {
  return new Promise((resolve) => {
    const since = Math.max(0, lastSeq - 2);
    const wsBase = BASE_URL.replace(/^http/, 'ws');
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${since}`);
    const seqs = [];
    const timer = setTimeout(() => finish(), 8000);

    function finish() {
      clearTimeout(timer);
      try { ws.close(); } catch { /* already closed */ }
      const ordered = seqs.every((s, i) => i === 0 || s > seqs[i - 1]);
      const aboveSince = seqs.every((s) => s > since);
      // Expect at least the replayed balls (lastSeq-since of them), in order.
      const expectedAtLeast = lastSeq - since;
      resolve({
        ok: ordered && aboveSince && seqs.length >= expectedAtLeast,
        detail: `since=${since} received seqs [${seqs.slice(0, 10).join(', ')}${seqs.length > 10 ? ', …' : ''}]`,
      });
    }

    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      const ball = msg.type === 'ball' ? (msg.ball ?? msg) : null;
      if (!ball || !Number.isInteger(ball.seq)) return;
      seqs.push(ball.seq);
      if (ball.seq >= lastSeq) finish();
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: `WS error: ${err.message}` });
    });
  });
}

async function main() {
  console.log(`Smoke checks against ${BASE_URL}\n`);

  // 1. Health
  const health = await req('/api/health');
  report('GET /api/health', health.status === 200 && health.body?.status === 'ok',
    `HTTP ${health.status} ${JSON.stringify(health.body)}`);

  // 2. Matches list
  const matches = await req('/api/matches');
  const matchList = Array.isArray(matches.body) ? matches.body : matches.body?.matches;
  report('GET /api/matches', matches.status === 200 && Array.isArray(matchList),
    `HTTP ${matches.status}, ${Array.isArray(matchList) ? `${matchList.length} match(es)` : 'no array in body'}`);

  // 3. Demo snapshot
  const demo = await req('/api/matches/demo');
  const lastSeq = findLastSeq(demo.body);
  report('GET /api/matches/demo snapshot',
    demo.status === 200 && demo.body !== null && lastSeq !== null,
    `HTTP ${demo.status}, lastSeq=${lastSeq}`);

  // 4. Balls since=0 shape: {balls:[...]} ascending seq
  const ballsRes = await req('/api/matches/demo/balls?since=0');
  const balls = ballsRes.body?.balls;
  const ballsOk = ballsRes.status === 200 && Array.isArray(balls) &&
    balls.every((b) => Number.isInteger(b.seq)) &&
    balls.every((b, i) => i === 0 || b.seq > balls[i - 1].seq);
  report('GET /api/matches/demo/balls?since=0 shape', ballsOk,
    `HTTP ${ballsRes.status}, ${Array.isArray(balls) ? `${balls.length} ball(s), ascending` : 'no balls array'}`);

  // 5. Signup + login temp user
  const email = `smoke-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const password = 'Smoke@12345';
  const signup = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password, name: 'Smoke Test' }),
  });
  report('POST /api/auth/signup temp user',
    (signup.status === 200 || signup.status === 201) && typeof signup.body?.token === 'string',
    `HTTP ${signup.status}`);

  const login = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  const token = login.body?.token;
  report('POST /api/auth/login temp user',
    login.status === 200 && typeof token === 'string' && login.body?.user?.email === email,
    `HTTP ${login.status}`);

  // 6. Prediction without auth -> 401
  const unauthPrediction = await req('/api/matches/demo/predictions', {
    method: 'POST',
    body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
  });
  report('POST predictions without auth -> 401', unauthPrediction.status === 401,
    `HTTP ${unauthPrediction.status}`);

  // 7. Simulate as fan -> 403
  if (typeof token === 'string') {
    const sim = await req('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    report('POST simulate as fan -> 403', sim.status === 403, `HTTP ${sim.status}`);
  } else {
    report('POST simulate as fan -> 403', false, 'skipped: no fan token from login');
  }

  // 8. Ask returns an answer
  const ask = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'What is the current score?' }),
  });
  report('POST /api/matches/demo/ask answer',
    ask.status === 200 && typeof ask.body?.answer === 'string' && ask.body.answer.length > 0,
    `HTTP ${ask.status}${ask.body?.answer ? `, answer: "${String(ask.body.answer).slice(0, 80)}"` : ''}`);

  // 9. WS replay from lastSeq-2, ordered
  if (lastSeq !== null && lastSeq >= 1) {
    const replay = await checkWsReplay(lastSeq);
    report('WS replay since=lastSeq-2 ordered', replay.ok, replay.detail);
  } else {
    report('WS replay since=lastSeq-2 ordered', false,
      `skipped: lastSeq=${lastSeq} (need a demo match with balls; is the simulator running?)`);
  }

  console.log(`\n${failures === 0 ? 'All smoke checks passed.' : `${failures} smoke check(s) FAILED.`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`FAIL  smoke runner crashed — ${err.message}`);
  process.exit(1);
});
