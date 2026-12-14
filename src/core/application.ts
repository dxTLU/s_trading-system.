import { EventBus } from './event-bus';
import { ModuleRegistry } from './module-registry';
import { IntelligenceCoordinator, type AnalysisRun, type DataSnapshot } from './intelligence-coordinator';
import { mergeConfig, type ApexConfig, type LiveSettings } from './configuration';
import { logger } from './logging';
import type { AssetInfo, NewsItem, PriceSeries } from './types';
import { economicAsOf } from '../data/point-in-time';
import type { ApexStore, SavedReport } from '../data/database';
import { importAssets, importEconomic, importFundamentals, importNews, importPrices, importText, type ImportOptions, type ImportResult, type DatasetMeta } from '../data/import-manager';
import type { HistoryRange, LiveQuote } from '../live/protocol';
import type { LiveFeed } from '../live/live-feed';
import { historyToRecords, mergeQuote, mergeRefusal } from '../live/live-bars';
import { generateDemoDataset } from '../data/datasets/synthetic-demo';
import { marketEngine, analyseMarket, type MarketOverview } from '../engines/market';
import { technicalEngine } from '../engines/technical';
import { newsEngine, buildStories, type StoryProfile } from '../engines/news';
import { sentimentEngine } from '../engines/sentiment';
import { riskEngine } from '../engines/risk';
import { createDecisionEngine } from '../engines/decision';
import {
  economicEngine,
  indicatorStates,
  classifyRegime,
  policyState,
  regimeHistory,
  regimePerformance,
  releaseCalendar,
  assetSensitivities,
  type IndicatorState,
  type RegimeAssessment,
  type PolicyState,
  type RegimePoint,
  type CalendarEntry,
  type Sensitivity,
  type RegimePerformanceSummary,
} from '../engines/economic';
import { fundamentalEngine } from '../engines/fundamental';
import { DAY_MS } from '../utils/time';
import { uid } from '../utils/ids';

export interface AppEvents extends Record<string, unknown> {
  'data:changed': { version: number };
  'asof:changed': { asOf: number };
  'symbol:changed': { symbol: string };
  'config:changed': ApexConfig;
  /** New live quotes arrived. `merged` lists symbols whose analysis data changed as a result. */
  'live:updated': { symbols: string[]; merged: string[] };
  notify: { level: 'info' | 'warning' | 'error'; message: string };
}

/** What to download from the backend's free sources. */
export interface BackendDataRequest {
  symbols: string[];
  /** Daily price history range, or null to skip prices. */
  prices: HistoryRange | null;
  news: boolean;
  /** Statements and profile from SEC filings. */
  fundamentals: boolean;
  fundamentalYears: number;
  /** Economic indicator ids to fetch (empty = none). */
  economic: string[];
  economicYears: number;
}

export interface BackendDataLine {
  kind: 'prices' | 'news' | 'fundamentals' | 'profile' | 'economic';
  target: string;
  ok: boolean;
  detail: string;
}

export interface BackendImportResult {
  imported: { symbol: string; bars: number; warnings: number }[];
  failed: { symbol: string; error: string }[];
}

/** Everything the Economic Center shows, computed point-in-time at the app's as-of date. */
export interface MacroOverview {
  asOf: number;
  indicators: IndicatorState[];
  regime: RegimeAssessment;
  policy: PolicyState;
  history: RegimePoint[];
  calendar: CalendarEntry[];
  /** Release-day sensitivities per symbol. */
  sensitivities: Map<string, Sensitivity[]>;
  regimePerformance: Map<string, RegimePerformanceSummary | null>;
}

/** End of the UTC day containing t. */
export const endOfDay = (t: number) => Math.floor(t / DAY_MS) * DAY_MS + DAY_MS - 1;

