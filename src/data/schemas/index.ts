/**
 * Column alias maps for imported datasets. Headers are normalised by
 * `normaliseHeader` before lookup (lowercase, separators -> underscore).
 */
export const PRICE_COLUMNS = {
  date: ['date', 'datetime', 'timestamp', 'time', 'day'],
  symbol: ['symbol', 'ticker', 'asset', 'instrument', 'code'],
  open: ['open', 'o', 'open_price'],
  high: ['high', 'h', 'high_price'],
  low: ['low', 'l', 'low_price'],
  close: ['close', 'c', 'close_price', 'last', 'price'],
  adjClose: ['adj_close', 'adjclose', 'adjusted_close', 'close_adj'],
  volume: ['volume', 'vol', 'v', 'qty'],
} as const;

export const NEWS_COLUMNS = {
  date: ['published_at', 'publishedat', 'published', 'date', 'datetime', 'timestamp', 'time'],
  headline: ['headline', 'title', 'subject'],
  source: ['source', 'publisher', 'outlet', 'site', 'provider'],
  body: ['body', 'summary', 'description', 'text', 'content', 'snippet'],
  url: ['url', 'link', 'href'],
  symbols: ['symbols', 'tickers', 'symbol', 'ticker', 'related'],
} as const;

export const ASSET_COLUMNS = {
  symbol: ['symbol', 'ticker', 'code'],
  name: ['name', 'company', 'company_name', 'description'],
  assetClass: ['asset_class', 'assetclass', 'class', 'type'],
  sector: ['sector', 'gics_sector'],
  industry: ['industry', 'gics_industry', 'sub_industry'],
  aliases: ['aliases', 'alias', 'alternate_names', 'keywords'],
} as const;

export const ECONOMIC_COLUMNS = {
  indicator: ['indicator', 'series', 'series_id', 'indicator_id', 'code'],
  name: ['name', 'indicator_name', 'title', 'description'],
  period: ['period', 'reference_period', 'period_start', 'ref_date', 'observation_date', 'date'],
  releasedAt: ['released_at', 'release_date', 'released', 'release_time', 'published_at', 'publication_date'],
  value: ['value', 'actual', 'obs_value'],
  consensus: ['consensus', 'forecast', 'expected', 'survey', 'estimate'],
  unit: ['unit', 'units'],
  frequency: ['frequency', 'freq'],
  category: ['category', 'group'],
  region: ['region', 'country', 'area'],
} as const;

export const FUNDAMENTAL_COLUMNS = {
  symbol: ['symbol', 'ticker', 'code'],
  fiscalPeriod: ['fiscal_period', 'period', 'fiscal_quarter', 'quarter'],
  periodType: ['period_type', 'periodtype', 'frequency'],
  periodEnd: ['period_end', 'period_end_date', 'fiscal_period_end', 'end_date', 'date'],
  filedAt: ['filed_at', 'filing_date', 'filed', 'report_date', 'published_at', 'release_date'],
  currency: ['currency', 'ccy'],
  revenue: ['revenue', 'revenues', 'total_revenue', 'sales', 'net_sales'],
  grossProfit: ['gross_profit'],
  operatingIncome: ['operating_income', 'ebit', 'operating_profit'],
  pretaxIncome: ['pretax_income', 'income_before_tax', 'ebt'],
  incomeTax: ['income_tax', 'tax_expense', 'income_tax_expense'],
  netIncome: ['net_income', 'net_profit', 'earnings'],
  eps: ['eps', 'eps_diluted', 'diluted_eps'],
  interestExpense: ['interest_expense'],
  operatingCashFlow: ['operating_cash_flow', 'cfo', 'cash_from_operations', 'net_cash_operating'],
  capex: ['capex', 'capital_expenditure', 'capital_expenditures'],
  dividendsPaid: ['dividends_paid', 'dividends'],
  totalAssets: ['total_assets', 'assets'],
  totalLiabilities: ['total_liabilities', 'liabilities'],
  totalEquity: ['total_equity', 'shareholders_equity', 'stockholders_equity', 'equity'],
  cash: ['cash', 'cash_and_equivalents', 'cash_and_short_term_investments'],
  totalDebt: ['total_debt', 'debt'],
  currentAssets: ['current_assets', 'total_current_assets'],
  currentLiabilities: ['current_liabilities', 'total_current_liabilities'],
  sharesOutstanding: ['shares_outstanding', 'shares', 'diluted_shares', 'weighted_shares'],
} as const;

export type ColumnMap<T extends Record<string, readonly string[]>> = Partial<Record<keyof T, string>>;

/** Resolve which actual header to use for each logical field. */
export function resolveColumns<T extends Record<string, readonly string[]>>(headers: string[], spec: T): ColumnMap<T> {
  const out: ColumnMap<T> = {};
  for (const key of Object.keys(spec) as (keyof T)[]) {
    const match = (spec[key] as readonly string[]).find((alias) => headers.includes(alias));
    if (match) out[key] = match;
  }
  return out;
}

export type DatasetKind = 'prices' | 'news' | 'assets' | 'economic' | 'fundamentals';

/** Guess the dataset kind from normalised headers. */
export function detectKind(headers: string[]): DatasetKind | null {
  const cols = resolveColumns(headers, PRICE_COLUMNS);
  if (cols.close && cols.date) return 'prices';
  const fund = resolveColumns(headers, FUNDAMENTAL_COLUMNS);
  if (fund.symbol && fund.periodEnd && (fund.revenue || fund.netIncome || fund.totalAssets)) return 'fundamentals';
  const eco = resolveColumns(headers, ECONOMIC_COLUMNS);
  if (eco.indicator && eco.value && (eco.period || eco.releasedAt)) return 'economic';
  const news = resolveColumns(headers, NEWS_COLUMNS);
  if (news.headline && news.date) return 'news';
  const assets = resolveColumns(headers, ASSET_COLUMNS);
  if (assets.symbol && assets.name) return 'assets';
  return null;
}
