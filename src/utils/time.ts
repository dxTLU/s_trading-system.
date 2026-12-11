import type { Timestamp } from '../core/types';

export const DAY_MS = 86_400_000;

/**
 * Parse a date/time string into UTC epoch ms.
 * Accepts ISO 8601 (YYYY-MM-DD, YYYY-MM-DDTHH:mm[:ss][Z|±hh:mm]), YYYY/MM/DD,
 * and numeric epoch seconds/milliseconds. Bare dates are interpreted as UTC midnight.
 * Returns null when the value cannot be parsed unambiguously.
 */
export function parseTimestamp(raw: unknown): Timestamp | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? normaliseEpoch(raw) : null;
  const s = String(raw).trim();
  if (s === '') return null;
  if (/^\d{9,13}$/.test(s)) return normaliseEpoch(Number(s));
  const dateOnly = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    const t = Date.UTC(Number(y), Number(m) - 1, Number(d));
    const check = new Date(t);
    if (check.getUTCMonth() !== Number(m) - 1 || check.getUTCDate() !== Number(d)) return null;
    return t;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) {
    // Treat timestamps without an explicit zone as UTC so results do not depend on the viewer's locale.
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(s);
    const t = Date.parse((hasZone ? s : `${s}Z`).replace(' ', 'T'));
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function normaliseEpoch(n: number): Timestamp {
  // Values below 1e11 are assumed to be seconds.
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

export function formatDate(t: Timestamp): string {
  return new Date(t).toISOString().slice(0, 10);
}

export function formatDateTime(t: Timestamp): string {
  return new Date(t).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
}

export function daysBetween(a: Timestamp, b: Timestamp): number {
  return Math.abs(b - a) / DAY_MS;
}
