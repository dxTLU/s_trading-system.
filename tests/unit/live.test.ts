import { beforeEach, describe, expect, it } from 'vitest';
import type { PriceBar, PriceSeries } from '../../src/core/types';
import type { FeedStatus, HistoryResponse, LiveQuote, ProviderInfo, StreamMessage } from '../../src/live/protocol';
import { parseSymbolList } from '../../src/live/protocol';
import { historyToRecords, mergeQuote, mergeRefusal, quoteChange, quoteDay } from '../../src/live/live-bars';
import { apiUrl, LiveFeed, type EventSourceLike, type FeedSnapshot, type LiveFeedDeps } from '../../src/live/live-feed';

const D = (s: string) => Date.parse(`${s}T00:00:00Z`);
const bar = (date: string, close: number, extra: Partial<PriceBar> = {}): PriceBar => ({ t: D(date), open: close, high: close + 1, low: close - 1, close, volume: 1000, ...extra });
const series = (bars: PriceBar[], synthetic = false): PriceSeries => ({ symbol: 'AAPL', bars, provenance: { source: 'test', datasetId: 'd', importedAt: 0, synthetic } });

function quote(over: Partial<LiveQuote> = {}): LiveQuote {
  return {
    symbol: 'AAPL',
    price: 102,
    previousClose: 100,
    open: 101,
    high: 103,
    low: 100.5,
    volume: 500,
    currency: 'USD',
    marketTime: Date.UTC(2026, 11, 11, 18),
    tradingDay: '2026-12-11',
    receivedAt: Date.UTC(2026, 11, 11, 18, 0, 5),
    provider: 'yahoo',
    delayed: false,
    synthetic: false,
    marketState: 'regular',
    ...over,
  };
}

/* ------------------------------------------------------------------ */
/* Merging the live price into today's bar                             */
/* ------------------------------------------------------------------ */

