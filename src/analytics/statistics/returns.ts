import { mean, stdev } from './descriptive';

/** Simple returns r_t = p_t / p_{t-1} - 1. Output length = input length - 1. */
export function simpleReturns(prices: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1] as number;
    out.push((prices[i] as number) / prev - 1);
  }
  return out;
}

/** Log returns ln(p_t / p_{t-1}). */
export function logReturns(prices: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    out.push(Math.log((prices[i] as number) / (prices[i - 1] as number)));
  }
  return out;
}

/** Annualised volatility from periodic returns. */
export function annualisedVolatility(returns: readonly number[], periodsPerYear = 252): number {
  return stdev(returns) * Math.sqrt(periodsPerYear);
}

/** Total compounded return of a return series. */
export function compoundReturn(returns: readonly number[]): number {
  let g = 1;
  for (const r of returns) g *= 1 + r;
  return g - 1;
}

/** Compound annual growth rate from periodic returns. */
export function annualisedReturn(returns: readonly number[], periodsPerYear = 252): number {
  if (returns.length === 0) return NaN;
  const g = 1 + compoundReturn(returns);
  if (g <= 0) return -1;
  return g ** (periodsPerYear / returns.length) - 1;
}

/** Sharpe ratio (risk-free rate expressed per period). */
export function sharpeRatio(returns: readonly number[], rfPerPeriod = 0, periodsPerYear = 252): number {
  const ex = returns.map((r) => r - rfPerPeriod);
  const s = stdev(ex);
  if (!(s > 0)) return NaN;
  return (mean(ex) / s) * Math.sqrt(periodsPerYear);
}

/** Sortino ratio using downside deviation relative to the target (default 0). */
export function sortinoRatio(returns: readonly number[], targetPerPeriod = 0, periodsPerYear = 252): number {
  if (returns.length < 2) return NaN;
  let acc = 0;
  for (const r of returns) {
    const d = Math.min(0, r - targetPerPeriod);
    acc += d * d;
  }
  const dd = Math.sqrt(acc / returns.length);
  if (!(dd > 0)) return NaN;
  return ((mean(returns) - targetPerPeriod) / dd) * Math.sqrt(periodsPerYear);
}

export interface DrawdownResult {
  /** Maximum drawdown as a positive fraction (0.25 = -25%). */
  maxDrawdown: number;
  peakIndex: number;
  troughIndex: number;
  /** Index where the price regained the prior peak, or -1 if not recovered. */
  recoveryIndex: number;
  /** Current drawdown from the running peak at the last observation. */
  currentDrawdown: number;
}

export function maxDrawdown(prices: readonly number[]): DrawdownResult {
  let peak = -Infinity;
  let peakIdx = 0;
  let best = 0;
  let bestPeak = 0;
  let bestTrough = 0;
  for (let i = 0; i < prices.length; i++) {
    const p = prices[i] as number;
    if (p > peak) {
      peak = p;
      peakIdx = i;
    }
    const dd = peak > 0 ? 1 - p / peak : 0;
    if (dd > best) {
      best = dd;
      bestPeak = peakIdx;
      bestTrough = i;
    }
  }
  let recovery = -1;
  if (best > 0) {
    const peakPrice = prices[bestPeak] as number;
    for (let i = bestTrough + 1; i < prices.length; i++) {
      if ((prices[i] as number) >= peakPrice) {
        recovery = i;
        break;
      }
    }
  }
  const last = prices[prices.length - 1];
  const current = last !== undefined && peak > 0 ? 1 - last / peak : 0;
  return { maxDrawdown: best, peakIndex: bestPeak, troughIndex: bestTrough, recoveryIndex: recovery, currentDrawdown: current };
}
