import { prisma } from './prisma.js';
import { hub } from './hub.js';
import { generateText, numbersGrounded } from './llm.js';
import { hasLlm } from './env.js';
import type { BallLike } from './score.js';

// One commentary line per ball, generated asynchronously AFTER the ball is
// persisted and broadcast — the live feed never waits for an LLM. A bounded
// queue (concurrency 2) protects the provider; any failure falls back to an
// accurate deterministic template derived only from the ball event.

export function fallbackCommentary(b: BallLike): string {
  const over = `${b.over}.${b.ballInOver}`;
  if (b.isWicket) return `WICKET! ${b.bowler} dismisses ${b.batter} (${b.wicketType ?? 'out'}) in over ${b.over}.`;
  if (b.extraType === 'wide') return `Wide from ${b.bowler} — ${b.totalRuns} extra run${b.totalRuns > 1 ? 's' : ''} added, ball to be re-bowled.`;
  if (b.extraType === 'noball') return `No-ball from ${b.bowler}! ${b.batter} scores ${b.batterRuns} off it and a free hit follows in spirit.`;
  if (b.extraType === 'bye' || b.extraType === 'legbye') return `${b.extraRuns} ${b.extraType === 'bye' ? 'bye' : 'leg-bye'}${b.extraRuns > 1 ? 's' : ''} — ${b.batter} and partner scamper through.`;
  if (b.batterRuns === 6) return `SIX! ${b.batter} launches ${b.bowler} over the ropes in over ${b.over}.`;
  if (b.batterRuns === 4) return `FOUR! ${b.batter} finds the boundary off ${b.bowler}.`;
  if (b.batterRuns === 0) return `Dot ball. ${b.bowler} keeps ${b.batter} quiet at ${over}.`;
  if (b.batterRuns === 1) return `${b.batter} nudges ${b.bowler} away for a single.`;
  return `${b.batter} works ${b.bowler} into the gap for ${b.batterRuns} runs.`;
}

// LLM budget: balls arrive every ~2.5s (24/min); free-tier quotas cannot
// cover every ball all day, so cap LLM commentary at 8/min and give the
// rest an instant accurate template. Wickets/boundaries get priority slots.
const llmCalls: number[] = [];
function llmBudgetAvailable(priority: boolean): boolean {
  const now = Date.now();
  while (llmCalls.length && now - llmCalls[0] > 60_000) llmCalls.shift();
  const cap = priority ? 10 : 8;
  if (llmCalls.length >= cap) return false;
  llmCalls.push(now);
  return true;
}

const queue: any[] = [];
let active = 0;
const CONCURRENCY = 2;
const MAX_QUEUE = 200;

export function enqueueCommentary(ball: any): void {
  if (queue.length >= MAX_QUEUE) {
    // Shed load: write fallback immediately rather than growing unboundedly.
    void saveCommentary(ball, fallbackCommentary(ball), 'fallback');
    return;
  }
  queue.push(ball);
  void pump();
}

async function pump(): Promise<void> {
  if (active >= CONCURRENCY || queue.length === 0) return;
  const ball = queue.shift();
  active++;
  try {
    await generateFor(ball);
  } catch {
    /* fallback already handled inside */
  } finally {
    active--;
    void pump();
  }
}

async function generateFor(ball: any): Promise<void> {
  // Idempotent: never regenerate if commentary already exists (retry-safe).
  const existing = await prisma.ball.findUnique({ where: { id: ball.id }, select: { commentary: true } });
  if (existing?.commentary) return;

  let text: string | null = null;
  let source: 'llm' | 'fallback' = 'fallback';
  const priority = ball.isWicket || ball.batterRuns >= 4;
  if (hasLlm && llmBudgetAvailable(priority)) {
    const facts = `over ${ball.over}, ball ${ball.ballInOver}, batter ${ball.batter}, bowler ${ball.bowler}, batterRuns ${ball.batterRuns}, extraRuns ${ball.extraRuns}, extraType ${ball.extraType ?? 'none'}, totalRuns ${ball.totalRuns}, wicket ${ball.isWicket ? ball.wicketType : 'no'}`;
    const out = await generateText(
      `Write exactly one short cricket commentary sentence (max 25 words) using ONLY these facts, invent nothing: ${facts}`,
    );
    if (out) {
      const line = out.split('\n')[0].trim().slice(0, 220);
      if (line && numbersGrounded(line, [ball.over, ball.ballInOver, ball.batterRuns, ball.extraRuns, ball.totalRuns])) {
        text = line;
        source = 'llm';
      }
    }
  }
  await saveCommentary(ball, text ?? fallbackCommentary(ball), source);
}

async function saveCommentary(ball: any, commentary: string, source: string): Promise<void> {
  await prisma.ball.updateMany({
    where: { id: ball.id, commentary: null },
    data: { commentary, commentarySource: source },
  });
  hub.broadcast(ball.matchId, { type: 'commentary', seq: ball.seq, commentary, commentarySource: source });
}
