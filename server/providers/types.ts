import type { HistoryRange, HistoryResponse, LiveQuote, ProviderInfo, QuoteError } from '../../src/live/protocol.ts';

export interface QuoteBatch {
  quotes: LiveQuote[];
  errors: QuoteError[];
}

/** Minimal fetch signature, so tests can inject recorded responses. */
export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface MarketDataProvider {
  readonly info: ProviderInfo;
  /**
   * Latest quotes. Implementations batch and limit concurrency themselves. A symbol
   * the provider does not know is reported in `errors`; a failure of the whole
   * request (network, rate limit) throws an UpstreamError.
   */
  quotes(symbols: string[], signal: AbortSignal): Promise<QuoteBatch>;
  /** Daily bars. Undefined when the provider (or its free tier) has no history. */
  history?: (symbol: string, range: HistoryRange, signal: AbortSignal) => Promise<HistoryResponse>;
}

/** Failure talking to the upstream data source. */
export class UpstreamError extends Error {
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  constructor(message: string, status?: number, retryAfterMs?: number) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Unknown symbol, delisted instrument, or similar per-symbol problem. */
export class SymbolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SymbolError';
  }
}
