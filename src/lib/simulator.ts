import { prisma } from './prisma.js';
import { hub, serializeBall } from './hub.js';
import { enqueueCommentary } from './commentary.js';
import { computeInnings, crossedRuns, pointsFor, ballLabel, type BallLike } from './score.js';
import { battingOrder, battingTeam, bowlingTeam, bowlerForOver, HOME_TEAM, AWAY_TEAM } from './teams.js';
import { env, simulatorEnabled } from './env.js';

// Always-live demo match. State is derived by replaying persisted balls of the
// current cycle, so the simulator recovers exactly after a restart. A T20
// innings is 20 overs / 10 wickets; innings 2 chases the target; then a new
// cycle starts (innings back to 1) while `seq` keeps increasing forever.

export interface MatchState {
  cycle: number;
  innings: number;
  target: number | null;
  runs: number;
  wickets: number;
  legalBalls: number;
  currentOver: number; // 1-based over in progress or next to start
  overInProgress: boolean;
  striker: string;
  nonStriker: string;
  predictionTarget: { innings: number; over: number } | null;
}

export function deriveState(match: { cycle: number; innings: number; target: number | null }, cycleBalls: BallLike[]): MatchState {
  const balls = cycleBalls.filter((b) => b.innings === match.innings);
  const score = computeInnings(balls);
  const order = battingOrder(match.innings);
  let striker = 0, nonStriker = 1, nextBatter = 2;
  for (const b of balls) {
    if (b.isWicket) {
      if (nextBatter <= 10) striker = nextBatter++;
    } else if (crossedRuns(b) % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }
    if (b.isLegal && b.ballInOver === 6) [striker, nonStriker] = [nonStriker, striker];
  }
  const currentOver = Math.min(20, Math.floor(score.legalBalls / 6) + 1);
  // Over has started iff a delivery exists for it and it is not complete.
  const started = balls.some((b) => b.over === currentOver);
  const complete = score.legalBalls >= currentOver * 6;
  const inProgress = started && !complete;

  let predictionTarget: MatchState['predictionTarget'] = null;
  if (!inProgress) predictionTarget = { innings: match.innings, over: currentOver };
  else if (currentOver < 20) predictionTarget = { innings: match.innings, over: currentOver + 1 };
  else if (match.innings === 1) predictionTarget = { innings: 2, over: 1 };

  return {
    cycle: match.cycle,
    innings: match.innings,
    target: match.target,
    runs: score.runs,
    wickets: score.wickets,
    legalBalls: score.legalBalls,
    currentOver,
    overInProgress: inProgress,
    striker: order[striker] ?? order[10],
    nonStriker: order[nonStriker] ?? order[10],
    predictionTarget,
  };
}

/** Is a prediction for (innings, over) still open in the current state? */
export function predictionOpen(state: MatchState, innings: number, over: number): boolean {
  if (innings < state.innings) return false;
  if (innings > state.innings) return state.innings === 1 && innings === 2; // future innings
  if (over > state.currentOver) return true;
  if (over === state.currentOver) return !state.overInProgress;
  return false;
}

interface Outcome {
  batterRuns: number; extraRuns: number; extraType: string | null;
  isLegal: boolean; isWicket: boolean; wicketType: string | null;
}

export function pickOutcome(rng: () => number = Math.random): Outcome {
  const r = rng();
  const base: Outcome = { batterRuns: 0, extraRuns: 0, extraType: null, isLegal: true, isWicket: false, wicketType: null };
  if (r < 0.30) return base; // dot
  if (r < 0.62) return { ...base, batterRuns: 1 };
  if (r < 0.71) return { ...base, batterRuns: 2 };
  if (r < 0.72) return { ...base, batterRuns: 3 };
  if (r < 0.83) return { ...base, batterRuns: 4 };
  if (r < 0.89) return { ...base, batterRuns: 6 };
  if (r < 0.94) {
    const types = ['bowled', 'caught', 'lbw', 'caught', 'run out', 'stumped'];
    return { ...base, isWicket: true, wicketType: types[Math.floor(rng() * types.length)] };
  }
  if (r < 0.97) return { ...base, extraRuns: 1, extraType: 'wide', isLegal: false };
  if (r < 0.985) return { ...base, batterRuns: [0, 1, 1, 2, 4][Math.floor(rng() * 5)], extraRuns: 1, extraType: 'noball', isLegal: false };
  return { ...base, extraRuns: rng() < 0.7 ? 1 : 2, extraType: rng() < 0.5 ? 'bye' : 'legbye' };
}

export async function settleOver(matchId: string, cycle: number, innings: number, over: number): Promise<void> {
  const balls = await prisma.ball.findMany({ where: { matchId, cycle, innings, over } });
  const runs = balls.reduce((s, b) => s + b.totalRuns, 0);
  const pending = await prisma.prediction.findMany({
    where: { matchId, cycle, innings, over, status: 'pending' },
  });
  if (pending.length === 0) return;
  await prisma.$transaction(
    pending.map((p) =>
      prisma.prediction.updateMany({
        where: { id: p.id, status: 'pending' }, // idempotent: retries settle nothing twice
        data: { awardedPoints: pointsFor(p.bucket, runs), status: 'settled' },
      }),
    ),
  );
  hub.broadcast(matchId, { type: 'leaderboard', reason: 'prediction-settled', cycle, innings, over, overRuns: runs });
}

