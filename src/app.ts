import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prisma } from './lib/prisma.js';
import { env, hasLlm } from './lib/env.js';
import { hub, serializeBall } from './lib/hub.js';
import { buildSnapshot } from './lib/snapshot.js';
import { deriveState, generateNextBall, predictionOpen } from './lib/simulator.js';
import { lexiconBlocks } from './lib/moderation.js';
import { answerQuestion } from './lib/ask.js';
import { generateText, numbersGrounded } from './lib/llm.js';
import type { BallLike } from './lib/score.js';

export interface AuthUser { id: string; email: string; name: string; role: string }
declare global {
  namespace Express { interface Request { user?: AuthUser } }
}

function signToken(user: AuthUser): string {
  return jwt.sign({ sub: user.id, email: user.email, name: user.name, role: user.role }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

function authRequired(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload;
    req.user = { id: String(payload.sub), email: payload.email, name: payload.name, role: payload.role };
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function adminOnly(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin role required' });
  next();
}

// Simple bounded in-memory rate limiter (single-instance; documented limitation).
const buckets = new Map<string, number[]>();
function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) { buckets.set(key, arr); return false; }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 10000) buckets.clear();
  return true;
}

const signupSchema = z.object({
  email: z.string().email().transform((e) => e.toLowerCase().trim()),
  password: z.string().min(8).max(100),
  name: z.string().min(1).max(60),
  // role intentionally not accepted: public signup is always a fan.
});
const loginSchema = z.object({
  email: z.string().email().transform((e) => e.toLowerCase().trim()),
  password: z.string().min(1).max(100),
});
const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(20),
  bucket: z.enum(['0-5', '6-10', '11+']),
});
const chatSchema = z.object({ text: z.string().trim().min(1).max(280) });
const askSchema = z.object({ question: z.string().trim().min(1).max(300) });

