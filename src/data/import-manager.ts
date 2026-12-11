import type { AssetClass, AssetInfo, NewsItem, PriceBar, PriceSeries, Provenance } from '../core/types';
import { parseCsvObjects, normaliseHeader } from './csv';
import { ASSET_COLUMNS, NEWS_COLUMNS, PRICE_COLUMNS, detectKind, resolveColumns, type DatasetKind } from './schemas';
import { IssueCollector, checkBar, checkSeries, parseNumber, type ValidationReport } from './validation';
import { normaliseBars, normaliseSymbol, splitSymbols } from './normalization';
import { parseTimestamp } from '../utils/time';
import { hashString } from '../utils/ids';

export interface DatasetMeta {
  id: string;
  name: string;
  kind: DatasetKind;
  source: string;
  importedAt: number;
  synthetic: boolean;
  recordCount: number;
  symbols: string[];
  range?: { from: number; to: number };
  validation: { errors: number; warnings: number; rejected: number };
  notes?: string;
}

export interface ImportOptions {
  fileName: string;
  /** Symbol to use when a price file has no symbol column. */
  defaultSymbol?: string;
  /** Use the adjusted close (if present) to back-adjust OHLC. Default true. */
  useAdjusted?: boolean;
  synthetic?: boolean;
  importedAt?: number;
}

export interface PriceImportResult {
  kind: 'prices';
  meta: DatasetMeta;
  series: PriceSeries[];
  report: ValidationReport;
}
export interface NewsImportResult {
  kind: 'news';
  meta: DatasetMeta;
  items: NewsItem[];
  report: ValidationReport;
}
export interface AssetImportResult {
  kind: 'assets';
  meta: DatasetMeta;
  assets: AssetInfo[];
  report: ValidationReport;
}
export type ImportResult = PriceImportResult | NewsImportResult | AssetImportResult;

export class ImportError extends Error {}

function makeProvenance(opts: ImportOptions, datasetId: string, importedAt: number): Provenance {
  return {
    source: `${opts.synthetic ? 'synthetic' : 'file'}:${opts.fileName}`,
    datasetId,
    importedAt,
    synthetic: !!opts.synthetic,
  };
}

function report(total: number, accepted: number, issues: IssueCollector): ValidationReport {
  return { totalRows: total, accepted, rejected: total - accepted, issues: issues.issues, truncatedIssues: issues.truncated };
}

/** Detect the dataset kind and import. Accepts CSV text or a JSON array of objects. */
export function importText(text: string, opts: ImportOptions): ImportResult {
  const { headers, records } = toRecords(text);
  const kind = detectKind(headers);
  if (!kind)
    throw new ImportError(
      'Could not recognise the dataset. Price files need date + close columns, news files need date + headline, asset files need symbol + name.',
    );
  if (kind === 'prices') return importPrices(headers, records, opts);
  if (kind === 'news') return importNews(headers, records, opts);
  return importAssets(headers, records, opts);
}

function toRecords(text: string): { headers: string[]; records: Record<string, string>[] } {
  const trimmed = text.trim();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch (e) {
      throw new ImportError(`Invalid JSON: ${(e as Error).message}`);
    }
    const arr = Array.isArray(data) ? data : (data as { data?: unknown }).data;
    if (!Array.isArray(arr)) throw new ImportError('JSON must be an array of records (or { "data": [...] }).');
    const records = arr.map((o) => {
      const r: Record<string, string> = {};
      for (const [k, v] of Object.entries(o as Record<string, unknown>))
        r[normaliseHeader(k)] = Array.isArray(v) ? v.join(';') : v === null || v === undefined ? '' : String(v);
      return r;
    });
    const headers = [...new Set(records.flatMap((r) => Object.keys(r)))];
    return { headers, records };
  }
  return parseCsvObjects(text);
}

