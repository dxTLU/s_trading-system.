import type { Engine } from './engine';
import type { EngineId } from './types';

export type ModuleStatus = 'active' | 'planned';

export interface ModuleInfo {
  id: EngineId;
  number: number;
  name: string;
  stage: number;
  status: ModuleStatus;
  purpose: string;
  capabilities: string[];
}

/** Catalogue of the 16 APEX intelligence systems and their implementation status. */
export const MODULES: ModuleInfo[] = [
  { id: 'market', number: 1, name: 'Market Intelligence', stage: 3, status: 'active', purpose: 'Establish the current and historical state of markets.', capabilities: ['Trend classification', 'Volatility regimes', 'Unusual moves (z-score)', 'Relative volume', 'Breadth', 'Sector performance', 'Correlation matrix', 'Regime-shift flags', 'Benchmark-relative strength'] },
  { id: 'news', number: 2, name: 'News Intelligence', stage: 4, status: 'active', purpose: 'Classify news and estimate its relevance to assets.', capabilities: ['Event classification', 'Entity linking (tags, names, aliases, tickers)', 'Duplicate-story clustering', 'Impact potential', 'Time sensitivity', 'Classification confidence', 'Same-day price reaction'] },
  { id: 'sentiment', number: 3, name: 'Sentiment Intelligence', stage: 4, status: 'active', purpose: 'Analyse tone and context beyond word counting.', capabilities: ['Finance lexicon', 'Negation & intensifiers', 'Contrast clauses ("but", "despite")', 'Forward-looking weighting', 'Uncertainty & anxiety', 'Contradictory coverage'] },
  { id: 'economic', number: 4, name: 'Economic Intelligence', stage: 5, status: 'active', purpose: 'Study macroeconomic conditions and their asset-specific effects.', capabilities: ['Point-in-time indicators with revisions', 'Growth/inflation regime', 'Policy stance, real rate, yield curve', 'Release calendar (estimated next releases)', 'Release-day sensitivity event study', 'Regime-conditional returns'] },
  { id: 'technical', number: 5, name: 'Technical Intelligence', stage: 3, status: 'active', purpose: 'Calculate indicators from actual historical data.', capabilities: ['SMA/EMA', 'RSI', 'MACD', 'Bollinger Bands', 'ATR', 'ADX', 'VWAP', 'OBV', 'Relative volume', 'Support/resistance', 'Candlesticks', 'Breakouts', 'Multi-timeframe'] },
  { id: 'fundamental', number: 6, name: 'Fundamental Intelligence', stage: 5, status: 'active', purpose: 'Analyse company financial health with transparent criteria.', capabilities: ['TTM growth and margins', 'Cash flow and earnings quality', 'Leverage and liquidity', 'ROE/ROA/ROIC', 'Valuation at the as-of price', 'Piotroski F-score', 'Peer percentiles', 'Restatement-aware filings'] },
  { id: 'quantitative', number: 7, name: 'Quantitative Intelligence', stage: 6, status: 'planned', purpose: 'Statistical and mathematical study of market behaviour.', capabilities: ['Regression', 'Return distributions', 'Rolling statistics', 'Factor analysis', 'GARCH, PCA, HMM (later)'] },
  { id: 'pattern', number: 8, name: 'Pattern Discovery', stage: 6, status: 'planned', purpose: 'Find comparable historical conditions and what followed.', capabilities: ['Historical analogues', 'Similarity scores', 'Forward return distributions', 'Sample sizes and uncertainty'] },
  { id: 'cross-market', number: 9, name: 'Cross-Market Intelligence', stage: 6, status: 'planned', purpose: 'Relationships and stress transmission between markets.', capabilities: ['Stocks/bonds', 'Commodities', 'Currencies', 'Rates vs equities', 'Divergences'] },
  { id: 'risk', number: 10, name: 'Risk Intelligence', stage: 7, status: 'active', purpose: 'Quantify risk and flag insufficient information.', capabilities: ['Volatility', 'Drawdown', 'Historical & parametric VaR', 'Expected Shortfall', 'Skew/kurtosis', 'Beta', 'Liquidity'] },
  { id: 'prediction', number: 11, name: 'Prediction Intelligence', stage: 7, status: 'planned', purpose: 'Not pursued in v1.0: APEX reports evidence, not forecast probabilities. No probability is shown anywhere.', capabilities: ['Calibration', 'Out-of-sample testing', 'Horizon-specific models'] },
  { id: 'decision', number: 12, name: 'Decision Intelligence', stage: 8, status: 'active', purpose: 'Coordinate engines into one explainable report — and let them disagree.', capabilities: ['Evidence balance', 'Supporting vs conflicting evidence', 'Engine disagreement', 'Evidence quality', 'Data completeness & freshness', 'Horizon framing'] },
  { id: 'backtesting', number: 13, name: 'Backtesting Intelligence', stage: 9, status: 'planned', purpose: 'Test analytical methods against history without look-ahead.', capabilities: ['Walk-forward', 'Costs & slippage', 'Sharpe/Sortino/drawdown', 'Strategy comparison'] },
  { id: 'paper-trading', number: 14, name: 'Paper Trading', stage: 9, status: 'planned', purpose: 'Simulated portfolio to evaluate research signals.', capabilities: ['Virtual cash & positions', 'Trade log', 'Costs', 'Performance tracking'] },
  { id: 'portfolio', number: 15, name: 'Portfolio Intelligence', stage: 9, status: 'planned', purpose: 'Evaluate a whole portfolio.', capabilities: ['Allocation', 'Diversification', 'Risk contribution', 'Stress tests', 'CSV import'] },
  { id: 'assistant', number: 16, name: 'Research Assistant', stage: 8, status: 'active', purpose: 'Answer research questions from structured analysis.', capabilities: ['Rule-based question interpreter', 'Deterministic answers from engine output', 'Evidence-cited responses'] },
];

export class ModuleRegistry {
  private engines = new Map<EngineId, Engine>();

  register(engine: Engine): void {
    if (this.engines.has(engine.id)) throw new Error(`Engine ${engine.id} already registered`);
    this.engines.set(engine.id, engine);
  }

  get(id: EngineId): Engine | undefined {
    return this.engines.get(id);
  }

  list(): Engine[] {
    return [...this.engines.values()];
  }

  /** Topological order respecting `dependsOn`. Throws on cycles or missing dependencies. */
  executionOrder(): Engine[] {
    const order: Engine[] = [];
    const state = new Map<EngineId, 'visiting' | 'done'>();
    const visit = (e: Engine) => {
      const s = state.get(e.id);
      if (s === 'done') return;
      if (s === 'visiting') throw new Error(`Dependency cycle at ${e.id}`);
      state.set(e.id, 'visiting');
      for (const d of e.dependsOn) {
        const dep = this.engines.get(d);
        if (!dep) throw new Error(`${e.id} depends on unregistered engine ${d}`);
        visit(dep);
      }
      state.set(e.id, 'done');
      order.push(e);
    };
    for (const e of this.engines.values()) visit(e);
    return order;
  }
}
