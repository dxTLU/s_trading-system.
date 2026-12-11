import type { Engine } from '../../core/engine';
import { ResultBuilder } from '../../core/engine';
import type { AssetInfo, PriceBar } from '../../core/types';
import { sma } from '../../analytics/indicators';
import { linearRegression, logReturns, mean, pearson, percentileRank, stdev, zScore, annualisedVolatility } from '../../analytics/statistics';
import { relativeVolume } from '../../analytics/indicators';

export type TrendState = 'uptrend' | 'downtrend' | 'range';
export type VolRegime = 'low' | 'normal' | 'elevated' | 'extreme';
export type MarketCondition = 'trending' | 'consolidating' | 'unstable';

export interface AssetSnapshot {
  symbol: string;
  last: number;
  lastTime: number;
  returns: { d1: number; d5: number; d21: number; d63: number; d252: number };
  trend: TrendState;
  /** Drift t-statistic of the last 50 daily log returns. */
  trendT: number;
  aboveSma50: boolean | null;
  aboveSma200: boolean | null;
  vol21: number;
  volPercentile: number;
  volRegime: VolRegime;
  /** z-score of the latest daily return vs the prior 60 days. */
  moveZ: number;
  relVolume: number;
  condition: MarketCondition;
  bars: number;
}

const horizonReturn = (closes: number[], n: number) =>
  closes.length > n ? (closes[closes.length - 1] as number) / (closes[closes.length - 1 - n] as number) - 1 : NaN;

/**
 * Classify trend from the drift t-statistic of 50 daily log returns:
 * t = mean / (stdev / sqrt(n)). Using returns (not a regression on price levels)
 * avoids the spurious significance that random walks produce in level regressions.
 * A trend is reported when |t| >= 1 AND the latest close is on the same side of
 * the window's average price. This is a descriptive classification, not a test of
 * statistical significance.
 */
export function classifyTrend(closes: number[]): { trend: TrendState; t: number } {
  const n = Math.min(51, closes.length);
  if (n < 21) return { trend: 'range', t: NaN };
  const window = closes.slice(-n);
  const r = logReturns(window);
  const s = stdev(r);
  const t = s > 0 ? mean(r) / (s / Math.sqrt(r.length)) : 0;
  const avg = mean(window);
  const last = window[window.length - 1] as number;
  const trend: TrendState = t >= 1 && last > avg ? 'uptrend' : t <= -1 && last < avg ? 'downtrend' : 'range';
  return { trend, t };
}

/** Rolling 21-day annualised volatility series (for percentile ranking). */
function rollingVol(rets: number[], w = 21): number[] {
  const out: number[] = [];
  for (let i = w; i <= rets.length; i++) out.push(stdev(rets.slice(i - w, i)) * Math.sqrt(252));
  return out;
}

export function snapshot(symbol: string, bars: readonly PriceBar[]): AssetSnapshot | null {
  if (bars.length < 2) return null;
  const closes = bars.map((b) => b.close);
  const rets = logReturns(closes);
  const last = closes[closes.length - 1] as number;
  const s50 = sma(closes, 50);
  const s200 = sma(closes, 200);
  const l50 = s50[s50.length - 1] as number;
  const l200 = s200[s200.length - 1] as number;
  const { trend, t } = classifyTrend(closes);
  const vols = rollingVol(rets.slice(-273));
  const vol21 = rets.length >= 21 ? annualisedVolatility(rets.slice(-21)) : NaN;
  const volPct = vols.length >= 20 ? percentileRank(vol21, vols) : NaN;
  const volRegime: VolRegime = !Number.isFinite(volPct) ? 'normal' : volPct >= 0.95 ? 'extreme' : volPct >= 0.75 ? 'elevated' : volPct <= 0.2 ? 'low' : 'normal';
  const prior = rets.slice(-61, -1);
  const moveZ = prior.length >= 20 ? zScore(rets[rets.length - 1] as number, prior) : NaN;
  const rv = relativeVolume(bars.map((b) => b.volume), 20);
  const relVol = rv[rv.length - 1] as number;
  const condition: MarketCondition =
    volRegime === 'extreme' || (volRegime === 'elevated' && Math.abs(moveZ) > 2.5) ? 'unstable' : trend !== 'range' ? 'trending' : 'consolidating';
  return {
    symbol,
    last,
    lastTime: (bars[bars.length - 1] as PriceBar).t,
    returns: { d1: horizonReturn(closes, 1), d5: horizonReturn(closes, 5), d21: horizonReturn(closes, 21), d63: horizonReturn(closes, 63), d252: horizonReturn(closes, 252) },
    trend,
    trendT: t,
    aboveSma50: Number.isFinite(l50) ? last > l50 : null,
    aboveSma200: Number.isFinite(l200) ? last > l200 : null,
    vol21,
    volPercentile: volPct,
    volRegime,
    moveZ,
    relVolume: relVol,
    condition,
    bars: bars.length,
  };
}

