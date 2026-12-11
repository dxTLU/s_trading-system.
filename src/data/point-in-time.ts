import type { EconomicObservation, EconomicSeries, FinancialStatement, Timestamp } from '../core/types';

/**
 * Point-in-time helpers. Economic data is keyed by release time and financial
 * statements by filing time, so a value only becomes visible once it was public.
 */

/** Series reduced to observations released at or before `asOf`. Series with none are dropped. */
export function economicAsOf(series: readonly EconomicSeries[], asOf: Timestamp): EconomicSeries[] {
  const out: EconomicSeries[] = [];
  for (const s of series) {
    const obs = s.observations.filter((o) => o.releasedAt <= asOf);
    if (obs.length) out.push({ ...s, observations: obs });
  }
  return out;
}

/** For each reference period keep the latest known vintage. Sorted by period. */
export function latestVintages(obs: readonly EconomicObservation[]): EconomicObservation[] {
  const byPeriod = new Map<number, EconomicObservation>();
  for (const o of obs) {
    const prev = byPeriod.get(o.period);
    if (!prev || o.releasedAt > prev.releasedAt) byPeriod.set(o.period, o);
  }
  return [...byPeriod.values()].sort((a, b) => a.period - b.period);
}

/** First-release value of each period (useful for surprise studies: what the market saw on release day). */
export function firstReleases(obs: readonly EconomicObservation[]): EconomicObservation[] {
  const byPeriod = new Map<number, EconomicObservation>();
  for (const o of obs) {
    const prev = byPeriod.get(o.period);
    if (!prev || o.releasedAt < prev.releasedAt) byPeriod.set(o.period, o);
  }
  return [...byPeriod.values()].sort((a, b) => a.releasedAt - b.releasedAt);
}

export function statementsAsOf(statements: readonly FinancialStatement[], asOf: Timestamp): FinancialStatement[] {
  return statements.filter((s) => s.filedAt <= asOf);
}

/** Latest filed version of each (symbol, periodType, periodEnd), sorted by periodEnd. */
export function latestStatements(statements: readonly FinancialStatement[]): FinancialStatement[] {
  const m = new Map<string, FinancialStatement>();
  for (const s of statements) {
    const k = `${s.symbol}|${s.periodType}|${s.periodEnd}`;
    const prev = m.get(k);
    if (!prev || s.filedAt > prev.filedAt) m.set(k, s);
  }
  return [...m.values()].sort((a, b) => a.periodEnd - b.periodEnd);
}
