import http from 'node:http';
import { WebSocketServer } from 'ws';
import { createApp } from './app.js';
import { env } from './lib/env.js';
import { prisma } from './lib/prisma.js';
import { hub } from './lib/hub.js';
import { buildSnapshot } from './lib/snapshot.js';
import { ensureSeed } from './lib/bootstrap.js';
import { startSimulator, stopSimulator } from './lib/simulator.js';

export function createServer() {
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      if (url.pathname !== '/ws') { socket.destroy(); return; }
      const matchId = url.searchParams.get('matchId') ?? '';
      const sinceRaw = url.searchParams.get('since') ?? '0';
      const since = Number(sinceRaw);
      if (!matchId || !Number.isInteger(since) || since < 0) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      const match = await prisma.match.findUnique({ where: { id: matchId } });
      if (!match) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.subscribe(ws, matchId, since, () => buildSnapshot(matchId)).catch((err) => {
          console.error('[ws subscribe]', err?.message ?? err);
          ws.close(1011, 'subscribe failed');
        });
      });
    } catch {
      socket.destroy();
    }
  });

  const heartbeat = setInterval(() => hub.heartbeat(), 30_000);
  heartbeat.unref?.();

  return { server, wss, heartbeat };
}

async function main() {
  await ensureSeed();
  const { server } = createServer();
  server.listen(env.PORT, () => {
    console.log(`Krikbuzz Live listening on :${env.PORT}`);
    startSimulator('demo');
  });
  const shutdown = async () => {
    stopSimulator();
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop() ?? '')) {
  main().catch((err) => {
    console.error('Failed to start:', err);
    process.exit(1);
  });
}
