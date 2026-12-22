#!/usr/bin/env node
/**
 * WebSocket fan-out latency measurement for Krikbuzz Live.
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 CLIENTS=50 node scripts/loadtest.mjs
 *   npm run loadtest
 *
 * What it does (measurement only — no numbers are assumed or fabricated):
 *   1. GET /api/matches/demo to learn the current lastSeq.
 *   2. Opens CLIENTS WebSocket connections to /ws?matchId=demo&since=<lastSeq>.
 *   3. Waits for the next ball (seq > lastSeq) to arrive on every client.
 *   4. Reports per-client latency (receipt time - ball createdAt):
 *      min / p50 / p95 / max, plus the receipt-time spread across clients.
 *   5. Exits non-zero if not all clients receive the ball within 10s.
 *
 * Note: latency uses the server-stamped ball createdAt vs local receipt time,
 * so clock skew between machines affects absolute values when BASE_URL is
 * remote. The spread across clients is skew-independent.
 */
import WebSocket from 'ws';

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const CLIENTS = Number.parseInt(process.env.CLIENTS || '50', 10);
const TIMEOUT_MS = 10_000;

if (!Number.isInteger(CLIENTS) || CLIENTS < 1) {
  console.error(`Invalid CLIENTS value: ${process.env.CLIENTS}`);
  process.exit(2);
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

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function main() {
  console.log(`Load test: ${CLIENTS} WS clients against ${BASE_URL}`);

  const res = await fetch(`${BASE_URL}/api/matches/demo`);
  if (!res.ok) throw new Error(`GET /api/matches/demo -> HTTP ${res.status}`);
  const snapshot = await res.json();
  const lastSeq = findLastSeq(snapshot);
  if (lastSeq === null) {
    throw new Error('Could not find lastSeq in /api/matches/demo response');
  }
  console.log(`Current lastSeq: ${lastSeq}; connecting clients with since=${lastSeq}`);

  const wsBase = BASE_URL.replace(/^http/, 'ws');
  const results = new Array(CLIENTS).fill(null); // {seq, receivedAt, createdAt}
  const sockets = [];
  let opened = 0;

  const allReceived = new Promise((resolve) => {
    let remaining = CLIENTS;
    for (let i = 0; i < CLIENTS; i++) {
      const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${lastSeq}`);
      sockets.push(ws);
      ws.on('open', () => { opened++; });
      ws.on('message', (data) => {
        if (results[i]) return; // only the first new ball per client
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        const ball = msg.type === 'ball' ? (msg.ball ?? msg) : null;
        if (!ball || !Number.isInteger(ball.seq) || ball.seq <= lastSeq) return;
        results[i] = {
          seq: ball.seq,
          receivedAt: Date.now(),
          createdAt: ball.createdAt ? Date.parse(ball.createdAt) : null,
        };
        remaining--;
        if (remaining === 0) resolve(true);
      });
      ws.on('error', (err) => {
        console.error(`Client ${i} error: ${err.message}`);
      });
    }
  });

  const startedAt = Date.now();
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), TIMEOUT_MS));
  const complete = await Promise.race([allReceived, timeout]);
  const elapsedMs = Date.now() - startedAt;

  for (const ws of sockets) {
    try { ws.close(); } catch { /* already closed */ }
  }

  const received = results.filter(Boolean);
  console.log(`Clients connected: ${opened}/${CLIENTS}`);
  console.log(`Clients that received the next ball: ${received.length}/${CLIENTS} in ${elapsedMs}ms`);

  if (received.length > 0) {
    const seqs = [...new Set(received.map((r) => r.seq))].sort((a, b) => a - b);
    console.log(`Ball seq(s) received: ${seqs.join(', ')}`);

    const receiptTimes = received.map((r) => r.receivedAt).sort((a, b) => a - b);
    const spread = receiptTimes[receiptTimes.length - 1] - receiptTimes[0];
    console.log(`Receipt spread (last - first client): ${spread}ms`);

    const latencies = received
      .filter((r) => r.createdAt !== null && !Number.isNaN(r.createdAt))
      .map((r) => r.receivedAt - r.createdAt)
      .sort((a, b) => a - b);
    if (latencies.length > 0) {
      console.log(
        `Latency receipt-createdAt (ms): min=${latencies[0]} ` +
        `p50=${percentile(latencies, 50)} p95=${percentile(latencies, 95)} ` +
        `max=${latencies[latencies.length - 1]} (n=${latencies.length})`,
      );
    } else {
      console.log('Latency: ball payload had no parseable createdAt; reporting spread only.');
    }
  }

  if (!complete) {
    console.error(`FAIL: not all ${CLIENTS} clients received a ball within ${TIMEOUT_MS}ms`);
    process.exit(1);
  }
  console.log('PASS: all clients received the next ball');
}

main().catch((err) => {
  console.error(`FAIL: ${err.message}`);
  process.exit(1);
});
