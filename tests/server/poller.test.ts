import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuotePoller } from '../../server/poller.ts';
import { UpstreamError, type MarketDataProvider, type QuoteBatch } from '../../server/providers/index.ts';
import { loadConfig, originAllowed } from '../../server/config.ts';
import type { LiveQuote, ProviderInfo } from '../../src/live/protocol.ts';

const INFO: ProviderInfo = {
  id: 'yahoo',
  label: 'Test provider',
  delayed: false,
  delayNote: '',
  synthetic: false,
  requiresKey: false,
  supportsHistory: false,
  requestsPerMinute: 30,
  symbolsPerRequest: 1,
  terms: '',
};

function quote(symbol: string, price: number, t = Date.now()): LiveQuote {
  return { symbol, price, previousClose: null, open: null, high: null, low: null, volume: null, currency: null, marketTime: t, tradingDay: new Date(t).toISOString().slice(0, 10), receivedAt: t, provider: 'yahoo', delayed: false, synthetic: false, marketState: 'unknown' };
}

/** Provider whose answers are scripted per call; records the symbols of each call. */
function scripted(info: Partial<ProviderInfo> = {}) {
  const calls: string[][] = [];
  const queue: (Error | null)[] = [];
  const provider: MarketDataProvider = {
    info: { ...INFO, ...info },
    async quotes(symbols): Promise<QuoteBatch> {
      calls.push([...symbols]);
      const next = queue.shift();
      if (next) throw next;
      return { quotes: symbols.map((s) => quote(s, 100 + calls.length)), errors: [] };
    },
  };
  return { provider, calls, failNext: (e: Error) => queue.push(e) };
}

const syms = (n: number) => Array.from({ length: n }, (_, i) => `S${String(i).padStart(2, '0')}`);

describe('refresh interval and request budget', () => {
  it('keeps the requested 20 s while the budget allows it', () => {
    const p = new QuotePoller({ provider: scripted().provider, refreshMs: 20_000, maxSymbols: 50, version: 't' });
    p.subscribe(syms(10));
    // 10 requests per refresh at 30/min = one refresh every 20 s.
    expect(p.effectiveIntervalMs()).toBe(20_000);
    expect(p.status().intervalReason).toBeNull();
  });

  it('stretches the interval, and says why, when the symbols exceed the budget', () => {
    const p = new QuotePoller({ provider: scripted().provider, refreshMs: 20_000, maxSymbols: 50, version: 't' });
    p.subscribe(syms(20));
    // Only one 20-request poll fits in a 30/min window.
    expect(p.effectiveIntervalMs()).toBe(60_000);
    expect(p.status().intervalReason).toMatch(/20 symbols need 20 upstream requests.*every 60s instead of 20s/);
  });

  it('counts batched providers per request, not per symbol, and honours a budget override', () => {
    const p = new QuotePoller({ provider: scripted({ symbolsPerRequest: 20, requestsPerMinute: 20 }).provider, refreshMs: 20_000, maxSymbols: 100, budgetPerMinute: 3, version: 't' });
    expect(p.requestsFor(41)).toBe(3);
    expect(p.budgetPerMinute).toBe(3);
    expect(p.baseIntervalMs(41)).toBe(60_000);
    expect(p.baseIntervalMs(20)).toBe(20_000);
    // A single poll bigger than the whole budget: 5 requests at 3/min → 100 s.
    expect(p.baseIntervalMs(81)).toBe(100_000);
  });

  it('backs off exponentially after failures, up to five minutes, and recovers on success', async () => {
    const s = scripted();
    const p = new QuotePoller({ provider: s.provider, refreshMs: 20_000, maxSymbols: 50, version: 't' });
    p.subscribe(['AAPL']);
    s.failNext(new UpstreamError('HTTP 503', 503));
    const failed = await p.poll();
    expect(failed.errors).toEqual([{ symbol: 'AAPL', error: 'HTTP 503' }]);
    expect(p.effectiveIntervalMs()).toBe(40_000);
    expect(p.status()).toMatchObject({ consecutiveErrors: 1, lastError: 'HTTP 503' });
    expect(p.status().intervalReason).toMatch(/Backing off after 1 failed poll/);
    for (let i = 0; i < 6; i++) {
      s.failNext(new UpstreamError('HTTP 503', 503));
      await p.poll();
    }
    expect(p.effectiveIntervalMs()).toBe(300_000);
    await p.poll();
    expect(p.effectiveIntervalMs()).toBe(20_000);
    expect(p.status()).toMatchObject({ consecutiveErrors: 0, lastError: null });
  });

  it('waits at least as long as the provider\'s Retry-After', async () => {
    let t = 1_000_000;
    const s = scripted();
    const p = new QuotePoller({ provider: s.provider, refreshMs: 20_000, maxSymbols: 50, version: 't', now: () => t });
    p.subscribe(['AAPL']);
    s.failNext(new UpstreamError('rate limited', 429, 180_000));
    await p.poll();
    expect(p.effectiveIntervalMs()).toBe(180_000);
    t += 100_000;
    expect(p.effectiveIntervalMs()).toBe(80_000);
  });
});

