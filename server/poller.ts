import type { FeedStatus, LiveQuote, QuoteError } from '../src/live/protocol.ts';
import { UpstreamError, type MarketDataProvider, type QuoteBatch } from './providers/index.ts';

export type LogFn = (level: 'info' | 'warn' | 'error', message: string) => void;

export interface PollerOptions {
  provider: MarketDataProvider;
  /** Requested refresh interval (ms). */
  refreshMs: number;
  maxSymbols: number;
  /** Upstream requests per minute; defaults to the provider's own figure. */
  budgetPerMinute?: number | null;
  version: string;
  now?: () => number;
  log?: LogFn;
}

export type QuoteListener = (batch: QuoteBatch, status: FeedStatus) => void;

const WINDOW_MS = 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;
/** Cached quotes for symbols nobody polls any more are dropped after this long. */
const CACHE_TTL_MS = 10 * 60_000;

/**
 * Polls the provider for the union of all subscribed symbols, shares one upstream
 * call between every connected client, and keeps within the provider's request
 * budget. The refresh interval is the requested one (20 s by default) unless the
 * budget or an error backoff forces a longer one; the reason is reported in
 * `status().intervalReason`, never hidden.
 */
export class QuotePoller {
  private readonly refCounts = new Map<string, number>();
  private readonly leases = new Map<string, number>();
  private readonly cache = new Map<string, LiveQuote>();
  private readonly errors = new Map<string, QuoteError>();
  private readonly listeners = new Set<QuoteListener>();
  private requestLog: number[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private running = false;
  private abort = new AbortController();
  private lastPollAt: number | null = null;
  private lastSuccessAt: number | null = null;
  private lastError: string | null = null;
  private consecutiveErrors = 0;
  private retryAfterUntil = 0;
  private readonly now: () => number;
  private readonly log: LogFn;
  private readonly opts: PollerOptions;

  constructor(opts: PollerOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  get provider(): MarketDataProvider {
    return this.opts.provider;
  }

  /* ---------------- subscriptions ---------------- */

  private admit(symbols: string[]): { accepted: string[]; rejected: string[] } {
    const active = new Set(this.activeSymbols());
    const accepted: string[] = [];
    const rejected: string[] = [];
    for (const s of symbols) {
      if (active.has(s)) accepted.push(s);
      else if (active.size < this.opts.maxSymbols) {
        active.add(s);
        accepted.push(s);
      } else rejected.push(s);
    }
    return { accepted, rejected };
  }

  /** Long-lived interest (a stream client). Call `unsubscribe` when it disconnects. */
  subscribe(symbols: string[]): { accepted: string[]; rejected: string[]; unsubscribe: () => void } {
    const { accepted, rejected } = this.admit(symbols);
    for (const s of accepted) this.refCounts.set(s, (this.refCounts.get(s) ?? 0) + 1);
    let done = false;
    const unsubscribe = () => {
      if (done) return;
      done = true;
      for (const s of accepted) {
        const n = (this.refCounts.get(s) ?? 1) - 1;
        if (n <= 0) this.refCounts.delete(s);
        else this.refCounts.set(s, n);
      }
    };
    if (accepted.length) this.wake();
    return { accepted, rejected, unsubscribe };
  }

  /** Short-lived interest (a polling client): keeps symbols in the poll set for `ttlMs`. */
  lease(symbols: string[], ttlMs: number): { accepted: string[]; rejected: string[] } {
    const { accepted, rejected } = this.admit(symbols);
    const until = this.now() + ttlMs;
    for (const s of accepted) this.leases.set(s, Math.max(until, this.leases.get(s) ?? 0));
    if (accepted.length) this.wake();
    return { accepted, rejected };
  }

  activeSymbols(): string[] {
    const t = this.now();
    for (const [s, until] of this.leases) if (until <= t) this.leases.delete(s);
    return [...new Set([...this.refCounts.keys(), ...this.leases.keys()])].sort();
  }

  onQuotes(listener: QuoteListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /* ---------------- budget and interval ---------------- */

  get budgetPerMinute(): number {
    return this.opts.budgetPerMinute ?? this.opts.provider.info.requestsPerMinute;
  }

  requestsFor(symbolCount: number): number {
    return Math.ceil(symbolCount / Math.max(1, this.opts.provider.info.symbolsPerRequest));
  }

  /**
   * Shortest interval that keeps `symbolCount` symbols within the request budget.
   * The budget is a sliding 60 s window and a poll is indivisible, so only whole
   * polls fit: 12 requests per poll with 30/min allows 2 polls a minute (every
   * 30 s), not 2.5. A poll larger than the whole budget gets one window per poll.
   */
  baseIntervalMs(symbolCount = this.activeSymbols().length): number {
    if (symbolCount === 0) return this.opts.refreshMs;
    const req = this.requestsFor(symbolCount);
    const pollsPerWindow = Math.floor(this.budgetPerMinute / req);
    const budgetMs = pollsPerWindow >= 1 ? Math.ceil(WINDOW_MS / pollsPerWindow) : Math.ceil((req * WINDOW_MS) / this.budgetPerMinute);
    return Math.max(this.opts.refreshMs, budgetMs);
  }

  effectiveIntervalMs(): number {
    const base = this.baseIntervalMs();
    let ms = base;
    if (this.consecutiveErrors > 0) ms = Math.max(base, Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(this.consecutiveErrors, 5)));
    const retry = this.retryAfterUntil - this.now();
    return Math.max(ms, retry);
  }

  private intervalReason(): string | null {
    const n = this.activeSymbols().length;
    const base = this.baseIntervalMs(n);
    if (this.consecutiveErrors > 0)
      return `Backing off after ${this.consecutiveErrors} failed poll${this.consecutiveErrors > 1 ? 's' : ''}: ${this.lastError ?? 'upstream error'}`;
    if (this.retryAfterUntil > this.now()) return 'The provider asked us to wait before the next request.';
    if (base > this.opts.refreshMs) {
      const req = this.requestsFor(n);
      return `${n} symbols need ${req} upstream request${req > 1 ? 's' : ''} per refresh and the ${this.opts.provider.info.label} budget is ${this.budgetPerMinute}/min, so prices refresh every ${Math.round(base / 1000)}s instead of ${Math.round(this.opts.refreshMs / 1000)}s. Watch fewer symbols to refresh faster.`;
    }
    return null;
  }

  private requestsInWindow(t = this.now()): number {
    this.requestLog = this.requestLog.filter((x) => x > t - WINDOW_MS);
    return this.requestLog.length;
  }

  status(): FeedStatus {
    return {
      provider: this.opts.provider.info,
      requestedIntervalMs: this.opts.refreshMs,
      effectiveIntervalMs: this.effectiveIntervalMs(),
      intervalReason: this.intervalReason(),
      symbols: this.activeSymbols(),
      maxSymbols: this.opts.maxSymbols,
      lastPollAt: this.lastPollAt,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
      consecutiveErrors: this.consecutiveErrors,
      serverTime: this.now(),
      version: this.opts.version,
    };
  }

  /** Cached quotes (and errors for symbols without a quote). */
  latest(symbols: string[]): QuoteBatch {
    const quotes: LiveQuote[] = [];
    const errors: QuoteError[] = [];
    for (const s of symbols) {
      const q = this.cache.get(s);
      if (q) quotes.push(q);
      const e = this.errors.get(s);
      if (e && !q) errors.push(e);
    }
    return { quotes, errors };
  }

  /* ---------------- polling ---------------- */

  /** Poll now (serialised with any poll in progress). */
  poll(symbols = this.activeSymbols()): Promise<QuoteBatch> {
    this.pending++;
    const run = this.chain.then(() => this.doPoll(symbols));
    this.chain = run.catch(() => {}).finally(() => this.pending--);
    return run;
  }

  private async doPoll(symbols: string[]): Promise<QuoteBatch> {
    if (!symbols.length) return { quotes: [], errors: [] };
    const t = this.now();
    this.lastPollAt = t;
    const n = this.requestsFor(symbols.length);
    for (let i = 0; i < n; i++) this.requestLog.push(t);
    try {
      const batch = await this.opts.provider.quotes(symbols, this.abort.signal);
      for (const q of batch.quotes) {
        this.cache.set(q.symbol, q);
        this.errors.delete(q.symbol);
      }
      for (const e of batch.errors) this.errors.set(e.symbol, e);
      this.lastSuccessAt = this.now();
      this.consecutiveErrors = 0;
      this.lastError = null;
      this.emit(batch);
      return batch;
    } catch (e) {
      const msg = (e as Error).message;
      this.consecutiveErrors++;
      this.lastError = msg;
      if (e instanceof UpstreamError && e.retryAfterMs) this.retryAfterUntil = this.now() + e.retryAfterMs;
      this.log('warn', `poll of ${symbols.length} symbol(s) failed (${this.consecutiveErrors} in a row): ${msg}`);
      const batch: QuoteBatch = { quotes: [], errors: symbols.map((symbol) => ({ symbol, error: msg })) };
      this.emit(batch);
      return batch;
    }
  }

  /**
   * Fetch symbols that have no cached quote yet, if the budget allows, so a new
   * client does not wait a whole interval for its first prices.
   */
  async ensure(symbols: string[]): Promise<void> {
    if (this.pending) await this.chain;
    const missing = symbols.filter((s) => !this.cache.has(s) && !this.errors.has(s));
    if (!missing.length) return;
    if (this.retryAfterUntil > this.now()) return;
    if (this.requestsInWindow() + this.requestsFor(missing.length) > this.budgetPerMinute) return;
    await this.poll(missing);
  }

  private emit(batch: QuoteBatch): void {
    const status = this.status();
    for (const l of [...this.listeners]) {
      try {
        l(batch, status);
      } catch (e) {
        this.log('error', `quote listener failed: ${(e as Error).message}`);
      }
    }
  }

  /* ---------------- loop ---------------- */

  start(): void {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.abort.abort();
  }

  private wake(): void {
    if (this.running && this.timer === null && this.pending === 0) this.schedule(0);
  }

  private schedule(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.cycle();
    }, Math.max(0, delayMs));
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** One scheduled cycle. Public so tests can drive the loop without timers. */
  async cycle(): Promise<void> {
    if (!this.running) return;
    this.pruneCache();
    const symbols = this.activeSymbols();
    if (!symbols.length) return; // idle until a subscription calls wake()
    const t = this.now();
    if (this.retryAfterUntil > t) return this.schedule(this.retryAfterUntil - t);
    const used = this.requestsInWindow(t);
    if (used > 0 && used + this.requestsFor(symbols.length) > this.budgetPerMinute) {
      const oldest = this.requestLog[0] ?? t;
      return this.schedule(oldest + WINDOW_MS - t + 50);
    }
    await this.poll(symbols);
    if (this.running) this.schedule(this.effectiveIntervalMs());
  }

  private pruneCache(): void {
    const active = new Set(this.activeSymbols());
    const t = this.now();
    for (const [s, q] of this.cache) if (!active.has(s) && t - q.receivedAt > CACHE_TTL_MS) this.cache.delete(s);
    for (const s of this.errors.keys()) if (!active.has(s)) this.errors.delete(s);
  }
}
