/**
 * Moving averages. Outputs are aligned with the input (same length); values are
 * NaN until enough observations exist. No value ever uses data after its index.
 */

export function sma(xs: readonly number[], period: number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  if (period <= 0) return out;
  let acc = 0;
  for (let i = 0; i < xs.length; i++) {
    acc += xs[i] as number;
    if (i >= period) acc -= xs[i - period] as number;
    if (i >= period - 1) out[i] = acc / period;
  }
  return out;
}

/** EMA with smoothing 2/(n+1), seeded by the SMA of the first `period` values. */
export function ema(xs: readonly number[], period: number): number[] {
  return expSmooth(xs, period, 2 / (period + 1));
}

/** Wilder's smoothing (RMA), alpha = 1/n, seeded by the SMA of the first `period` values. */
export function wilder(xs: readonly number[], period: number): number[] {
  return expSmooth(xs, period, 1 / period);
}

function expSmooth(xs: readonly number[], period: number, alpha: number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  // Skip leading NaNs so indicators can be chained (e.g. MACD signal line).
  let start = 0;
  while (start < xs.length && !Number.isFinite(xs[start] as number)) start++;
  if (xs.length - start < period) return out;
  let seed = 0;
  for (let i = start; i < start + period; i++) seed += xs[i] as number;
  let prev = seed / period;
  out[start + period - 1] = prev;
  for (let i = start + period; i < xs.length; i++) {
    prev = alpha * (xs[i] as number) + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}