describe('subscriptions', () => {
  it('limits the number of symbols across all clients and reference-counts them', () => {
    const p = new QuotePoller({ provider: scripted().provider, refreshMs: 20_000, maxSymbols: 3, version: 't' });
    const a = p.subscribe(['AAPL', 'MSFT']);
    const b = p.subscribe(['MSFT', 'NVDA', 'TSLA']);
    expect(a.accepted).toEqual(['AAPL', 'MSFT']);
    expect(b).toMatchObject({ accepted: ['MSFT', 'NVDA'], rejected: ['TSLA'] });
    a.unsubscribe();
    a.unsubscribe(); // idempotent
    expect(p.activeSymbols()).toEqual(['MSFT', 'NVDA']);
    b.unsubscribe();
    expect(p.activeSymbols()).toEqual([]);
  });

  it('expires polling leases', () => {
    let t = 0;
    const p = new QuotePoller({ provider: scripted().provider, refreshMs: 20_000, maxSymbols: 3, version: 't', now: () => t });
    p.lease(['AAPL'], 120_000);
    t = 119_999;
    expect(p.activeSymbols()).toEqual(['AAPL']);
    t = 120_000;
    expect(p.activeSymbols()).toEqual([]);
  });

  it('ensure() fetches only symbols without a cached answer, and only within budget', async () => {
    const s = scripted({ requestsPerMinute: 3 });
    const p = new QuotePoller({ provider: s.provider, refreshMs: 20_000, maxSymbols: 10, version: 't' });
    await p.ensure(['AAPL', 'MSFT']);
    expect(s.calls).toEqual([['AAPL', 'MSFT']]);
    await p.ensure(['AAPL', 'MSFT']);
    expect(s.calls).toHaveLength(1);
    // Two more symbols would need 2 requests; only 1 is left in this minute.
    await p.ensure(['NVDA', 'TSLA']);
    expect(s.calls).toHaveLength(1);
    expect(p.latest(['AAPL', 'NVDA']).quotes.map((q) => q.symbol)).toEqual(['AAPL']);
  });

  it('shares one upstream call between listeners', async () => {
    const s = scripted();
    const p = new QuotePoller({ provider: s.provider, refreshMs: 20_000, maxSymbols: 10, version: 't' });
    const seen: string[] = [];
    p.onQuotes((b) => seen.push(`a:${b.quotes.length}`));
    const off = p.onQuotes((b) => seen.push(`b:${b.quotes.length}`));
    p.onQuotes(() => {
      throw new Error('bad listener');
    });
    p.subscribe(['AAPL', 'MSFT']);
    await p.poll();
    off();
    await p.poll();
    expect(s.calls).toHaveLength(2);
    expect(seen).toEqual(['a:2', 'b:2', 'a:2']);
  });
});

