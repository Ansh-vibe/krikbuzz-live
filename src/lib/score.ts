// Pure cricket scoring logic. Legal balls are always integers; cricket
// notation (12.3) is only a display format, never a decimal number.

export interface BallLike {
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  batter: string;
  bowler: string;
  batterRuns: number;
  extraRuns: number;
  extraType: string | null;
  totalRuns: number;
  isWicket: boolean;
  wicketType?: string | null;
  commentary?: string | null;
  commentarySource?: string | null;
  createdAt?: Date | string;
}

export function oversString(legalBalls: number): string {
  const overs = Math.floor(legalBalls / 6);
  const balls = legalBalls % 6;
  return `${overs}.${balls}`;
}

export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

export interface InningsScore {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

export function computeInnings(balls: BallLike[]): InningsScore {
  let runs = 0, wickets = 0, legalBalls = 0;
  for (const b of balls) {
    runs += b.totalRuns;
    if (b.isWicket) wickets += 1;
    if (b.isLegal) legalBalls += 1;
  }
  return { runs, wickets, legalBalls, overs: oversString(legalBalls), runRate: runRate(runs, legalBalls) };
}

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export function bucketForRuns(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 exact bucket, 3 adjacent bucket, 0 otherwise. Extremes are not adjacent. */
export function pointsFor(bucket: string, actualOverRuns: number): number {
  const actual = bucketForRuns(actualOverRuns);
  if (bucket === actual) return 10;
  const order: string[] = [...BUCKETS];
  return Math.abs(order.indexOf(bucket) - order.indexOf(actual)) === 1 ? 3 : 0;
}

export function overRuns(balls: BallLike[], cycle: number, innings: number, over: number): number {
  return balls
    .filter((b) => b.cycle === cycle && b.innings === innings && b.over === over)
    .reduce((sum, b) => sum + b.totalRuns, 0);
}

/** Runs the batters actually crossed for (penalty run of wide/no-ball excluded). */
export function crossedRuns(b: BallLike): number {
  if (b.extraType === 'wide' || b.extraType === 'noball') {
    return b.batterRuns + Math.max(0, b.extraRuns - 1);
  }
  return b.batterRuns + b.extraRuns; // bye / leg-bye / normal
}

export function ballLabel(b: BallLike): string {
  if (b.isWicket) return 'W';
  if (b.extraType === 'wide') return b.totalRuns > 1 ? `${b.totalRuns}wd` : 'wd';
  if (b.extraType === 'noball') return b.batterRuns > 0 ? `${b.batterRuns}nb` : 'nb';
  if (b.extraType === 'bye') return `${b.extraRuns}b`;
  if (b.extraType === 'legbye') return `${b.extraRuns}lb`;
  return String(b.batterRuns);
}
