import type { HistoryBar, HistoryRange, HistoryResponse, LiveQuote, MarketState, ProviderInfo } from '../../src/live/protocol.ts';
import { SymbolError, UpstreamError, type FetchLike, type MarketDataProvider, type QuoteBatch } from './types.ts';
import { dateAtOffset, getJson, isNum, mapLimit, numOrNull } from './util.ts';

/**
 * Yahoo Finance chart endpoint (v8). Free and keyless, but unofficial: Yahoo does
 * not document it, may change it, and rate-limits by IP. One request per symbol.
 */
export const YAHOO_INFO: ProviderInfo = {
  id: 'yahoo',
  label: 'Yahoo Finance (free, no key)',
  delayed: true,
  delayNote: 'Near real-time for many US listings; delayed 15–20 min for many other exchanges. The quote age column shows the actual lag.',
  synthetic: false,
  requiresKey: false,
  supportsHistory: true,
  // Yahoo publishes no limit. ~30 requests/minute has proved safe for a single IP.
  requestsPerMinute: 30,
  symbolsPerRequest: 1,
  terms: 'Unofficial endpoint. Personal research use only; respect Yahoo\'s terms of service.',
};

const BASE = 'https://query1.finance.yahoo.com/v8/finance/chart/';

interface Period {
  start?: number;
  end?: number;
  gmtoffset?: number;
}

export interface YahooChartResult {
  meta?: {
    symbol?: string;
    currency?: string | null;
    exchangeName?: string;
    fullExchangeName?: string;
    instrumentType?: string;
    longName?: string;
    shortName?: string;
    gmtoffset?: number;
    regularMarketTime?: number;
    regularMarketPrice?: number;
    regularMarketDayHigh?: number;
    regularMarketDayLow?: number;
    regularMarketVolume?: number;
    previousClose?: number;
    chartPreviousClose?: number;
    currentTradingPeriod?: { pre?: Period; regular?: Period; post?: Period };
  };
  timestamp?: number[];
  indicators?: {
    quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[];
    adjclose?: { adjclose?: (number | null)[] }[];
  };
}

export interface YahooChartResponse {
  chart?: { result?: YahooChartResult[] | null; error?: { code?: string; description?: string } | null };
}

function firstResult(json: YahooChartResponse): YahooChartResult {
  const r = json.chart?.result?.[0];
  if (!r || !r.meta) {
    const err = json.chart?.error;
    if (err?.code === 'Not Found' || /no data found|delisted/i.test(err?.description ?? '')) throw new SymbolError(err?.description ?? 'Unknown symbol');
    throw new UpstreamError(err?.description ?? 'Yahoo returned no chart data');
  }
  return r;
}

function marketState(nowSec: number, p: { pre?: Period; regular?: Period; post?: Period } | undefined): MarketState {
  if (!p) return 'unknown';
  const inP = (x?: Period) => !!x && isNum(x.start) && isNum(x.end) && nowSec >= x.start && nowSec < x.end;
  if (inP(p.regular)) return 'regular';
  if (inP(p.pre)) return 'pre';
  if (inP(p.post)) return 'post';
  return p.regular ? 'closed' : 'unknown';
}

/** Parse a `range=1d` chart response into a quote. Exported for tests. */
export function parseYahooQuote(json: YahooChartResponse, requested: string, receivedAt: number): LiveQuote {
  const r = firstResult(json);
  const m = r.meta as NonNullable<YahooChartResult['meta']>;
  if (!isNum(m.regularMarketPrice) || !isNum(m.regularMarketTime)) throw new SymbolError('No price available');
  const q = r.indicators?.quote?.[0] ?? {};
  const finite = (xs?: (number | null)[]) => (xs ?? []).filter(isNum);
  const opens = finite(q.open);
  const highs = finite(q.high);
  const lows = finite(q.low);
  const vols = finite(q.volume);
  const price = m.regularMarketPrice;
  const high = numOrNull(m.regularMarketDayHigh) ?? (highs.length ? Math.max(...highs, price) : null);
  const low = numOrNull(m.regularMarketDayLow) ?? (lows.length ? Math.min(...lows, price) : null);
  const marketTime = m.regularMarketTime * 1000;
  return {
    symbol: requested,
    price,
    previousClose: numOrNull(m.previousClose) ?? numOrNull(m.chartPreviousClose),
    open: opens[0] ?? null,
    high,
    low,
    volume: numOrNull(m.regularMarketVolume) ?? (vols.length ? vols.reduce((a, b) => a + b, 0) : null),
    currency: m.currency ?? null,
    marketTime,
    tradingDay: dateAtOffset(marketTime, m.gmtoffset ?? 0),
    receivedAt,
    provider: 'yahoo',
    delayed: YAHOO_INFO.delayed,
    synthetic: false,
    marketState: marketState(Math.floor(receivedAt / 1000), m.currentTradingPeriod),
  };
}

