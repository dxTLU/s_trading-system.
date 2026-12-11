import { EventBus } from './event-bus';
import { ModuleRegistry } from './module-registry';
import { IntelligenceCoordinator, type AnalysisRun, type DataSnapshot } from './intelligence-coordinator';
import { mergeConfig, type ApexConfig } from './configuration';
import { logger } from './logging';
import type { AssetInfo, NewsItem, PriceSeries } from './types';
import type { ApexStore, SavedReport } from '../data/database';
import { importText, type ImportOptions, type ImportResult, type DatasetMeta } from '../data/import-manager';
import { generateDemoDataset } from '../data/datasets/synthetic-demo';
import { marketEngine, analyseMarket, type MarketOverview } from '../engines/market';
import { technicalEngine } from '../engines/technical';
import { newsEngine, buildStories, type StoryProfile } from '../engines/news';
import { sentimentEngine } from '../engines/sentiment';
import { riskEngine } from '../engines/risk';
import { createDecisionEngine } from '../engines/decision';
import { DAY_MS } from '../utils/time';
import { uid } from '../utils/ids';

export interface AppEvents extends Record<string, unknown> {
  'data:changed': { version: number };
  'asof:changed': { asOf: number };
  'symbol:changed': { symbol: string };
  'config:changed': ApexConfig;
  notify: { level: 'info' | 'warning' | 'error'; message: string };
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
  private snapshot: DataSnapshot = { prices: new Map(), news: [], assets: new Map(), version: 0 };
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
    const [prices, news, assets, datasets, reports] = await Promise.all([
      this.store.getAllPrices(),
      this.store.getAllNews(),
      this.store.getAllAssets(),
      this.store.listDatasets(),
      this.store.listReports(),
    ]);
    this.snapshot = {
      prices: new Map(prices.map((p) => [p.symbol, p])),
      news: news.sort((a, b) => a.publishedAt - b.publishedAt),
      assets: new Map(assets.map((a) => [a.symbol, a])),
      version: this.snapshot.version + 1,
    };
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
    return [...this.snapshot.prices.values()].some((p) => p.provenance.synthetic) || this.snapshot.news.some((n) => n.provenance.synthetic);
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
