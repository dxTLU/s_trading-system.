import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { ErrorResponse, HealthResponse, HistoryRange, HistoryResponse, QuoteError, QuotesResponse, StreamMessage } from '../src/live/protocol.ts';
import { parseSymbolList, SYMBOL_PATTERN } from '../src/live/protocol.ts';
import { originAllowed, SERVER_VERSION, type ServerConfig } from './config.ts';
import type { LogFn, QuotePoller } from './poller.ts';
import { SymbolError, UpstreamError } from './providers/index.ts';
import type { ReferenceSources } from './sources/index.ts';

export interface AppDeps {
  config: ServerConfig;
  poller: QuotePoller;
  /** News, economic and filing sources. Omit to serve prices only. */
  sources?: ReferenceSources;
  log?: LogFn;
  now?: () => number;
}

const MAX_SYMBOLS_PER_REQUEST = 50;
const STREAM_STATUS_MS = 15_000;
const LEASE_MS = 120_000;
const FIRST_QUOTE_WAIT_MS = 8_000;
const HISTORY_TTL_MS = 15 * 60_000;
const HISTORY_TIMEOUT_MS = 20_000;
const MAX_STREAMS_PER_IP = 10;
const RANGES: HistoryRange[] = ['1y', '2y', '5y', '10y'];
const REFERENCE_TIMEOUT_MS = 60_000;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** Token bucket per key (client IP). */
class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  private readonly capacity: number;
  private readonly perMinute: number;
  private readonly now: () => number;
  constructor(perMinute: number, now: () => number) {
    this.capacity = perMinute;
    this.perMinute = perMinute;
    this.now = now;
  }
  take(key: string): boolean {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: t };
    b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 60_000) * this.perMinute);
    b.at = t;
    if (this.buckets.size > 5000) this.buckets.clear();
    this.buckets.set(key, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

function json(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text), ...extra });
  res.end(text);
}

const fail = (res: http.ServerResponse, status: number, error: string, extra: Record<string, string> = {}) => json(res, status, { error } satisfies ErrorResponse, extra);

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(undefined);
      },
    );
  });
}

export interface ApexServer {
  server: http.Server;
  /** Ends open streams and stops accepting connections. */
  close(): Promise<void>;
  streamCount(): number;
}