export class ApexApplication {
  readonly bus = new EventBus<AppEvents>();
  registry = new ModuleRegistry();
  coordinator: IntelligenceCoordinator;
  config: ApexConfig = mergeConfig(undefined);
  datasets: DatasetMeta[] = [];
  reports: SavedReport[] = [];
  /** Data as stored. */
  private base: DataSnapshot = { prices: new Map(), news: [], assets: new Map(), economic: [], fundamentals: [], version: 0 };
  /** Data as analysed: `base` plus provisional live bars, when merging is on. */
  private snapshot: DataSnapshot = this.base;
  private versionCounter = 0;
  private macroCache: { key: string; value: MacroOverview } | null = null;
  /** Client for the optional live-data backend (browser only). */
  live: LiveFeed | null = null;
  /** Latest live quote per symbol. */
  readonly liveQuotes = new Map<string, LiveQuote>();
  /** Per symbol: null when the live quote is merged into the analysis, else the reason it is not. */
  readonly liveMerge = new Map<string, string | null>();
  /** Fixed as-of time, or null to follow the latest available data. */
  private fixedAsOf: number | null = null;
  symbol: string | null = null;

  constructor(readonly store: ApexStore) {
    this.coordinator = new IntelligenceCoordinator(this.registry);
    this.registerEngines();
  }

  /** (Re)build the engine registry, e.g. after the decision weights change. */
  private registerEngines(): void {
    this.registry = new ModuleRegistry();
    this.coordinator = new IntelligenceCoordinator(this.registry);
    this.registry.register(marketEngine);
    this.registry.register(technicalEngine);
    this.registry.register(newsEngine);
    this.registry.register(sentimentEngine);
    this.registry.register(riskEngine);
    this.registry.register(economicEngine);
    this.registry.register(fundamentalEngine);
    this.registry.register(createDecisionEngine(this.config.decision));
  }

  async init(): Promise<void> {
    this.config = mergeConfig(await this.store.getSetting<Partial<ApexConfig>>('config'));
    this.registerEngines();
    await this.reload();
    const savedAsOf = await this.store.getSetting<number | null>('asOf');
    this.fixedAsOf = savedAsOf ?? null;
    logger.info('app', `initialised with ${this.store.kind} storage`);
  }

  async reload(): Promise<void> {
    const [prices, news, assets, economic, fundamentals, datasets, reports] = await Promise.all([
      this.store.getAllPrices(),
      this.store.getAllNews(),
      this.store.getAllAssets(),
      this.store.getAllEconomic(),
      this.store.getAllFundamentals(),
      this.store.listDatasets(),
      this.store.listReports(),
    ]);
    this.base = {
      prices: new Map(prices.map((p) => [p.symbol, p])),
      news: news.sort((a, b) => a.publishedAt - b.publishedAt),
      assets: new Map(assets.map((a) => [a.symbol, a])),
      economic: economic.sort((a, b) => a.id.localeCompare(b.id)),
      fundamentals: fundamentals.sort((a, b) => a.symbol.localeCompare(b.symbol) || a.periodEnd - b.periodEnd || a.filedAt - b.filedAt),
      version: ++this.versionCounter,
    };
    this.snapshot = this.withLiveOverlay(this.base);
    this.macroCache = null;
    this.datasets = datasets.sort((a, b) => b.importedAt - a.importedAt);
    this.reports = reports.sort((a, b) => b.createdAt - a.createdAt);
    if (!this.symbol || !this.snapshot.prices.has(this.symbol)) this.symbol = this.defaultSymbol();
    this.bus.emit('data:changed', { version: this.snapshot.version });
  }

  get data(): DataSnapshot {
    return this.snapshot;
  }

  get symbols(): string[] {
    return [...this.snapshot.prices.keys()].sort();
  }

  get hasData(): boolean {
    return this.snapshot.prices.size > 0;
  }

  get usesSyntheticData(): boolean {
    return (
      [...this.snapshot.prices.values()].some((p) => p.provenance.synthetic) ||
      this.snapshot.news.some((n) => n.provenance.synthetic) ||
      this.snapshot.economic.some((e) => e.provenance.synthetic) ||
      this.snapshot.fundamentals.some((f) => f.provenance.synthetic)
    );
  }

