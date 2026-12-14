import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApexServer, type ApexServer } from '../../server/http.ts';
import { QuotePoller } from '../../server/poller.ts';
import { loadConfig } from '../../server/config.ts';
import { SymbolError, type MarketDataProvider } from '../../server/providers/index.ts';
import { createSimulatedProvider } from '../../server/providers/simulated.ts';
import { createReferenceSources, type ReferenceSources } from '../../server/sources/index.ts';
import { UpstreamError } from '../../server/providers/index.ts';
import type { FetchLike } from '../../server/providers/types.ts';
import type { HistoryResponse, LiveQuote, ProviderInfo } from '../../src/live/protocol.ts';

const INFO: ProviderInfo = { id: 'yahoo', label: 'Fake', delayed: false, delayNote: '', synthetic: false, requiresKey: false, supportsHistory: true, requestsPerMinute: 600, symbolsPerRequest: 1, terms: '' };

const quote = (symbol: string, price: number): LiveQuote => ({
  symbol,
  price,
  previousClose: 100,
  open: 100,
  high: price,
  low: 100,
  volume: 1,
  currency: 'USD',
  marketTime: Date.now(),
  tradingDay: new Date().toISOString().slice(0, 10),
  receivedAt: Date.now(),
  provider: 'yahoo',
  delayed: false,
  synthetic: false,
  marketState: 'regular',
});

function fakeProvider(opts: { history?: boolean } = {}) {
  let price = 100;
  const historyCalls: string[] = [];
  const provider: MarketDataProvider = {
    info: { ...INFO, supportsHistory: opts.history ?? true },
    async quotes(symbols) {
      price += 1;
      return { quotes: symbols.filter((s) => s !== 'ZZZZ').map((s) => quote(s, price)), errors: symbols.filter((s) => s === 'ZZZZ').map((symbol) => ({ symbol, error: 'Unknown symbol' })) };
    },
  };
  if (opts.history ?? true)
    provider.history = async (symbol, range): Promise<HistoryResponse> => {
      historyCalls.push(symbol);
      if (symbol === 'ZZZZ') throw new SymbolError('Unknown symbol');
      return { symbol, name: null, assetClass: null, currency: 'USD', exchange: null, range, bars: [{ date: '2026-12-10', open: 1, high: 1, low: 1, close: 1, adjClose: null, volume: 1 }], provider: 'yahoo', synthetic: false, fetchedAt: Date.now(), lastBarPartial: false };
    };
  return { provider, historyCalls };
}

let app: ApexServer | null = null;
let poller: QuotePoller | null = null;
let tmp: string | null = null;

afterEach(async () => {
  poller?.stop();
  await app?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
  app = null;
  poller = null;
  tmp = null;
});