async function voidFuturePredictions(matchId: string, cycle: number, innings: number, afterOver: number): Promise<void> {
  await prisma.prediction.updateMany({
    where: { matchId, cycle, innings, over: { gt: afterOver }, status: 'pending' },
    data: { status: 'void' },
  });
}

// Serialize ball generation within this instance (interval + admin simulate).
let genChain: Promise<unknown> = Promise.resolve();
export function generateNextBall(matchId: string, rng: () => number = Math.random): Promise<any> {
  const run = genChain.then(() => generateOnce(matchId, rng));
  genChain = run.catch(() => undefined);
  return run;
}

async function generateOnce(matchId: string, rng: () => number): Promise<any> {
  const match = await prisma.match.findUniqueOrThrow({ where: { id: matchId } });
  const cycleBalls = await prisma.ball.findMany({
    where: { matchId, cycle: match.cycle },
    orderBy: { seq: 'asc' },
  });
  const state = deriveState(match, cycleBalls);
  const outcome = pickOutcome(rng);
  const legalBefore = state.legalBalls;
  const over = state.currentOver;
  const ballInOver = outcome.isLegal ? (legalBefore % 6) + 1 : legalBefore % 6;
  const totalRuns = outcome.batterRuns + outcome.extraRuns;

  const maxSeq = await prisma.ball.aggregate({ where: { matchId }, _max: { seq: true } });
  const seq = (maxSeq._max.seq ?? 0) + 1;

  // Persist BEFORE broadcast.
  const ball = await prisma.ball.create({
    data: {
      matchId, seq, cycle: match.cycle, innings: match.innings, over, ballInOver,
      isLegal: outcome.isLegal,
      batter: state.striker,
      bowler: bowlerForOver(match.innings, over),
      batterRuns: outcome.batterRuns,
      extraRuns: outcome.extraRuns,
      extraType: outcome.extraType,
      totalRuns,
      isWicket: outcome.isWicket,
      wicketType: outcome.wicketType,
    },
  });

  const inningsBalls = [...cycleBalls.filter((b) => b.innings === match.innings), ball];
  const score = computeInnings(inningsBalls as BallLike[]);
  const overComplete = outcome.isLegal && ballInOver === 6;
  const inningsOver =
    score.wickets >= 10 ||
    score.legalBalls >= 120 ||
    (match.innings === 2 && match.target != null && score.runs >= match.target);

  if (overComplete || inningsOver) {
    await settleOver(matchId, match.cycle, match.innings, over);
  }

  let nextMatch = match;
  if (inningsOver) {
    await voidFuturePredictions(matchId, match.cycle, match.innings, over);
    if (match.innings === 1) {
      nextMatch = await prisma.match.update({
        where: { id: matchId },
        data: { innings: 2, target: score.runs + 1, status: 'live' },
      });
    } else {
      // New cycle: seq keeps increasing, innings resets.
      nextMatch = await prisma.match.update({
        where: { id: matchId },
        data: { innings: 1, target: null, cycle: match.cycle + 1, status: 'live' },
      });
    }
  }

  const nextCycleBalls = nextMatch.cycle === match.cycle ? [...cycleBalls, ball] : [];
  const nextState = deriveState(nextMatch, nextCycleBalls as BallLike[]);
  const scoreboard = {
    cycle: ball.cycle,
    innings: ball.innings,
    battingTeam: battingTeam(ball.innings),
    bowlingTeam: bowlingTeam(ball.innings),
    runs: score.runs,
    wickets: score.wickets,
    legalBalls: score.legalBalls,
    overs: score.overs,
    runRate: score.runRate,
    target: match.innings === 2 ? match.target : null,
    requiredRunRate:
      match.innings === 2 && match.target != null && score.legalBalls < 120
        ? Math.round((Math.max(0, match.target - score.runs) / ((120 - score.legalBalls) / 6)) * 100) / 100
        : null,
    currentOver: over,
    striker: nextState.striker,
    nonStriker: nextState.nonStriker,
    thisOver: inningsBalls
      .filter((b: any) => b.over === over)
      .map((b: any) => ({ seq: b.seq, label: ballLabel(b as BallLike), totalRuns: b.totalRuns, isWicket: b.isWicket })),
    predictionTarget: nextState.predictionTarget,
    nextCycle: nextMatch.cycle,
    nextInnings: nextMatch.innings,
  };

  await hub.publishBall(ball, { scoreboard });
  enqueueCommentary(ball); // async, never blocks the feed
  return { ...serializeBall(ball), scoreboard };
}

let timer: NodeJS.Timeout | null = null;
export function startSimulator(matchId = 'demo'): void {
  if (!simulatorEnabled || timer) return; // idempotent singleton
  const tick = () => {
    generateNextBall(matchId).catch((err) => console.error('[simulator]', err?.message ?? err));
  };
  tick();
  timer = setInterval(tick, env.SIMULATOR_INTERVAL_MS);
  timer.unref?.();
}
export function stopSimulator(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export { HOME_TEAM, AWAY_TEAM };