function parse<T>(schema: z.ZodSchema<T>, body: unknown, res: Response): T | null {
  const result = schema.safeParse(body);
  if (!result.success) {
    res.status(400).json({ error: result.error.issues[0]?.message ?? 'Invalid request' });
    return null;
  }
  return result.data;
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false }));
  const origins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length) app.use(cors({ origin: origins }));
  app.use(express.json({ limit: '32kb' }));

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  // ---- Auth (M1) ----
  app.post('/api/auth/signup', async (req, res, next) => {
    try {
      if (!rateLimit(`signup:${req.ip}`, 20, 60_000)) return res.status(429).json({ error: 'Too many requests' });
      const body = parse(signupSchema, req.body, res);
      if (!body) return;
      const existing = await prisma.user.findUnique({ where: { email: body.email } });
      if (existing) return res.status(409).json({ error: 'Email already registered' });
      const user = await prisma.user.create({
        data: { email: body.email, name: body.name, role: 'fan', passwordHash: await bcrypt.hash(body.password, 10) },
      });
      const authUser = { id: user.id, email: user.email, name: user.name, role: user.role };
      res.status(201).json({ token: signToken(authUser), user: authUser });
    } catch (e) { next(e); }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      if (!rateLimit(`login:${req.ip}`, 30, 60_000)) return res.status(429).json({ error: 'Too many requests' });
      const body = parse(loginSchema, req.body, res);
      if (!body) return;
      const user = await prisma.user.findUnique({ where: { email: body.email } });
      if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) {
        return res.status(401).json({ error: 'Invalid email or password' });
      }
      const authUser = { id: user.id, email: user.email, name: user.name, role: user.role };
      res.json({ token: signToken(authUser), user: authUser });
    } catch (e) { next(e); }
  });

  app.get('/api/auth/me', authRequired, (req, res) => res.json({ user: req.user }));

  // ---- Matches / balls (M2) ----
  app.get('/api/matches', async (_req, res, next) => {
    try {
      const matches = await prisma.match.findMany({ orderBy: { createdAt: 'asc' } });
      const snapshots = [];
      for (const m of matches) snapshots.push(await buildSnapshot(m.id));
      res.json({ matches: snapshots });
    } catch (e) { next(e); }
  });

  app.get('/api/matches/:id', async (req, res, next) => {
    try {
      const snapshot = await buildSnapshot(req.params.id);
      if (!snapshot) return res.status(404).json({ error: 'Match not found' });
      res.json(snapshot);
    } catch (e) { next(e); }
  });

  app.get('/api/matches/:id/balls', async (req, res, next) => {
    try {
      const sinceRaw = req.query.since ?? '0';
      const since = Number(sinceRaw);
      if (!Number.isInteger(since) || since < 0) return res.status(400).json({ error: 'since must be a non-negative integer' });
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });
      const balls = await prisma.ball.findMany({
        where: { matchId: match.id, seq: { gt: since } },
        orderBy: { seq: 'asc' },
        take: 1000,
      });
      res.json({ balls: balls.map((b) => serializeBall(b)) });
    } catch (e) { next(e); }
  });

  // ---- Predictions (M4) ----
  app.post('/api/matches/:id/predictions', authRequired, async (req, res, next) => {
    try {
      const body = parse(predictionSchema, req.body, res);
      if (!body) return;
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });
      const cycleBalls = await prisma.ball.findMany({ where: { matchId: match.id, cycle: match.cycle }, orderBy: { seq: 'asc' } });
      const state = deriveState(match, cycleBalls as BallLike[]);
      if (!predictionOpen(state, body.innings, body.over)) {
        return res.status(409).json({ error: 'Predictions are locked for that over' });
      }
      try {
        const prediction = await prisma.prediction.create({
          data: { userId: req.user!.id, matchId: match.id, cycle: match.cycle, innings: body.innings, over: body.over, bucket: body.bucket },
        });
        res.status(201).json({ prediction });
      } catch (e: any) {
        if (e?.code === 'P2002') return res.status(409).json({ error: 'You already predicted this over' });
        throw e;
      }
    } catch (e) { next(e); }
  });

  app.get('/api/matches/:id/predictions/me', authRequired, async (req, res, next) => {
    try {
      const predictions = await prisma.prediction.findMany({
        where: { matchId: req.params.id, userId: req.user!.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      const points = predictions.reduce((s, p) => s + (p.awardedPoints ?? 0), 0);
      res.json({ predictions, points });
    } catch (e) { next(e); }
  });

  app.get('/api/matches/:id/leaderboard', async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });
      const settled = await prisma.prediction.findMany({
        where: { matchId: match.id },
        include: { user: { select: { id: true, name: true } } },
      });
      const byUser = new Map<string, { userId: string; name: string; points: number; predictions: number; correct: number }>();
      for (const p of settled) {
        const row = byUser.get(p.userId) ?? { userId: p.userId, name: p.user.name, points: 0, predictions: 0, correct: 0 };
        row.points += p.awardedPoints ?? 0;
        if (p.status === 'settled') row.predictions += 1;
        if (p.awardedPoints === 10) row.correct += 1;
        byUser.set(p.userId, row);
      }
      const leaderboard = [...byUser.values()]
        .sort((a, b) => b.points - a.points || b.correct - a.correct)
        .slice(0, 50)
        .map((row, i) => ({ rank: i + 1, ...row }));
      res.json({ leaderboard });
    } catch (e) { next(e); }
  });

  // ---- Chat (M5) ----
  app.get('/api/matches/:id/chat', async (req, res, next) => {
    try {
      const messages = await prisma.chatMessage.findMany({
        where: { matchId: req.params.id, status: 'accepted' },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { user: { select: { id: true, name: true } } },
      });
      res.json({
        messages: messages.filter((m) => !lexiconBlocks(m.text)).reverse().map((m) => ({
          id: m.id, text: m.text, createdAt: m.createdAt.toISOString(), user: m.user,
        })),
      });
    } catch (e) { next(e); }
  });

  app.post('/api/matches/:id/chat', authRequired, async (req, res, next) => {
    try {
      const body = parse(chatSchema, req.body, res);
      if (!body) return;
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });
      // Rolling limit: 5 messages per 10 seconds per user.
      if (!rateLimit(`chat:${req.user!.id}`, 5, 10_000)) {
        return res.status(429).json({ error: 'Slow down — max 5 messages per 10 seconds' });
      }
      // Moderation before publish: lexicon, then LLM classifier when available.
      let blocked = lexiconBlocks(body.text);
      if (!blocked && hasLlm) {
        const verdict = await generateText(
          `Classify this cricket fan chat message for abuse, hate or harassment. Reply with exactly BLOCK or ALLOW.\nMessage: ${JSON.stringify(body.text)}`,
        );
        if (verdict && /\bBLOCK\b/i.test(verdict)) blocked = true;
        // If the LLM is unavailable, the lexicon decision stands (documented).
      }
      if (blocked) return res.status(422).json({ error: 'Message blocked by moderation' });
      const message = await prisma.chatMessage.create({
        data: { matchId: match.id, userId: req.user!.id, text: body.text },
        include: { user: { select: { id: true, name: true } } },
      });
      const payload = { id: message.id, text: message.text, createdAt: message.createdAt.toISOString(), user: message.user };
      hub.broadcast(match.id, { type: 'chat', message: payload });
      res.status(201).json({ message: payload });
    } catch (e) { next(e); }
  });

  // ---- Ask the match (M6b) ----
  app.post('/api/matches/:id/ask', async (req, res, next) => {
    try {
      if (!rateLimit(`ask:${req.ip}`, 30, 60_000)) return res.status(429).json({ error: 'Too many questions' });
      const body = parse(askSchema, req.body, res);
      if (!body) return;
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });
      const balls = await prisma.ball.findMany({
        where: { matchId: match.id, cycle: match.cycle },
        orderBy: { seq: 'asc' },
      });
      const result = answerQuestion(body.question, {
        cycle: match.cycle, innings: match.innings, target: match.target, balls: balls as BallLike[],
      });
      let answer = result.answer;
      if (result.supported && hasLlm) {
        const rephrased = await generateText(
          `Rephrase this cricket fact in one friendly sentence. Keep every number and name exactly as given, add nothing new: ${JSON.stringify(result.answer)}`,
        );
        if (rephrased && numbersGrounded(rephrased, result.facts)) {
          answer = rephrased.split('\n')[0].trim().slice(0, 400);
        }
      }
      res.json({ answer });
    } catch (e) { next(e); }
  });

  // ---- Admin simulator ----
  app.post('/api/matches/:id/simulate', authRequired, adminOnly, async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });
      const ball = await generateNextBall(match.id);
      res.status(201).json({ ball });
    } catch (e) { next(e); }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // Static frontend (built Vite app), same origin.
  const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist-client');
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir, { maxAge: '1h', index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[error]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
