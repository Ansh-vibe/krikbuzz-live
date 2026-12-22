import { describe, it, expect } from 'vitest';
import { computeInnings, oversString, runRate, bucketForRuns, pointsFor, type BallLike } from '../src/lib/score.js';
import { lexiconBlocks } from '../src/lib/moderation.js';
import { fallbackCommentary } from '../src/lib/commentary.js';
import { answerQuestion } from '../src/lib/ask.js';
import { deriveState, predictionOpen, pickOutcome } from '../src/lib/simulator.js';
import { numbersGrounded } from '../src/lib/llm.js';

let seq = 0;
function ball(partial: Partial<BallLike>): BallLike {
  seq += 1;
  return {
    seq, cycle: 1, innings: 1, over: 1, ballInOver: 1, isLegal: true,
    batter: 'Arjun Rathore', bowler: 'Suraj Pandey', batterRuns: 0, extraRuns: 0,
    extraType: null, totalRuns: 0, isWicket: false, wicketType: null, ...partial,
  };
}

describe('score calculation', () => {
  it('counts runs, wickets, legal balls only for overs', () => {
    const balls = [
      ball({ batterRuns: 4, totalRuns: 4, ballInOver: 1 }),
      ball({ extraRuns: 1, extraType: 'wide', totalRuns: 1, isLegal: false, ballInOver: 1 }),
      ball({ batterRuns: 1, totalRuns: 1, ballInOver: 2 }),
      ball({ isWicket: true, wicketType: 'bowled', ballInOver: 3 }),
      ball({ batterRuns: 6, extraRuns: 1, extraType: 'noball', totalRuns: 7, isLegal: false, ballInOver: 3 }),
      ball({ extraRuns: 2, extraType: 'bye', totalRuns: 2, ballInOver: 4 }),
    ];
    const s = computeInnings(balls);
    expect(s.runs).toBe(15);
    expect(s.wickets).toBe(1);
    expect(s.legalBalls).toBe(4);
    expect(s.overs).toBe('0.4');
    expect(s.runRate).toBe(22.5);
  });
  it('overs notation is not decimal', () => {
    expect(oversString(75)).toBe('12.3');
    expect(oversString(120)).toBe('20.0');
    expect(oversString(0)).toBe('0.0');
    expect(runRate(0, 0)).toBe(0);
    expect(runRate(60, 60)).toBe(6);
  });
});

describe('prediction buckets and scoring', () => {
  it('bucket boundaries', () => {
    expect(bucketForRuns(0)).toBe('0-5');
    expect(bucketForRuns(5)).toBe('0-5');
    expect(bucketForRuns(6)).toBe('6-10');
    expect(bucketForRuns(10)).toBe('6-10');
    expect(bucketForRuns(11)).toBe('11+');
  });
  it('10 exact, 3 adjacent, 0 for extremes', () => {
    expect(pointsFor('6-10', 8)).toBe(10);
    expect(pointsFor('0-5', 8)).toBe(3);
    expect(pointsFor('11+', 8)).toBe(3);
    expect(pointsFor('0-5', 15)).toBe(0);
    expect(pointsFor('11+', 2)).toBe(0);
  });
});

describe('moderation lexicon', () => {
  it('blocks abuse incl obfuscation and Hinglish', () => {
    expect(lexiconBlocks('you are a chutiya')).toBe(true);
    expect(lexiconBlocks('f u c k off')).toBe(true);
    expect(lexiconBlocks('what a f*cking shot')).toBe(false); // masked vowel not in list: documented limit
    expect(lexiconBlocks('madarchod')).toBe(true);
  });
  it('allows clean cricket chat', () => {
    expect(lexiconBlocks('What a class shot, brilliant timing!')).toBe(false);
    expect(lexiconBlocks('Kings need 12 off 6, come on!')).toBe(false);
  });
});

describe('commentary fallback accuracy', () => {
  it('never calls a dot a boundary or invents a wicket', () => {
    expect(fallbackCommentary(ball({ batterRuns: 0 }))).toMatch(/Dot ball/);
    expect(fallbackCommentary(ball({ batterRuns: 4, totalRuns: 4 }))).toMatch(/FOUR/);
    expect(fallbackCommentary(ball({ batterRuns: 6, totalRuns: 6 }))).toMatch(/SIX/);
    expect(fallbackCommentary(ball({ isWicket: true, wicketType: 'lbw' }))).toMatch(/WICKET/);
    expect(fallbackCommentary(ball({ extraType: 'wide', extraRuns: 1, totalRuns: 1, isLegal: false }))).toMatch(/Wide/);
  });
});

describe('ask the match grounding', () => {
  const balls = [
    ball({ batter: 'Arjun Rathore', batterRuns: 4, totalRuns: 4, ballInOver: 1 }),
    ball({ batter: 'Arjun Rathore', batterRuns: 6, totalRuns: 6, ballInOver: 2 }),
    ball({ batter: 'Vikram Sethi', batterRuns: 1, totalRuns: 1, ballInOver: 3 }),
  ];
  const ctx = { cycle: 1, innings: 1, target: null, balls };
  it('top scorer from stored data', () => {
    const r = answerQuestion('Who is the top scorer?', ctx);
    expect(r.answer).toContain('Arjun Rathore');
    expect(r.answer).toContain('10 runs');
  });
  it('score and boundaries', () => {
    expect(answerQuestion('What is the score?', ctx).answer).toContain('11/0');
    expect(answerQuestion('How many fours and sixes?', ctx).answer).toContain('1 fours and 1 sixes');
  });
  it('refuses what data cannot answer', () => {
    const r = answerQuestion('Who won the IPL in 2020?', ctx);
    expect(r.supported).toBe(false);
    expect(r.answer).toMatch(/can't answer/);
  });
  it('numeric validation rejects invented numbers', () => {
    expect(numbersGrounded('He scored 10 runs', [10])).toBe(true);
    expect(numbersGrounded('He scored 99 runs', [10])).toBe(false);
  });
});

describe('simulator state derivation', () => {
  it('prediction window: locked once over starts, future overs open', () => {
    const match = { cycle: 1, innings: 1, target: null };
    const empty = deriveState(match, []);
    expect(predictionOpen(empty, 1, 1)).toBe(true);
    const oneBall = deriveState(match, [ball({ batterRuns: 1, totalRuns: 1, ballInOver: 1 })]);
    expect(predictionOpen(oneBall, 1, 1)).toBe(false);
    expect(predictionOpen(oneBall, 1, 2)).toBe(true);
    expect(predictionOpen(oneBall, 2, 5)).toBe(true);
    expect(oneBall.predictionTarget).toEqual({ innings: 1, over: 2 });
  });
  it('strike rotates on odd runs and over change; new batter after wicket', () => {
    const match = { cycle: 1, innings: 1, target: null };
    const balls = [
      ball({ batterRuns: 1, totalRuns: 1, ballInOver: 1 }),
      ball({ isWicket: true, wicketType: 'bowled', ballInOver: 2, batter: 'Vikram Sethi' }),
    ];
    const s = deriveState(match, balls);
    expect(s.striker).toBe('Rohan Malhotra');
    expect(s.wickets).toBe(1);
  });
  it('outcome picker produces legal/illegal variety deterministically', () => {
    expect(pickOutcome(() => 0.1).batterRuns).toBe(0);
    expect(pickOutcome(() => 0.8).batterRuns).toBe(4);
    expect(pickOutcome(() => 0.96).extraType).toBe('wide');
    expect(pickOutcome(() => 0.96).isLegal).toBe(false);
  });
});