  /** Latest bar timestamp across all series. */
  get latestDataTime(): number | null {
    let m = -Infinity;
    for (const s of this.snapshot.prices.values()) {
      const t = s.bars[s.bars.length - 1]?.t;
      if (t !== undefined && t > m) m = t;
    }
    return Number.isFinite(m) ? m : null;
  }

  get earliestDataTime(): number | null {
    let m = Infinity;
    for (const s of this.snapshot.prices.values()) {
      const t = s.bars[0]?.t;
      if (t !== undefined && t < m) m = t;
    }
    return Number.isFinite(m) ? m : null;
  }

  get asOf(): number {
    if (this.fixedAsOf !== null) return this.fixedAsOf;
    const latest = this.latestDataTime;
    return latest !== null ? endOfDay(latest) : endOfDay(Date.now());
  }

  get asOfIsLatest(): boolean {
    return this.fixedAsOf === null;
  }

  async setAsOf(t: number | null): Promise<void> {
    this.fixedAsOf = t === null ? null : endOfDay(t);
    await this.store.putSetting('asOf', this.fixedAsOf);
    this.bus.emit('asof:changed', { asOf: this.asOf });
  }

  setSymbol(symbol: string): void {
    if (!this.snapshot.prices.has(symbol)) return;
    this.symbol = symbol;
    this.bus.emit('symbol:changed', { symbol });
  }

  private defaultSymbol(): string | null {
    const pref = this.config.defaultSymbol;
    if (pref && this.snapshot.prices.has(pref)) return pref;
    // Prefer a non-index equity so the full set of engines has something to say.
    for (const [sym] of this.snapshot.prices) if (this.snapshot.assets.get(sym)?.assetClass === 'equity') return sym;
    return this.symbols[0] ?? null;
  }

  analyse(symbol = this.symbol): AnalysisRun | null {
    if (!symbol || !this.snapshot.prices.has(symbol)) return null;
    return this.coordinator.analyse(this.snapshot, symbol, this.asOf);
  }

  overview(): MarketOverview {
    const universe = new Map<string, PriceSeries['bars']>();
    const asOf = this.asOf;
    for (const [s, p] of this.snapshot.prices) universe.set(s, p.bars.filter((b) => b.t <= asOf));
    return analyseMarket(universe, this.snapshot.assets, asOf);
  }

  /** Macro picture at the as-of date (cached per data version and as-of). */
  macroOverview(): MacroOverview | null {
    if (!this.snapshot.economic.length) return null;
    const asOf = this.asOf;
    const key = `${this.snapshot.version}|${asOf}`;
    if (this.macroCache?.key === key) return this.macroCache.value;
    const economic = economicAsOf(this.snapshot.economic, asOf);
    const indicators = indicatorStates(economic, asOf);
    const regime = classifyRegime(indicators);
    const earliestBar = this.earliestDataTime ?? asOf;
    const earliestRelease = Math.min(...economic.map((s) => s.observations[0]?.releasedAt ?? asOf));
    const history = regimeHistory(economic, Math.max(earliestRelease, earliestBar - 365 * DAY_MS), asOf);
    const sensitivities = new Map<string, Sensitivity[]>();
    const perf = new Map<string, RegimePerformanceSummary | null>();
    for (const [sym, p] of this.snapshot.prices) {
      const bars = p.bars.filter((b) => b.t <= asOf);
      sensitivities.set(sym, assetSensitivities(bars, economic));
      perf.set(sym, regimePerformance(bars, history, regime.regime));
    }
    const value: MacroOverview = {
      asOf,
      indicators,
      regime,
      policy: policyState(indicators),
      history,
      calendar: releaseCalendar(economic, indicators, asOf, 45),
      sensitivities,
      regimePerformance: perf,
    };
    this.macroCache = { key, value };
    return value;
  }

  stories(lookbackDays = this.config.newsLookbackDays): StoryProfile[] {
    return buildStories(this.snapshot.news, this.snapshot.assets.values(), this.asOf, lookbackDays);
  }