describe('polling loop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 11, 15));
  });
  afterEach(() => vi.useRealTimers());

  it('polls immediately on the first subscription, then every 20 s, and idles with no symbols', async () => {
    const s = scripted();
    const p = new QuotePoller({ provider: s.provider, refreshMs: 20_000, maxSymbols: 10, version: 't' });
    p.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.calls).toHaveLength(0);
    const sub = p.subscribe(['AAPL']);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.calls).toHaveLength(2);
    sub.unsubscribe();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.calls).toHaveLength(2); // the cycle already scheduled finds no symbols, and the loop idles
    p.stop();
  });

  it('never exceeds the upstream budget in any 60 s window', async () => {
    const s = scripted({ requestsPerMinute: 30 });
    const p = new QuotePoller({ provider: s.provider, refreshMs: 5_000, maxSymbols: 50, version: 't' });
    p.start();
    p.subscribe(syms(12));
    const times: number[] = [];
    p.onQuotes(() => times.push(Date.now()));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    p.stop();
    const requests = times.flatMap((t) => Array<number>(12).fill(t));
    for (const t of requests) expect(requests.filter((x) => x > t - 60_000 && x <= t).length).toBeLessThanOrEqual(30);
    // 12 requests per poll at 30/min: two whole polls fit in a minute, so every 30 s,
    // and the interval the poller reports matches the one it keeps.
    expect(p.effectiveIntervalMs()).toBe(30_000);
    expect(times.length).toBe(21); // at 0 s, 30 s, … 600 s
    expect(new Set(times.slice(1).map((t, i) => t - (times[i] as number)))).toEqual(new Set([30_000]));
  });

  it('respects Retry-After inside the loop', async () => {
    const s = scripted();
    const p = new QuotePoller({ provider: s.provider, refreshMs: 20_000, maxSymbols: 10, version: 't' });
    s.failNext(new UpstreamError('rate limited', 429, 120_000));
    p.start();
    p.subscribe(['AAPL']);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.calls).toHaveLength(2);
    p.stop();
  });
});

describe('configuration', () => {
  it('defaults to yahoo, 20 s, and local dev origins', () => {
    const { config, warnings } = loadConfig({});
    expect(config).toMatchObject({ provider: 'yahoo', refreshSeconds: 20, port: 8787, maxSymbols: 30, budgetPerMinute: null, finnhubKey: null });
    expect(config.allowedOrigins).toContain('http://localhost:5173');
    expect(warnings).toEqual([]);
  });

  it('picks finnhub when a key is present, clamps numbers, and warns about bad values', () => {
    const { config, warnings } = loadConfig({ FINNHUB_API_KEY: ' k ', APEX_REFRESH_SECONDS: '1', PORT: 'abc', APEX_ALLOWED_ORIGINS: 'https://me.github.io/, *' });
    expect(config).toMatchObject({ provider: 'finnhub', finnhubKey: 'k', refreshSeconds: 5, port: 8787, allowedOrigins: ['https://me.github.io', '*'] });
    expect(warnings.join('\n')).toMatch(/clamped to 5/);
    expect(warnings.join('\n')).toMatch(/PORT="abc"/);
    expect(warnings.join('\n')).toMatch(/any website/);
    expect(warnings.join('\n')).not.toContain(' k ');
  });

  it('falls back to yahoo for an unknown provider', () => {
    const { config, warnings } = loadConfig({ APEX_PROVIDER: 'bloomberg' });
    expect(config.provider).toBe('yahoo');
    expect(warnings[0]).toMatch(/unknown/);
  });

  it.each([
    ['https://me.github.io', ['https://me.github.io'], true],
    ['https://other.github.io', ['https://me.github.io'], false],
    ['https://me.github.io', ['https://*.github.io'], true],
    ['https://github.io', ['https://*.github.io'], false],
    ['http://me.github.io', ['https://*.github.io'], false],
    ['https://me.github.io:8443', ['https://*.github.io'], false],
    ['https://evil-github.io', ['https://*.github.io'], false],
    ['https://anything.example', ['*'], true],
  ])('origin %s against %j → %s', (origin, allowed, ok) => {
    expect(originAllowed(origin, allowed)).toBe(ok);
  });
});