/** Choose a benchmark: the first index-class asset, otherwise null (equal-weight universe used). */
export function pickBenchmark(assets: ReadonlyMap<string, AssetInfo>, universe: ReadonlyMap<string, PriceBar[]>): string | null {
  for (const a of assets.values()) if (a.assetClass === 'index' && universe.has(a.symbol)) return a.symbol;
  return null;
}

/** Align two bar series on common timestamps and return their log returns. */
export function alignedReturns(a: readonly PriceBar[], b: readonly PriceBar[], lookback: number): [number[], number[]] {
  const mb = new Map(b.map((x) => [x.t, x.close]));
  const common = a.filter((x) => mb.has(x.t)).slice(-(lookback + 1));
  const ca = common.map((x) => x.close);
  const cb = common.map((x) => mb.get(x.t) as number);
  return [logReturns(ca), logReturns(cb)];
}

export interface MarketDetails {
  snapshot: AssetSnapshot | null;
  benchmark: string | null;
  beta: number;
  correlation: number;
  relativeStrength63: number;
  regimeShift: string | null;
  unusualDays: { t: number; ret: number; z: number }[];
}

/** Module 1 — Market Intelligence (single-asset view). */
export const marketEngine: Engine<MarketDetails> = {
  id: 'market',
  name: 'Market Intelligence',
  version: '0.1.0',
  dependsOn: [],
  run(ctx) {
    const b = new ResultBuilder<MarketDetails>('market', ctx);
    const snap = snapshot(ctx.symbol, ctx.bars);
    const details: MarketDetails = { snapshot: snap, benchmark: null, beta: NaN, correlation: NaN, relativeStrength63: NaN, regimeShift: null, unusualDays: [] };
    if (!snap || ctx.bars.length < 60) {
      b.limit('critical', `Only ${ctx.bars.length} bars available up to the as-of date; at least 60 are needed for market analysis.`);
      return b.build('insufficient-data', 'Insufficient price history.', details);
    }
    if (ctx.bars.length < 252) b.limit('warning', `${ctx.bars.length} bars (< 1 year): long-horizon statistics and volatility percentiles are less reliable.`);

    // Trend
    if (snap.trend !== 'range')
      b.add({
        claim: `${snap.trend === 'uptrend' ? 'Upward' : 'Downward'} 50-day trend (drift t-stat ${snap.trendT.toFixed(1)}).`,
        direction: snap.trend === 'uptrend' ? 'bullish' : 'bearish',
        strength: Math.min(1, Math.abs(snap.trendT) / 3),
        method: 'Drift t-statistic (50 daily returns)',
        values: { t: +snap.trendT.toFixed(2) },
      });
    else b.add({ claim: `No statistically clear 50-day trend (drift t-stat ${snap.trendT.toFixed(1)}); price is range-bound.`, direction: 'neutral', strength: 0.3, method: 'Drift t-statistic (50 daily returns)' });
    if (snap.aboveSma200 !== null)
      b.add({
        claim: `Price is ${snap.aboveSma200 ? 'above' : 'below'} its 200-day average${snap.aboveSma50 !== null ? ` and ${snap.aboveSma50 ? 'above' : 'below'} its 50-day average` : ''}.`,
        direction: snap.aboveSma200 && snap.aboveSma50 ? 'bullish' : !snap.aboveSma200 && !snap.aboveSma50 ? 'bearish' : 'mixed',
        strength: 0.4,
        method: 'SMA(50), SMA(200) position',
      });
    // Volatility regime
    if (snap.volRegime === 'elevated' || snap.volRegime === 'extreme')
      b.add({
        claim: `Volatility is ${snap.volRegime}: 21-day annualised ${(snap.vol21 * 100).toFixed(1)}% sits at the ${(snap.volPercentile * 100).toFixed(0)}th percentile of the past year.`,
        direction: 'neutral',
        strength: snap.volRegime === 'extreme' ? 0.8 : 0.5,
        method: 'Realised volatility percentile (21d vs 1y)',
        values: { vol21: +snap.vol21.toFixed(4), percentile: +snap.volPercentile.toFixed(2) },
      });
    // Unusual moves
    const closes = ctx.bars.map((x) => x.close);
    const rets = logReturns(closes);
    for (let i = Math.max(61, rets.length - 21); i < rets.length; i++) {
      const z = zScore(rets[i] as number, rets.slice(i - 60, i));
      if (Math.abs(z) >= 3) details.unusualDays.push({ t: (ctx.bars[i + 1] as PriceBar).t, ret: Math.exp(rets[i] as number) - 1, z });
    }
    if (Number.isFinite(snap.moveZ) && Math.abs(snap.moveZ) >= 2.5)
      b.add({
        claim: `Latest session move of ${(snap.returns.d1 * 100).toFixed(1)}% is unusual (${snap.moveZ.toFixed(1)}σ vs prior 60 days).`,
        direction: snap.returns.d1 > 0 ? 'bullish' : 'bearish',
        strength: Math.min(1, Math.abs(snap.moveZ) / 5),
        method: 'Return z-score (60d)',
      });
    if (Number.isFinite(snap.relVolume) && snap.relVolume >= 2)
      b.add({ claim: `Volume is ${snap.relVolume.toFixed(1)}× its 20-day average — heightened participation.`, direction: 'neutral', strength: Math.min(1, snap.relVolume / 5), method: 'Relative volume (20d)' });

    // Benchmark-relative behaviour
    const bench = pickBenchmark(ctx.assets, ctx.universe);
    if (bench && bench !== ctx.symbol) {
      const [ra, rb] = alignedReturns(ctx.bars, ctx.universe.get(bench) as PriceBar[], 126);
      details.benchmark = bench;
      if (ra.length >= 60) {
        details.correlation = pearson(ra, rb);
        details.beta = linearRegression(rb, ra).slope;
        const benchBars = ctx.universe.get(bench) as PriceBar[];
        const bs = snapshot(bench, benchBars);
        if (bs && Number.isFinite(snap.returns.d63) && Number.isFinite(bs.returns.d63)) {
          details.relativeStrength63 = snap.returns.d63 - bs.returns.d63;
          const rs = details.relativeStrength63;
          if (Math.abs(rs) >= 0.05)
            b.add({
              claim: `${rs > 0 ? 'Outperformed' : 'Underperformed'} ${bench} by ${(Math.abs(rs) * 100).toFixed(1)} pts over 63 sessions.`,
              direction: rs > 0 ? 'bullish' : 'bearish',
              strength: Math.min(1, Math.abs(rs) * 4),
              method: 'Relative return vs benchmark (63d)',
            });
        }
      }
    } else if (!bench) b.limit('info', 'No index-class asset loaded; benchmark-relative measures are unavailable.');

    // Regime shift: short-term volatility vs long-term, and recent trend flip.
    if (rets.length >= 126) {
      const vs = stdev(rets.slice(-21));
      const vl = stdev(rets.slice(-126));
      const prevTrend = classifyTrend(closes.slice(0, -10)).trend;
      if (vs / vl >= 1.6) details.regimeShift = `Short-term volatility is ${(vs / vl).toFixed(1)}× the 6-month level.`;
      else if (prevTrend !== snap.trend) details.regimeShift = `Trend classification changed from ${prevTrend} to ${snap.trend} within the last 10 sessions.`;
      if (details.regimeShift)
        b.add({ claim: `Possible regime change: ${details.regimeShift}`, direction: 'neutral', strength: 0.5, method: 'Volatility ratio / trend state change' });
    }
    const summary = `${snap.trend}, ${snap.volRegime} volatility (${(snap.vol21 * 100).toFixed(0)}% ann.), condition: ${snap.condition}. 21d ${(snap.returns.d21 * 100).toFixed(1)}%.`;
    return b.build('ok', summary, details);
  },
};

