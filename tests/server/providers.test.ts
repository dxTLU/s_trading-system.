import { describe, expect, it } from 'vitest';
import { createYahooProvider, parseYahooHistory, parseYahooQuote, type YahooChartResponse } from '../../server/providers/yahoo.ts';
import { createStooqProvider, parseStooqHistory, parseStooqQuotes, toStooqSymbol } from '../../server/providers/stooq.ts';
import { createFinnhubProvider, parseFinnhubQuote } from '../../server/providers/finnhub.ts';
import { dateAtOffset, dateInZone, getText, mapLimit, zonedTimeToUtc } from '../../server/providers/util.ts';
import { SymbolError, UpstreamError, type FetchLike } from '../../server/providers/types.ts';
import { createProvider } from '../../server/providers/index.ts';
import { loadConfig } from '../../server/config.ts';

const sec = (ms: number) => Math.floor(ms / 1000);
const signal = new AbortController().signal;

interface Recorded {
  status?: number;
  body: string | object;
  headers?: Record<string, string>;
}

/** Fake fetch that answers from a function of the URL and records each call. */
function fakeFetch(answer: (url: string) => Recorded | Error) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const a = answer(url);
    if (a instanceof Error) throw a;
    const status = a.status ?? 200;
    const h = new Map(Object.entries(a.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n: string) => h.get(n.toLowerCase()) ?? null },
      text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)),
    };
  };
  return { f, calls };
}

/* ------------------------------------------------------------------ */
/* Yahoo                                                               */
/* ------------------------------------------------------------------ */

// Friday 2026-12-11, New York (EST, UTC-5). Regular session 14:30–21:00 UTC.
const OPEN = Date.UTC(2026, 11, 11, 14, 30);
const CLOSE = Date.UTC(2026, 11, 11, 21, 0);
const period = { regular: { start: sec(OPEN), end: sec(CLOSE), gmtoffset: -18000 }, pre: { start: sec(OPEN) - 5.5 * 3600, end: sec(OPEN) }, post: { start: sec(CLOSE), end: sec(CLOSE) + 4 * 3600 } };

function yahooQuoteJson(over: Record<string, unknown> = {}): YahooChartResponse {
  return {
    chart: {
      result: [
        {
          meta: {
            symbol: 'AAPL',
            currency: 'USD',
            gmtoffset: -18000,
            regularMarketTime: sec(Date.UTC(2026, 11, 11, 18, 0)),
            regularMarketPrice: 201.5,
            regularMarketDayHigh: 203,
            regularMarketDayLow: 199.25,
            regularMarketVolume: 31_000_000,
            previousClose: 200,
            currentTradingPeriod: period,
            ...over,
          },
          timestamp: [sec(OPEN), sec(OPEN) + 300],
          indicators: { quote: [{ open: [200.5, 201], high: [201, 202], low: [200, 200.5], close: [201, 201.5], volume: [1000, 2000] }] },
        },
      ],
      error: null,
    },
  };
}

