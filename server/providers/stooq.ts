import type { HistoryBar, HistoryRange, HistoryResponse, LiveQuote, ProviderInfo } from '../../src/live/protocol.ts';
import { SymbolError, UpstreamError, type FetchLike, type MarketDataProvider, type QuoteBatch } from './types.ts';
import { getText, mapLimit, zonedTimeToUtc } from './util.ts';

/**
 * Stooq CSV quotes. Free and keyless; several symbols per request. Quotes are
 * delayed, and Stooq limits daily hits per IP. Times are Warsaw local time.
 */
export const STOOQ_INFO: ProviderInfo = {
  id: 'stooq',
  label: 'Stooq (free, no key)',
  delayed: true,
  delayNote: 'Delayed quotes (typically 15+ minutes for US listings).',
  synthetic: false,
  requiresKey: false,
  supportsHistory: true,
  requestsPerMinute: 20,
  symbolsPerRequest: 20,
  terms: 'Free service with a daily request cap per IP. Personal research use only.',
};

const STOOQ_TZ = 'Europe/Warsaw';

/** AAPL → aapl.us; symbols that already carry a market suffix or are indices pass through. */
export function toStooqSymbol(symbol: string, defaultSuffix: string): string {
  const s = symbol.toLowerCase();
  if (s.startsWith('^') || s.includes('.') || !defaultSuffix) return s;
  return `${s}${defaultSuffix.startsWith('.') ? defaultSuffix : `.${defaultSuffix}`}`;
}

function parseCsv(text: string): string[][] {
  return text
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => l.split(',').map((c) => c.trim()));
}

const num = (s: string | undefined): number | null => {
  if (s === undefined || s === '' || /^N\/D$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** Parse the multi-symbol quote CSV (`f=sd2t2ohlcv&h`). Exported for tests. */
export function parseStooqQuotes(text: string, mapping: Map<string, string>, receivedAt: number): QuoteBatch {
  const rows = parseCsv(text);
  const header = rows[0]?.map((h) => h.toLowerCase()) ?? [];
  if (!header.includes('symbol') || !header.includes('close')) {
    if (/limit/i.test(text)) throw new UpstreamError('Stooq daily request limit reached', 429);
    throw new UpstreamError('Stooq returned an unexpected response');
  }
  const col = (name: string) => header.indexOf(name);
  const batch: QuoteBatch = { quotes: [], errors: [] };
  const seen = new Set<string>();
  for (const r of rows.slice(1)) {
    const stooqSym = (r[col('symbol')] ?? '').toLowerCase();
    const requested = mapping.get(stooqSym);
    if (!requested) continue;
    seen.add(requested);
    const close = num(r[col('close')]);
    const date = r[col('date')] ?? '';
    if (close === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      batch.errors.push({ symbol: requested, error: 'No data at Stooq for this symbol' });
      continue;
    }
    const time = /^\d{2}:\d{2}(:\d{2})?$/.test(r[col('time')] ?? '') ? (r[col('time')] as string) : '00:00:00';
    batch.quotes.push({
      symbol: requested,
      price: close,
      previousClose: null,
      open: num(r[col('open')]),
      high: num(r[col('high')]),
      low: num(r[col('low')]),
      volume: num(r[col('volume')]),
      currency: null,
      marketTime: zonedTimeToUtc(date, time, STOOQ_TZ),
      tradingDay: date,
      receivedAt,
      provider: 'stooq',
      delayed: true,
      synthetic: false,
      marketState: 'unknown',
    });
  }
  for (const requested of mapping.values()) if (!seen.has(requested)) batch.errors.push({ symbol: requested, error: 'Not returned by Stooq' });
  return batch;
}

const RANGE_YEARS: Record<HistoryRange, number> = { '1y': 1, '2y': 2, '5y': 5, '10y': 10 };

/** Parse the daily history CSV (`/q/d/l/?i=d`). Exported for tests. */
export function parseStooqHistory(text: string, requested: string, range: HistoryRange, fetchedAt: number): HistoryResponse {
  const rows = parseCsv(text);
  const header = rows[0]?.map((h) => h.toLowerCase()) ?? [];
  if (!header.includes('date') || !header.includes('close')) {
    if (/no data/i.test(text)) throw new SymbolError('No data at Stooq for this symbol');
    if (/limit/i.test(text)) throw new UpstreamError('Stooq daily request limit reached', 429);
    throw new UpstreamError('Stooq returned an unexpected response');
  }
  const col = (name: string) => header.indexOf(name);
  const cutoff = new Date(fetchedAt);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - RANGE_YEARS[range]);
  const from = cutoff.toISOString().slice(0, 10);
  const bars: HistoryBar[] = [];
  for (const r of rows.slice(1)) {
    const date = r[col('date')] ?? '';
    const close = num(r[col('close')]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || close === null || close <= 0 || date < from) continue;
    const open = num(r[col('open')]) ?? close;
    bars.push({
      date,
      open,
      high: Math.max(num(r[col('high')]) ?? close, open, close),
      low: Math.min(num(r[col('low')]) ?? close, open, close),
      close,
      adjClose: null,
      volume: num(r[col('volume')]) ?? 0,
    });
  }
  bars.sort((a, b) => a.date.localeCompare(b.date));
  return { symbol: requested, name: null, assetClass: null, currency: null, exchange: null, range, bars, provider: 'stooq', synthetic: false, fetchedAt, lastBarPartial: false };
}

export function createStooqProvider(opts: { fetch?: FetchLike; userAgent: string; defaultSuffix: string; now?: () => number }): MarketDataProvider {
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = opts.now ?? Date.now;
  const headers = { 'user-agent': opts.userAgent };
  return {
    info: STOOQ_INFO,
    async quotes(symbols, signal) {
      const chunks: string[][] = [];
      for (let i = 0; i < symbols.length; i += STOOQ_INFO.symbolsPerRequest) chunks.push(symbols.slice(i, i + STOOQ_INFO.symbolsPerRequest));
      const parts = await mapLimit(chunks, 2, async (chunk) => {
        const mapping = new Map(chunk.map((s) => [toStooqSymbol(s, opts.defaultSuffix), s]));
        const url = `https://stooq.com/q/l/?s=${[...mapping.keys()].map(encodeURIComponent).join(',')}&f=sd2t2ohlcv&h&e=csv`;
        return parseStooqQuotes(await getText(f, url, signal, headers), mapping, now());
      });
      return { quotes: parts.flatMap((p) => p.quotes), errors: parts.flatMap((p) => p.errors) };
    },
    async history(symbol, range, signal) {
      const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(toStooqSymbol(symbol, opts.defaultSuffix))}&i=d`;
      return parseStooqHistory(await getText(f, url, signal, headers), symbol, range, now());
    },
  };
}
