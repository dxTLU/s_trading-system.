import type { PriceBar, PriceSeries } from '../core/types';
import type { HistoryResponse, LiveQuote } from './protocol';
import { DAY_MS, formatDate } from '../utils/time';

/** Largest close-to-live move accepted without question. Larger jumps usually mean a symbol mix-up or an unadjusted split. */
export const MAX_LIVE_JUMP = 0.4;
/** Longest gap (calendar days) between the stored history and a live quote that is still merged. */
export const MAX_GAP_DAYS = 10;

/** UTC midnight of the quote's exchange-local trading day (the convention for daily bars in APEX). */
export function quoteDay(q: LiveQuote): number {
  const t = Date.parse(`${q.tradingDay}T00:00:00Z`);
  return Number.isFinite(t) ? t : Math.floor(q.marketTime / DAY_MS) * DAY_MS;
}

/**
 * Why a live quote must NOT be merged into a stored series, or null when it may.
 * Real quotes are never merged into synthetic history (and vice versa), and a
 * price that jumps implausibly from the last stored close is held back.
 */
export function mergeRefusal(series: PriceSeries | undefined, q: LiveQuote): string | null {
  if (!series || series.bars.length === 0) return 'No stored history for this symbol. Import it first (Live Market → Import history).';
  if (series.provenance.synthetic && !q.synthetic) return 'Stored history is synthetic demo data; a real quote is not mixed into it.';
  if (!series.provenance.synthetic && q.synthetic) return 'Quote is simulated; it is not mixed into real history.';
  const day = quoteDay(q);
  const bars = series.bars;
  const last = bars[bars.length - 1] as PriceBar;
  if (last.t > day) return `Quote (${q.tradingDay}) is older than the latest stored bar (${formatDate(last.t)}).`;
  if ((day - last.t) / DAY_MS > MAX_GAP_DAYS) return `Stored history ends ${formatDate(last.t)}; refresh it before merging live prices from ${q.tradingDay}.`;
  // Reference: the last completed session before the quote's day.
  const ref = last.t === day ? bars[bars.length - 2] : last;
  if (ref && ref.close > 0) {
    const jump = q.price / ref.close - 1;
    if (Math.abs(jump) > MAX_LIVE_JUMP)
      return `Live price differs from the last stored close (${formatDate(ref.t)}) by ${(jump * 100).toFixed(0)}%. Check the symbol mapping or an unadjusted split.`;
  }
  return null;
}

/**
 * Return `bars` with the quote's session applied as a provisional bar: today's bar
 * is updated (or appended) with the live price, never earlier ones. Pure.
 */
export function mergeQuote(bars: readonly PriceBar[], q: LiveQuote): PriceBar[] {
  const day = quoteDay(q);
  const last = bars[bars.length - 1];
  const p = q.price;
  if (last && last.t === day) {
    const merged: PriceBar = {
      t: day,
      open: last.open,
      high: Math.max(last.high, p, q.high ?? -Infinity),
      low: Math.min(last.low, p, q.low ?? Infinity),
      close: p,
      volume: Math.max(last.volume, q.volume ?? 0),
      provisional: true,
    };
    return [...bars.slice(0, -1), merged];
  }
  if (last && last.t > day) return [...bars];
  const open = q.open ?? p;
  return [
    ...bars,
    {
      t: day,
      open,
      high: Math.max(open, p, q.high ?? -Infinity),
      low: Math.min(open, p, q.low ?? Infinity),
      close: p,
      volume: q.volume ?? 0,
      provisional: true,
    },
  ];
}

/** Daily change of a quote: against the provider's previous close, else the last completed stored bar. */
export function quoteChange(q: LiveQuote, series?: PriceSeries): { change: number; pct: number } | null {
  let prev = q.previousClose;
  if (prev === null && series) {
    const day = quoteDay(q);
    const ref = [...series.bars].reverse().find((b) => b.t < day && !b.provisional);
    prev = ref?.close ?? null;
  }
  if (prev === null || !(prev > 0)) return null;
  return { change: q.price - prev, pct: q.price / prev - 1 };
}

/** Convert a backend history response into rows for the standard price importer. Drops a still-forming last session. */
export function historyToRecords(h: HistoryResponse): { headers: string[]; records: Record<string, string>[]; droppedPartial: boolean } {
  const bars = h.lastBarPartial ? h.bars.slice(0, -1) : h.bars;
  const hasAdj = bars.some((b) => b.adjClose !== null);
  const headers = ['date', 'open', 'high', 'low', 'close', ...(hasAdj ? ['adj_close'] : []), 'volume'];
  const records = bars.map((b) => {
    const r: Record<string, string> = { date: b.date, open: String(b.open), high: String(b.high), low: String(b.low), close: String(b.close), volume: String(b.volume) };
    if (hasAdj) r.adj_close = b.adjClose === null ? '' : String(b.adjClose);
    return r;
  });
  return { headers, records, droppedPartial: h.lastBarPartial && h.bars.length > 0 };
}