describe('Yahoo parsing', () => {
  it('reads a quote, dates it by the exchange day, and reports the session state', () => {
    const q = parseYahooQuote(yahooQuoteJson(), 'AAPL', Date.UTC(2026, 11, 11, 18, 0, 20));
    expect(q).toMatchObject({ symbol: 'AAPL', price: 201.5, previousClose: 200, open: 200.5, high: 203, low: 199.25, volume: 31_000_000, currency: 'USD', tradingDay: '2026-12-11', provider: 'yahoo', synthetic: false, marketState: 'regular' });
    expect(q.marketTime).toBe(Date.UTC(2026, 11, 11, 18, 0));
  });

  it('uses the local trading day, not the UTC day, for late-evening quotes', () => {
    // 23:30 New York on the 11th is already the 12th in UTC.
    const t = Date.UTC(2026, 11, 12, 4, 30);
    const q = parseYahooQuote(yahooQuoteJson({ regularMarketTime: sec(t) }), 'AAPL', t);
    expect(q.tradingDay).toBe('2026-12-11');
  });

  it('falls back to the intraday bars when the day high/low/volume are missing', () => {
    const q = parseYahooQuote(yahooQuoteJson({ regularMarketDayHigh: undefined, regularMarketDayLow: undefined, regularMarketVolume: undefined, previousClose: undefined, chartPreviousClose: 199 }), 'AAPL', OPEN + 600_000);
    expect(q.high).toBe(202);
    expect(q.low).toBe(200);
    expect(q.volume).toBe(3000);
    expect(q.previousClose).toBe(199);
  });

  it.each([
    [OPEN - 3600_000, 'pre'],
    [CLOSE + 3600_000, 'post'],
    [CLOSE + 10 * 3600_000, 'closed'],
  ])('market state at %s is %s', (now, state) => {
    expect(parseYahooQuote(yahooQuoteJson(), 'AAPL', now).marketState).toBe(state);
  });

  it('maps "no data" errors to SymbolError and other errors to UpstreamError', () => {
    expect(() => parseYahooQuote({ chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } }, 'ZZZZ', 0)).toThrow(SymbolError);
    expect(() => parseYahooQuote({ chart: { result: null, error: { code: 'Internal', description: 'Server busy' } } }, 'AAPL', 0)).toThrow(UpstreamError);
    expect(() => parseYahooQuote(yahooQuoteJson({ regularMarketPrice: undefined }), 'AAPL', 0)).toThrow(SymbolError);
  });

  it('parses daily history, drops empty rows, de-duplicates dates and flags a forming session', () => {
    const day = (d: number) => sec(Date.UTC(2026, 11, d, 14, 30));
    const json: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: { symbol: 'AAPL', currency: 'USD', instrumentType: 'EQUITY', longName: 'Apple Inc.', fullExchangeName: 'NasdaqGS', gmtoffset: -18000, currentTradingPeriod: period },
            timestamp: [day(9), day(10), day(10) + 60, day(11), day(11) + 1],
            indicators: {
              quote: [{ open: [10, 11, 11, 12, null], high: [10.5, 11.5, 11.6, 12.5, null], low: [9.5, 10.5, 10.4, 11.5, null], close: [10.2, 11.2, 11.3, 12.2, null], volume: [100, 200, 210, 300, null] }],
              adjclose: [{ adjclose: [10.1, 11.1, 11.2, 12.1, null] }],
            },
          },
        ],
      },
    };
    const during = parseYahooHistory(json, 'AAPL', '1y', Date.UTC(2026, 11, 11, 18));
    expect(during.bars.map((b) => b.date)).toEqual(['2026-12-09', '2026-12-10', '2026-12-11']);
    expect(during.bars[1]).toMatchObject({ close: 11.3, adjClose: 11.2, volume: 210 });
    expect(during).toMatchObject({ name: 'Apple Inc.', assetClass: 'equity', exchange: 'NasdaqGS', currency: 'USD', lastBarPartial: true });
    expect(parseYahooHistory(json, 'AAPL', '1y', CLOSE + 60_000).lastBarPartial).toBe(false);
  });

  it('provider fails the whole cycle only when every symbol hit an upstream error', async () => {
    const limited = fakeFetch(() => ({ status: 429, body: 'Too Many Requests', headers: { 'retry-after': '30' } }));
    const p = createYahooProvider({ fetch: limited.f, userAgent: 'test-agent' });
    await expect(p.quotes(['AAPL', 'MSFT'], signal)).rejects.toMatchObject({ name: 'UpstreamError', status: 429, retryAfterMs: 30_000 });

    const mixed = fakeFetch((url) => (url.includes('ZZZZ') ? { status: 404, body: '' } : { body: yahooQuoteJson() }));
    const batch = await createYahooProvider({ fetch: mixed.f, userAgent: 'test-agent' }).quotes(['AAPL', 'ZZZZ'], signal);
    expect(batch.quotes.map((q) => q.symbol)).toEqual(['AAPL']);
    expect(batch.errors).toEqual([{ symbol: 'ZZZZ', error: 'Not found at the provider' }]);
  });

  it('encodes index symbols and sends the configured user agent', async () => {
    const r = fakeFetch(() => ({ body: yahooQuoteJson() }));
    await createYahooProvider({ fetch: r.f, userAgent: 'test-agent' }).quotes(['^GSPC'], signal);
    expect(r.calls[0]?.url).toContain('/chart/%5EGSPC?range=1d');
    expect(r.calls[0]?.headers['user-agent']).toBe('test-agent');
  });
});

