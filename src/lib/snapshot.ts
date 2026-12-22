import { prisma } from './prisma.js';
import { serializeBall } from './hub.js';
import { computeInnings, ballLabel, type BallLike } from './score.js';
import { battingTeam, bowlingTeam } from './teams.js';
import { deriveState } from './simulator.js';

function inningsSummary(balls: BallLike[], innings: number) {
  const ib = balls.filter((b) => b.innings === innings);
  if (ib.length === 0) return null;
  const score = computeInnings(ib);
  const byBatter = new Map<string, number>();
  for (const b of ib) byBatter.set(b.batter, (byBatter.get(b.batter) ?? 0) + b.batterRuns);
  const top = [...byBatter.entries()].sort((a, b) => b[1] - a[1])[0];
  const fours = ib.filter((b) => b.batterRuns === 4).length;
  const sixes = ib.filter((b) => b.batterRuns === 6).length;
  const highlights = [
    `${battingTeam(innings)} scored ${score.runs}/${score.wickets} in ${score.overs} overs.`,
    top ? `${top[0]} top-scored with ${top[1]} runs.` : 'No batter faced a ball.',
    `${fours} fours and ${sixes} sixes were hit in the innings.`,
  ];
  return { innings, runs: score.runs, wickets: score.wickets, overs: score.overs, highlights };
}

export async function buildSnapshot(matchId: string) {
  const match = await prisma.match.findUnique({ where: { id: matchId } });
  if (!match) return null;
  const cycleBalls = await prisma.ball.findMany({
    where: { matchId, cycle: match.cycle },
    orderBy: { seq: 'asc' },
  });
  const maxSeq = await prisma.ball.aggregate({ where: { matchId }, _max: { seq: true } });
  const state = deriveState(match, cycleBalls as BallLike[]);
  const currentBalls = cycleBalls.filter((b) => b.innings === match.innings);
  const score = computeInnings(currentBalls as BallLike[]);
  const thisOverBalls = currentBalls.filter((b) => b.over === state.currentOver);
  const recentBalls = cycleBalls.slice(-60).map((b) => serializeBall(b));

  return {
    id: match.id,
    name: match.name,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    status: match.status,
    cycle: match.cycle,
    innings: match.innings,
    target: match.target,
    lastSeq: maxSeq._max.seq ?? 0,
    scoreboard: {
      cycle: match.cycle,
      innings: match.innings,
      battingTeam: battingTeam(match.innings),
      bowlingTeam: bowlingTeam(match.innings),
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
      currentOver: state.currentOver,
      striker: state.striker,
      nonStriker: state.nonStriker,
      thisOver: thisOverBalls.map((b) => ({ seq: b.seq, label: ballLabel(b as BallLike), totalRuns: b.totalRuns, isWicket: b.isWicket })),
      predictionTarget: state.predictionTarget,
      innings1: match.innings === 2 ? inningsSummary(cycleBalls as BallLike[], 1) : null,
    },
    recentBalls,
  };
}