async function start(provider: MarketDataProvider, env: Record<string, string> = {}, sources?: ReferenceSources | ((c: ReturnType<typeof loadConfig>['config']) => ReferenceSources)): Promise<string> {
  const { config } = loadConfig({ APEX_ALLOWED_ORIGINS: 'https://me.github.io', ...env });
  poller = new QuotePoller({ provider, refreshMs: 20_000, maxSymbols: 5, version: 'test' });
  const src = typeof sources === 'function' ? sources(config) : sources;
  app = createApexServer({ config, poller, ...(src ? { sources: src } : {}) });
  await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', r));
  poller.start();
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

/** Raw request (node:http lets the test set Origin and send undecoded paths). */
function request(base: string, pathname: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, path: pathname, method: opts.method ?? 'GET', headers: opts.headers ?? {} }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const getJson = async (base: string, p: string, headers: Record<string, string> = {}) => {
  const r = await request(base, p, { headers });
  return { ...r, json: JSON.parse(r.body) as Record<string, unknown> };
};

describe('REST API', () => {
  it('reports health and status', async () => {
    const base = await start(fakeProvider().provider);
    const r = await getJson(base, '/api/health');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, service: 'apex-live', status: { requestedIntervalMs: 20_000, maxSymbols: 5 } });
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('answers quotes on the first request and reports invalid or unknown symbols', async () => {
    const base = await start(fakeProvider().provider);
    const r = await getJson(base, '/api/quotes?symbols=aapl,ZZZZ,bad$sym');
    const quotes = r.json.quotes as LiveQuote[];
    const errors = r.json.errors as { symbol: string; error: string }[];
    expect(quotes.map((q) => q.symbol)).toEqual(['AAPL']);
    expect(errors.map((e) => e.symbol).sort()).toEqual(['ZZZZ', 'bad$sym']);
    expect((await getJson(base, '/api/quotes')).status).toBe(400);
  });

  it('rejects symbols over the backend limit', async () => {
    const base = await start(fakeProvider().provider);
    const r = await getJson(base, '/api/quotes?symbols=A,B,C,D,E,F,G');
    expect((r.json.quotes as LiveQuote[]).length).toBe(5);
    expect((r.json.errors as { symbol: string }[]).map((e) => e.symbol)).toEqual(['F', 'G']);
  });

  it('enforces the allowed origins, answers preflight, and allows same-origin calls', async () => {
    const base = await start(fakeProvider().provider);
    const denied = await getJson(base, '/api/health', { origin: 'https://evil.example' });
    expect(denied.status).toBe(403);
    expect(denied.json.error).toMatch(/APEX_ALLOWED_ORIGINS/);
    const ok = await request(base, '/api/health', { headers: { origin: 'https://me.github.io' } });
    expect(ok.status).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBe('https://me.github.io');
    const pre = await request(base, '/api/quotes', { method: 'OPTIONS', headers: { origin: 'https://me.github.io' } });
    expect(pre.status).toBe(204);
    const host = new URL(base).host;
    expect((await request(base, '/api/health', { headers: { origin: `http://${host}` } })).status).toBe(200);
    expect((await request(base, '/api/health', { method: 'POST' })).status).toBe(405);
    expect((await request(base, '/api/nope')).status).toBe(404);
  });

  it('rate-limits each client to 60 quote requests a minute', async () => {
    const base = await start(fakeProvider().provider);
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) statuses.push((await request(base, '/api/quotes?symbols=AAPL')).status);
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(60)).toEqual([429, 429]);
    const last = await request(base, '/api/quotes?symbols=AAPL');
    expect(last.headers['retry-after']).toBe('10');
  });

  it('serves history, caches it, and maps unknown symbols to 404', async () => {
    const fp = fakeProvider();
    const base = await start(fp.provider);
    const a = await getJson(base, '/api/history?symbol=aapl&range=1y');
    expect(a.status).toBe(200);
    expect(a.json).toMatchObject({ symbol: 'AAPL', range: '1y' });
    await getJson(base, '/api/history?symbol=AAPL&range=1y');
    expect(fp.historyCalls).toEqual(['AAPL']);
    expect((await getJson(base, '/api/history?symbol=ZZZZ')).status).toBe(404);
    expect((await getJson(base, '/api/history?symbol=AAPL&range=3y')).status).toBe(400);
  });

  it('explains that a provider has no history', async () => {
    const base = await start(fakeProvider({ history: false }).provider);
    const r = await getJson(base, '/api/history?symbol=AAPL');
    expect(r.status).toBe(501);
    expect(r.json.error).toMatch(/no daily history/);
  });
});

/** Read server-sent events from /api/stream until `until` returns true. */
async function readEvents(url: string, until: (events: { event: string; data: unknown }[]) => boolean, onOpen?: () => void) {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
  onOpen?.();
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const dec = new TextDecoder();
  const events: { event: string; data: unknown }[] = [];
  let buf = '';
  const deadline = Date.now() + 5000;
  while (!until(events) && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
    }
  }
  ctrl.abort();
  return events;
}