  /** Import a file's text. Validates, normalises and persists. */
  async importFile(text: string, opts: ImportOptions): Promise<ImportResult> {
    const result = importText(text, opts);
    if (result.kind === 'prices') {
      const existing = result.series.filter((s) => this.snapshot.prices.has(s.symbol)).map((s) => s.symbol);
      if (existing.length) result.report.issues.unshift({ severity: 'warning', message: `Replaced existing price history for ${existing.join(', ')}.` });
      await this.store.putPrices(result.series);
    } else if (result.kind === 'news') await this.store.putNews(result.items);
    else if (result.kind === 'economic') {
      const existing = result.series.filter((s) => this.snapshot.economic.some((e) => e.id === s.id)).map((s) => s.id);
      if (existing.length) result.report.issues.unshift({ severity: 'warning', message: `Replaced existing economic series ${existing.join(', ')} (one series per indicator code).` });
      await this.store.putEconomic(result.series);
    }
    else if (result.kind === 'fundamentals') await this.store.putFundamentals(result.statements);
    else await this.store.putAssets(result.assets);
    await this.store.putDataset(result.meta);
    logger.info('data', `imported ${result.meta.name}: ${result.meta.recordCount} ${result.kind} records`);
    await this.reload();
    return result;
  }

  async loadDemo(): Promise<void> {
    const demo = generateDemoDataset();
    await this.store.putPrices(demo.series);
    await this.store.putNews(demo.news);
    await this.store.putAssets(demo.assets);
    await this.store.putEconomic(demo.economic);
    await this.store.putFundamentals(demo.fundamentals);
    for (const m of demo.meta) await this.store.putDataset(m);
    logger.info('data', 'loaded synthetic demo dataset');
    await this.reload();
  }

  async deleteDataset(id: string): Promise<void> {
    await this.store.deleteDataset(id);
    logger.info('data', `deleted dataset ${id}`);
    await this.reload();
  }

  async clearAll(): Promise<void> {
    await this.store.clearAll();
    this.fixedAsOf = null;
    await this.reload();
  }

  async saveConfig(cfg: ApexConfig): Promise<void> {
    this.config = cfg;
    await this.store.putSetting('config', cfg);
    this.registerEngines();
    this.bus.emit('config:changed', cfg);
  }

  /* ---------------- live data ---------------- */

  /**
   * Overlay live quotes on stored data as provisional bars for the current session.
   * Stored data is never modified; refusals (synthetic/real mix, implausible jump,
   * stale history) are recorded in `liveMerge` and shown on the Live page.
   */
  private withLiveOverlay(base: DataSnapshot): DataSnapshot {
    this.liveMerge.clear();
    if (!this.liveQuotes.size) return base;
    if (!this.config.live.merge) {
      for (const s of this.liveQuotes.keys()) this.liveMerge.set(s, 'Merging live prices into the analysis is switched off.');
      return base;
    }
    const prices = new Map(base.prices);
    for (const [sym, q] of this.liveQuotes) {
      const series = base.prices.get(sym);
      const refusal = mergeRefusal(series, q);
      this.liveMerge.set(sym, refusal);
      if (refusal || !series) continue;
      prices.set(sym, { ...series, bars: mergeQuote(series.bars, q), live: { provider: q.provider, delayed: q.delayed, quoteTime: q.marketTime, receivedAt: q.receivedAt } });
    }
    return { ...base, prices };
  }

  /** Receive changed quotes from the live feed. */
  applyLiveQuotes(quotes: LiveQuote[]): void {
    if (!quotes.length) return;
    for (const q of quotes) this.liveQuotes.set(q.symbol, q);
    const next = this.withLiveOverlay(this.base);
    const merged = quotes.map((q) => q.symbol).filter((s) => this.liveMerge.get(s) === null);
    if (merged.length) {
      this.snapshot = { ...next, version: ++this.versionCounter };
      this.macroCache = null;
    }
    this.bus.emit('live:updated', { symbols: quotes.map((q) => q.symbol), merged });
  }

