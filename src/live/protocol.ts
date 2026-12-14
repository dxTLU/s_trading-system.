/**
 * Wire protocol between the optional APEX live-data backend (`server/`) and the
 * browser. The server loads this file directly (Node strips the types), so it must
 * stay free of imports and of TypeScript syntax that cannot simply be erased.
 */

/** Where a provider's prices come from and how fresh they are. */
export interface ProviderInfo {
  id: 'yahoo' | 'stooq' | 'finnhub' | 'simulated';
  label: string;
  /** True when the provider's quotes are known to lag the exchange (e.g. 15 minutes). */
  delayed: boolean;
  /** Plain-language description of the delay, e.g. "Delayed ~15 min for most US listings". */
  delayNote: string;
  /** True for generated prices. Synthetic quotes must never be presented as real. */
  synthetic: boolean;
  requiresKey: boolean;
  supportsHistory: boolean;
  /** Upstream requests this backend allows itself per minute for this provider. */
  requestsPerMinute: number;
  /** Symbols per upstream request (1 = one request per symbol). */
  symbolsPerRequest: number;
  /** Terms-of-use reminder shown in the UI. */
  terms: string;
}

export type MarketState = 'pre' | 'regular' | 'post' | 'closed' | 'unknown';

/** Latest observed price for one symbol. */
export interface LiveQuote {
  symbol: string;
  price: number;
  previousClose: number | null;
  /** Session open/high/low and cumulative volume, when the provider reports them. */
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  currency: string | null;
  /** Time the provider says the price was observed (UTC ms). */
  marketTime: number;
  /** Exchange-local trading date of `marketTime`, YYYY-MM-DD. */
  tradingDay: string;
  /** Time the backend received the quote (UTC ms). */
  receivedAt: number;
  provider: ProviderInfo['id'];
  delayed: boolean;
  synthetic: boolean;
  marketState: MarketState;
}

export interface QuoteError {
  symbol: string;
  error: string;
}

/** Health of the backend's polling loop. */
export interface FeedStatus {
  provider: ProviderInfo;
  /** Interval the operator asked for (APEX_REFRESH_SECONDS), ms. */
  requestedIntervalMs: number;
  /** Interval actually used, after the provider's request budget and any error backoff. */
  effectiveIntervalMs: number;
  /** Why the effective interval differs from the requested one, if it does. */
  intervalReason: string | null;
  /** Symbols currently polled (union of all subscriptions). */
  symbols: string[];
  maxSymbols: number;
  lastPollAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  consecutiveErrors: number;
  serverTime: number;
  version: string;
}

export interface QuotesResponse {
  quotes: LiveQuote[];
  errors: QuoteError[];
  status: FeedStatus;
}

/** Server-sent event payloads on /api/stream (event name = `type`). */
export type StreamMessage =
  | { type: 'hello'; quotes: LiveQuote[]; errors: QuoteError[]; status: FeedStatus }
  | { type: 'quotes'; quotes: LiveQuote[]; errors: QuoteError[]; status: FeedStatus }
  | { type: 'status'; status: FeedStatus };

export interface HistoryBar {
  /** Exchange-local trading date, YYYY-MM-DD. */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Split- and dividend-adjusted close, when the provider supplies it. */
  adjClose: number | null;
  volume: number;
}

export type HistoryRange = '1y' | '2y' | '5y' | '10y';

export interface HistoryResponse {
  symbol: string;
  name: string | null;
  /** Provider's instrument type, mapped to APEX asset classes where possible. */
  assetClass: 'equity' | 'etf' | 'index' | 'commodity' | 'fx' | 'crypto' | 'bond' | 'other' | null;
  currency: string | null;
  exchange: string | null;
  range: HistoryRange;
  bars: HistoryBar[];
  provider: ProviderInfo['id'];
  synthetic: boolean;
  fetchedAt: number;
  /** True when the last bar is the current, still-forming session. */
  lastBarPartial: boolean;
}

export interface HealthResponse {
  ok: true;
  service: 'apex-live';
  version: string;
  status: FeedStatus;
}

export interface ErrorResponse {
  error: string;
}

/**
 * Symbols accepted by the backend (upper case): letters, digits, `.`, `-`, `=`, and
 * an optional leading `^` for indices, e.g. AAPL, BRK-B, ^GSPC, EURUSD=X, 7203.T.
 * This file has no imports, so the server can load this constant at runtime too.
 */
