import type { WebSocket } from 'ws';
import { prisma } from './prisma.js';

// WebSocket hub with race-safe replay.
//
// Design: a per-match async lock serializes (a) client subscription+replay and
// (b) ball publication. A subscribing client, while holding the lock, reads all
// persisted balls with seq > since, sends them ascending, then registers as a
// live client with lastSentSeq = highest replayed seq. A publisher, also under
// the lock, sends a ball only to clients whose lastSentSeq < ball.seq and then
// advances it. Because subscribe and publish can never interleave, a ball
// produced during replay is either in the replay query or delivered live after
// it — never missed, never out of order. Delivery is at-least-once; clients
// dedupe by seq and resume from their last contiguous seq.

interface Client {
  ws: WebSocket;
  matchId: string;
  lastSentSeq: number;
  alive: boolean;
}

export function serializeBall(b: any, extra?: Record<string, unknown>) {
  return {
    type: 'ball',
    seq: b.seq,
    cycle: b.cycle,
    innings: b.innings,
    over: b.over,
    ballInOver: b.ballInOver,
    isLegal: b.isLegal,
    batter: b.batter,
    bowler: b.bowler,
    batterRuns: b.batterRuns,
    extraRuns: b.extraRuns,
    extraType: b.extraType,
    totalRuns: b.totalRuns,
    isWicket: b.isWicket,
    wicketType: b.wicketType,
    commentary: b.commentary,
    commentarySource: b.commentarySource,
    createdAt: b.createdAt instanceof Date ? b.createdAt.toISOString() : b.createdAt,
    ...extra,
  };
}

const MAX_BUFFERED = 1024 * 1024; // slow-consumer guard: drop clients >1MB behind

class Hub {
  private clients = new Set<Client>();
  private locks = new Map<string, Promise<unknown>>();

  private withLock<T>(matchId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(matchId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(matchId, next.catch(() => undefined));
    return next;
  }

  clientCount(matchId?: string): number {
    let n = 0;
    for (const c of this.clients) if (!matchId || c.matchId === matchId) n++;
    return n;
  }

  private send(client: Client, payload: unknown): boolean {
    if (client.ws.readyState !== client.ws.OPEN) return false;
    if (client.ws.bufferedAmount > MAX_BUFFERED) {
      client.ws.close(1013, 'slow consumer');
      this.clients.delete(client);
      return false;
    }
    client.ws.send(JSON.stringify(payload));
    return true;
  }

  async subscribe(ws: WebSocket, matchId: string, since: number, snapshotFn: () => Promise<unknown>): Promise<void> {
    const client: Client = { ws, matchId, lastSentSeq: since, alive: true };
    ws.on('pong', () => { client.alive = true; });
    ws.on('close', () => this.clients.delete(client));
    ws.on('error', () => this.clients.delete(client));
    await this.withLock(matchId, async () => {
      // Replay every missed ball, ascending, in bounded chunks.
      let cursor = since;
      for (;;) {
        const balls = await prisma.ball.findMany({
          where: { matchId, seq: { gt: cursor } },
          orderBy: { seq: 'asc' },
          take: 500,
        });
        for (const b of balls) {
          if (!this.send(client, serializeBall(b))) return;
          client.lastSentSeq = b.seq;
          cursor = b.seq;
        }
        if (balls.length < 500) break;
      }
      if (cursor === since) {
        // Clamp a future `since` to the real max seq, else publish would
        // skip every future ball for this client forever.
        const max = await prisma.ball.aggregate({ where: { matchId }, _max: { seq: true } });
        client.lastSentSeq = Math.min(since, max._max.seq ?? 0);
      }
      this.clients.add(client);
      // Snapshot AFTER replayed balls so the client can render the scoreboard.
      const snapshot = await snapshotFn();
      this.send(client, { type: 'snapshot', snapshot });
    });
  }

  /** Publish a persisted ball to every live client of the match. */
  async publishBall(ball: any, extra?: Record<string, unknown>): Promise<void> {
    await this.withLock(ball.matchId, async () => {
      for (const client of [...this.clients]) {
        if (client.matchId !== ball.matchId) continue;
        if (ball.seq <= client.lastSentSeq) continue; // already replayed to them
        if (this.send(client, serializeBall(ball, extra))) {
          client.lastSentSeq = ball.seq;
        }
      }
    });
  }

  broadcast(matchId: string, payload: unknown): void {
    for (const client of [...this.clients]) {
      if (client.matchId === matchId) this.send(client, payload);
    }
  }

  heartbeat(): void {
    for (const client of [...this.clients]) {
      if (!client.alive) {
        client.ws.terminate();
        this.clients.delete(client);
        continue;
      }
      client.alive = false;
      try { client.ws.ping(); } catch { this.clients.delete(client); }
    }
  }
}

export const hub = new Hub();