describe('live stream', () => {
  it('sends a hello with current quotes, then pushes every poll, and releases the subscription on disconnect', async () => {
    const base = await start(fakeProvider().provider);
    const events = await readEvents(`${base}/api/stream?symbols=AAPL,MSFT`, (evs) => {
      if (evs.length === 1) void poller?.poll();
      return evs.length >= 2;
    });
    expect(events[0]?.event).toBe('hello');
    expect((events[0]?.data as { quotes: LiveQuote[] }).quotes.map((q) => q.symbol).sort()).toEqual(['AAPL', 'MSFT']);
    expect(events[1]?.event).toBe('quotes');
    const pushed = (events[1]?.data as { quotes: LiveQuote[] }).quotes;
    expect(pushed.length).toBe(2);
    for (let i = 0; i < 50 && app?.streamCount(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(app?.streamCount()).toBe(0);
    expect(poller?.activeSymbols()).toEqual([]);
  });

  it('streams only the symbols each client asked for', async () => {
    const base = await start(fakeProvider().provider);
    poller?.subscribe(['NVDA']);
    const events = await readEvents(`${base}/api/stream?symbols=AAPL`, (evs) => {
      if (evs.length === 1) void poller?.poll();
      return evs.length >= 2;
    });
    const symbols = events.flatMap((e) => (e.data as { quotes?: LiveQuote[] }).quotes ?? []).map((q) => q.symbol);
    expect(new Set(symbols)).toEqual(new Set(['AAPL']));
  });

  it('works end to end with the simulated provider, labelling every quote synthetic', async () => {
    const base = await start(createSimulatedProvider());
    const events = await readEvents(`${base}/api/stream?symbols=DEMO`, (evs) => evs.length >= 1);
    const q = (events[0]?.data as { quotes: LiveQuote[] }).quotes[0];
    expect(q).toMatchObject({ symbol: 'DEMO', synthetic: true, provider: 'simulated' });
    expect(q?.price).toBeGreaterThan(0);
  });
});

describe('static files', () => {
  it('serves the built app and refuses paths outside it', async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'apex-static-'));
    const dist = path.join(tmp, 'dist');
    await mkdir(path.join(dist, 'assets'), { recursive: true });
    await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>APEX</title>');
    await writeFile(path.join(dist, 'assets', 'app.js'), 'console.log(1)');
    await writeFile(path.join(tmp, 'secret.txt'), 'nope');
    const base = await start(fakeProvider().provider, { APEX_STATIC_DIR: dist });
    const index = await request(base, '/');
    expect(index.status).toBe(200);
    expect(index.headers['content-type']).toMatch(/text\/html/);
    expect(index.body).toContain('APEX');
    const js = await request(base, '/assets/app.js');
    expect(js.headers['cache-control']).toMatch(/immutable/);
    // `%2e%2e` is resolved by the URL parser before routing, so it stays inside dist.
    const dots = await request(base, '/%2e%2e/secret.txt');
    expect(dots.status).toBe(404);
    expect(dots.body).not.toContain('nope');
    // An encoded slash survives URL parsing and must be caught by the path check.
    expect((await request(base, '/..%2fsecret.txt')).status).toBe(403);
    expect((await request(base, '/missing.js')).status).toBe(404);
  });
});

