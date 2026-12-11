import { mean, quantile, stdev } from './descriptive';

/**
 * Historical Value at Risk: the loss threshold not exceeded with the given
 * confidence over one period, estimated from the empirical return distribution.
 * Returned as a positive fraction (0.03 = 3% loss).
 */
export function historicalVaR(returns: readonly number[], confidence = 0.95): number {
  if (returns.length === 0) return NaN;
  return Math.max(0, -quantile(returns, 1 - confidence));
}

/** Historical Expected Shortfall (CVaR): mean loss in the tail beyond VaR. Positive fraction. */
export function historicalExpectedShortfall(returns: readonly number[], confidence = 0.95): number {
  if (returns.length === 0) return NaN;
  const threshold = quantile(returns, 1 - confidence);
  const tail = returns.filter((r) => r <= threshold);
  if (tail.length === 0) return NaN;
  return Math.max(0, -mean(tail));
}

/** Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). */
export function normInv(p: number): number {
  if (p <= 0 || p >= 1) return p <= 0 ? -Infinity : Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  const [a0, a1, a2, a3, a4, a5] = a as [number, number, number, number, number, number];
  const [b0, b1, b2, b3, b4] = b as [number, number, number, number, number];
  const [c0, c1, c2, c3, c4, c5] = c as [number, number, number, number, number, number];
  const [d0, d1, d2, d3] = d as [number, number, number, number];
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) / ((((d0 * q + d1) * q + d2) * q + d3) * q + 1);
  }
  if (p > 1 - pl) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) / ((((d0 * q + d1) * q + d2) * q + d3) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a0 * r + a1) * r + a2) * r + a3) * r + a4) * r + a5) * q) / (((((b0 * r + b1) * r + b2) * r + b3) * r + b4) * r + 1);
}

/** Parametric (Gaussian) VaR. Positive fraction. Understates tail risk for fat-tailed returns. */
export function parametricVaR(returns: readonly number[], confidence = 0.95): number {
  const m = mean(returns);
  const s = stdev(returns);
  if (!Number.isFinite(s)) return NaN;
  return Math.max(0, -(m + normInv(1 - confidence) * s));
}