export function createApexServer(deps: AppDeps): ApexServer {
  const { config, poller } = deps;
  const log: LogFn = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  const quoteLimiter = new RateLimiter(60, now);
  const historyLimiter = new RateLimiter(20, now);
  const referenceLimiter = new RateLimiter(30, now);
  const historyCache = new Map<string, { at: number; value: HistoryResponse }>();
  const historyInFlight = new Map<string, Promise<HistoryResponse>>();
  const streams = new Set<{ ip: string; end: () => void }>();

  const clientIp = (req: http.IncomingMessage): string => {
    if (config.trustProxy) {
      const fwd = req.headers['x-forwarded-for'];
      const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? 'unknown';
  };

  const sameOrigin = (origin: string, req: http.IncomingMessage) => {
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  const rejectedErrors = (rejected: string[]): QuoteError[] =>
    rejected.map((symbol) => ({ symbol, error: 'Rejected: not a valid symbol, or over this backend\'s symbol limit' }));

  async function quotes(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!quoteLimiter.take(clientIp(req))) return fail(res, 429, 'Too many requests. Poll at most once every few seconds, or use /api/stream.', { 'retry-after': '10' });
    const parsed = parseSymbolList(url.searchParams.get('symbols'), MAX_SYMBOLS_PER_REQUEST);
    if (!parsed.symbols.length) return fail(res, 400, 'Pass ?symbols=AAPL,MSFT (letters, digits, . - = and a leading ^).');
    const lease = poller.lease(parsed.symbols, LEASE_MS);
    await withTimeout(poller.ensure(lease.accepted), FIRST_QUOTE_WAIT_MS);
    const latest = poller.latest(lease.accepted);
    const body: QuotesResponse = { quotes: latest.quotes, errors: [...latest.errors, ...rejectedErrors([...parsed.rejected, ...lease.rejected])], status: poller.status() };
    json(res, 200, body);
  }

  async function history(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const provider = poller.provider;
    const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol)) return fail(res, 400, 'Pass ?symbol=AAPL (letters, digits, . - = and a leading ^).');
    const range = (url.searchParams.get('range') ?? '5y') as HistoryRange;
    if (!RANGES.includes(range)) return fail(res, 400, `range must be one of ${RANGES.join(', ')}.`);
    if (!provider.history)
      return fail(res, 501, `${provider.info.label} offers no daily history on its free tier. Import history as CSV in the Data Center, or run the backend with APEX_PROVIDER=yahoo or stooq.`);
    const key = `${symbol}|${range}`;
    const hit = historyCache.get(key);
    if (hit && now() - hit.at < HISTORY_TTL_MS) return json(res, 200, hit.value);
    if (!historyLimiter.take(clientIp(req))) return fail(res, 429, 'Too many history requests. Try again in a minute.', { 'retry-after': '30' });
    let p = historyInFlight.get(key);
    if (!p) {
      p = provider.history(symbol, range, AbortSignal.timeout(HISTORY_TIMEOUT_MS));
      historyInFlight.set(key, p);
      p.finally(() => historyInFlight.delete(key)).catch(() => {});
    }
    try {
      const value = await p;
      if (historyCache.size > 500) historyCache.clear();
      historyCache.set(key, { at: now(), value });
      json(res, 200, value);
    } catch (e) {
      if (e instanceof SymbolError) return fail(res, 404, `${symbol}: ${e.message}`);
      const status = e instanceof UpstreamError && e.status === 429 ? 503 : 502;
      log('warn', `history ${symbol} failed: ${(e as Error).message}`);
      fail(res, status, `Upstream error: ${(e as Error).message}`);
    }
  }

  /** Map a failure of an upstream reference source to an HTTP answer. */
  function upstreamFailure(res: http.ServerResponse, what: string, e: unknown): void {
    if (e instanceof SymbolError) return fail(res, 404, (e as Error).message);
    const status = e instanceof UpstreamError && e.status === 429 ? 503 : 502;
    log('warn', `${what} failed: ${(e as Error).message}`);
    fail(res, status, `Upstream error: ${(e as Error).message}`);
  }

  function referenceGuard(req: http.IncomingMessage, res: http.ServerResponse): ReferenceSources | null {
    if (!deps.sources) {
      fail(res, 501, 'This backend serves prices only.');
      return null;
    }
    if (!referenceLimiter.take(clientIp(req))) {
      fail(res, 429, 'Too many data requests. Try again in a minute.', { 'retry-after': '30' });
      return null;
    }
    return deps.sources;
  }

  const yearsParam = (url: URL, def: number, max: number): number | null => {
    const raw = url.searchParams.get('years');
    if (raw === null || raw === '') return def;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
  };

  async function news(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol)) return fail(res, 400, 'Pass ?symbol=AAPL.');
    const src = referenceGuard(req, res);
    if (!src) return;
    try {
      json(res, 200, await src.news(symbol, AbortSignal.timeout(REFERENCE_TIMEOUT_MS)));
    } catch (e) {
      upstreamFailure(res, `news ${symbol}`, e);
    }
  }

  async function economic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const raw = url.searchParams.get('series');
    const known = deps.sources?.presetIds ?? [];
    const ids = raw ? [...new Set(raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))] : known;
    const unknown = ids.filter((id) => !known.includes(id));
    if (unknown.length) return fail(res, 400, `Unknown series ${unknown.join(', ')}. Available: ${known.join(', ')}.`);
    if (!ids.length) return fail(res, 400, 'Pass ?series=CPI_YOY,UNEMPLOYMENT.');
    const years = yearsParam(url, 15, 40);
    if (years === null) return fail(res, 400, 'years must be a whole number from 1 to 40.');
    const src = referenceGuard(req, res);
    if (!src) return;
    try {
      json(res, 200, await src.economic(ids, years, AbortSignal.timeout(REFERENCE_TIMEOUT_MS)));
    } catch (e) {
      upstreamFailure(res, 'economic series', e);
    }
  }

  async function fundamentals(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol)) return fail(res, 400, 'Pass ?symbol=AAPL.');
    const years = yearsParam(url, 10, 20);
    if (years === null) return fail(res, 400, 'years must be a whole number from 1 to 20.');
    if (deps.sources && !deps.sources.secEnabled)
      return fail(res, 503, 'Company filings are off: set APEX_SEC_USER_AGENT on the backend to a name and contact e-mail (the SEC requires it).');
    const src = referenceGuard(req, res);
    if (!src) return;
    try {
      json(res, 200, await src.fundamentals(symbol, years, AbortSignal.timeout(REFERENCE_TIMEOUT_MS)));
    } catch (e) {
      upstreamFailure(res, `fundamentals ${symbol}`, e);
    }
  }

  async function stream(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const ip = clientIp(req);
    const parsed = parseSymbolList(url.searchParams.get('symbols'), MAX_SYMBOLS_PER_REQUEST);
    if (!parsed.symbols.length) return fail(res, 400, 'Pass ?symbols=AAPL,MSFT (letters, digits, . - = and a leading ^).');
    if (streams.size >= config.maxStreamClients) return fail(res, 503, 'This backend has reached its stream limit. Try again later.', { 'retry-after': '30' });
    if ([...streams].filter((s) => s.ip === ip).length >= MAX_STREAMS_PER_IP) return fail(res, 429, 'Too many open streams from this address.');

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 5000\n\n');
    const sub = poller.subscribe(parsed.symbols);
    const wanted = new Set(sub.accepted);
    let closed = false;
    // Pushes wait until `hello` has gone out: the first fetch for a new client
    // emits a batch, and `hello` already carries the latest quotes.
    let helloSent = false;
    const send = (msg: StreamMessage) => {
      if (!closed) res.write(`event: ${msg.type}\ndata: ${JSON.stringify(msg)}\n\n`);
    };
    const off = poller.onQuotes((batch, status) => {
      if (!helloSent) return;
      const q = batch.quotes.filter((x) => wanted.has(x.symbol));
      const errs = batch.errors.filter((x) => wanted.has(x.symbol));
      if (q.length || errs.length) send({ type: 'quotes', quotes: q, errors: errs, status });
    });
    const heartbeat = setInterval(() => send({ type: 'status', status: poller.status() }), STREAM_STATUS_MS);
    const entry = {
      ip,
      end: () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        off();
        sub.unsubscribe();
        streams.delete(entry);
        res.end();
      },
    };
    streams.add(entry);
    req.on('close', entry.end);
    res.on('error', entry.end);

    await withTimeout(poller.ensure(sub.accepted), FIRST_QUOTE_WAIT_MS);
    const latest = poller.latest(sub.accepted);
    send({ type: 'hello', quotes: latest.quotes, errors: [...latest.errors, ...rejectedErrors([...parsed.rejected, ...sub.rejected])], status: poller.status() });
    helloSent = true;
  }

  async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const root = path.resolve(config.staticDir as string);
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return fail(res, 400, 'Bad path');
    }
    if (rel.includes('\0')) return fail(res, 400, 'Bad path');
    let file = path.resolve(root, `.${rel}`);
    if (file !== root && !file.startsWith(root + path.sep)) return fail(res, 403, 'Forbidden');
    try {
      let s = await stat(file);
      if (s.isDirectory()) {
        file = path.join(file, 'index.html');
        s = await stat(file);
      }
      const ext = path.extname(file).toLowerCase();
      const immutable = rel.startsWith('/assets/');
      res.writeHead(200, {
        'content-type': MIME[ext] ?? 'application/octet-stream',
        'content-length': s.size,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      if (req.method === 'HEAD') return void res.end();
      createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch {
      fail(res, 404, 'Not found');
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://apex.invalid');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (url.pathname.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin && !sameOrigin(origin, req)) {
        if (!originAllowed(origin, config.allowedOrigins)) return fail(res, 403, `Origin ${origin} is not allowed. Add it to APEX_ALLOWED_ORIGINS on the backend.`);
        res.setHeader('access-control-allow-origin', config.allowedOrigins.includes('*') ? '*' : origin);
        res.setHeader('vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' });
        return void res.end();
      }
      if (req.method !== 'GET') return fail(res, 405, 'Only GET is supported.', { allow: 'GET, OPTIONS' });
      switch (url.pathname) {
        case '/api/health':
          return json(res, 200, { ok: true, service: 'apex-live', version: SERVER_VERSION, status: poller.status() } satisfies HealthResponse);
        case '/api/quotes':
          return quotes(req, res, url);
        case '/api/history':
          return history(req, res, url);
        case '/api/stream':
          return stream(req, res, url);
        case '/api/sources':
          if (!deps.sources) return fail(res, 501, 'This backend serves prices only.');
          return json(res, 200, deps.sources.describe(poller.provider.info));
        case '/api/news':
          return news(req, res, url);
        case '/api/economic':
          return economic(req, res, url);
        case '/api/fundamentals':
          return fundamentals(req, res, url);
        default:
          return fail(res, 404, 'Unknown API route. Try /api/health, /api/quotes, /api/history, /api/stream, /api/sources, /api/news, /api/economic or /api/fundamentals.');
      }
    }
    if (config.staticDir && (req.method === 'GET' || req.method === 'HEAD')) return serveStatic(req, res, url);
    fail(res, 404, 'Not found. This is the APEX backend; the API is under /api/.');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log('error', `request ${req.method} ${req.url} failed: ${(e as Error).stack ?? e}`);
      if (!res.headersSent) fail(res, 500, 'Internal error');
      else res.end();
    });
  });

  return {
    server,
    streamCount: () => streams.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of [...streams]) s.end();
        // Ended streams leave keep-alive sockets that are not idle yet; without the
        // forced close, server.close() would wait for the keep-alive timeout.
        const force = setTimeout(() => server.closeAllConnections(), 1000);
        force.unref();
        server.close(() => {
          clearTimeout(force);
          resolve();
        });
        server.closeIdleConnections();
      }),
  };
}