describe('reference data routes', () => {
  /** Upstream stand-in for Yahoo RSS, FRED and the SEC. */
  const upstream: FetchLike = async (url) => {
    const body = url.includes('feeds.finance.yahoo.com')
      ? '<rss><channel><item><title>Example Corp wins contract</title><link>https://y/1</link><pubDate>Thu, 10 Dec 2026 21:05:00 GMT</pubDate></item></channel></rss>'
      : url.includes('fredgraph.csv')
        ? 'observation_date,X\n2025-01-01,4.1\n2025-02-01,4.0'
        : url.endsWith('company_tickers.json')
          ? JSON.stringify({ '0': { cik_str: 42, ticker: 'EXM', title: 'Example Corp' } })
          : url.includes('companyfacts')
            ? JSON.stringify({ facts: { 'us-gaap': { NetIncomeLoss: { units: { USD: [{ start: '2025-01-01', end: '2025-12-31', val: 5, filed: '2026-02-01', form: '10-K', fy: 2025, fp: 'FY' }] } } } } })
            : url.includes('submissions')
              ? JSON.stringify({ name: 'Example Corp', sic: '7372', sicDescription: 'Prepackaged Software' })
              : null;
    return { ok: body !== null, status: body === null ? 404 : 200, headers: { get: () => null }, text: async () => body ?? '' };
  };
  const withUpstream = (c: ReturnType<typeof loadConfig>['config']) => createReferenceSources(c, { fetch: upstream, secMinGapMs: 0 });

  it('describes the configured sources', async () => {
    const base = await start(fakeProvider().provider, { APEX_NEWS_SOURCES: 'yahoo,finnhub' }, withUpstream);
    const r = await getJson(base, '/api/sources');
    expect(r.status).toBe(200);
    const body = r.json as unknown as { news: { id: string; enabled: boolean; note: string }[]; fundamentals: { enabled: boolean }; economic: { vintages: boolean; presets: unknown[] } };
    expect(body.news.map((n) => [n.id, n.enabled])).toEqual([
      ['yahoo', true],
      ['google', false],
      ['finnhub', false],
    ]);
    expect(body.news[2]?.note).toMatch(/FINNHUB_API_KEY/);
    expect(body.fundamentals.enabled).toBe(false);
    expect(body.economic.vintages).toBe(false);
    expect(body.economic.presets.length).toBeGreaterThan(10);
  });

  it('serves news, economic series and filings end to end', async () => {
    const base = await start(fakeProvider().provider, { APEX_NEWS_SOURCES: 'yahoo', APEX_SEC_USER_AGENT: 'APEX test t@example.com' }, withUpstream);
    const news = await getJson(base, '/api/news?symbol=exm');
    expect(news.json).toMatchObject({ symbol: 'EXM', rows: [{ headline: 'Example Corp wins contract', symbols: 'EXM' }] });
    const eco = await getJson(base, '/api/economic?series=unemployment&years=5');
    expect(eco.json).toMatchObject({ vintages: false, provider: 'fred-csv', series: [{ id: 'UNEMPLOYMENT', observations: 2 }] });
    const fund = await getJson(base, '/api/fundamentals?symbol=EXM');
    expect(fund.json).toMatchObject({ cik: '0000000042', profile: { sector: 'Technology', industry: 'Prepackaged Software' }, rows: [{ fiscal_period: 'FY2025', net_income: '5' }] });
    expect((await getJson(base, '/api/fundamentals?symbol=ZZZZ')).status).toBe(404);
  });

  it('validates parameters and explains disabled sources', async () => {
    const base = await start(fakeProvider().provider, {}, withUpstream);
    expect((await getJson(base, '/api/economic?series=CPI_YOY,NOPE')).json.error).toMatch(/Unknown series NOPE/);
    expect((await getJson(base, '/api/economic?years=99')).status).toBe(400);
    expect((await getJson(base, '/api/news?symbol=bad$')).status).toBe(400);
    const fund = await getJson(base, '/api/fundamentals?symbol=AAPL');
    expect(fund.status).toBe(503);
    expect(fund.json.error).toMatch(/APEX_SEC_USER_AGENT/);
  });

  it('maps upstream rate limits to 503 and limits each client to 30 data requests a minute', async () => {
    const failing: ReferenceSources = {
      secEnabled: true,
      presetIds: ['CPI_YOY'],
      describe: () => ({}) as never,
      news: async () => Promise.reject(new UpstreamError('rate limited', 429)),
      economic: async () => Promise.reject(new Error('boom')),
      fundamentals: async () => Promise.reject(new UpstreamError('down', 500)),
    };
    const base = await start(fakeProvider().provider, {}, failing);
    expect((await getJson(base, '/api/news?symbol=AAPL')).status).toBe(503);
    expect((await getJson(base, '/api/economic')).status).toBe(502);
    expect((await getJson(base, '/api/fundamentals?symbol=AAPL')).status).toBe(502);
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) statuses.push((await request(base, '/api/news?symbol=AAPL')).status);
    expect(statuses.filter((s) => s === 429).length).toBe(3);
  });

  it('answers 501 when the backend has no reference sources', async () => {
    const base = await start(fakeProvider().provider);
    expect((await getJson(base, '/api/sources')).status).toBe(501);
    expect((await getJson(base, '/api/news?symbol=AAPL')).status).toBe(501);
  });
});
