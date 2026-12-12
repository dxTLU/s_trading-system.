import type { AssetClass, AssetInfo, EconomicCategory, EconomicObservation, EconomicSeries, FinancialStatement, Frequency, NewsItem, PeriodType, PriceBar, PriceSeries, Provenance } from '../core/types';
import { parseCsvObjects, normaliseHeader } from './csv';
import { ASSET_COLUMNS, ECONOMIC_COLUMNS, FUNDAMENTAL_COLUMNS, NEWS_COLUMNS, PRICE_COLUMNS, detectKind, resolveColumns, type DatasetKind } from './schemas';
import { estimatedReleaseLagDays, lookupIndicator, normaliseIndicatorId } from '../engines/economic/catalogue';
import { IssueCollector, checkBar, checkSeries, parseNumber, type ValidationReport } from './validation';
import { normaliseBars, normaliseSymbol, splitSymbols } from './normalization';
import { DAY_MS, formatDate, parseTimestamp } from '../utils/time';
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
  /** Provenance source to record instead of `file:<fileName>`, e.g. "backend:yahoo". */
  source?: string;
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
export interface EconomicImportResult {
  kind: 'economic';
  meta: DatasetMeta;
  series: EconomicSeries[];
  report: ValidationReport;
}
export interface FundamentalImportResult {
  kind: 'fundamentals';
  meta: DatasetMeta;
  statements: FinancialStatement[];
  report: ValidationReport;
}
export type ImportResult = PriceImportResult | NewsImportResult | AssetImportResult | EconomicImportResult | FundamentalImportResult;

export class ImportError extends Error {}