/* ------------------------------------------------------------------ */
/* Stooq                                                               */
/* ------------------------------------------------------------------ */

describe('Stooq parsing', () => {
  it('maps symbols to Stooq tickers', () => {
    expect(toStooqSymbol('AAPL', '.us')).toBe('aapl.us');
    expect(toStooqSymbol('AAPL', 'us')).toBe('aapl.us');
    expect(toStooqSymbol('^SPX', '.us')).toBe('^spx');
    expect(toStooqSymbol('VOD.UK', '.us')).toBe('vod.uk');
    expect(toStooqSymbol('PKN', '')).toBe('pkn');
  });

  it('reads the multi-symbol CSV, converting Warsaw time to UTC', () => {
    const csv = ['Symbol,Date,Time,Open,High,Low,Close,Volume', 'AAPL.US,2026-12-11,22:00:12,200.5,203,199.25,201.5,31000000', 'ZZZZ.US,N/D,N/D,N/D,N/D,N/D,N/D,N/D', ''].join('\r\n');
    const mapping = new Map([
      ['aapl.us', 'AAPL'],
      ['zzzz.us', 'ZZZZ'],
      ['msft.us', 'MSFT'],
    ]);
    const b = parseStooqQuotes(csv, mapping, 123);
    expect(b.quotes).toHaveLength(1);
    expect(b.quotes[0]).toMatchObject({ symbol: 'AAPL', price: 201.5, open: 200.5, high: 203, low: 199.25, volume: 31_000_000, tradingDay: '2026-12-11', receivedAt: 123, delayed: true });
    // December: Warsaw is UTC+1.
    expect(b.quotes[0]?.marketTime).toBe(Date.UTC(2026, 11, 11, 21, 0, 12));
    expect(b.errors).toEqual([
      { symbol: 'ZZZZ', error: 'No data at Stooq for this symbol' },
      { symbol: 'MSFT', error: 'Not returned by Stooq' },
    ]);
  });

  it('recognises the daily-limit page and other unexpected bodies', () => {
    expect(() => parseStooqQuotes('Exceeded the daily hits limit', new Map(), 0)).toThrow(/daily request limit/);
    expect(() => parseStooqQuotes('<html>maintenance</html>', new Map(), 0)).toThrow(UpstreamError);
  });

  it('parses history within the requested range, sorted, and repairs inconsistent highs and lows', () => {
    const csv = ['Date,Open,High,Low,Close,Volume', '2026-12-10,11,11.5,10.5,11.2,200', '2024-01-02,5,5,5,5,1', '2026-12-09,10,9,10.5,10.2,100', '2026-12-11,,,,,'].join('\n');
    const h = parseStooqHistory(csv, 'AAPL', '1y', Date.UTC(2026, 11, 12));
    expect(h.bars.map((b) => b.date)).toEqual(['2026-12-09', '2026-12-10']);
    expect(h.bars[0]).toMatchObject({ open: 10, high: 10.2, low: 10, close: 10.2 });
    expect(h.lastBarPartial).toBe(false);
    expect(() => parseStooqHistory('No data', 'ZZZZ', '1y', 0)).toThrow(SymbolError);
  });

  it('provider batches 20 symbols per request', async () => {
    const r = fakeFetch(() => ({ body: 'Symbol,Date,Time,Open,High,Low,Close,Volume\n' }));
    const syms = Array.from({ length: 25 }, (_, i) => `S${i}`);
    const b = await createStooqProvider({ fetch: r.f, userAgent: 'ua', defaultSuffix: '.us' }).quotes(syms, signal);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[0]?.url).toContain('s=s0.us,s1.us');
    expect(b.errors).toHaveLength(25);
  });
});

/* ------------------------------------------------------------------ */
/* Finnhub                                                             */
/* ------------------------------------------------------------------ */

