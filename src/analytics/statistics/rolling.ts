import { mean, stdev } from './descriptive';

/** Apply `fn` over a trailing window. Output aligned with input; NaN until the window fills. */
export function rolling(xs: readonly number[], window: number, fn: (w: number[]) => number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  for (let i = window - 1; i < xs.length; i++) out[i] = fn(xs.slice(i - window + 1, i + 1));
  return out;
}

export const rollingMean = (xs: readonly number[], w: number) => rolling(xs, w, mean);
export const rollingStdev = (xs: readonly number[], w: number) => rolling(xs, w, stdev);