describe('live bar merge', () => {
  const history = [bar('2026-12-09', 98), bar('2026-12-10', 100)];

  it('dates a quote by its exchange trading day', () => {
    // 23:30 in New York on the 11th is the 12th in UTC; the bar belongs to the 11th.
    expect(quoteDay(quote({ marketTime: Date.UTC(2026, 11, 12, 4, 30) }))).toBe(D('2026-12-11'));
  });

  it('appends a provisional bar for a new session, leaving stored bars untouched', () => {
    const merged = mergeQuote(history, quote());
    expect(merged).toHaveLength(3);
    expect(merged.slice(0, 2)).toEqual(history);
    expect(merged[2]).toEqual({ t: D('2026-12-11'), open: 101, high: 103, low: 100.5, close: 102, volume: 500, provisional: true });
    expect(history).toHaveLength(2); // pure
  });

  it('updates today\'s bar in place: keeps the open, widens high/low, never shrinks volume', () => {
    const first = mergeQuote(history, quote());
    const second = mergeQuote(first, quote({ price: 104, high: null, low: null, volume: 400 }));
    expect(second).toHaveLength(3);
    expect(second[2]).toEqual({ t: D('2026-12-11'), open: 101, high: 104, low: 100.5, close: 104, volume: 500, provisional: true });
    const dip = mergeQuote(second, quote({ price: 99, high: null, low: null, volume: 900 }));
    expect(dip[2]).toMatchObject({ high: 104, low: 99, close: 99, volume: 900 });
  });

  it('builds the new bar from the price alone when the provider sends no session fields', () => {
    const merged = mergeQuote(history, quote({ open: null, high: null, low: null, volume: null }));
    expect(merged[2]).toMatchObject({ open: 102, high: 102, low: 102, close: 102, volume: 0 });
  });

  it('ignores a quote older than the stored history', () => {
    const merged = mergeQuote(history, quote({ tradingDay: '2026-12-09' }));
    expect(merged).toEqual(history);
  });

  it.each([
    ['no history', undefined, quote(), /No stored history/],
    ['synthetic history, real quote', series(history, true), quote(), /synthetic demo data/],
    ['real history, simulated quote', series(history), quote({ synthetic: true }), /simulated/],
    ['quote older than history', series(history), quote({ tradingDay: '2026-12-08' }), /older than the latest stored bar/],
    ['stale history', series(history), quote({ tradingDay: '2026-12-30' }), /refresh it/],
    ['implausible jump', series(history), quote({ price: 150 }), /differs from the last stored close.*50%/],
  ])('refuses to merge: %s', (_name, s, q, re) => {
    expect(mergeRefusal(s, q)).toMatch(re);
  });

  it('accepts a normal quote, and measures the jump against the previous session when today is stored', () => {
    expect(mergeRefusal(series(history), quote())).toBeNull();
    // Stored history already has a (provisional) bar for the 11th at 139: compare with the 10th (100).
    const withToday = series([...history, bar('2026-12-11', 139, { provisional: true })]);
    expect(mergeRefusal(withToday, quote({ price: 139 }))).toBeNull();
    expect(mergeRefusal(withToday, quote({ price: 141 }))).toMatch(/41%/);
  });

  it('computes the daily change from the provider\'s previous close, else the last completed bar', () => {
    expect(quoteChange(quote())).toEqual({ change: 2, pct: expect.closeTo(0.02, 10) });
    const s = series([...history, bar('2026-12-11', 101, { provisional: true })]);
    expect(quoteChange(quote({ previousClose: null }), s)).toEqual({ change: 2, pct: expect.closeTo(0.02, 10) });
    expect(quoteChange(quote({ previousClose: null }))).toBeNull();
  });

  it('turns backend history into importer rows, dropping a session still forming', () => {
    const h: HistoryResponse = {
      symbol: 'AAPL',
      name: null,
      assetClass: null,
      currency: 'USD',
      exchange: null,
      range: '1y',
      bars: [
        { date: '2026-12-10', open: 1, high: 2, low: 0.5, close: 1.5, adjClose: 1.4, volume: 10 },
        { date: '2026-12-11', open: 1.5, high: 2, low: 1, close: 1.8, adjClose: null, volume: 5 },
      ],
      provider: 'yahoo',
      synthetic: false,
      fetchedAt: 0,
      lastBarPartial: true,
    };
    const r = historyToRecords(h);
    expect(r.droppedPartial).toBe(true);
    expect(r.headers).toEqual(['date', 'open', 'high', 'low', 'close', 'adj_close', 'volume']);
    expect(r.records).toEqual([{ date: '2026-12-10', open: '1', high: '2', low: '0.5', close: '1.5', adj_close: '1.4', volume: '10' }]);
    const complete = historyToRecords({ ...h, lastBarPartial: false });
    expect(complete.records).toHaveLength(2);
    expect(complete.records[1]?.adj_close).toBe('');
  });
});

describe('protocol helpers', () => {
  it('normalises, de-duplicates, rejects and caps symbol lists', () => {
    expect(parseSymbolList(' aapl, MSFT msft ,^gspc, eurusd=x, brk-b, bad$ ,', 10)).toEqual({ symbols: ['AAPL', 'MSFT', '^GSPC', 'EURUSD=X', 'BRK-B'], rejected: ['bad$'] });
    expect(parseSymbolList('A,B,C', 2)).toEqual({ symbols: ['A', 'B'], rejected: ['C (over the 2-symbol limit)'] });
    expect(parseSymbolList(null, 5)).toEqual({ symbols: [], rejected: [] });
  });

  it('resolves API URLs against a configured backend or the app\'s own path', () => {
    expect(apiUrl('', 'health', 'https://me.github.io/apex/index.html')).toBe('https://me.github.io/apex/api/health');
    expect(apiUrl('https://data.example.com/', 'quotes?symbols=A', 'https://me.github.io/apex/')).toBe('https://data.example.com/api/quotes?symbols=A');
    expect(apiUrl('https://data.example.com/apex', 'health', 'http://localhost:5173/')).toBe('https://data.example.com/apex/api/health');
  });
});

