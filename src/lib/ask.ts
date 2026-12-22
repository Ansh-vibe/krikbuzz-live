import { computeInnings, oversString, type BallLike } from './score.js';
import { battingTeam } from './teams.js';

// "Ask the match": deterministic stats engine over persisted balls. Facts are
// retrieved and calculated in code first; an LLM (if configured) may only
// rephrase, and its output is rejected if it contains any number that is not
// in the retrieved facts. Unanswerable questions get an honest refusal.

export interface AskContext {
  cycle: number;
  innings: number;
  target: number | null;
  balls: BallLike[]; // current cycle, ascending
}

export interface AskResult {
  answer: string;
  facts: (number | string)[];
  supported: boolean;
}

const REFUSAL =
  "I can't answer that from the stored match data. Try asking about the score, top scorer, wickets, run rate, last over, boundaries, or the target.";

function batterStats(balls: BallLike[]) {
  const map = new Map<string, { runs: number; balls: number; fours: number; sixes: number; out: boolean }>();
  for (const b of balls) {
    const s = map.get(b.batter) ?? { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
    s.runs += b.batterRuns;
    if (b.extraType !== 'wide') s.balls += 1;
    if (b.batterRuns === 4) s.fours += 1;
    if (b.batterRuns === 6) s.sixes += 1;
    if (b.isWicket) s.out = true;
    map.set(b.batter, s);
  }
  return map;
}

export function answerQuestion(rawQuestion: string, ctx: AskContext): AskResult {
  const q = rawQuestion.toLowerCase().trim();
  const current = ctx.balls.filter((b) => b.innings === ctx.innings);
  const score = computeInnings(current);
  const team = battingTeam(ctx.innings);
  const facts: (number | string)[] = [score.runs, score.wickets, score.overs, score.runRate, team];

  if (/\b(top scorer|highest scorer|most runs|best batter|leading scorer)\b/.test(q)) {
    const stats = batterStats(ctx.balls);
    if (stats.size === 0) return { answer: 'No balls have been bowled yet in this match, so there is no top scorer.', facts, supported: true };
    const [name, s] = [...stats.entries()].sort((a, b) => b[1].runs - a[1].runs)[0];
    return {
      answer: `${name} is the top scorer with ${s.runs} runs off ${s.balls} balls (${s.fours} fours, ${s.sixes} sixes)${s.out ? ', and is out' : ', and is not out'}.`,
      facts: [...facts, name, s.runs, s.balls, s.fours, s.sixes],
      supported: true,
    };
  }

  // Batter-specific: "how many runs did <name> score / fours has <name> hit"
  const stats = batterStats(ctx.balls);
  for (const [name, s] of stats) {
    if (q.includes(name.toLowerCase()) || q.includes(name.split(' ')[0].toLowerCase())) {
      return {
        answer: `${name} has scored ${s.runs} runs off ${s.balls} balls, with ${s.fours} fours and ${s.sixes} sixes${s.out ? ', and is out' : ', and is not out'}.`,
        facts: [...facts, name, s.runs, s.balls, s.fours, s.sixes],
        supported: true,
      };
    }
  }

  if (/\b(score|how many runs|total runs|runs scored)\b/.test(q) && !/last over/.test(q)) {
    return {
      answer: `${team} are ${score.runs}/${score.wickets} after ${score.overs} overs in innings ${ctx.innings}, scoring at ${score.runRate} runs per over.`,
      facts: [...facts, ctx.innings],
      supported: true,
    };
  }
  if (/\b(wickets?|wickets fallen|how many out)\b/.test(q)) {
    return { answer: `${score.wickets} wicket${score.wickets === 1 ? '' : 's'} have fallen in innings ${ctx.innings}; ${team} are ${score.runs}/${score.wickets}.`, facts: [...facts, ctx.innings], supported: true };
  }
  if (/\b(run rate|crr|scoring rate)\b/.test(q) && !/required/.test(q)) {
    return { answer: `The current run rate is ${score.runRate} runs per over (${score.runs} runs in ${score.overs} overs).`, facts, supported: true };
  }
  if (/\blast over\b/.test(q)) {
    const completed = Math.floor(score.legalBalls / 6);
    if (completed === 0) return { answer: 'No over has been completed yet in this innings.', facts, supported: true };
    const runs = current.filter((b) => b.over === completed).reduce((s, b) => s + b.totalRuns, 0);
    const wkts = current.filter((b) => b.over === completed && b.isWicket).length;
    return {
      answer: `Over ${completed} produced ${runs} runs${wkts ? ` and ${wkts} wicket${wkts > 1 ? 's' : ''}` : ''}.`,
      facts: [...facts, completed, runs, wkts],
      supported: true,
    };
  }
  if (/\b(last ball|previous ball|just happened)\b/.test(q)) {
    const last = ctx.balls[ctx.balls.length - 1];
    if (!last) return { answer: 'No balls have been bowled yet.', facts, supported: true };
    const desc = last.isWicket
      ? `${last.bowler} dismissed ${last.batter} (${last.wicketType ?? 'out'})`
      : `${last.batter} scored ${last.totalRuns} run${last.totalRuns === 1 ? '' : 's'} off ${last.bowler}${last.extraType ? ` (${last.extraType})` : ''}`;
    return { answer: `On the last ball (over ${last.over}.${last.ballInOver}), ${desc}.`, facts: [...facts, last.over, last.ballInOver, last.totalRuns, last.batter, last.bowler], supported: true };
  }
  if (/\b(fours|boundaries|sixes)\b/.test(q)) {
    const fours = ctx.balls.filter((b) => b.batterRuns === 4).length;
    const sixes = ctx.balls.filter((b) => b.batterRuns === 6).length;
    return { answer: `There have been ${fours} fours and ${sixes} sixes in this match so far.`, facts: [...facts, fours, sixes], supported: true };
  }
  if (/\b(target|need|required|chase)\b/.test(q) || /\bwho (is|are) (winning|on top)\b/.test(q)) {
    if (ctx.innings === 2 && ctx.target != null) {
      const needed = Math.max(0, ctx.target - score.runs);
      const ballsLeft = Math.max(0, 120 - score.legalBalls);
      const rrr = ballsLeft > 0 ? Math.round((needed / (ballsLeft / 6)) * 100) / 100 : 0;
      return {
        answer: `${team} need ${needed} runs from ${ballsLeft} balls to reach the target of ${ctx.target}, a required run rate of ${rrr}.`,
        facts: [...facts, needed, ballsLeft, ctx.target, rrr],
        supported: true,
      };
    }
    return { answer: `It is innings ${ctx.innings}, so there is no chase target yet. ${team} are ${score.runs}/${score.wickets} after ${score.overs} overs.`, facts: [...facts, ctx.innings], supported: true };
  }
  if (/\b(overs? (left|remaining)|balls left)\b/.test(q)) {
    const ballsLeft = Math.max(0, 120 - score.legalBalls);
    return { answer: `${ballsLeft} balls (${oversString(ballsLeft)} overs) remain in innings ${ctx.innings}.`, facts: [...facts, ballsLeft, oversString(ballsLeft), ctx.innings], supported: true };
  }

  return { answer: REFUSAL, facts, supported: false };
}