describe('Finnhub parsing', () => {
  it('reads a quote and dates it in the configured exchange zone', () => {
    const t = Date.UTC(2026, 11, 12, 3, 0); // 22:00 on the 11th in New York
    const q = parseFinnhubQuote({ c: 201.5, d: 1.5, dp: 0.75, h: 203, l: 199, o: 200.5, pc: 200, t: sec(t) }, 'AAPL', t + 500, 'America/New_York');
    expect(q).toMatchObject({ price: 201.5, previousClose: 200, open: 200.5, high: 203, low: 199, volume: null, tradingDay: '2026-12-11', delayed: false });
  });

  it('treats the all-zero answer as an unknown symbol and an error field as upstream failure', () => {
    expect(() => parseFinnhubQuote({ c: 0, d: null, dp: null, h: 0, l: 0, o: 0, pc: 0, t: 0 }, 'ZZZZ', 0, 'America/New_York')).toThrow(SymbolError);
    expect(() => parseFinnhubQuote({ error: 'API limit reached' }, 'AAPL', 0, 'America/New_York')).toThrow(UpstreamError);
  });

  it('sends the key in a header, never in the URL', async () => {
    const r = fakeFetch(() => ({ body: { c: 1, h: 1, l: 1, o: 1, pc: 1, t: 1_765_000_000 } }));
    await createFinnhubProvider({ fetch: r.f, apiKey: 'secret-key', userAgent: 'ua', timeZone: 'America/New_York' }).quotes(['AAPL'], signal);
    expect(r.calls[0]?.url).not.toContain('secret-key');
    expect(r.calls[0]?.headers['x-finnhub-token']).toBe('secret-key');
  });

  it('createProvider refuses finnhub without a key', () => {
    const { config } = loadConfig({ APEX_PROVIDER: 'finnhub' });
    expect(() => createProvider(config)).toThrow(/FINNHUB_API_KEY/);
  });
});

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

describe('HTTP helper', () => {
  it.each([
    [{ status: 429, body: '', headers: { 'retry-after': '12' } }, { name: 'UpstreamError', status: 429, retryAfterMs: 12_000 }],
    [{ status: 429, body: '' }, { name: 'UpstreamError', status: 429, retryAfterMs: undefined }],
    [{ status: 403, body: '' }, { name: 'UpstreamError', status: 403 }],
    [{ status: 500, body: '' }, { name: 'UpstreamError', status: 500 }],
    [{ status: 404, body: '' }, { name: 'SymbolError' }],
  ])('maps %o', async (answer, expected) => {
    await expect(getText(fakeFetch(() => answer).f, 'https://x', signal)).rejects.toMatchObject(expected);
  });

  it('reports network failures and timeouts as upstream errors', async () => {
    await expect(getText(fakeFetch(() => new TypeError('getaddrinfo ENOTFOUND')).f, 'https://x', signal)).rejects.toThrow(/unreachable: getaddrinfo/);
    const hang: FetchLike = (_u, init) =>
      new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    await expect(getText(hang, 'https://x', signal, {}, 20)).rejects.toThrow(/timed out/);
  });

  it('mapLimit keeps order and never exceeds the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (x) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, x));
      inFlight--;
      return x * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBe(2);
  });

  it('converts wall-clock time across daylight-saving changes', () => {
    expect(zonedTimeToUtc('2026-07-01', '12:00', 'Europe/Warsaw')).toBe(Date.UTC(2026, 6, 1, 10));
    expect(zonedTimeToUtc('2026-01-15', '12:00', 'Europe/Warsaw')).toBe(Date.UTC(2026, 0, 15, 11));
    // New York springs forward on 2026-03-08 at 02:00.
    expect(zonedTimeToUtc('2026-03-08', '01:30', 'America/New_York')).toBe(Date.UTC(2026, 2, 8, 6, 30));
    expect(zonedTimeToUtc('2026-03-08', '03:30', 'America/New_York')).toBe(Date.UTC(2026, 2, 8, 7, 30));
    expect(dateInZone(Date.UTC(2026, 6, 1, 3), 'America/New_York')).toBe('2026-06-30');
    expect(dateAtOffset(Date.UTC(2026, 6, 1, 3), -4 * 3600)).toBe('2026-06-30');
  });
});