/* ------------------------------------------------------------------ */
/* Live feed client: streaming, fallback to polling                   */
/* ------------------------------------------------------------------ */

const PROVIDER: ProviderInfo = { id: 'yahoo', label: 'Yahoo', delayed: true, delayNote: '', synthetic: false, requiresKey: false, supportsHistory: true, requestsPerMinute: 30, symbolsPerRequest: 1, terms: '' };
const status = (over: Partial<FeedStatus> = {}): FeedStatus => ({
  provider: PROVIDER,
  requestedIntervalMs: 20_000,
  effectiveIntervalMs: 20_000,
  intervalReason: null,
  symbols: ['AAPL'],
  maxSymbols: 30,
  lastPollAt: null,
  lastSuccessAt: null,
  lastError: null,
  consecutiveErrors: 0,
  serverTime: 0,
  version: 'test',
  ...over,
});

class FakeEventSource implements EventSourceLike {
  readyState = 0;
  onerror: ((ev: Event) => void) | null = null;
  closed = false;
  private readonly handlers = new Map<string, ((ev: MessageEvent) => void)[]>();
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
  emit(msg: StreamMessage): void {
    this.readyState = 1;
    for (const h of this.handlers.get(msg.type) ?? []) h({ data: JSON.stringify(msg) } as MessageEvent);
  }
  error(readyState: number): void {
    this.readyState = readyState;
    this.onerror?.(new Event('error'));
  }
}

interface Harness {
  feed: LiveFeed;
  sources: FakeEventSource[];
  requests: string[];
  timers: { fn: () => void; ms: number; cleared: boolean }[];
  snapshots: FeedSnapshot[];
  changed: string[][];
  /** Run the most recent pending timer with this delay. */
  fire(ms: number): Promise<void>;
  respond: Record<string, (url: string) => { status: number; body: unknown } | Error>;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function harness(opts: { stream?: boolean } = {}): Harness {
  const h = { sources: [], requests: [], timers: [], snapshots: [], changed: [] } as unknown as Harness;
  h.respond = {
    health: () => ({ status: 200, body: { ok: true, service: 'apex-live', version: 't', status: status() } }),
    quotes: () => ({ status: 200, body: { quotes: [quote()], errors: [], status: status({ effectiveIntervalMs: 40_000 }) } }),
  };
  const deps: LiveFeedDeps = {
    pageUrl: 'https://me.github.io/apex/',
    fetch: async (url) => {
      h.requests.push(url);
      const route = new URL(url).pathname.split('/').pop() as string;
      const r = h.respond[route]?.(url) ?? { status: 404, body: { error: 'nope' } };
      if (r instanceof Error) throw r;
      return { ok: r.status < 400, status: r.status, json: async () => r.body };
    },
    now: () => 1_000,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      h.timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      (t as { cleared: boolean }).cleared = true;
    },
  };
  if (opts.stream ?? true)
    deps.createEventSource = (url) => {
      const es = new FakeEventSource(url);
      h.sources.push(es);
      return es;
    };
  h.feed = new LiveFeed(deps);
  h.feed.onUpdate((s, changed) => {
    h.snapshots.push(s);
    h.changed.push(changed.map((q) => `${q.symbol}@${q.price}`));
  });
  h.fire = async (ms) => {
    const t = [...h.timers].reverse().find((x) => x.ms === ms && !x.cleared);
    if (!t) throw new Error(`no pending ${ms} ms timer (have ${h.timers.filter((x) => !x.cleared).map((x) => x.ms).join(', ')})`);
    t.cleared = true;
    t.fn();
    await flush();
  };
  return h;
}

