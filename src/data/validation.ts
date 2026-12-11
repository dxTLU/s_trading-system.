import type { PriceBar } from '../core/types';
import { DAY_MS, formatDate } from '../utils/time';

export type IssueSeverity = 'error' | 'warning' | 'info';

export interface ValidationIssue {
  severity: IssueSeverity;
  /** 1-based data row number (header excluded), when applicable. */
  row?: number;
  field?: string;
  message: string;
}

export interface ValidationReport {
  totalRows: number;
  accepted: number;
  rejected: number;
  issues: ValidationIssue[];
  /** Count of issues dropped once the list exceeded MAX_ISSUES. */
  truncatedIssues: number;
}

const MAX_ISSUES = 250;

export class IssueCollector {
  readonly issues: ValidationIssue[] = [];
  truncated = 0;
  add(issue: ValidationIssue): void {
    if (this.issues.length < MAX_ISSUES) this.issues.push(issue);
    else this.truncated++;
  }
  get errorCount(): number {
    return this.issues.filter((i) => i.severity === 'error').length;
  }
  get warningCount(): number {
    return this.issues.filter((i) => i.severity === 'warning').length;
  }
}

/** Parse a numeric field, tolerating thousands separators and currency symbols. */
export function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const s = raw.trim().replace(/[$€£,\s]/g, '');
  if (s === '' || /^(na|n\/a|nan|null|-)$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Check the internal consistency of a single OHLCV bar. Returns error messages. */
export function checkBar(b: PriceBar): string[] {
  const errs: string[] = [];
  for (const k of ['open', 'high', 'low', 'close'] as const) {
    if (!(b[k] > 0)) errs.push(`${k} must be a positive number`);
  }
  if (b.volume < 0) errs.push('volume must not be negative');
  if (errs.length) return errs;
  const eps = 1e-9 * b.high;
  if (b.high + eps < Math.max(b.open, b.close, b.low)) errs.push('high is below open/close/low');
  if (b.low - eps > Math.min(b.open, b.close, b.high)) errs.push('low is above open/close/high');
  return errs;
}

/**
 * Series-level checks on sorted, de-duplicated bars. These produce warnings —
 * the data is kept, but the issues are surfaced to the user and to engines.
 */
export function checkSeries(symbol: string, bars: PriceBar[], issues: IssueCollector): void {
  if (bars.length < 30)
    issues.add({ severity: 'warning', message: `${symbol}: only ${bars.length} bars — many indicators need 30–200 observations.` });
  let zeroVol = 0;
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1] as PriceBar;
    const cur = bars[i] as PriceBar;
    const gapDays = (cur.t - prev.t) / DAY_MS;
    if (gapDays > 7)
      issues.add({ severity: 'warning', message: `${symbol}: ${gapDays.toFixed(0)}-day gap between ${formatDate(prev.t)} and ${formatDate(cur.t)}.` });
    const r = cur.close / prev.close - 1;
    if (Math.abs(r) > 0.4)
      issues.add({
        severity: 'warning',
        message: `${symbol}: ${(r * 100).toFixed(1)}% close-to-close move on ${formatDate(cur.t)} — check for an unadjusted split or data error.`,
      });
    if (cur.volume === 0) zeroVol++;
  }
  if (zeroVol > 0) issues.add({ severity: 'info', message: `${symbol}: ${zeroVol} bars with zero volume.` });
}
