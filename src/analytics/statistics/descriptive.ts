/**
 * Descriptive statistics. All functions ignore nothing implicitly: callers must
 * pass finite numbers. Functions return NaN when the sample is too small.
 */

export function sum(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? NaN : sum(xs) / xs.length;
}

/** Sample variance (n - 1 denominator). */
export function variance(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  const m = mean(xs);
  let acc = 0;
  for (const x of xs) acc += (x - m) ** 2;
  return acc / (n - 1);
}

/** Sample standard deviation. */
export function stdev(xs: readonly number[]): number {
  return Math.sqrt(variance(xs));
}

export function median(xs: readonly number[]): number {
  return quantile(xs, 0.5);
}

/** Linear-interpolated quantile (type 7, as in R/NumPy default). */
export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

/** Sample skewness (adjusted Fisher–Pearson). */
export function skewness(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 3) return NaN;
  const m = mean(xs);
  const s = stdev(xs);
  if (!(s > 0)) return NaN;
  let acc = 0;
  for (const x of xs) acc += ((x - m) / s) ** 3;
  return (n / ((n - 1) * (n - 2))) * acc;
}

/** Sample excess kurtosis (unbiased estimator). */
export function excessKurtosis(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 4) return NaN;
  const m = mean(xs);
  const s = stdev(xs);
  if (!(s > 0)) return NaN;
  let acc = 0;
  for (const x of xs) acc += ((x - m) / s) ** 4;
  return (
    ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * acc -
    (3 * (n - 1) ** 2) / ((n - 2) * (n - 3))
  );
}

/** z-score of `x` relative to the sample `xs`. */
export function zScore(x: number, xs: readonly number[]): number {
  const s = stdev(xs);
  if (!(s > 0)) return NaN;
  return (x - mean(xs)) / s;
}

/** Fraction of values in `xs` that are <= x (empirical CDF). */
export function percentileRank(x: number, xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  let c = 0;
  for (const v of xs) if (v <= x) c++;
  return c / xs.length;
}
