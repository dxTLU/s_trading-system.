import { sma } from './moving-averages';

/** On-Balance Volume. */
export function obv(closes: readonly number[], volumes: readonly number[]): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  if (closes.length === 0) return out;
  let acc = 0;
  out[0] = 0;
  for (let i = 1; i < closes.length; i++) {
    const c = closes[i] as number;
    const p = closes[i - 1] as number;
    if (c > p) acc += volumes[i] as number;
    else if (c < p) acc -= volumes[i] as number;
    out[i] = acc;
  }
  return out;
}

/**
 * Rolling VWAP over `period` bars using the typical price (H+L+C)/3.
 * On daily bars this is a multi-day volume-weighted average, not an intraday VWAP.
 */
export function rollingVwap(
  highs: readonly number[],
  lows: readonly number[],
  closes: readonly number[],
  volumes: readonly number[],
  period = 20,
): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  for (let i = period - 1; i < closes.length; i++) {
    let pv = 0;
    let v = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const tp = ((highs[j] as number) + (lows[j] as number) + (closes[j] as number)) / 3;
      pv += tp * (volumes[j] as number);
      v += volumes[j] as number;
    }
    out[i] = v > 0 ? pv / v : NaN;
  }
  return out;
}

/** Anchored VWAP starting at `anchor` index. */
export function anchoredVwap(
  highs: readonly number[],
  lows: readonly number[],
  closes: readonly number[],
  volumes: readonly number[],
  anchor: number,
): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  let pv = 0;
  let v = 0;
  for (let i = Math.max(0, anchor); i < closes.length; i++) {
    const tp = ((highs[i] as number) + (lows[i] as number) + (closes[i] as number)) / 3;
    pv += tp * (volumes[i] as number);
    v += volumes[i] as number;
    out[i] = v > 0 ? pv / v : NaN;
  }
  return out;
}

/**
 * Relative volume: today's volume divided by the average of the previous `period`
 * bars (the current bar is excluded from the baseline).
 */
export function relativeVolume(volumes: readonly number[], period = 20): number[] {
  const base = sma(volumes, period);
  return volumes.map((v, i) => {
    const b = i > 0 ? (base[i - 1] as number) : NaN;
    return Number.isFinite(b) && b > 0 ? v / b : NaN;
  });
}
