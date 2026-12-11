import { describe, expect, it } from 'vitest';
import {
  mean, variance, stdev, quantile, skewness, excessKurtosis, zScore, percentileRank,
  simpleReturns, logReturns, compoundReturn, annualisedReturn, sharpeRatio, sortinoRatio, maxDrawdown,
  pearson, spearman, linearRegression, correlationMatrix,
  historicalVaR, historicalExpectedShortfall, normInv, parametricVaR,
} from '../../src/analytics/statistics';
import { mulberry32, gaussian } from '../../src/utils/prng';

describe('descriptive statistics', () => {
  const xs = [2, 4, 4, 4, 5, 5, 7, 9];
  it('mean, sample variance, stdev', () => {
    expect(mean(xs)).toBe(5);
    expect(variance(xs)).toBeCloseTo(32 / 7);
    expect(stdev(xs)).toBeCloseTo(Math.sqrt(32 / 7));
  });
  it('type-7 quantiles', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0)).toBe(1);
    expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75);
  });
  it('skewness is zero for symmetric data and kurtosis is ~0 for normal samples', () => {
    expect(skewness([1, 2, 3, 4, 5])).toBeCloseTo(0);
    const r = mulberry32(1);
    const s = Array.from({ length: 20000 }, () => gaussian(r));
    expect(Math.abs(excessKurtosis(s))).toBeLessThan(0.15);
    expect(Math.abs(skewness(s))).toBeLessThan(0.08);
  });
  it('z-score and percentile rank', () => {
    expect(zScore(5, xs)).toBeCloseTo(0);
    expect(percentileRank(4, xs)).toBe(0.5);
  });
  it('returns NaN for samples that are too small', () => {
    expect(variance([1])).toBeNaN();
    expect(mean([])).toBeNaN();
  });
});

describe('returns and performance', () => {
  it('simple and log returns', () => {
    const r = simpleReturns([100, 110, 99]);
    expect(r[0]).toBeCloseTo(0.1);
    expect(r[1]).toBeCloseTo(-0.1);
    expect(logReturns([100, 100 * Math.E])[0]).toBeCloseTo(1);
  });
  it('compounding', () => {
    expect(compoundReturn([0.1, -0.1])).toBeCloseTo(-0.01);
    expect(annualisedReturn(Array(252).fill(0.0004))).toBeCloseTo(1.0004 ** 252 - 1);
  });
  it('Sharpe and Sortino are NaN without dispersion', () => {
    expect(sharpeRatio([0.01, 0.01, 0.01])).toBeNaN();
    expect(sortinoRatio([0.01, 0.02, 0.03])).toBeNaN();
    expect(sharpeRatio([0.01, -0.01, 0.02, 0])).toBeGreaterThan(0);
  });
  it('max drawdown with peak, trough and recovery', () => {
    const dd = maxDrawdown([100, 120, 90, 100, 130, 125]);
    expect(dd.maxDrawdown).toBeCloseTo(0.25);
    expect(dd.peakIndex).toBe(1);
    expect(dd.troughIndex).toBe(2);
    expect(dd.recoveryIndex).toBe(4);
    expect(dd.currentDrawdown).toBeCloseTo(5 / 130);
  });
});

describe('correlation and regression', () => {
  it('Pearson and Spearman', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1);
    expect(spearman([1, 2, 3, 4, 5], [1, 4, 9, 16, 25])).toBeCloseTo(1);
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNaN();
  });
  it('OLS recovers slope and intercept', () => {
    const x = [0, 1, 2, 3, 4, 5];
    const fit = linearRegression(x, x.map((v) => 3 + 2 * v));
    expect(fit.slope).toBeCloseTo(2);
    expect(fit.intercept).toBeCloseTo(3);
    expect(fit.r2).toBeCloseTo(1);
  });
  it('correlation matrix is symmetric with a unit diagonal', () => {
    const m = correlationMatrix({ a: [1, 2, 3, 5], b: [2, 1, 4, 3], c: [5, 3, 2, 1] });
    expect(m.matrix[0]?.[0]).toBe(1);
    expect(m.matrix[0]?.[1]).toBeCloseTo(m.matrix[1]?.[0] as number);
  });
});

describe('tail risk', () => {
  const rets = Array.from({ length: 100 }, (_, i) => (i - 50) / 1000); // -5% … +4.9%
  it('historical VaR and ES', () => {
    expect(historicalVaR(rets, 0.95)).toBeCloseTo(0.04505, 4);
    expect(historicalExpectedShortfall(rets, 0.95)).toBeGreaterThan(historicalVaR(rets, 0.95));
  });
  it('inverse normal CDF', () => {
    expect(normInv(0.975)).toBeCloseTo(1.959964, 5);
    expect(normInv(0.05)).toBeCloseTo(-1.644854, 5);
    expect(normInv(0.5)).toBeCloseTo(0, 8);
  });
  it('parametric VaR of N(0, 1%) at 95% ≈ 1.645%', () => {
    const r = mulberry32(7);
    const s = Array.from({ length: 50000 }, () => 0.01 * gaussian(r));
    expect(parametricVaR(s, 0.95)).toBeCloseTo(0.01645, 3);
  });
});