const ASSET_CLASS: Record<string, HistoryResponse['assetClass']> = {
  EQUITY: 'equity',
  ETF: 'etf',
  INDEX: 'index',
  CURRENCY: 'fx',
  CRYPTOCURRENCY: 'crypto',
  FUTURE: 'commodity',
  MUTUALFUND: 'other',
};

/** Parse a daily chart response into bars dated by the exchange's local trading day. Exported for tests. */
export function parseYahooHistory(json: YahooChartResponse, requested: string, range: HistoryRange, fetchedAt: number): HistoryResponse {
  const r = firstResult(json);
  const m = r.meta as NonNullable<YahooChartResult['meta']>;
  const ts = r.timestamp ?? [];
  const q = r.indicators?.quote?.[0] ?? {};
  const adj = r.indicators?.adjclose?.[0]?.adjclose ?? [];
  const offset = m.gmtoffset ?? 0;
  const byDate = new Map<string, HistoryBar>();
  ts.forEach((t, i) => {
    const close = q.close?.[i];
    if (!isNum(close) || close <= 0) return;
    const open = numOrNull(q.open?.[i]) ?? close;
    const high = Math.max(numOrNull(q.high?.[i]) ?? close, open, close);
    const low = Math.min(numOrNull(q.low?.[i]) ?? close, open, close);
    // Later rows for the same date win (Yahoo sometimes repeats the live session).
    byDate.set(dateAtOffset(t * 1000, offset), { date: dateAtOffset(t * 1000, offset), open, high, low, close, adjClose: numOrNull(adj[i]), volume: numOrNull(q.volume?.[i]) ?? 0 });
  });
  const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const regular = m.currentTradingPeriod?.regular;
  const nowSec = Math.floor(fetchedAt / 1000);
  const today = dateAtOffset(fetchedAt, offset);
  const lastBarPartial = bars.length > 0 && bars[bars.length - 1]?.date === today && (!isNum(regular?.end) || nowSec < (regular?.end as number));
  return {
    symbol: requested,
    name: m.longName ?? m.shortName ?? null,
    assetClass: ASSET_CLASS[m.instrumentType ?? ''] ?? null,
    currency: m.currency ?? null,
    exchange: m.fullExchangeName ?? m.exchangeName ?? null,
    range,
    bars,
    provider: 'yahoo',
    synthetic: false,
    fetchedAt,
    lastBarPartial,
  };
}

export function createYahooProvider(opts: { fetch?: FetchLike; userAgent: string; concurrency?: number; now?: () => number }): MarketDataProvider {
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = opts.now ?? Date.now;
  const headers = { 'user-agent': opts.userAgent };
  return {
    info: YAHOO_INFO,
    async quotes(symbols, signal): Promise<QuoteBatch> {
      const batch: QuoteBatch = { quotes: [], errors: [] };
      let upstreamFailures = 0;
      let lastUpstream = null as UpstreamError | null;
      await mapLimit(symbols, opts.concurrency ?? 4, async (sym) => {
        try {
          const json = await getJson<YahooChartResponse>(f, `${BASE}${encodeURIComponent(sym)}?range=1d&interval=5m&includePrePost=false`, signal, headers);
          batch.quotes.push(parseYahooQuote(json, sym, now()));
        } catch (e) {
          if (e instanceof UpstreamError) {
            upstreamFailures++;
            lastUpstream = e;
          }
          batch.errors.push({ symbol: sym, error: (e as Error).message });
        }
      });
      // If every request failed for an upstream reason (rate limit, outage), fail the cycle so the poller backs off.
      if (symbols.length > 0 && upstreamFailures === symbols.length && lastUpstream) throw lastUpstream;
      return batch;
    },
    async history(symbol, range, signal) {
      const json = await getJson<YahooChartResponse>(f, `${BASE}${encodeURIComponent(symbol)}?range=${range}&interval=1d&events=div%2Csplit&includeAdjustedClose=true`, signal, headers);
      return parseYahooHistory(json, symbol, range, now());
    },
  };
}
