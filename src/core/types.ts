/**
 * Shared intelligence infrastructure types.
 *
 * Every engine communicates through these structures so that the same piece of
 * information is never interpreted inconsistently across modules, and so that
 * every conclusion can be traced back to the data and method that produced it.
 */

/** Milliseconds since the Unix epoch, UTC. */
export type Timestamp = number;

export type EngineId =
  | 'market'
  | 'news'
  | 'sentiment'
  | 'economic'
  | 'technical'
  | 'fundamental'
  | 'quantitative'
  | 'pattern'
  | 'cross-market'
  | 'risk'
  | 'prediction'
  | 'decision'
  | 'backtesting'
  | 'paper-trading'
  | 'portfolio'
  | 'assistant';

/** Where a data point came from. Retained on every dataset and record. */
export interface Provenance {
  /** Human-readable origin, e.g. "file:prices_aapl.csv" or "synthetic:apex-demo-generator". */
  source: string;
  /** Identifier of the dataset this record belongs to. */
  datasetId: string;
  /** When the data entered APEX. */
  importedAt: Timestamp;
  /** True when the data was generated rather than observed. Synthetic data must never be presented as real. */
  synthetic: boolean;
  notes?: string;
}

export type AssetClass = 'equity' | 'etf' | 'index' | 'commodity' | 'fx' | 'crypto' | 'bond' | 'other';

export interface AssetInfo {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  sector?: string;
  industry?: string;
  /** Alternative names used to link news to the asset (e.g. "Acme", "Acme Corp"). */
  aliases?: string[];
  provenance: Provenance;
}

export interface PriceBar {
  /** Bar timestamp (start of the period), UTC ms. */
  t: Timestamp;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /**
   * True while the session is still trading: the bar was built from live quotes,
   * so its close is the latest price and its volume is partial. Never stored.
   */
  provisional?: boolean;
}

export interface PriceSeries {
  symbol: string;
  /** Sorted ascending by `t`, no duplicate timestamps. */
  bars: PriceBar[];
  provenance: Provenance;
  /** Present when the last bar is a provisional session built from live quotes. */
  live?: { provider: string; delayed: boolean; quoteTime: number; receivedAt: number };
}

export interface NewsItem {
  id: string;
  publishedAt: Timestamp;
  source: string;
  headline: string;
  body?: string;
  url?: string;
  /** Symbols explicitly tagged in the source data, if any. */
  symbols?: string[];
  provenance: Provenance;
}

/** Direction of an evidence item or an engine stance. */
export type Direction = 'bullish' | 'bearish' | 'neutral' | 'mixed';

/**
 * A single, traceable piece of evidence.
 *
 * `strength` is a heuristic 0..1 weight describing how pronounced the observation
 * is. It is NOT a probability and must never be displayed as one.
 */
export interface Evidence {
  id: string;
  engine: EngineId;
  claim: string;
  direction: Direction;
  strength: number;
  /** Analytical method that produced the observation, e.g. "RSI(14)". */
  method: string;
  /** Timestamp of the most recent data point used. Always <= the analysis as-of time. */
  observedAt: Timestamp;
  /** References to underlying records (dataset ids, news ids, ...). */
  dataRefs: string[];
  values?: Record<string, number | string>;
}

export type LimitationSeverity = 'info' | 'warning' | 'critical';

export interface Limitation {
  engine: EngineId;
  severity: LimitationSeverity;
  message: string;
}

export type EngineStatus = 'ok' | 'insufficient-data' | 'not-applicable' | 'error';

export interface EngineResult<TDetails = unknown> {
  engine: EngineId;
  symbol?: string;
  asOf: Timestamp;
  status: EngineStatus;
  /** The engine's own view. Engines are allowed to disagree with each other. */
  stance: Direction;
  summary: string;
  evidence: Evidence[];
  limitations: Limitation[];
  /** Methods applied, for the audit trail. */
  methods: string[];
  details: TDetails;
}

/**
 * A point-in-time view of the data. Built by the coordinator so that engines can
 * only see information that was available at `asOf` (look-ahead protection).
 */
export interface AnalysisContext {
  asOf: Timestamp;
  symbol: string;
  asset?: AssetInfo;
  /** Bars for `symbol` with t <= asOf. */
  bars: PriceBar[];
  /** Bars for every symbol in the universe with t <= asOf. */
  universe: Map<string, PriceBar[]>;
  assets: Map<string, AssetInfo>;
  /** News with publishedAt <= asOf. */
  news: NewsItem[];
  /** Provenance of the price series for `symbol`. */
  provenance?: Provenance;
  /** Economic series, each reduced to observations with releasedAt <= asOf. */
  economic: EconomicSeries[];
  /** Financial statements (all symbols, for peer comparison) with filedAt <= asOf. */
  fundamentals: FinancialStatement[];
}

/* ------------------------------------------------------------------ */
/* Stage 5 — economic and fundamental data                             */
/* ------------------------------------------------------------------ */

export type EconomicCategory =
  | 'inflation'
  | 'rates'
  | 'growth'
  | 'labour'
  | 'sentiment'
  | 'manufacturing'
  | 'fiscal'
  | 'fx'
  | 'commodity'
  | 'other';

export type Frequency = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual' | 'irregular';

/**
 * One published value of an economic indicator.
 *
 * Point-in-time key: `releasedAt`, not `period`. A March CPI figure published on
 * 10 April did not exist on 31 March. Revisions are stored as further vintages of
 * the same period with a later `releasedAt`.
 */
export interface EconomicObservation {
  /** Start of the reference period (UTC ms). */
  period: Timestamp;
  /** When the value became public (UTC ms). */
  releasedAt: Timestamp;
  /** True when the release time was not in the source and was estimated from a standard lag. */
  releaseEstimated?: boolean;
  value: number;
  /** Market consensus before the release, when available. */
  consensus?: number;
}

export interface EconomicSeries {
  /** Indicator code, e.g. "CPI_YOY". */
  id: string;
  name: string;
  category: EconomicCategory;
  unit: string;
  frequency: Frequency;
  region?: string;
  /** Sorted by period, then releasedAt. May contain several vintages per period. */
  observations: EconomicObservation[];
  provenance: Provenance;
}

export type PeriodType = 'quarter' | 'annual';

/**
 * One filed financial statement (income, cash flow and balance sheet items for a
 * fiscal period). Point-in-time key: `filedAt`. Restatements are further records
 * of the same period with a later `filedAt`.
 */
export interface FinancialStatement {
  id: string;
  symbol: string;
  periodType: PeriodType;
  fiscalPeriod: string;
  periodEnd: Timestamp;
  filedAt: Timestamp;
  filingEstimated?: boolean;
  currency?: string;
  revenue?: number;
  grossProfit?: number;
  operatingIncome?: number;
  pretaxIncome?: number;
  incomeTax?: number;
  netIncome?: number;
  eps?: number;
  interestExpense?: number;
  operatingCashFlow?: number;
  /** Capital expenditure as a positive number. */
  capex?: number;
  dividendsPaid?: number;
  totalAssets?: number;
  totalLiabilities?: number;
  totalEquity?: number;
  cash?: number;
  totalDebt?: number;
  currentAssets?: number;
  currentLiabilities?: number;
  sharesOutstanding?: number;
  provenance: Provenance;
}
