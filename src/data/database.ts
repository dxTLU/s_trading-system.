import type { AssetInfo, EconomicSeries, FinancialStatement, NewsItem, PriceSeries } from '../core/types';
import type { DatasetMeta } from './import-manager';

/** A saved research report (research memory). */
export interface SavedReport {
  id: string;
  symbol: string;
  createdAt: number;
  asOf: number;
  title: string;
  /** Serialised DecisionReport. Stored as plain JSON. */
  payload: unknown;
}

export interface ApexStore {
  readonly kind: 'indexeddb' | 'memory';
  listDatasets(): Promise<DatasetMeta[]>;
  putDataset(meta: DatasetMeta): Promise<void>;
  /** Delete a dataset and every record that belongs to it. */
  deleteDataset(id: string): Promise<void>;
  getAllPrices(): Promise<PriceSeries[]>;
  putPrices(series: PriceSeries[]): Promise<void>;
  getAllNews(): Promise<NewsItem[]>;
  putNews(items: NewsItem[]): Promise<void>;
  getAllAssets(): Promise<AssetInfo[]>;
  putAssets(assets: AssetInfo[]): Promise<void>;
  getAllEconomic(): Promise<EconomicSeries[]>;
  putEconomic(series: EconomicSeries[]): Promise<void>;
  getAllFundamentals(): Promise<FinancialStatement[]>;
  putFundamentals(statements: FinancialStatement[]): Promise<void>;
  listReports(): Promise<SavedReport[]>;
  putReport(r: SavedReport): Promise<void>;
  deleteReport(id: string): Promise<void>;
  getSetting<T>(key: string): Promise<T | undefined>;
  putSetting<T>(key: string, value: T): Promise<void>;
  clearAll(): Promise<void>;
}

type StoreName = 'datasets' | 'prices' | 'news' | 'assets' | 'economic' | 'fundamentals' | 'reports' | 'settings';
const STORES: Record<StoreName, string> = {
  datasets: 'id',
  prices: 'symbol',
  news: 'id',
  assets: 'symbol',
  economic: 'id',
  fundamentals: 'id',
  reports: 'id',
  settings: 'key',
};

const DB_NAME = 'apex';
/** v2 (stage 5) adds the economic and fundamentals stores; upgrades keep existing data. */
const DB_VERSION = 2;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

/** IndexedDB-backed store. Data stays in this browser profile only. */
export class IndexedDbStore implements ApexStore {
  readonly kind = 'indexeddb' as const;
  private constructor(private db: IDBDatabase) {}

  static open(factory: IDBFactory = indexedDB, name = DB_NAME): Promise<IndexedDbStore> {
    return new Promise((resolve, reject) => {
      const r = factory.open(name, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        for (const [store, keyPath] of Object.entries(STORES)) {
          if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
        }
      };
      r.onsuccess = () => resolve(new IndexedDbStore(r.result));
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
    });
  }

  private async all<T>(store: StoreName): Promise<T[]> {
    const tx = this.db.transaction(store, 'readonly');
    return req(tx.objectStore(store).getAll() as IDBRequest<T[]>);
  }
  private async putMany(store: StoreName, values: unknown[]): Promise<void> {
    const tx = this.db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const v of values) os.put(v);
    return done(tx);
  }
  private async del(store: StoreName, key: IDBValidKey): Promise<void> {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    return done(tx);
  }

  listDatasets = () => this.all<DatasetMeta>('datasets');
  putDataset = (m: DatasetMeta) => this.putMany('datasets', [m]);
  getAllPrices = () => this.all<PriceSeries>('prices');
  putPrices = (s: PriceSeries[]) => this.putMany('prices', s);
  getAllNews = () => this.all<NewsItem>('news');
  putNews = (n: NewsItem[]) => this.putMany('news', n);
  getAllAssets = () => this.all<AssetInfo>('assets');
  putAssets = (a: AssetInfo[]) => this.putMany('assets', a);
  getAllEconomic = () => this.all<EconomicSeries>('economic');
  putEconomic = (s: EconomicSeries[]) => this.putMany('economic', s);
  getAllFundamentals = () => this.all<FinancialStatement>('fundamentals');
  putFundamentals = (s: FinancialStatement[]) => this.putMany('fundamentals', s);
  listReports = () => this.all<SavedReport>('reports');
  putReport = (r: SavedReport) => this.putMany('reports', [r]);
  deleteReport = (id: string) => this.del('reports', id);

  async getSetting<T>(key: string): Promise<T | undefined> {
    const tx = this.db.transaction('settings', 'readonly');
    const row = (await req(tx.objectStore('settings').get(key))) as { key: string; value: T } | undefined;
    return row?.value;
  }
  putSetting<T>(key: string, value: T): Promise<void> {
    return this.putMany('settings', [{ key, value }]);
  }

  async deleteDataset(id: string): Promise<void> {
    const stores: StoreName[] = ['prices', 'news', 'assets', 'economic', 'fundamentals'];
    const tx = this.db.transaction([...stores, 'datasets'], 'readwrite');
    for (const s of stores) {
      const os = tx.objectStore(s);
      const cursorReq = os.openCursor();
      cursorReq.onsuccess = () => {
        const cur = cursorReq.result;
        if (!cur) return;
        if ((cur.value as { provenance?: { datasetId?: string } }).provenance?.datasetId === id) cur.delete();
        cur.continue();
      };
    }
    tx.objectStore('datasets').delete(id);
    return done(tx);
  }

  async clearAll(): Promise<void> {
    const names = Object.keys(STORES) as StoreName[];
    const tx = this.db.transaction(names, 'readwrite');
    for (const n of names) tx.objectStore(n).clear();
    return done(tx);
  }
}

