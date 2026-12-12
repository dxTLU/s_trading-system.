import type { LiveQuote, ProviderInfo } from '../../src/live/protocol.ts';
import { SymbolError, UpstreamError, type FetchLike, type MarketDataProvider, type QuoteBatch } from './types.ts';
import { dateInZone, getJson, isNum, mapLimit } from './util.ts';

/**
 * Finnhub REST quotes. The free tier needs a (free) API key and allows 60
 * requests/minute; it covers real-time US stock quotes. Daily candles are not on
 * the free tier, so this provider offers no history. The key stays on the server.
 */
export const FINNHUB_INFO: ProviderInfo = {
  id: 'finnhub',
  label: 'Finnhub (free tier, API key)',
  delayed: false,
  delayNote: 'Real-time US stock quotes on the free tier; other markets may be delayed or unavailable. No volume.',
  synthetic: false,
  requiresKey: true,
  supportsHistory: false,
  // Free tier: 60/min. Keep headroom for retries.
  requestsPerMinute: 55,
  symbolsPerRequest: 1,
  terms: 'Free tier for personal use under Finnhub\'s terms. The API key is kept on the server and never sent to the browser.',
};

export interface FinnhubQuote {
  c?: number;
  d?: number | null;
  dp?: number | null;
  h?: number;
  l?: number;
  o?: number;
  pc?: number;
  t?: number;
  error?: string;
}

/** Parse /api/v1/quote. Finnhub answers unknown symbols with all-zero fields. Exported for tests. */
export function parseFinnhubQuote(json: FinnhubQuote, requested: string, receivedAt: number, timeZone: string): LiveQuote {
  if (json.error) throw new UpstreamError(`Finnhub: ${json.error}`);
  if (!isNum(json.c) || !isNum(json.t) || (json.c === 0 && json.t === 0)) throw new SymbolError('Unknown symbol at Finnhub');
  const marketTime = json.t * 1000;
  const pos = (v: unknown) => (isNum(v) && v > 0 ? v : null);
  return {
    symbol: requested,
    price: json.c,
    previousClose: pos(json.pc),
    open: pos(json.o),
    high: pos(json.h),
    low: pos(json.l),
    volume: null,
    currency: null,
    marketTime,
    tradingDay: dateInZone(marketTime, timeZone),
    receivedAt,
    provider: 'finnhub',
    delayed: false,
    synthetic: false,
    marketState: 'unknown',
  };
}

export function createFinnhubProvider(opts: { fetch?: FetchLike; apiKey: string; userAgent: string; timeZone: string; now?: () => number }): MarketDataProvider {
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = opts.now ?? Date.now;
  // Header auth keeps the key out of URLs (and therefore out of proxy and access logs).
  const headers = { 'user-agent': opts.userAgent, 'x-finnhub-token': opts.apiKey };
  return {
    info: FINNHUB_INFO,
    async quotes(symbols, signal): Promise<QuoteBatch> {
      const batch: QuoteBatch = { quotes: [], errors: [] };
      let upstreamFailures = 0;
      let lastUpstream = null as UpstreamError | null;
      await mapLimit(symbols, 4, async (sym) => {
        try {
          const json = await getJson<FinnhubQuote>(f, `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym)}`, signal, headers);
          batch.quotes.push(parseFinnhubQuote(json, sym, now(), opts.timeZone));
        } catch (e) {
          if (e instanceof UpstreamError) {
            upstreamFailures++;
            lastUpstream = e;
          }
          batch.errors.push({ symbol: sym, error: (e as Error).message });
        }
      });
      if (symbols.length > 0 && upstreamFailures === symbols.length && lastUpstream) throw lastUpstream;
      return batch;
    },
  };
}
