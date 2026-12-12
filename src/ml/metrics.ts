/**
 * Probability-forecast metrics. `p` are predicted probabilities of the positive
 * class, `y` the observed outcomes (0/1). All functions are pure.
 */
import { mulberry32 } from '../utils/prng';

const EPS = 1e-6;
const clampP = (p: number) => Math.min(1 - EPS, Math.max(EPS, p));

/** Mean squared error of probability forecasts (lower is better; 0.25 = always saying 50%). */
export function brier(p: ArrayLike<number>, y: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) s += ((p[i] as number) - (y[i] as number)) ** 2;
  return p.length ? s / p.length : NaN;
}

/** Mean negative log-likelihood (natural log). */
export function logLoss(p: ArrayLike<number>, y: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const q = clampP(p[i] as number);
    s -= (y[i] as number) === 1 ? Math.log(q) : Math.log(1 - q);
  }
  return p.length ? s / p.length : NaN;
}

/** Share of forecasts on the right side of 50%. */
export function accuracy(p: ArrayLike<number>, y: ArrayLike<number>): number {
  let k = 0;
  for (let i = 0; i < p.length; i++) if (((p[i] as number) >= 0.5 ? 1 : 0) === (y[i] as number)) k++;
  return p.length ? k / p.length : NaN;
}

/** Area under the ROC curve (Mann–Whitney U with average ranks for ties). NaN if one class is absent. */
export function auc(p: ArrayLike<number>, y: ArrayLike<number>): number {
  const idx = Array.from({ length: p.length }, (_, i) => i).sort((a, b) => (p[a] as number) - (p[b] as number));
  const ranks = new Float64Array(p.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && p[idx[j + 1] as number] === p[idx[i] as number]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k] as number] = r;
    i = j + 1;
  }
  let pos = 0;
  let sumPos = 0;
  for (let i = 0; i < p.length; i++)
    if ((y[i] as number) === 1) {
      pos++;
      sumPos += ranks[i] as number;
    }
  const neg = p.length - pos;
  if (pos === 0 || neg === 0) return NaN;
  return (sumPos - (pos * (pos + 1)) / 2) / (pos * neg);
}

export interface ReliabilityBin {
  lo: number;
  hi: number;
  /** Mean forecast in the bin. */
  meanP: number;
  /** Observed frequency of the positive outcome in the bin. */
  freq: number;
  n: number;
}

/** Equal-width reliability bins over [0, 1]. Empty bins are omitted. */
export function reliability(p: ArrayLike<number>, y: ArrayLike<number>, bins = 10): ReliabilityBin[] {
  const sumP = new Float64Array(bins);
  const sumY = new Float64Array(bins);
  const n = new Float64Array(bins);
  for (let i = 0; i < p.length; i++) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor((p[i] as number) * bins)));
    sumP[b] = (sumP[b] as number) + (p[i] as number);
    sumY[b] = (sumY[b] as number) + (y[i] as number);
    n[b] = (n[b] as number) + 1;
  }
  const out: ReliabilityBin[] = [];
  for (let b = 0; b < bins; b++) {
    const c = n[b] as number;
    if (c > 0) out.push({ lo: b / bins, hi: (b + 1) / bins, meanP: (sumP[b] as number) / c, freq: (sumY[b] as number) / c, n: c });
  }
  return out;
}

/** Expected calibration error: count-weighted mean |forecast − observed frequency| over reliability bins. */
export function ece(p: ArrayLike<number>, y: ArrayLike<number>, bins = 10): number {
  if (!p.length) return NaN;
  let s = 0;
  for (const b of reliability(p, y, bins)) s += b.n * Math.abs(b.meanP - b.freq);
  return s / p.length;
}

/** Brier skill score of `p` against reference forecasts `ref`: 1 − B(p)/B(ref). Positive = better than the reference. */
export function brierSkill(p: ArrayLike<number>, ref: ArrayLike<number>, y: ArrayLike<number>): number {
  const b = brier(p, y);
  const r = brier(ref, y);
  return r > 0 ? 1 - b / r : NaN;
}

/**
 * Moving-block bootstrap of the Brier skill score. Overlapping forecast horizons
 * make consecutive errors dependent, so blocks of `blockLength` consecutive
 * forecasts are resampled (circularly) rather than single forecasts.
 * Returns the requested quantiles of the bootstrap distribution.
 */
export function bootstrapBrierSkill(
  p: ArrayLike<number>,
  ref: ArrayLike<number>,
  y: ArrayLike<number>,
  opts: { blockLength: number; replications?: number; quantiles: number[]; seed?: number },
): number[] {
  const n = p.length;
  if (n < 2) return opts.quantiles.map(() => NaN);
  const L = Math.max(1, Math.min(n, Math.round(opts.blockLength)));
  const reps = opts.replications ?? 500;
  const rand = mulberry32(opts.seed ?? 1234567);
  const errP = new Float64Array(n);
  const errR = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    errP[i] = ((p[i] as number) - (y[i] as number)) ** 2;
    errR[i] = ((ref[i] as number) - (y[i] as number)) ** 2;
  }
  const stats: number[] = [];
  for (let r = 0; r < reps; r++) {
    let sp = 0;
    let sr = 0;
    let k = 0;
    while (k < n) {
      const start = Math.floor(rand() * n);
      for (let j = 0; j < L && k < n; j++, k++) {
        const i = (start + j) % n;
        sp += errP[i] as number;
        sr += errR[i] as number;
      }
    }
    stats.push(sr > 0 ? 1 - sp / sr : 0);
  }
  stats.sort((a, b) => a - b);
  return opts.quantiles.map((q) => {
    const pos = Math.min(stats.length - 1, Math.max(0, q * (stats.length - 1)));
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return (stats[lo] as number) + ((stats[hi] as number) - (stats[lo] as number)) * (pos - lo);
  });
}
