import { ema, sma, wilder } from './moving-averages';

/** Relative Strength Index (Wilder). Range 0..100. */
export function rsi(closes: readonly number[], period = 14): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  if (closes.length <= period) return out;
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    gains.push(Math.max(0, d));
    losses.push(Math.max(0, -d));
  }
  const ag = wilder(gains, period);
  const al = wilder(losses, period);
  for (let i = 0; i < gains.length; i++) {
    const g = ag[i] as number;
    const l = al[i] as number;
    if (!Number.isFinite(g) || !Number.isFinite(l)) continue;
    out[i + 1] = l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l);
  }
  return out;
}

export interface MacdResult {
  macd: number[];
  signal: number[];
  histogram: number[];
}

/** MACD (fast EMA - slow EMA), signal = EMA of MACD, histogram = MACD - signal. */
export function macd(closes: readonly number[], fast = 12, slow = 26, signalPeriod = 9): MacdResult {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const line = closes.map((_, i) => (f[i] as number) - (s[i] as number));
  const signal = ema(line, signalPeriod);
  const histogram = line.map((v, i) => v - (signal[i] as number));
  return { macd: line, signal, histogram };
}

/** Rate of change over `period` bars, as a fraction. */
export function rateOfChange(closes: readonly number[], period = 10): number[] {
  return closes.map((c, i) => (i >= period ? c / (closes[i - period] as number) - 1 : NaN));
}

/** Stochastic %K and %D. */
export function stochastic(
  highs: readonly number[],
  lows: readonly number[],
  closes: readonly number[],
  period = 14,
  smooth = 3,
): { k: number[]; d: number[] } {
  const k = closes.map((c, i) => {
    if (i < period - 1) return NaN;
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hh = Math.max(hh, highs[j] as number);
      ll = Math.min(ll, lows[j] as number);
    }
    return hh === ll ? 50 : ((c - ll) / (hh - ll)) * 100;
  });
  const firstValid = k.findIndex((v) => Number.isFinite(v));
  const d = new Array<number>(k.length).fill(NaN);
  if (firstValid >= 0) {
    const tail = sma(k.slice(firstValid), smooth);
    tail.forEach((v, i) => (d[firstValid + i] = v));
  }
  return { k, d };
}