export function importPrices(headers: string[], records: Record<string, string>[], opts: ImportOptions): PriceImportResult {
  const cols = resolveColumns(headers, PRICE_COLUMNS);
  const issues = new IssueCollector();
  const importedAt = opts.importedAt ?? Date.now();
  const datasetId = `ds_${hashString(opts.fileName + importedAt)}`;
  if (!cols.symbol && !opts.defaultSymbol)
    throw new ImportError('The price file has no symbol/ticker column. Enter a symbol for this file and import again.');
  const closeOnly = !cols.open || !cols.high || !cols.low;
  if (closeOnly)
    issues.add({ severity: 'warning', message: 'Open/high/low columns missing — they are set equal to close. Range-based indicators (ATR, ADX, candlesticks) will be unreliable.' });
  if (!cols.volume) issues.add({ severity: 'warning', message: 'No volume column — volume analysis is unavailable for this dataset.' });
  const useAdj = (opts.useAdjusted ?? true) && !!cols.adjClose;
  if (useAdj) issues.add({ severity: 'info', message: 'Adjusted close found: OHLC values were back-adjusted by adj_close / close.' });

  const bySymbol = new Map<string, PriceBar[]>();
  let accepted = 0;
  records.forEach((r, idx) => {
    const row = idx + 1;
    const t = parseTimestamp(r[cols.date as string]);
    if (t === null) {
      issues.add({ severity: 'error', row, field: 'date', message: `Unparseable date "${r[cols.date as string] ?? ''}"` });
      return;
    }
    const close = parseNumber(r[cols.close as string]);
    if (close === null) {
      issues.add({ severity: 'error', row, field: 'close', message: 'Missing or non-numeric close' });
      return;
    }
    let open = closeOnly ? close : parseNumber(r[cols.open as string]);
    let high = closeOnly ? close : parseNumber(r[cols.high as string]);
    let low = closeOnly ? close : parseNumber(r[cols.low as string]);
    if (open === null || high === null || low === null) {
      issues.add({ severity: 'error', row, message: 'Missing open/high/low value' });
      return;
    }
    const volume = cols.volume ? parseNumber(r[cols.volume]) ?? 0 : 0;
    let c = close;
    if (useAdj) {
      const adj = parseNumber(r[cols.adjClose as string]);
      if (adj !== null && close > 0) {
        const f = adj / close;
        open *= f;
        high *= f;
        low *= f;
        c = adj;
      }
    }
    const bar: PriceBar = { t, open, high, low, close: c, volume };
    const errs = checkBar(bar);
    if (errs.length) {
      issues.add({ severity: 'error', row, message: errs.join('; ') });
      return;
    }
    const sym = normaliseSymbol(cols.symbol ? r[cols.symbol] || opts.defaultSymbol || '' : (opts.defaultSymbol as string));
    if (!sym) {
      issues.add({ severity: 'error', row, field: 'symbol', message: 'Missing symbol' });
      return;
    }
    if (!bySymbol.has(sym)) bySymbol.set(sym, []);
    (bySymbol.get(sym) as PriceBar[]).push(bar);
    accepted++;
  });

  const provenance = makeProvenance(opts, datasetId, importedAt);
  const series: PriceSeries[] = [];
  for (const [symbol, raw] of bySymbol) {
    const bars = normaliseBars(symbol, raw, issues);
    checkSeries(symbol, bars, issues);
    series.push({ symbol, bars, provenance });
  }
  if (series.length === 0) throw new ImportError(`No valid rows. First issues: ${issues.issues.slice(0, 3).map((i) => i.message).join(' | ')}`);
  const allT = series.flatMap((s) => [s.bars[0]?.t ?? Infinity, s.bars[s.bars.length - 1]?.t ?? -Infinity]);
  const meta: DatasetMeta = {
    id: datasetId,
    name: opts.fileName,
    kind: 'prices',
    source: provenance.source,
    importedAt,
    synthetic: provenance.synthetic,
    recordCount: series.reduce((n, s) => n + s.bars.length, 0),
    symbols: series.map((s) => s.symbol).sort(),
    range: { from: Math.min(...allT), to: Math.max(...allT) },
    validation: { errors: issues.errorCount, warnings: issues.warningCount, rejected: records.length - accepted },
  };
  return { kind: 'prices', meta, series, report: report(records.length, accepted, issues) };
}