  /** Forget live quotes (e.g. when the feed stops) and return to stored data only. */
  clearLiveQuotes(): void {
    if (!this.liveQuotes.size) return;
    this.liveQuotes.clear();
    this.snapshot = { ...this.withLiveOverlay(this.base), version: ++this.versionCounter };
    this.macroCache = null;
    this.bus.emit('live:updated', { symbols: [], merged: [] });
  }

  /** Save live settings and (re)start or stop the feed accordingly. */
  async saveLiveSettings(live: LiveSettings): Promise<void> {
    const mergeChanged = live.merge !== this.config.live.merge;
    this.config = { ...this.config, live };
    await this.store.putSetting('config', this.config);
    if (mergeChanged) {
      this.snapshot = { ...this.withLiveOverlay(this.base), version: ++this.versionCounter };
      this.macroCache = null;
      this.bus.emit('live:updated', { symbols: [...this.liveQuotes.keys()], merged: [...this.liveQuotes.keys()] });
    }
    this.syncLiveFeed();
  }

  /** Start, restart or stop the feed to match the saved settings. */
  syncLiveFeed(): void {
    if (!this.live) return;
    const { enabled, url, symbols } = this.config.live;
    if (enabled && symbols.length) this.live.start(url, symbols);
    else {
      this.live.stop();
      this.clearLiveQuotes();
    }
  }

  /**
   * Fetch daily history for `symbols` from the backend and store it through the
   * normal import pipeline (validation, adjustment, provenance "backend:<provider>").
   * A still-forming session is dropped; live quotes supply it instead.
   */
  async importBackendHistory(symbols: string[], range: HistoryRange = '5y'): Promise<BackendImportResult> {
    const out: BackendImportResult = { imported: [], failed: [] };
    if (!this.live) {
      out.failed = symbols.map((symbol) => ({ symbol, error: 'Live backend client unavailable.' }));
      return out;
    }
    for (const symbol of symbols) {
      try {
        const h = await this.live.history(symbol, range, this.config.live.url);
        const { headers, records, droppedPartial } = historyToRecords(h);
        const res = importPrices(headers, records, {
          fileName: `${symbol} daily ${range} (${h.provider})`,
          defaultSymbol: symbol,
          synthetic: h.synthetic,
          source: `backend:${h.provider}`,
          useAdjusted: true,
        });
        if (droppedPartial) res.report.issues.unshift({ severity: 'info', message: `${symbol}: the current session is still trading, so it was not stored; live quotes provide it.` });
        // Replace this symbol's previous backend download rather than accumulating datasets.
        for (const d of this.datasets)
          if (d.kind === 'prices' && d.source.startsWith('backend:') && d.symbols.length === 1 && d.symbols[0] === symbol) await this.store.deleteDataset(d.id);
        await this.store.putPrices(res.series);
        await this.store.putDataset({ ...res.meta, notes: `Downloaded from the live backend (${h.provider}${h.exchange ? `, ${h.exchange}` : ''}${h.currency ? `, ${h.currency}` : ''}).` });
        const existing = this.base.assets.get(symbol);
        const provenance = res.series[0]?.provenance;
        // Name and class from the price provider fill in a missing asset, or refresh one that
        // came from a price download; a profile from filings or a file import is kept.
        const fromPrices = !!existing && existing.provenance.source.startsWith('backend:') && existing.provenance.source !== 'backend:sec-edgar';
        if (provenance && (!existing || fromPrices))
          await this.store.putAssets([{ symbol, name: h.name ?? symbol, assetClass: h.assetClass ?? 'other', provenance }]);
        out.imported.push({ symbol, bars: res.meta.recordCount, warnings: res.meta.validation.warnings });
        logger.info('live', `imported ${res.meta.recordCount} daily bars for ${symbol} from ${h.provider}`);
      } catch (e) {
        out.failed.push({ symbol, error: (e as Error).message });
        logger.warn('live', `history import for ${symbol} failed: ${(e as Error).message}`);
      }
    }
    await this.reload();
    return out;
  }

