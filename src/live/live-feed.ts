import type { EconomicResponse, FeedStatus, FundamentalsResponse, HealthResponse, HistoryRange, HistoryResponse, LiveQuote, NewsResponse, QuoteError, QuotesResponse, SourcesResponse, StreamMessage } from './protocol';

export type FeedState = 'off' | 'connecting' | 'streaming' | 'polling' | 'error';

export interface FeedSnapshot {
  state: FeedState;
  /** Backend base URL as configured ('' = same origin as the app). */
  baseUrl: string;
  symbols: string[];
  status: FeedStatus | null;
  /** Human-readable explanation of the current state, if any. */
  message: string | null;
  lastMessageAt: number | null;
  quotes: ReadonlyMap<string, LiveQuote>;
  errors: ReadonlyMap<string, string>;
}

/** One observed price, for intraday sparklines. */
export interface Tick {
  t: number;
  p: number;
}

/** The parts of EventSource the feed uses (injectable for tests). */
export interface EventSourceLike {
  readonly readyState: number;
  onerror: ((ev: Event) => void) | null;
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void;
  close(): void;
}

export interface LiveFeedDeps {
  fetch: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  /** Omit to use polling only. */
  createEventSource?: (url: string) => EventSourceLike;
  /** URL of the current page, used to resolve a same-origin backend. */
  pageUrl: string;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export type FeedListener = (snapshot: FeedSnapshot, changed: LiveQuote[]) => void;

const EVENTSOURCE_CLOSED = 2;
const HEALTH_TIMEOUT_MS = 8_000;
const QUOTES_TIMEOUT_MS = 15_000;
const HISTORY_TIMEOUT_MS = 30_000;
/** Reference data can take a while upstream (SEC company facts are several MB). */
const REFERENCE_TIMEOUT_MS = 90_000;
const RETRY_MS = 30_000;
/** The server sends a status event every 15 s; silence for longer means a proxy is buffering or the link is dead. */
const STREAM_SILENCE_MS = 45_000;
const MAX_TICKS = 360;

/** Resolve an API path against the configured backend ('' = same origin and path as the app). */
export function apiUrl(baseUrl: string, path: string, pageUrl: string): string {
  const b = baseUrl.trim();
  const root = b ? `${b.replace(/\/+$/, '')}/` : new URL('./', pageUrl).href;
  return new URL(`api/${path}`, root).href;
}

/**
 * Browser client for the APEX live backend. Prefers one Server-Sent Events
 * stream; falls back to polling /api/quotes at the backend's own interval when
 * streaming is unavailable (some proxies buffer event streams).
 */
export class LiveFeed {
  private state: FeedState = 'off';
  private baseUrl = '';
  private symbols: string[] = [];
  private status: FeedStatus | null = null;
  private message: string | null = null;
  private lastMessageAt: number | null = null;
  private readonly quotes = new Map<string, LiveQuote>();
  private readonly errors = new Map<string, string>();
  private readonly ticks = new Map<string, Tick[]>();
  private readonly listeners = new Set<FeedListener>();
  private es: EventSourceLike | null = null;
  private timer: unknown = null;
  private watchdog: unknown = null;
  private generation = 0;
  private readonly deps: LiveFeedDeps;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(deps: LiveFeedDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  onUpdate(listener: FeedListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): FeedSnapshot {
    return {
      state: this.state,
      baseUrl: this.baseUrl,
      symbols: [...this.symbols],
      status: this.status,
      message: this.message,
      lastMessageAt: this.lastMessageAt,
      quotes: this.quotes,
      errors: this.errors,
    };
  }

  ticksFor(symbol: string): readonly Tick[] {
    return this.ticks.get(symbol) ?? [];
  }

  get active(): boolean {
    return this.state !== 'off';
  }

  /** Connect (or reconnect) to `baseUrl` and watch `symbols`. */
  start(baseUrl: string, symbols: string[]): void {
    this.teardown();
    const gen = ++this.generation;
    this.baseUrl = baseUrl;
    this.symbols = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
    for (const s of [...this.quotes.keys()]) if (!this.symbols.includes(s)) this.quotes.delete(s);
    this.errors.clear();
    if (!this.symbols.length) {
      this.state = 'off';
      this.message = 'Add at least one symbol to watch.';
      this.notify([]);
      return;
    }
    this.state = 'connecting';
    this.message = null;
    this.notify([]);
    void this.connect(gen);
  }

  stop(): void {
    this.teardown();
    this.generation++;
    this.state = 'off';
    this.message = null;
    this.notify([]);
  }

  /** Daily history for one symbol from the backend's provider. */
  history(symbol: string, range: HistoryRange, baseUrl = this.baseUrl): Promise<HistoryResponse> {
    return this.getJson<HistoryResponse>(`history?symbol=${encodeURIComponent(symbol)}&range=${range}`, HISTORY_TIMEOUT_MS, baseUrl);
  }

  /** What the backend can fetch besides prices. */
  sources(baseUrl = this.baseUrl): Promise<SourcesResponse> {
    return this.getJson<SourcesResponse>('sources', HEALTH_TIMEOUT_MS, baseUrl);
  }

  /** Recent news for one symbol, combined from the backend's news sources. */
  news(symbol: string, baseUrl = this.baseUrl): Promise<NewsResponse> {
    return this.getJson<NewsResponse>(`news?symbol=${encodeURIComponent(symbol)}`, REFERENCE_TIMEOUT_MS, baseUrl);
  }

  /** Economic series by APEX indicator id (see /api/sources for the list). */
  economic(ids: string[], years: number, baseUrl = this.baseUrl): Promise<EconomicResponse> {
    return this.getJson<EconomicResponse>(`economic?series=${encodeURIComponent(ids.join(','))}&years=${years}`, REFERENCE_TIMEOUT_MS, baseUrl);
  }

  /** Financial statements and company profile from filings. */
  fundamentals(symbol: string, years: number, baseUrl = this.baseUrl): Promise<FundamentalsResponse> {
    return this.getJson<FundamentalsResponse>(`fundamentals?symbol=${encodeURIComponent(symbol)}&years=${years}`, REFERENCE_TIMEOUT_MS, baseUrl);
  }

  /** Check a backend without starting the feed. */
  health(baseUrl = this.baseUrl): Promise<HealthResponse> {
    return this.getJson<HealthResponse>('health', HEALTH_TIMEOUT_MS, baseUrl);
  }

  /* ---------------- internals ---------------- */

  private url(path: string, baseUrl = this.baseUrl): string {
    return apiUrl(baseUrl, path, this.deps.pageUrl);
  }

  private describeBase(): string {
    return this.baseUrl.trim() || 'this site (same origin)';
  }

  private async getJson<T>(path: string, timeoutMs: number, baseUrl = this.baseUrl): Promise<T> {
    let res: Awaited<ReturnType<LiveFeedDeps['fetch']>>;
    try {
      res = await this.deps.fetch(this.url(path, baseUrl), { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
    } catch (e) {
      const err = e as Error;
      throw new Error(err.name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000}s` : `unreachable (${err.message})`);
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      /* non-JSON body */
    }
    if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
    if (body === null) throw new Error('the response is not JSON — is this an APEX backend?');
    return body as T;
  }

  private teardown(): void {
    this.es?.close();
    this.es = null;
    if (this.timer !== null) this.clearTimer(this.timer);
    if (this.watchdog !== null) this.clearTimer(this.watchdog);
    this.timer = null;
    this.watchdog = null;
  }

  private stale(gen: number): boolean {
    return gen !== this.generation;
  }

  private notify(changed: LiveQuote[]): void {
    const snap = this.snapshot();
    for (const l of [...this.listeners]) {
      try {
        l(snap, changed);
      } catch (e) {
        console.error('[live-feed] listener failed', e);
      }
    }
  }

  private fail(message: string, gen: number): void {
    this.state = 'error';
    this.message = message;
    this.notify([]);
    this.timer = this.setTimer(() => {
      if (!this.stale(gen)) void this.connect(gen);
    }, RETRY_MS);
  }

  private async connect(gen: number): Promise<void> {
    try {
      const h = await this.health();
      if (this.stale(gen)) return;
      if (h.service !== 'apex-live') throw new Error('this is not an APEX live backend');
      this.status = h.status;
    } catch (e) {
      if (this.stale(gen)) return;
      return this.fail(`No APEX backend at ${this.describeBase()}: ${(e as Error).message}. Retrying in ${RETRY_MS / 1000}s.`, gen);
    }
    if (this.deps.createEventSource) this.openStream(gen);
    else this.startPolling(gen);
  }

  private armWatchdog(gen: number): void {
    if (this.watchdog !== null) this.clearTimer(this.watchdog);
    this.watchdog = this.setTimer(() => {
      if (this.stale(gen) || !this.es) return;
      this.es.close();
      this.es = null;
      this.message = 'The event stream went quiet (a proxy may be buffering it); switched to polling.';
      this.startPolling(gen);
    }, STREAM_SILENCE_MS);
  }

  private openStream(gen: number): void {
    const create = this.deps.createEventSource as NonNullable<LiveFeedDeps['createEventSource']>;
    const es = create(this.url(`stream?symbols=${encodeURIComponent(this.symbols.join(','))}`));
    this.es = es;
    this.armWatchdog(gen);
    const onMessage = (ev: MessageEvent) => {
      if (this.stale(gen)) return;
      let msg: StreamMessage;
      try {
        msg = JSON.parse(String(ev.data)) as StreamMessage;
      } catch {
        return;
      }
      this.lastMessageAt = this.now();
      this.armWatchdog(gen);
      this.state = 'streaming';
      this.message = null;
      if (msg.type === 'status') {
        this.status = msg.status;
        this.notify([]);
      } else this.notify(this.ingest(msg.quotes, msg.errors, msg.status));
    };
    for (const type of ['hello', 'quotes', 'status']) es.addEventListener(type, onMessage);
    es.onerror = () => {
      if (this.stale(gen)) return;
      if (es.readyState === EVENTSOURCE_CLOSED) {
        // The browser gave up (e.g. the server answered with an error): poll instead.
        es.close();
        this.es = null;
        this.message = 'Streaming is unavailable; polling instead.';
        this.startPolling(gen);
      } else {
        this.state = 'connecting';
        this.message = 'Stream interrupted; reconnecting…';
        this.notify([]);
      }
    };
  }

  private startPolling(gen: number): void {
    if (this.watchdog !== null) this.clearTimer(this.watchdog);
    this.watchdog = null;
    const poll = async () => {
      if (this.stale(gen)) return;
      let changed: LiveQuote[] = [];
      try {
        const r = await this.getJson<QuotesResponse>(`quotes?symbols=${encodeURIComponent(this.symbols.join(','))}`, QUOTES_TIMEOUT_MS);
        if (this.stale(gen)) return;
        changed = this.ingest(r.quotes, r.errors, r.status);
        this.lastMessageAt = this.now();
        this.state = 'polling';
      } catch (e) {
        if (this.stale(gen)) return;
        this.state = 'error';
        this.message = `Polling failed: ${(e as Error).message}`;
      }
      this.notify(changed);
      const next = Math.max(5_000, this.status?.effectiveIntervalMs ?? 20_000);
      this.timer = this.setTimer(() => void poll(), next);
    };
    this.state = 'polling';
    void poll();
  }

  /** Store quotes; return those that changed. */
  private ingest(quotes: LiveQuote[], errors: QuoteError[], status: FeedStatus): LiveQuote[] {
    this.status = status;
    const changed: LiveQuote[] = [];
    for (const q of quotes) {
      if (!this.symbols.includes(q.symbol)) continue;
      const prev = this.quotes.get(q.symbol);
      this.errors.delete(q.symbol);
      if (prev && prev.marketTime === q.marketTime && prev.price === q.price && prev.volume === q.volume) {
        this.quotes.set(q.symbol, q); // refresh receivedAt only
        continue;
      }
      this.quotes.set(q.symbol, q);
      changed.push(q);
      let ticks = this.ticks.get(q.symbol) ?? [];
      const first = ticks[0];
      // A new trading day (or a clock going backwards) starts a fresh intraday series.
      if (first && (q.marketTime < (ticks[ticks.length - 1] as Tick).t || new Date(first.t).toISOString().slice(0, 10) !== new Date(q.marketTime).toISOString().slice(0, 10))) ticks = [];
      const tail = ticks[ticks.length - 1];
      if (tail && tail.t === q.marketTime) tail.p = q.price;
      else ticks.push({ t: q.marketTime, p: q.price });
      if (ticks.length > MAX_TICKS) ticks.splice(0, ticks.length - MAX_TICKS);
      this.ticks.set(q.symbol, ticks);
    }
    for (const e of errors) this.errors.set(e.symbol, e.error);
    return changed;
  }
}
