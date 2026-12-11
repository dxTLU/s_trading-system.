import { mean } from './descriptive';

/** Pearson correlation of two equal-length samples. NaN if undefined. */
export function pearson(xs: readonly number[], ys: readonly number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return NaN;
  const a = xs.slice(0, n);
  const b = ys.slice(0, n);
  const ma = mean(a);
  const mb = mean(b);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = (a[i] as number) - ma;
    const db = (b[i] as number) - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  if (saa === 0 || sbb === 0) return NaN;
  return sab / Math.sqrt(saa * sbb);
}

/** Ranks with average ties (1-based). */
export function ranks(xs: readonly number[]): number[] {
  const idx = xs.map((v, i) => ({ v, i })).sort((p, q) => p.v - q.v);
  const out = new Array<number>(xs.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && (idx[j + 1] as { v: number }).v === (idx[i] as { v: number }).v) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[(idx[k] as { i: number }).i] = avg;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation. */
export function spearman(xs: readonly number[], ys: readonly number[]): number {
  const n = Math.min(xs.length, ys.length);
  return pearson(ranks(xs.slice(0, n)), ranks(ys.slice(0, n)));
}

export interface LinearFit {
  slope: number;
  intercept: number;
  r2: number;
  n: number;
  /** Standard error of the slope. */
  slopeStdErr: number;
  /** t-statistic of the slope (slope / stderr). */
  tStat: number;
}

/** Ordinary least squares y = a + b x. */
export function linearRegression(xs: readonly number[], ys: readonly number[]): LinearFit {
  const n = Math.min(xs.length, ys.length);
  const nan: LinearFit = { slope: NaN, intercept: NaN, r2: NaN, n, slopeStdErr: NaN, tStat: NaN };
  if (n < 3) return nan;
  const mx = mean(xs.slice(0, n));
  const my = mean(ys.slice(0, n));
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] as number) - mx;
    const dy = (ys[i] as number) - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0) return nan;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let sse = 0;
  for (let i = 0; i < n; i++) {
    const e = (ys[i] as number) - (intercept + slope * (xs[i] as number));
    sse += e * e;
  }
  const r2 = syy === 0 ? NaN : 1 - sse / syy;
  const slopeStdErr = Math.sqrt(sse / (n - 2) / sxx);
  return { slope, intercept, r2, n, slopeStdErr, tStat: slopeStdErr > 0 ? slope / slopeStdErr : NaN };
}

/** Pearson correlation matrix for named series of equal length. */
export function correlationMatrix(series: Record<string, readonly number[]>): {
  labels: string[];
  matrix: number[][];
} {
  const labels = Object.keys(series);
  const matrix = labels.map((a) =>
    labels.map((b) => (a === b ? 1 : pearson(series[a] as number[], series[b] as number[]))),
  );
  return { labels, matrix };
}