export interface MarketOverview {
  asOf: number;
  benchmark: string | null;
  snapshots: AssetSnapshot[];
  breadth50: number;
  breadth200: number;
  averageCorrelation: number;
  correlation: { labels: string[]; matrix: number[][] };
  sectors: { sector: string; d5: number; d21: number; members: number }[];
  unusual: AssetSnapshot[];
  regime: { label: string; explanation: string };
}

/** Universe-wide view: breadth, sector performance, correlations and unusual activity. */
export function analyseMarket(universe: ReadonlyMap<string, PriceBar[]>, assets: ReadonlyMap<string, AssetInfo>, asOf: number): MarketOverview {
  const snaps: AssetSnapshot[] = [];
  for (const [sym, bars] of universe) {
    const s = snapshot(sym, bars);
    if (s && bars.length >= 30) snaps.push(s);
  }
  const b50 = snaps.filter((s) => s.aboveSma50 !== null);
  const b200 = snaps.filter((s) => s.aboveSma200 !== null);
  const breadth50 = b50.length ? b50.filter((s) => s.aboveSma50).length / b50.length : NaN;
  const breadth200 = b200.length ? b200.filter((s) => s.aboveSma200).length / b200.length : NaN;

  const syms = snaps.map((s) => s.symbol);
  const matrix = syms.map((a) =>
    syms.map((c) => {
      if (a === c) return 1;
      const [ra, rc] = alignedReturns(universe.get(a) as PriceBar[], universe.get(c) as PriceBar[], 63);
      return ra.length >= 30 ? pearson(ra, rc) : NaN;
    }),
  );
  const offDiag: number[] = [];
  matrix.forEach((row, i) => row.forEach((v, j) => j > i && Number.isFinite(v) && offDiag.push(v)));

  const bySector = new Map<string, AssetSnapshot[]>();
  for (const s of snaps) {
    const sec = assets.get(s.symbol)?.sector ?? 'Unclassified';
    if (!bySector.has(sec)) bySector.set(sec, []);
    (bySector.get(sec) as AssetSnapshot[]).push(s);
  }
  const sectors = [...bySector.entries()]
    .map(([sector, m]) => ({ sector, d5: mean(m.map((x) => x.returns.d5).filter(Number.isFinite)), d21: mean(m.map((x) => x.returns.d21).filter(Number.isFinite)), members: m.length }))
    .sort((a, b) => (b.d21 || 0) - (a.d21 || 0));
  const unusual = snaps
    .filter((s) => (Number.isFinite(s.moveZ) && Math.abs(s.moveZ) >= 2.5) || (Number.isFinite(s.relVolume) && s.relVolume >= 2) || s.volRegime === 'extreme')
    .sort((a, b) => Math.abs(b.moveZ || 0) - Math.abs(a.moveZ || 0));
  const benchmark = pickBenchmark(assets, universe);
  const bs = benchmark ? snaps.find((s) => s.symbol === benchmark) : undefined;
  const avgCorr = offDiag.length ? mean(offDiag) : NaN;
  const regime = describeRegime(bs, breadth50, avgCorr, snaps);
  return { asOf, benchmark, snapshots: snaps, breadth50, breadth200, averageCorrelation: avgCorr, correlation: { labels: syms, matrix }, sectors, unusual, regime };
}

