import type { AnalysisContext, AssetInfo, EconomicSeries, EngineId, EngineResult, FinancialStatement, NewsItem, PriceSeries } from './types';
import { economicAsOf, statementsAsOf } from '../data/point-in-time';
import type { ModuleRegistry } from './module-registry';
import type { DecisionReport } from '../engines/decision';
import { logger } from './logging';
import { formatDate } from '../utils/time';

export interface DataSnapshot {
  prices: ReadonlyMap<string, PriceSeries>;
  news: readonly NewsItem[];
  assets: ReadonlyMap<string, AssetInfo>;
  economic: readonly EconomicSeries[];
  fundamentals: readonly FinancialStatement[];
  /** Increments whenever the underlying data changes (cache key). */
  version: number;
}

export interface AnalysisRun {
  symbol: string;
  asOf: number;
  results: Map<EngineId, EngineResult>;
  report: DecisionReport | null;
  durationMs: number;
}

/**
 * Build a point-in-time context. This is the single place where look-ahead
 * protection is enforced: engines only ever receive bars with t <= asOf and news
 * with publishedAt <= asOf, economic observations with releasedAt <= asOf and
 * financial statements with filedAt <= asOf.
 *
 * Convention: a daily bar stamped at 00:00 UTC on day D is treated as known at the
 * end of day D; callers therefore pass asOf = end of the selected day.
 */
export function buildContext(data: DataSnapshot, symbol: string, asOf: number): AnalysisContext {
  const universe = new Map<string, AnalysisContext['bars']>();
  for (const [sym, s] of data.prices) universe.set(sym, s.bars.filter((b) => b.t <= asOf));
  const series = data.prices.get(symbol);
  const ctx: AnalysisContext = {
    asOf,
    symbol,
    bars: universe.get(symbol) ?? [],
    universe,
    assets: new Map(data.assets),
    news: data.news.filter((n) => n.publishedAt <= asOf),
    economic: economicAsOf(data.economic, asOf),
    fundamentals: statementsAsOf(data.fundamentals, asOf),
  };
  const asset = data.assets.get(symbol);
  if (asset) ctx.asset = asset;
  if (series) ctx.provenance = series.provenance;
  return ctx;
}

/** Verify that no evidence references data after the as-of time. */
export function findLookAheadViolations(result: EngineResult): string[] {
  return result.evidence.filter((e) => e.observedAt > result.asOf).map((e) => `${e.id} observed ${formatDate(e.observedAt)} after as-of ${formatDate(result.asOf)}`);
}

export class IntelligenceCoordinator {
  private cache = new Map<string, AnalysisRun>();
  constructor(private registry: ModuleRegistry) {}

  analyse(data: DataSnapshot, symbol: string, asOf: number): AnalysisRun {
    const key = `${data.version}|${symbol}|${asOf}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const started = performance.now();
    const ctx = buildContext(data, symbol, asOf);
    const results = new Map<EngineId, EngineResult>();
    for (const engine of this.registry.executionOrder()) {
      let res: EngineResult;
      try {
        res = engine.run(ctx, results);
      } catch (e) {
        logger.error(engine.id, `failed for ${symbol}: ${(e as Error).message}`);
        res = {
          engine: engine.id, symbol, asOf, status: 'error', stance: 'neutral', summary: 'Engine error.', evidence: [], methods: [], details: null,
          limitations: [{ engine: engine.id, severity: 'critical', message: `Engine failed: ${(e as Error).message}` }],
        };
      }
      const violations = findLookAheadViolations(res);
      if (violations.length) {
        logger.error(engine.id, `look-ahead violation: ${violations[0]}`);
        res = { ...res, evidence: res.evidence.filter((ev) => ev.observedAt <= asOf), limitations: [...res.limitations, { engine: engine.id, severity: 'critical', message: `Removed ${violations.length} evidence item(s) that used data after the as-of date.` }] };
      }
      results.set(engine.id, res);
    }
    const decision = results.get('decision') as EngineResult<DecisionReport> | undefined;
    const run: AnalysisRun = { symbol, asOf, results, report: decision?.details ?? null, durationMs: performance.now() - started };
    if (this.cache.size > 200) this.cache.clear();
    this.cache.set(key, run);
    logger.info('coordinator', `analysed ${symbol} as of ${formatDate(asOf)} in ${run.durationMs.toFixed(0)} ms`);
    return run;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