  /**
   * Download news, filings, company profiles and economic series (and optionally
   * prices) from the backend's free sources, and store each through the normal
   * import pipeline with provenance "backend:<source>". A new download of a
   * symbol's statements, profile or prices replaces the previous one; news
   * accumulates, because feeds only keep recent articles.
   */
  async importBackendData(req: BackendDataRequest, progress?: (line: BackendDataLine) => void): Promise<BackendDataLine[]> {
    const lines: BackendDataLine[] = [];
    const add = (l: BackendDataLine) => {
      lines.push(l);
      progress?.(l);
    };
    const live = this.live;
    if (!live) {
      add({ kind: 'prices', target: 'backend', ok: false, detail: 'Backend client unavailable.' });
      return lines;
    }
    const base = this.config.live.url;
    const rowsToRecords = (rows: object[]) => ({ headers: rows.length ? Object.keys(rows[0] as object) : [], records: rows as unknown as Record<string, string>[] });
    const warn = (r: ImportResult) => (r.meta.validation.warnings ? `, ${r.meta.validation.warnings} warning(s)` : '');
    const dropDatasets = async (match: (d: DatasetMeta) => boolean) => {
      for (const d of this.datasets) if (match(d)) await this.store.deleteDataset(d.id);
    };

    if (req.prices && req.symbols.length) {
      const h = await this.importBackendHistory(req.symbols, req.prices);
      for (const i of h.imported) add({ kind: 'prices', target: i.symbol, ok: true, detail: `${i.bars} daily bars${i.warnings ? `, ${i.warnings} warning(s)` : ''}` });
      for (const f of h.failed) add({ kind: 'prices', target: f.symbol, ok: false, detail: f.error });
    }

    // News stored during this download (the snapshot only refreshes at the end).
    const storedNews: NewsItem[] = [];
    for (const symbol of req.symbols) {
      if (req.news) {
        try {
          const n = await live.news(symbol, base);
          const failedSources = n.sources.filter((x) => x.error).map((x) => `${x.id}: ${x.error}`);
          if (!n.rows.length) add({ kind: 'news', target: symbol, ok: false, detail: `No articles found${failedSources.length ? ` (${failedSources.join('; ')})` : ''}.` });
          else {
            const { headers, records } = rowsToRecords(n.rows);
            const res = importNews(headers, records, { fileName: `${symbol} news ${new Date(n.fetchedAt).toISOString().slice(0, 16)}Z`, source: 'backend:news' });
            // An article already stored for another symbol keeps that symbol too.
            const stored = new Map([...this.base.news, ...storedNews].map((x) => [x.id, x]));
            for (const item of res.items) {
              const prev = stored.get(item.id);
              if (prev?.symbols?.length) item.symbols = [...new Set([...prev.symbols, ...(item.symbols ?? [])])];
            }
            storedNews.push(...res.items);
            await this.store.putNews(res.items);
            await this.store.putDataset({ ...res.meta, notes: `Sources: ${n.sources.map((x) => `${x.label} (${x.error ? `failed: ${x.error}` : x.count})`).join('; ')}` });
            add({ kind: 'news', target: symbol, ok: true, detail: `${res.meta.recordCount} articles (${n.sources.filter((x) => !x.error).map((x) => `${x.id} ${x.count}`).join(', ')})${failedSources.length ? `; failed: ${failedSources.join('; ')}` : ''}` });
          }
        } catch (e) {
          add({ kind: 'news', target: symbol, ok: false, detail: (e as Error).message });
        }
      }
      if (req.fundamentals) {
        try {
          const f = await live.fundamentals(symbol, req.fundamentalYears, base);
          const st = rowsToRecords(f.rows);
          const res = importFundamentals(st.headers, st.records, { fileName: `${symbol} statements (SEC)`, source: `backend:${f.provider}` });
          await dropDatasets((d) => d.kind === 'fundamentals' && d.source === `backend:${f.provider}` && d.symbols.length === 1 && d.symbols[0] === symbol);
          await this.store.putFundamentals(res.statements);
          await this.store.putDataset({ ...res.meta, notes: f.notes.join(' ') });
          add({ kind: 'fundamentals', target: symbol, ok: true, detail: `${res.meta.recordCount} statements (CIK ${f.cik})${warn(res)}` });
          const pr = rowsToRecords([f.profile]);
          const prof = importAssets(pr.headers, pr.records, { fileName: `${symbol} profile (SEC)`, source: `backend:${f.provider}` });
          await dropDatasets((d) => d.kind === 'assets' && d.source === `backend:${f.provider}` && d.symbols.length === 1 && d.symbols[0] === symbol);
          await this.store.putAssets(prof.assets);
          await this.store.putDataset(prof.meta);
          add({ kind: 'profile', target: symbol, ok: true, detail: [f.profile.name, f.profile.sector, f.profile.industry].filter(Boolean).join(' · ') });
        } catch (e) {
          add({ kind: 'fundamentals', target: symbol, ok: false, detail: (e as Error).message });
        }
      }
    }

    if (req.economic.length) {
      try {
        const eco = await live.economic(req.economic, req.economicYears, base);
        for (const s of eco.series) if (s.error) add({ kind: 'economic', target: s.id, ok: false, detail: `${s.sourceId}: ${s.error}` });
        if (eco.rows.length) {
          const { headers, records } = rowsToRecords(eco.rows);
          const res = importEconomic(headers, records, { fileName: `US economic series (${eco.provider})`, source: `backend:${eco.provider}` });
          const ids = new Set(res.series.map((x) => x.id));
          // Replace earlier downloads that this one fully covers.
          await dropDatasets((d) => d.kind === 'economic' && d.source.startsWith('backend:fred') && d.symbols.every((x) => ids.has(x)));
          await this.store.putEconomic(res.series);
          await this.store.putDataset({
            ...res.meta,
            notes: eco.vintages ? 'FRED/ALFRED vintages: real release dates and revisions.' : 'FRED CSV: latest values; release dates estimated from typical lags (flagged).',
          });
          for (const s of eco.series.filter((x) => !x.error))
            add({ kind: 'economic', target: s.id, ok: true, detail: `${s.observations} ${eco.vintages ? 'releases incl. revisions' : 'observations, release dates estimated'} (${s.sourceId})` });
        }
      } catch (e) {
        add({ kind: 'economic', target: req.economic.join(', '), ok: false, detail: (e as Error).message });
      }
    }
    await this.reload();
    logger.info('data', `backend download: ${lines.filter((l) => l.ok).length} ok, ${lines.filter((l) => !l.ok).length} failed`);
    return lines;
  }

