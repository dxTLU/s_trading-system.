import { sma, wilder } from './moving-averages';

export interface BollingerResult {
  middle: number[];
  upper: number[];
  lower: number[];
  /** (upper - lower) / middle */
  bandwidth: number[];
  /** (close - lower) / (upper - lower) */
  percentB: number[];
}

/** Bollinger Bands using the population standard deviation (Bollinger's convention). */
export function bollinger(closes: readonly number[], period = 20, k = 2): BollingerResult {
  const middle = sma(closes, period);
  const upper = new Array<number>(closes.length).fill(NaN);
  const lower = new Array<number>(closes.length).fill(NaN);
  const bandwidth = new Array<number>(closes.length).fill(NaN);
  const percentB = new Array<number>(closes.length).fill(NaN);
  for (let i = period - 1; i < closes.length; i++) {
    const m = middle[i] as number;
    let acc = 0;
    for (let j = i - period + 1; j <= i; j++) acc += ((closes[j] as number) - m) ** 2;
    const sd = Math.sqrt(acc / period);
    const u = m + k * sd;
    const l = m - k * sd;
    upper[i] = u;
    lower[i] = l;
    bandwidth[i] = m !== 0 ? (u - l) / m : NaN;
    percentB[i] = u !== l ? ((closes[i] as number) - l) / (u - l) : 0.5;
  }
  return { middle, upper, lower, bandwidth, percentB };
}

export function trueRange(highs: readonly number[], lows: readonly number[], closes: readonly number[]): number[] {
  return highs.map((h, i) => {
    const l = lows[i] as number;
    if (i === 0) return h - l;
    const pc = closes[i - 1] as number;
    return Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  });
}

/** Average True Range (Wilder). The first TR (no previous close) is excluded from the seed. */
export function atr(highs: readonly number[], lows: readonly number[], closes: readonly number[], period = 14): number[] {
  const tr = trueRange(highs, lows, closes);
  const out = new Array<number>(tr.length).fill(NaN);
  const smoothed = wilder(tr.slice(1), period);
  smoothed.forEach((v, i) => (out[i + 1] = v));
  return out;
}