describe('live feed client', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('checks health, then opens one stream for all symbols', async () => {
    h.feed.start('', ['aapl', 'MSFT', 'aapl']);
    expect(h.feed.snapshot().state).toBe('connecting');
    await flush();
    expect(h.requests[0]).toBe('https://me.github.io/apex/api/health');
    expect(h.sources).toHaveLength(1);
    expect(h.sources[0]?.url).toBe('https://me.github.io/apex/api/stream?symbols=AAPL%2CMSFT');
  });

  it('stores streamed quotes and reports only the ones that changed', async () => {
    h.feed.start('', ['AAPL']);
    await flush();
    const es = h.sources[0] as FakeEventSource;
    es.emit({ type: 'hello', quotes: [quote()], errors: [], status: status() });
    expect(h.feed.snapshot().state).toBe('streaming');
    expect(h.feed.snapshot().quotes.get('AAPL')?.price).toBe(102);
    es.emit({ type: 'quotes', quotes: [quote({ receivedAt: 2 })], errors: [], status: status() });
    es.emit({ type: 'quotes', quotes: [quote({ price: 103, marketTime: Date.UTC(2026, 11, 11, 18, 1) })], errors: [], status: status() });
    expect(h.changed.slice(-3)).toEqual([['AAPL@102'], [], ['AAPL@103']]);
    expect(h.feed.ticksFor('AAPL').map((t) => t.p)).toEqual([102, 103]);
  });

  it('keeps per-symbol errors and ignores quotes for symbols it does not watch', async () => {
    h.feed.start('', ['AAPL', 'ZZZZ']);
    await flush();
    (h.sources[0] as FakeEventSource).emit({ type: 'hello', quotes: [quote(), quote({ symbol: 'NVDA' })], errors: [{ symbol: 'ZZZZ', error: 'Unknown symbol' }], status: status() });
    const snap = h.feed.snapshot();
    expect([...snap.quotes.keys()]).toEqual(['AAPL']);
    expect(snap.errors.get('ZZZZ')).toBe('Unknown symbol');
  });

  it('starts a fresh intraday tick series on a new trading day', async () => {
    h.feed.start('', ['AAPL']);
    await flush();
    const es = h.sources[0] as FakeEventSource;
    es.emit({ type: 'hello', quotes: [quote()], errors: [], status: status() });
    es.emit({ type: 'quotes', quotes: [quote({ price: 105, tradingDay: '2026-12-14', marketTime: Date.UTC(2026, 11, 14, 15) })], errors: [], status: status() });
    expect(h.feed.ticksFor('AAPL')).toEqual([{ t: Date.UTC(2026, 11, 14, 15), p: 105 }]);
  });

  it('switches to polling when the stream goes quiet for 45 s', async () => {
    h.feed.start('', ['AAPL']);
    await flush();
    const es = h.sources[0] as FakeEventSource;
    es.emit({ type: 'hello', quotes: [quote()], errors: [], status: status() });
    await h.fire(45_000);
    expect(es.closed).toBe(true);
    expect(h.requests.at(-1)).toBe('https://me.github.io/apex/api/quotes?symbols=AAPL');
    const snap = h.feed.snapshot();
    expect(snap.state).toBe('polling');
    expect(snap.message).toMatch(/went quiet/);
  });

  it('every stream message re-arms the silence watchdog', async () => {
    h.feed.start('', ['AAPL']);
    await flush();
    const es = h.sources[0] as FakeEventSource;
    es.emit({ type: 'status', status: status() });
    es.emit({ type: 'status', status: status() });
    const live = h.timers.filter((t) => t.ms === 45_000 && !t.cleared);
    expect(live).toHaveLength(1);
  });

  it('switches to polling when the browser gives up on the stream', async () => {
    h.feed.start('', ['AAPL']);
    await flush();
    const es = h.sources[0] as FakeEventSource;
    es.error(0); // CONNECTING: the browser is retrying by itself
    expect(h.feed.snapshot()).toMatchObject({ state: 'connecting', message: expect.stringMatching(/reconnecting/) });
    expect(h.requests.filter((u) => u.includes('/quotes'))).toHaveLength(0);
    es.error(2); // CLOSED: it will not retry
    await flush();
    expect(h.feed.snapshot()).toMatchObject({ state: 'polling', message: expect.stringMatching(/Streaming is unavailable/) });
    expect(h.requests.filter((u) => u.includes('/quotes'))).toHaveLength(1);
  });

  it('polls at the backend\'s effective interval, never faster than 5 s, and reports failures without stopping', async () => {
    const p = harness({ stream: false });
    p.feed.start('', ['AAPL']);
    await flush();
    await flush();
    expect(p.feed.snapshot().state).toBe('polling');
    expect(p.feed.snapshot().quotes.get('AAPL')?.price).toBe(102);
    // The backend said 40 s (its budget stretched the interval).
    expect(p.timers.at(-1)?.ms).toBe(40_000);
    p.respond.quotes = () => ({ status: 503, body: { error: 'Upstream error: rate limited' } });
    await p.fire(40_000);
    expect(p.feed.snapshot()).toMatchObject({ state: 'error', message: 'Polling failed: Upstream error: rate limited' });
    expect(p.timers.at(-1)?.ms).toBe(40_000);
    p.respond.quotes = () => ({ status: 200, body: { quotes: [quote({ price: 110 })], errors: [], status: status({ effectiveIntervalMs: 1_000 }) } });
    await p.fire(40_000);
    expect(p.feed.snapshot().state).toBe('polling');
    expect(p.timers.at(-1)?.ms).toBe(5_000);
  });

  it('reports a missing backend and retries in 30 s', async () => {
    h.respond.health = () => new TypeError('Failed to fetch');
    h.feed.start('https://data.example.com', ['AAPL']);
    await flush();
    expect(h.feed.snapshot()).toMatchObject({ state: 'error', message: expect.stringMatching(/No APEX backend at https:\/\/data\.example\.com: unreachable \(Failed to fetch\)/) });
    h.respond.health = () => ({ status: 200, body: { ok: true, service: 'apex-live', version: 't', status: status() } });
    await h.fire(30_000);
    expect(h.sources).toHaveLength(1);
  });

  it('refuses a server that is not an APEX backend', async () => {
    h.respond.health = () => ({ status: 200, body: { hello: 'world' } });
    h.feed.start('', ['AAPL']);
    await flush();
    expect(h.feed.snapshot().message).toMatch(/not an APEX live backend/);
  });

  it('stop() closes the stream and ignores late messages; restarting drops quotes no longer watched', async () => {
    h.feed.start('', ['AAPL', 'MSFT']);
    await flush();
    const es = h.sources[0] as FakeEventSource;
    es.emit({ type: 'hello', quotes: [quote(), quote({ symbol: 'MSFT' })], errors: [], status: status() });
    h.feed.stop();
    expect(es.closed).toBe(true);
    expect(h.feed.snapshot().state).toBe('off');
    es.emit({ type: 'quotes', quotes: [quote({ price: 200 })], errors: [], status: status() });
    expect(h.feed.snapshot().state).toBe('off');
    expect(h.feed.snapshot().quotes.get('AAPL')?.price).toBe(102);
    h.feed.start('', ['MSFT']);
    expect([...h.feed.snapshot().quotes.keys()]).toEqual(['MSFT']);
  });

  it('asks for a symbol when started with none', () => {
    h.feed.start('', [' ']);
    expect(h.feed.snapshot()).toMatchObject({ state: 'off', message: expect.stringMatching(/at least one symbol/) });
  });
});

describe('release version', () => {
  it('matches package.json and the backend', async () => {
    const { APEX_VERSION } = await import('../../src/core/version');
    const pkg = (await import('../../package.json')).default as { version: string };
    const { SERVER_VERSION } = await import('../../server/config');
    expect(APEX_VERSION).toBe(pkg.version);
    expect(SERVER_VERSION).toBe(pkg.version);
  });
});