export const SYMBOL_PATTERN = /^\^?[A-Z0-9][A-Z0-9.\-=]{0,15}$/;

/** Normalise and validate a comma-separated symbol list. Returns the valid and rejected entries. */
export function parseSymbolList(raw: string | null | undefined, max: number): { symbols: string[]; rejected: string[] } {
  const symbols: string[] = [];
  const rejected: string[] = [];
  for (const part of (raw ?? '').split(/[,\s]+/)) {
    const s = part.trim().toUpperCase();
    if (!s) continue;
    if (!SYMBOL_PATTERN.test(s)) rejected.push(part.trim().slice(0, 24));
    else if (!symbols.includes(s)) symbols.push(s);
  }
  if (symbols.length > max) rejected.push(...symbols.splice(max).map((s) => `${s} (over the ${max}-symbol limit)`));
  return { symbols, rejected };
}

/* ------------------------------------------------------------------ */
/* Reference data: news, economic series, company filings              */
/* Rows use the Data Center's import column names, so the browser    */
/* stores them through the same validation pipeline as a file.        */
/* ------------------------------------------------------------------ */

/** One news article, in news-import columns. */
export interface NewsRow {
  /** ISO 8601 UTC. */
  published_at: string;
  headline: string;
  source: string;
  body: string;
  url: string;
  /** Semicolon-separated symbols. */
  symbols: string;
}

/** Outcome of one upstream source within a combined response. */
export interface SourceOutcome {
  id: string;
  label: string;
  count: number;
  error: string | null;
}

export interface NewsResponse {
  symbol: string;
  rows: NewsRow[];
  sources: SourceOutcome[];
  fetchedAt: number;
}

/** One release of one economic observation, in economic-import columns. */
export interface EconomicRow {
  indicator: string;
  name: string;
  /** Reference period start, YYYY-MM-DD. */
  period: string;
  /** Release time (ISO 8601 UTC), or '' when the source has no release dates (APEX then estimates and flags it). */
  released_at: string;
  value: string;
  unit: string;
  frequency: string;
  region: string;
}

/** An economic series APEX knows how to fetch and interpret. */
export interface EconomicPreset {
  /** APEX indicator id (see the economic catalogue). */
  id: string;
  name: string;
  /** Upstream series id, e.g. FRED's CPIAUCSL. */
  sourceId: string;
  /** Transformation applied upstream, e.g. "percent change from a year ago". */
  transformation: string;
}

export interface EconomicResponse {
  rows: EconomicRow[];
  series: { id: string; sourceId: string; observations: number; vintages: boolean; error: string | null }[];
  /** True when release dates and revisions are real (FRED API key / ALFRED), false when estimated. */
  vintages: boolean;
  provider: string;
  fetchedAt: number;
}

/** One statement for one period as known at one filing, in fundamentals-import columns. Empty string = not reported. */
export interface FundamentalRow {
  symbol: string;
  fiscal_period: string;
  period_type: 'quarter' | 'annual';
  period_end: string;
  filed_at: string;
  currency: string;
  revenue: string;
  gross_profit: string;
  operating_income: string;
  pretax_income: string;
  income_tax: string;
  net_income: string;
  eps: string;
  interest_expense: string;
  operating_cash_flow: string;
  capex: string;
  dividends_paid: string;
  total_assets: string;
  total_liabilities: string;
  total_equity: string;
  cash: string;
  total_debt: string;
  current_assets: string;
  current_liabilities: string;
  shares_outstanding: string;
}

/** Company profile, in asset-import columns. */
export interface ProfileRow {
  symbol: string;
  name: string;
  asset_class: string;
  sector: string;
  industry: string;
  /** Semicolon-separated alternative names, for news linking. */
  aliases: string;
}

export interface FundamentalsResponse {
  symbol: string;
  cik: string;
  profile: ProfileRow;
  rows: FundamentalRow[];
  /** Plain-language notes on derived values (e.g. fourth quarters computed from annual minus nine months). */
  notes: string[];
  provider: string;
  fetchedAt: number;
}

/** What the backend can fetch, and why a source is unavailable. */
export interface SourcesResponse {
  prices: { provider: string; label: string; history: boolean };
  news: { id: string; label: string; enabled: boolean; note: string }[];
  economic: { provider: string; label: string; vintages: boolean; note: string; presets: EconomicPreset[] };
  fundamentals: { provider: string; label: string; enabled: boolean; note: string };
}