function describeRegime(bench: AssetSnapshot | undefined, breadth: number, corr: number, snaps: AssetSnapshot[]): { label: string; explanation: string } {
  if (snaps.length === 0) return { label: 'No data', explanation: 'Import price data to assess market conditions.' };
  const parts: string[] = [];
  const ref = bench ?? null;
  const trend = ref?.trend ?? (breadth > 0.6 ? 'uptrend' : breadth < 0.4 ? 'downtrend' : 'range');
  const vol = ref?.volRegime ?? 'normal';
  if (ref) parts.push(`${ref.symbol} is in a ${ref.trend} with ${ref.volRegime} volatility`);
  if (Number.isFinite(breadth)) parts.push(`${(breadth * 100).toFixed(0)}% of assets trade above their 50-day average`);
  if (Number.isFinite(corr)) parts.push(`average pairwise correlation is ${corr.toFixed(2)}${corr > 0.6 ? ' (high — diversification is weaker and moves are macro-driven)' : ''}`);
  let label: string;
  if (vol === 'extreme' || (vol === 'elevated' && trend === 'downtrend')) label = 'Unstable / risk-off';
  else if (trend === 'uptrend' && breadth >= 0.55) label = 'Trending higher (broad)';
  else if (trend === 'uptrend') label = 'Trending higher (narrow)';
  else if (trend === 'downtrend' && breadth <= 0.45) label = 'Trending lower (broad)';
  else if (trend === 'downtrend') label = 'Trending lower (narrow)';
  else label = 'Consolidating';
  return { label, explanation: parts.join('; ') + '.' };
}
