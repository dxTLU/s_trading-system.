import { wilder } from './moving-averages';
import { trueRange } from './volatility';

export interface AdxResult {
  adx: number[];
  plusDI: number[];
  minusDI: number[];
}

/** Average Directional Index (Wilder). ADX measures trend strength, not direction. */
export function adx(highs: readonly number[], lows: readonly number[], closes: readonly number[], period = 14): AdxResult {
  const n = closes.length;
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  const tr = trueRange(highs, lows, closes).slice(1);
  for (let i = 1; i < n; i++) {
    const up = (highs[i] as number) - (highs[i - 1] as number);
    const down = (lows[i - 1] as number) - (lows[i] as number);
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
  }
  const sTR = wilder(tr, period);
  const sP = wilder(plusDM, period);
  const sM = wilder(minusDM, period);
  const plusDI = new Array<number>(n).fill(NaN);
  const minusDI = new Array<number>(n).fill(NaN);
  const dx: number[] = [];
  for (let i = 0; i < tr.length; i++) {
    const t = sTR[i] as number;
    if (!Number.isFinite(t) || t === 0) {
      dx.push(NaN);
      continue;
    }
    const p = (100 * (sP[i] as number)) / t;
    const m = (100 * (sM[i] as number)) / t;
    plusDI[i + 1] = p;
    minusDI[i + 1] = m;
    dx.push(p + m === 0 ? 0 : (100 * Math.abs(p - m)) / (p + m));
  }
  const adxRaw = wilder(dx, period);
  const out = new Array<number>(n).fill(NaN);
  adxRaw.forEach((v, i) => (out[i + 1] = v));
  return { adx: out, plusDI, minusDI };
}

export interface Level {
  price: number;
  kind: 'support' | 'resistance';
  /** Number of swing points clustered into this level. */
  touches: number;
  lastTouchIndex: number;
}

/**
 * Support and resistance from clustered swing highs/lows. A swing high at i requires
 * `lookback` lower highs on each side, so the most recent `lookback` bars cannot yet
 * confirm a swing (no look-ahead).
 */
export function supportResistance(
  highs: readonly number[],
  lows: readonly number[],
  closes: readonly number[],
  lookback = 5,
  tolerance = 0.015,
): Level[] {
  const swings: { price: number; i: number; type: 'high' | 'low' }[] = [];
  for (let i = lookback; i < highs.length - lookback; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if ((highs[j] as number) >= (highs[i] as number)) isHigh = false;
      if ((lows[j] as number) <= (lows[i] as number)) isLow = false;
    }
    if (isHigh) swings.push({ price: highs[i] as number, i, type: 'high' });
    if (isLow) swings.push({ price: lows[i] as number, i, type: 'low' });
  }
  const clusters: { prices: number[]; last: number }[] = [];
  for (const s of swings.sort((a, b) => a.price - b.price)) {
    const c = clusters[clusters.length - 1];
    const ref = c ? c.prices.reduce((x, y) => x + y, 0) / c.prices.length : NaN;
    if (c && Math.abs(s.price / ref - 1) <= tolerance) {
      c.prices.push(s.price);
      c.last = Math.max(c.last, s.i);
    } else clusters.push({ prices: [s.price], last: s.i });
  }
  const last = closes[closes.length - 1] ?? NaN;
  return clusters
    .map((c) => {
      const price = c.prices.reduce((x, y) => x + y, 0) / c.prices.length;
      return { price, kind: price <= last ? 'support' : 'resistance', touches: c.prices.length, lastTouchIndex: c.last } as Level;
    })
    .sort((a, b) => b.touches - a.touches || b.lastTouchIndex - a.lastTouchIndex);
}