function makeProvenance(opts: ImportOptions, datasetId: string, importedAt: number): Provenance {
  return {
    source: opts.source ?? `${opts.synthetic ? 'synthetic' : 'file'}:${opts.fileName}`,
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
      'Could not recognise the dataset. Price files need date + close; news files need date + headline; asset files need symbol + name; economic files need indicator + period/release date + value; fundamental files need symbol + period_end + revenue/net_income/total_assets.',
    );
  if (kind === 'prices') return importPrices(headers, records, opts);
  if (kind === 'news') return importNews(headers, records, opts);
  if (kind === 'economic') return importEconomic(headers, records, opts);
  if (kind === 'fundamentals') return importFundamentals(headers, records, opts);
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


const FREQS: Frequency[] = ['daily', 'weekly', 'monthly', 'quarterly', 'annual', 'irregular'];
const CATEGORIES: EconomicCategory[] = ['inflation', 'rates', 'growth', 'labour', 'sentiment', 'manufacturing', 'fiscal', 'fx', 'commodity', 'other'];

/** Infer frequency from the median spacing of reference periods. */
export function inferFrequency(periods: number[]): Frequency {
  const ps = [...new Set(periods)].sort((a, b) => a - b);
  if (ps.length < 3) return 'irregular';
  const gaps = ps.slice(1).map((p, i) => (p - (ps[i] as number)) / DAY_MS).sort((a, b) => a - b);
  const med = gaps[Math.floor(gaps.length / 2)] as number;
  if (med <= 3) return 'daily';
  if (med <= 10) return 'weekly';
  if (med <= 45) return 'monthly';
  if (med <= 120) return 'quarterly';
  if (med <= 400) return 'annual';
  return 'irregular';
}

export function importEconomic(headers: string[], records: Record<string, string>[], opts: ImportOptions): EconomicImportResult {
  const cols = resolveColumns(headers, ECONOMIC_COLUMNS);
  const issues = new IssueCollector();
  const importedAt = opts.importedAt ?? Date.now();
  const datasetId = `ds_${hashString(opts.fileName + importedAt)}`;
  const provenance = makeProvenance(opts, datasetId, importedAt);
  type Row = { obs: EconomicObservation; hasRelease: boolean; row: number };
  const groups = new Map<string, { rows: Row[]; meta: Record<string, string> }>();
  let accepted = 0;
  records.forEach((r, idx) => {
    const row = idx + 1;
    const rawId = r[cols.indicator as string] ?? '';
    if (!rawId.trim()) {
      issues.add({ severity: 'error', row, field: 'indicator', message: 'Missing indicator code' });
      return;
    }
    const value = parseNumber(r[cols.value as string]);
    if (value === null) {
      issues.add({ severity: 'error', row, field: 'value', message: 'Missing or non-numeric value' });
      return;
    }
    const period = cols.period ? parseTimestamp(r[cols.period]) : null;
    const released = cols.releasedAt ? parseTimestamp(r[cols.releasedAt]) : null;
    if (period === null && released === null) {
      issues.add({ severity: 'error', row, message: 'Needs a reference period or a release date' });
      return;
    }
    if (period !== null && released !== null && released < period) {
      issues.add({ severity: 'error', row, field: 'released_at', message: `Release (${formatDate(released)}) precedes the reference period (${formatDate(period)})` });
      return;
    }
    const spec = lookupIndicator(rawId);
    const id = spec?.id ?? normaliseIndicatorId(rawId);
    const obs: EconomicObservation = { period: period ?? (released as number), releasedAt: released ?? NaN, value };
    const cons = cols.consensus ? parseNumber(r[cols.consensus]) : null;
    if (cons !== null) obs.consensus = cons;
    if (!groups.has(id)) groups.set(id, { rows: [], meta: r });
    (groups.get(id) as { rows: Row[] }).rows.push({ obs, hasRelease: released !== null, row });
    accepted++;
  });
  const series: EconomicSeries[] = [];
  for (const [id, g] of groups) {
    const spec = lookupIndicator(id);
    const m = g.meta;
    const freqRaw = (cols.frequency ? m[cols.frequency] ?? '' : '').toLowerCase() as Frequency;
    const frequency = FREQS.includes(freqRaw) ? freqRaw : spec?.frequency ?? inferFrequency(g.rows.map((x) => x.obs.period));
    const missingRelease = g.rows.filter((x) => !x.hasRelease);
    if (missingRelease.length) {
      const lag = estimatedReleaseLagDays(frequency);
      for (const x of missingRelease) {
        x.obs.releasedAt = x.obs.period + lag * DAY_MS;
        x.obs.releaseEstimated = true;
      }
      issues.add({
        severity: 'warning',
        message: `${id}: ${missingRelease.length} observation(s) have no release date. APEX assumes publication ${lag} days after the period start (${frequency}) so the value is not used before it could have been known. Supply released_at for exact point-in-time analysis.`,
      });
    }
    const seen = new Set<string>();
    const obs: EconomicObservation[] = [];
    for (const x of g.rows) {
      const k = `${x.obs.period}|${x.obs.releasedAt}`;
      if (seen.has(k)) {
        issues.add({ severity: 'warning', row: x.row, message: `${id}: duplicate period and release time — later row kept.` });
        const i = obs.findIndex((o) => `${o.period}|${o.releasedAt}` === k);
        obs.splice(i, 1);
      }
      seen.add(k);
      obs.push(x.obs);
    }
    obs.sort((a, b) => a.period - b.period || a.releasedAt - b.releasedAt);
    const vintages = obs.length - new Set(obs.map((o) => o.period)).size;
    if (vintages > 0) issues.add({ severity: 'info', message: `${id}: ${vintages} revision(s) stored as later vintages; each is used only after its own release date.` });
    if (!spec) issues.add({ severity: 'info', message: `${id}: not in the APEX indicator catalogue — stored and charted, but not used in macro composites.` });
    const catRaw = (cols.category ? m[cols.category] ?? '' : '').toLowerCase() as EconomicCategory;
    const s: EconomicSeries = {
      id,
      name: (cols.name && m[cols.name]) || spec?.name || id,
      category: spec?.category ?? (CATEGORIES.includes(catRaw) ? catRaw : 'other'),
      unit: (cols.unit && m[cols.unit]) || spec?.unit || '',
      frequency,
      observations: obs,
      provenance,
    };
    const region = cols.region ? m[cols.region] : undefined;
    if (region) s.region = region;
    series.push(s);
  }
  if (series.length === 0) throw new ImportError('No valid economic observations.');
  const all = series.flatMap((s) => s.observations);
  const meta: DatasetMeta = {
    id: datasetId,
    name: opts.fileName,
    kind: 'economic',
    source: provenance.source,
    importedAt,
    synthetic: provenance.synthetic,
    recordCount: all.length,
    symbols: series.map((s) => s.id).sort(),
    range: { from: Math.min(...all.map((o) => o.period)), to: Math.max(...all.map((o) => o.releasedAt)) },
    validation: { errors: issues.errorCount, warnings: issues.warningCount, rejected: records.length - accepted },
  };
  return { kind: 'economic', meta, series, report: report(records.length, accepted, issues) };
}

const NUMERIC_FIELDS = [
  'revenue', 'grossProfit', 'operatingIncome', 'pretaxIncome', 'incomeTax', 'netIncome', 'eps', 'interestExpense', 'operatingCashFlow', 'capex',
  'dividendsPaid', 'totalAssets', 'totalLiabilities', 'totalEquity', 'cash', 'totalDebt', 'currentAssets', 'currentLiabilities', 'sharesOutstanding',
] as const;

export function importFundamentals(headers: string[], records: Record<string, string>[], opts: ImportOptions): FundamentalImportResult {
  const cols = resolveColumns(headers, FUNDAMENTAL_COLUMNS);
  const issues = new IssueCollector();
  const importedAt = opts.importedAt ?? Date.now();
  const datasetId = `ds_${hashString(opts.fileName + importedAt)}`;
  const provenance = makeProvenance(opts, datasetId, importedAt);
  if (!cols.filedAt)
    issues.add({
      severity: 'warning',
      message: 'No filing-date column. APEX assumes statements were filed 45 days (quarterly) / 75 days (annual) after period end, so they are not used before they could have been known. Supply filed_at for exact point-in-time analysis.',
    });
  const out = new Map<string, FinancialStatement>();
  let accepted = 0;
  records.forEach((r, idx) => {
    const row = idx + 1;
    const symbol = normaliseSymbol(r[cols.symbol as string] ?? '');
    if (!symbol) {
      issues.add({ severity: 'error', row, field: 'symbol', message: 'Missing symbol' });
      return;
    }
    const periodEnd = parseTimestamp(r[cols.periodEnd as string]);
    if (periodEnd === null) {
      issues.add({ severity: 'error', row, field: 'period_end', message: `Unparseable period end "${r[cols.periodEnd as string] ?? ''}"` });
      return;
    }
    const fp = (cols.fiscalPeriod ? r[cols.fiscalPeriod] : '') ?? '';
    const ptRaw = ((cols.periodType ? r[cols.periodType] : '') ?? '').toLowerCase();
    const periodType: PeriodType = /^(a|annual|fy|year|yearly|12m)$/.test(ptRaw) || /^FY/i.test(fp) ? 'annual' : 'quarter';
    let filedAt = cols.filedAt ? parseTimestamp(r[cols.filedAt]) : null;
    let filingEstimated = false;
    if (filedAt === null) {
      filedAt = periodEnd + (periodType === 'annual' ? 75 : 45) * DAY_MS;
      filingEstimated = true;
      if (cols.filedAt) issues.add({ severity: 'warning', row, field: 'filed_at', message: 'Missing filing date — estimated from period end.' });
    }
    if (filedAt < periodEnd) {
      issues.add({ severity: 'error', row, field: 'filed_at', message: 'Filing date precedes period end' });
      return;
    }
    const st: FinancialStatement = {
      id: '',
      symbol,
      periodType,
      fiscalPeriod: fp || `${periodType === 'annual' ? 'FY' : 'Q'} ${formatDate(periodEnd)}`,
      periodEnd,
      filedAt,
      provenance,
    };
    if (filingEstimated) st.filingEstimated = true;
    const cur = cols.currency ? r[cols.currency] : undefined;
    if (cur) st.currency = cur;
    let any = false;
    for (const f of NUMERIC_FIELDS) {
      const c = cols[f];
      if (!c) continue;
      const v = parseNumber(r[c]);
      if (v === null) continue;
      (st as unknown as Record<string, number>)[f] = f === 'capex' || f === 'dividendsPaid' || f === 'interestExpense' ? Math.abs(v) : v;
      any = true;
    }
    if (!any) {
      issues.add({ severity: 'error', row, message: 'No numeric financial fields' });
      return;
    }
    if (st.revenue !== undefined && st.revenue < 0) {
      issues.add({ severity: 'error', row, field: 'revenue', message: 'Negative revenue' });
      return;
    }
    if (st.sharesOutstanding !== undefined && st.sharesOutstanding <= 0) {
      issues.add({ severity: 'error', row, field: 'shares_outstanding', message: 'Shares outstanding must be positive' });
      return;
    }
    if (st.totalAssets !== undefined && st.totalLiabilities !== undefined && st.totalEquity !== undefined) {
      const gap = Math.abs(st.totalAssets - st.totalLiabilities - st.totalEquity) / Math.max(1, Math.abs(st.totalAssets));
      if (gap > 0.02) issues.add({ severity: 'warning', row, message: `${symbol} ${formatDate(periodEnd)}: assets ≠ liabilities + equity (off by ${(gap * 100).toFixed(1)}%). Check units or minority interests.` });
    }
    st.id = `fs_${hashString(`${symbol}|${periodType}|${periodEnd}|${filedAt}`)}`;
    if (out.has(st.id)) issues.add({ severity: 'warning', row, message: `${symbol}: duplicate statement for ${formatDate(periodEnd)} with the same filing date — later row kept.` });
    out.set(st.id, st);
    accepted++;
  });
  const statements = [...out.values()].sort((a, b) => a.symbol.localeCompare(b.symbol) || a.periodEnd - b.periodEnd);
  if (statements.length === 0) throw new ImportError(`No valid statements. First issues: ${issues.issues.slice(0, 3).map((i) => i.message).join(' | ')}`);
  const restated = statements.length - new Set(statements.map((s) => `${s.symbol}|${s.periodType}|${s.periodEnd}`)).size;
  if (restated) issues.add({ severity: 'info', message: `${restated} restatement(s) stored as later filings; each is used only after its own filing date.` });
  const meta: DatasetMeta = {
    id: datasetId,
    name: opts.fileName,
    kind: 'fundamentals',
    source: provenance.source,
    importedAt,
    synthetic: provenance.synthetic,
    recordCount: statements.length,
    symbols: [...new Set(statements.map((s) => s.symbol))].sort(),
    range: { from: Math.min(...statements.map((s) => s.periodEnd)), to: Math.max(...statements.map((s) => s.filedAt)) },
    validation: { errors: issues.errorCount, warnings: issues.warningCount, rejected: records.length - accepted },
  };
  return { kind: 'fundamentals', meta, statements, report: report(records.length, accepted, issues) };
}