export function importNews(headers: string[], records: Record<string, string>[], opts: ImportOptions): NewsImportResult {
  const cols = resolveColumns(headers, NEWS_COLUMNS);
  const issues = new IssueCollector();
  const importedAt = opts.importedAt ?? Date.now();
  const datasetId = `ds_${hashString(opts.fileName + importedAt)}`;
  const provenance = makeProvenance(opts, datasetId, importedAt);
  if (!cols.source) issues.add({ severity: 'warning', message: 'No source column — source diversity cannot be assessed.' });
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  records.forEach((r, idx) => {
    const row = idx + 1;
    const t = parseTimestamp(r[cols.date as string]);
    if (t === null) {
      issues.add({ severity: 'error', row, field: 'date', message: `Unparseable publication time "${r[cols.date as string] ?? ''}"` });
      return;
    }
    const headline = (r[cols.headline as string] ?? '').replace(/\s+/g, ' ').trim();
    if (!headline) {
      issues.add({ severity: 'error', row, field: 'headline', message: 'Missing headline' });
      return;
    }
    const source = (cols.source && r[cols.source]) || 'unknown';
    const key = `${t}|${source.toLowerCase()}|${headline.toLowerCase()}`;
    if (seen.has(key)) {
      issues.add({ severity: 'warning', row, message: 'Exact duplicate record (same time, source, headline) — skipped.' });
      return;
    }
    seen.add(key);
    const item: NewsItem = { id: `n_${hashString(key)}`, publishedAt: t, source, headline, provenance };
    const body = cols.body ? r[cols.body] : undefined;
    if (body) item.body = body;
    const url = cols.url ? r[cols.url] : undefined;
    if (url) item.url = url;
    const syms = splitSymbols(cols.symbols ? r[cols.symbols] : undefined);
    if (syms.length) item.symbols = syms;
    items.push(item);
  });
  if (items.length === 0) throw new ImportError('No valid news rows.');
  items.sort((a, b) => a.publishedAt - b.publishedAt);
  const meta: DatasetMeta = {
    id: datasetId,
    name: opts.fileName,
    kind: 'news',
    source: provenance.source,
    importedAt,
    synthetic: provenance.synthetic,
    recordCount: items.length,
    symbols: [...new Set(items.flatMap((i) => i.symbols ?? []))].sort(),
    range: { from: (items[0] as NewsItem).publishedAt, to: (items[items.length - 1] as NewsItem).publishedAt },
    validation: { errors: issues.errorCount, warnings: issues.warningCount, rejected: records.length - items.length },
  };
  return { kind: 'news', meta, items, report: report(records.length, items.length, issues) };
}

const ASSET_CLASSES: AssetClass[] = ['equity', 'etf', 'index', 'commodity', 'fx', 'crypto', 'bond', 'other'];

export function importAssets(headers: string[], records: Record<string, string>[], opts: ImportOptions): AssetImportResult {
  const cols = resolveColumns(headers, ASSET_COLUMNS);
  const issues = new IssueCollector();
  const importedAt = opts.importedAt ?? Date.now();
  const datasetId = `ds_${hashString(opts.fileName + importedAt)}`;
  const provenance = makeProvenance(opts, datasetId, importedAt);
  const assets = new Map<string, AssetInfo>();
  records.forEach((r, idx) => {
    const symbol = normaliseSymbol(r[cols.symbol as string] ?? '');
    const name = (r[cols.name as string] ?? '').trim();
    if (!symbol || !name) {
      issues.add({ severity: 'error', row: idx + 1, message: 'Missing symbol or name' });
      return;
    }
    const cls = (cols.assetClass ? r[cols.assetClass] ?? '' : '').toLowerCase() as AssetClass;
    const a: AssetInfo = { symbol, name, assetClass: ASSET_CLASSES.includes(cls) ? cls : 'equity', provenance };
    if (cols.sector && r[cols.sector]) a.sector = r[cols.sector];
    if (cols.industry && r[cols.industry]) a.industry = r[cols.industry];
    const aliases = cols.aliases ? (r[cols.aliases] ?? '').split(/[;|]/).map((s) => s.trim()).filter(Boolean) : [];
    if (aliases.length) a.aliases = aliases;
    if (assets.has(symbol)) issues.add({ severity: 'warning', row: idx + 1, message: `Duplicate symbol ${symbol} — later row kept.` });
    assets.set(symbol, a);
  });
  const list = [...assets.values()];
  if (list.length === 0) throw new ImportError('No valid asset rows.');
  const meta: DatasetMeta = {
    id: datasetId,
    name: opts.fileName,
    kind: 'assets',
    source: provenance.source,
    importedAt,
    synthetic: provenance.synthetic,
    recordCount: list.length,
    symbols: list.map((a) => a.symbol).sort(),
    validation: { errors: issues.errorCount, warnings: issues.warningCount, rejected: records.length - list.length },
  };
  return { kind: 'assets', meta, assets: list, report: report(records.length, list.length, issues) };
}

