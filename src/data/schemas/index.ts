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

export type DatasetKind = 'prices' | 'news' | 'assets';

/** Guess the dataset kind from normalised headers. */
export function detectKind(headers: string[]): DatasetKind | null {
  const cols = resolveColumns(headers, PRICE_COLUMNS);
  if (cols.close && cols.date) return 'prices';
  const news = resolveColumns(headers, NEWS_COLUMNS);
  if (news.headline && news.date) return 'news';
  const assets = resolveColumns(headers, ASSET_COLUMNS);
  if (assets.symbol && assets.name) return 'assets';
  return null;
}