  async toggleWatch(symbol: string): Promise<void> {
    const w = new Set(this.config.watchlist);
    if (w.has(symbol)) w.delete(symbol);
    else w.add(symbol);
    await this.saveConfig({ ...this.config, watchlist: [...w] });
  }

  async saveReport(run: AnalysisRun): Promise<SavedReport | null> {
    if (!run.report) return null;
    const r: SavedReport = {
      id: uid('rpt'),
      symbol: run.symbol,
      createdAt: Date.now(),
      asOf: run.asOf,
      title: `${run.symbol} — ${run.report.biasLabel}`,
      payload: JSON.parse(JSON.stringify(run.report)),
    };
    await this.store.putReport(r);
    this.reports = [r, ...this.reports];
    return r;
  }

  async deleteReport(id: string): Promise<void> {
    await this.store.deleteReport(id);
    this.reports = this.reports.filter((r) => r.id !== id);
  }

  notify(level: AppEvents['notify']['level'], message: string): void {
    this.bus.emit('notify', { level, message });
  }

  asset(symbol: string): AssetInfo | undefined {
    return this.snapshot.assets.get(symbol);
  }

  newsFor(ids: string[]): NewsItem[] {
    const set = new Set(ids);
    return this.snapshot.news.filter((n) => set.has(n.id));
  }
}