/** In-memory store: used in tests and as a fallback when IndexedDB is unavailable. */
export class MemoryStore implements ApexStore {
  readonly kind = 'memory' as const;
  private maps: Record<StoreName, Map<string, unknown>> = {
    datasets: new Map(),
    prices: new Map(),
    news: new Map(),
    assets: new Map(),
    economic: new Map(),
    fundamentals: new Map(),
    reports: new Map(),
    settings: new Map(),
  };
  private all<T>(s: StoreName): Promise<T[]> {
    return Promise.resolve(structuredClone([...this.maps[s].values()]) as T[]);
  }
  private putMany(s: StoreName, values: unknown[]): Promise<void> {
    const key = STORES[s];
    for (const v of values) this.maps[s].set((v as Record<string, string>)[key] as string, structuredClone(v));
    return Promise.resolve();
  }
  listDatasets = () => this.all<DatasetMeta>('datasets');
  putDataset = (m: DatasetMeta) => this.putMany('datasets', [m]);
  getAllPrices = () => this.all<PriceSeries>('prices');
  putPrices = (s: PriceSeries[]) => this.putMany('prices', s);
  getAllNews = () => this.all<NewsItem>('news');
  putNews = (n: NewsItem[]) => this.putMany('news', n);
  getAllAssets = () => this.all<AssetInfo>('assets');
  putAssets = (a: AssetInfo[]) => this.putMany('assets', a);
  getAllEconomic = () => this.all<EconomicSeries>('economic');
  putEconomic = (s: EconomicSeries[]) => this.putMany('economic', s);
  getAllFundamentals = () => this.all<FinancialStatement>('fundamentals');
  putFundamentals = (s: FinancialStatement[]) => this.putMany('fundamentals', s);
  listReports = () => this.all<SavedReport>('reports');
  putReport = (r: SavedReport) => this.putMany('reports', [r]);
  deleteReport = (id: string) => {
    this.maps.reports.delete(id);
    return Promise.resolve();
  };
  getSetting<T>(key: string): Promise<T | undefined> {
    const row = this.maps.settings.get(key) as { value: T } | undefined;
    return Promise.resolve(row ? structuredClone(row.value) : undefined);
  }
  putSetting<T>(key: string, value: T): Promise<void> {
    return this.putMany('settings', [{ key, value }]);
  }
  deleteDataset(id: string): Promise<void> {
    for (const s of ['prices', 'news', 'assets', 'economic', 'fundamentals'] as StoreName[]) {
      for (const [k, v] of this.maps[s]) if ((v as { provenance?: { datasetId?: string } }).provenance?.datasetId === id) this.maps[s].delete(k);
    }
    this.maps.datasets.delete(id);
    return Promise.resolve();
  }
  clearAll(): Promise<void> {
    for (const m of Object.values(this.maps)) m.clear();
    return Promise.resolve();
  }
}

export async function openStore(): Promise<ApexStore> {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB not available');
    return await IndexedDbStore.open();
  } catch {
    return new MemoryStore();
  }
}
