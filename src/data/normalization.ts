import type { PriceBar } from '../core/types';
import type { IssueCollector } from './validation';
import { formatDate } from '../utils/time';

/**
 * Sort bars ascending and remove duplicate timestamps (the later row in the file
 * wins, on the assumption that it is a correction). Reports what was changed.
 */
export function normaliseBars(symbol: string, bars: PriceBar[], issues: IssueCollector): PriceBar[] {
  let unsorted = false;
  for (let i = 1; i < bars.length; i++) if ((bars[i] as PriceBar).t < (bars[i - 1] as PriceBar).t) unsorted = true;
  if (unsorted) issues.add({ severity: 'info', message: `${symbol}: rows were not in chronological order and have been sorted.` });
  const byT = new Map<number, PriceBar>();
  let dupes = 0;
  for (const b of bars) {
    if (byT.has(b.t)) {
      dupes++;
      if (dupes <= 5) issues.add({ severity: 'warning', message: `${symbol}: duplicate timestamp ${formatDate(b.t)} — kept the later row.` });
    }
    byT.set(b.t, b);
  }
  if (dupes > 5) issues.add({ severity: 'warning', message: `${symbol}: ${dupes} duplicate timestamps in total.` });
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

export function normaliseSymbol(s: string): string {
  return s.trim().toUpperCase();
}

/** Split a symbol list field: "AAPL; MSFT|GOOG, TSLA". */
export function splitSymbols(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[;,|\s]+/).map(normaliseSymbol).filter(Boolean))];
}
