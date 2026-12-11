import type { Engine } from '../../core/engine';
import { ResultBuilder } from '../../core/engine';
import type { PriceBar } from '../../core/types';
import {
  annualisedVolatility,
  excessKurtosis,
  historicalExpectedShortfall,
  historicalVaR,
  maxDrawdown,
  mean,
  parametricVaR,
  percentileRank,
  simpleReturns,
  skewness,
  sortinoRatio,
  sharpeRatio,
  stdev,
  linearRegression,
} from '../../analytics/statistics';
import { alignedReturns, pickBenchmark } from '../market';

export type RiskLevel = 'low' | 'moderate' | 'elevated' | 'high';

export interface RiskDetails {
  observations: number;
  vol21: number;
  vol63: number;
  vol252: number;
  volPercentile: number;
  maxDrawdown: number;
  maxDrawdown1y: number;
  currentDrawdown: number;
  var95: number;
  var99: number;
  es95: number;
  es975: number;
  parametricVar95: number;
  skew: number;
  kurtosis: number;
  sharpe1y: number;
  sortino1y: number;
  beta: number;
  avgDollarVolume21: number;
  liquidity: 'high' | 'medium' | 'low' | 'unknown';
  level: RiskLevel;
  levelReasons: string[];
}

/** Module 10 — Risk Intelligence (single asset). Risk evidence is non-directional. */
export const riskEngine: Engine<RiskDetails> = {
  id: 'risk',
  name: 'Risk Intelligence',
  version: '0.1.0',
  dependsOn: [],
  run(ctx) {
    const b = new ResultBuilder<RiskDetails>('risk', ctx);
    const closes = ctx.bars.map((x) => x.close);
    const rets = simpleReturns(closes);
    const n = rets.length;
    const d: RiskDetails = {
      observations: n, vol21: NaN, vol63: NaN, vol252: NaN, volPercentile: NaN, maxDrawdown: NaN, maxDrawdown1y: NaN, currentDrawdown: NaN,
      var95: NaN, var99: NaN, es95: NaN, es975: NaN, parametricVar95: NaN, skew: NaN, kurtosis: NaN, sharpe1y: NaN, sortino1y: NaN, beta: NaN,
      avgDollarVolume21: NaN, liquidity: 'unknown', level: 'moderate', levelReasons: [],
    };
    if (n < 60) {
      b.limit('critical', `Only ${n} returns — at least 60 are required for risk estimates; 250+ for tail measures.`);
      return b.build('insufficient-data', 'Insufficient history for risk estimates.', d, 'neutral');
    }
    const r1y = rets.slice(-252);
    d.vol21 = annualisedVolatility(rets.slice(-21));
    d.vol63 = annualisedVolatility(rets.slice(-63));
    d.vol252 = annualisedVolatility(r1y);
    const rolling: number[] = [];
    for (let i = Math.max(21, n - 252); i <= n; i++) rolling.push(stdev(rets.slice(i - 21, i)) * Math.sqrt(252));
    d.volPercentile = percentileRank(d.vol21, rolling);
    const dd = maxDrawdown(closes);
    d.maxDrawdown = dd.maxDrawdown;
    d.currentDrawdown = dd.currentDrawdown;
    d.maxDrawdown1y = maxDrawdown(closes.slice(-253)).maxDrawdown;
    d.var95 = historicalVaR(r1y, 0.95);
    d.var99 = historicalVaR(r1y, 0.99);
    d.es95 = historicalExpectedShortfall(r1y, 0.95);
    d.es975 = historicalExpectedShortfall(r1y, 0.975);
    d.parametricVar95 = parametricVaR(r1y, 0.95);
    d.skew = skewness(r1y);
    d.kurtosis = excessKurtosis(r1y);
    d.sharpe1y = sharpeRatio(r1y);
    d.sortino1y = sortinoRatio(r1y);
    const bench = pickBenchmark(ctx.assets, ctx.universe);
    if (bench && bench !== ctx.symbol) {
      const [ra, rb] = alignedReturns(ctx.bars, ctx.universe.get(bench) as PriceBar[], 252);
      if (ra.length >= 60) d.beta = linearRegression(rb, ra).slope;
    }
    const dv = ctx.bars.slice(-21).map((x) => x.close * x.volume);
    if (dv.some((v) => v > 0)) {
      d.avgDollarVolume21 = mean(dv);
      d.liquidity = d.avgDollarVolume21 >= 50e6 ? 'high' : d.avgDollarVolume21 >= 5e6 ? 'medium' : 'low';
    }

    // Risk level: combines absolute volatility, relative volatility, drawdown and tails.
    let score = 0;
    const reasons: string[] = [];
    if (d.vol21 >= 0.6) { score += 2; reasons.push(`very high absolute volatility (${(d.vol21 * 100).toFixed(0)}% ann.)`); }
    else if (d.vol21 >= 0.35) { score += 1; reasons.push(`high absolute volatility (${(d.vol21 * 100).toFixed(0)}% ann.)`); }
    if (d.volPercentile >= 0.9) { score += 1.5; reasons.push(`volatility at the ${(d.volPercentile * 100).toFixed(0)}th percentile of its 1-year range`); }
    else if (d.volPercentile >= 0.75) { score += 0.75; reasons.push('volatility above its usual range'); }
    if (d.currentDrawdown >= 0.2) { score += 1; reasons.push(`${(d.currentDrawdown * 100).toFixed(0)}% below its peak`); }
    if (d.kurtosis >= 3) { score += 0.5; reasons.push(`fat-tailed returns (excess kurtosis ${d.kurtosis.toFixed(1)})`); }
    if (d.liquidity === 'low') { score += 1; reasons.push('low traded value'); }
    d.level = score >= 3 ? 'high' : score >= 1.75 ? 'elevated' : score >= 0.75 ? 'moderate' : 'low';
    d.levelReasons = reasons.length ? reasons : ['volatility and drawdown within normal ranges'];

    b.add({ claim: `Risk level ${d.level}: ${d.levelReasons.join('; ')}.`, direction: 'neutral', strength: { low: 0.2, moderate: 0.4, elevated: 0.65, high: 0.9 }[d.level], method: 'Composite risk score' });
    b.add({ claim: `1-day historical VaR(95%) ${(d.var95 * 100).toFixed(2)}%, Expected Shortfall(95%) ${(d.es95 * 100).toFixed(2)}% over the last ${r1y.length} sessions.`, direction: 'neutral', strength: 0.3, method: 'Historical VaR / ES' });
    if (d.parametricVar95 > 0 && d.var99 > 0 && d.var99 / d.parametricVar95 > 1.8)
      b.add({ claim: 'Tail losses are larger than a normal distribution implies (VaR99 ≫ Gaussian VaR95).', direction: 'neutral', strength: 0.35, method: 'Historical vs parametric VaR' });
    if (r1y.length < 250) b.limit('warning', `Tail estimates use ${r1y.length} observations (< 250); VaR/ES at 99% are imprecise.`);
    b.limit('info', 'VaR and ES are historical estimates; they assume the recent past is representative and will understate risk in regime changes.');
    if (d.liquidity === 'unknown') b.limit('warning', 'No volume data — liquidity risk cannot be assessed.');
    const summary = `Risk ${d.level}. Vol 21d ${(d.vol21 * 100).toFixed(0)}% / 1y ${(d.vol252 * 100).toFixed(0)}%, max DD ${(d.maxDrawdown * 100).toFixed(0)}%, VaR95 ${(d.var95 * 100).toFixed(1)}%.`;
    return b.build('ok', summary, d, 'neutral');
  },
};
