/**
 * Economic analysis primitives. Everything here works on point-in-time data:
 * callers pass series already reduced to what had been released by the as-of
 * time, and every function only looks backwards from the timestamps it is given.
 */
import type { EconomicObservation, EconomicSeries, Frequency, PriceBar, Timestamp } from '../../core/types';
import { economicAsOf, firstReleases, latestVintages } from '../../data/point-in-time';
import { linearRegression } from '../../analytics/statistics/correlation';
import { mean, median, stdev } from '../../analytics/statistics/descriptive';
import { DAY_MS } from '../../utils/time';
import { lookupIndicator, type IndicatorSpec } from './catalogue';

// ---------------------------------------------------------------------------
// Indicator state

export type Trend = 'rising' | 'falling' | 'flat';

export interface IndicatorState {
  id: string;
  name: string;
  category: string;
  unit: string;
  frequency: Frequency;
  region?: string;
  /** Catalogue entry, when APEX knows how to interpret the series. */
  spec?: IndicatorSpec;
  latest: EconomicObservation;
  /** Value of the previous reference period (latest vintage). */
  previous: number | null;
  change: number | null;
  /** Change versus roughly one year earlier (same reference period a year back). */
  changeYear: number | null;
  /** Latest value as a z-score against the series' own released history (needs 12 points). */
  zScore: number | null;
  /** Change over the momentum horizon, divided by the typical change over that horizon. */
  momentumZ: number | null;
  momentumHorizonDays: number;
  trend: Trend | null;
  /** Latest first release minus its consensus, when a consensus exists. */
  surprise: number | null;
  /** Surprise divided by the standard deviation of past surprises (needs 6). */
  surpriseZ: number | null;
  daysSinceRelease: number;
  /** Older than about twice the usual publication interval. */
  stale: boolean;
  /** Next release, extrapolated from the release cadence (an estimate, never a schedule). */
  nextReleaseEstimate: number | null;
  /** True when the cadence-based estimate had to be rolled past `asOf` (release looks overdue). */
  nextReleaseOverdue: boolean;
  /** Reference periods that have been revised (more than one vintage known). */
  revisedPeriods: number;
  /** Observations whose release time was estimated at import. */
  estimatedReleases: number;
  /** Latest-vintage history, oldest first. */
  history: { period: Timestamp; value: number }[];
}

export function momentumHorizonDays(f: Frequency): number {
  if (f === 'quarterly') return 182;
  if (f === 'annual') return 365;
  if (f === 'irregular') return 182;
  return 91;
}

function maxAgeDays(f: Frequency): number {
  switch (f) {
    case 'daily':
      return 14;
    case 'weekly':
      return 30;
    case 'monthly':
      return 75;
    case 'quarterly':
      return 200;
    case 'annual':
      return 500;
    default:
      return 180;
  }
}

/** Value of the latest observation whose period is at least `days` before `period`. */
function valueBefore(hist: readonly { period: number; value: number }[], period: number, days: number): number | null {
  const cutoff = period - (days - 5) * DAY_MS;
  for (let i = hist.length - 1; i >= 0; i--) {
    const h = hist[i] as { period: number; value: number };
    if (h.period <= cutoff) return h.value;
  }
  return null;
}

export function indicatorState(s: EconomicSeries, asOf: Timestamp): IndicatorState | null {
  const obs = s.observations.filter((o) => o.releasedAt <= asOf);
  if (!obs.length) return null;
  const vintages = latestVintages(obs);
  const history = vintages.map((o) => ({ period: o.period, value: o.value }));
  const latest = vintages[vintages.length - 1] as EconomicObservation;
  const prev = vintages[vintages.length - 2];
  const spec = lookupIndicator(s.id);
  const horizon = momentumHorizonDays(s.frequency);

  const values = history.map((h) => h.value);
  const zScore = values.length >= 12 && stdev(values) > 0 ? (latest.value - mean(values)) / stdev(values) : null;

  const changes: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const h = history[i] as { period: number; value: number };
    const v = valueBefore(history.slice(0, i), h.period, horizon);
    if (v !== null) changes.push(h.value - v);
  }
  const lastChange = valueBefore(history.slice(0, -1), latest.period, horizon);
  const momentumRaw = lastChange === null ? null : latest.value - lastChange;
  const sd = changes.length >= 8 ? stdev(changes) : NaN;
  const momentumZ = momentumRaw === null ? null : sd > 0 ? momentumRaw / sd : momentumRaw === 0 ? 0 : null;
  const trend: Trend | null = momentumZ === null ? null : momentumZ > 0.5 ? 'rising' : momentumZ < -0.5 ? 'falling' : 'flat';

  // Surprises are judged on first releases: that is what the market saw on the day.
  const firsts = firstReleases(obs);
  const surprises = firsts.filter((o) => o.consensus !== undefined).map((o) => o.value - (o.consensus as number));
  const lastFirst = firsts[firsts.length - 1] as EconomicObservation;
  const surprise = lastFirst.consensus !== undefined ? lastFirst.value - lastFirst.consensus : null;
  const sSd = surprises.length >= 6 ? stdev(surprises.slice(0, -1)) : NaN;
  const surpriseZ = surprise === null ? null : sSd > 0 ? surprise / sSd : null;

  const releaseTimes = [...new Set(firsts.map((o) => o.releasedAt))].sort((a, b) => a - b);
  const latestRelease = obs.reduce((m, o) => Math.max(m, o.releasedAt), -Infinity);
  let nextReleaseEstimate: number | null = null;
  let nextReleaseOverdue = false;
  if (releaseTimes.length >= 4) {
    const gaps = releaseTimes.slice(-7).slice(1).map((t, i) => t - (releaseTimes.slice(-7)[i] as number));
    // Whole days, so the estimate keeps the series' usual time of day.
    const cadence = Math.max(1, Math.round(median(gaps) / DAY_MS)) * DAY_MS;
    if (cadence > 0) {
      let next = (releaseTimes[releaseTimes.length - 1] as number) + cadence;
      for (let k = 0; k < 3 && next <= asOf; k++) {
        next += cadence;
        nextReleaseOverdue = true;
      }
      nextReleaseEstimate = next > asOf ? next : null;
    }
  }
  const periods = new Map<number, number>();
  for (const o of obs) periods.set(o.period, (periods.get(o.period) ?? 0) + 1);
  const daysSinceRelease = (asOf - latestRelease) / DAY_MS;

  const state: IndicatorState = {
    id: s.id,
    name: s.name,
    category: s.category,
    unit: s.unit,
    frequency: s.frequency,
    latest,
    previous: prev ? prev.value : null,
    change: prev ? latest.value - prev.value : null,
    changeYear: (() => {
      const v = valueBefore(history.slice(0, -1), latest.period, 365);
      return v === null ? null : latest.value - v;
    })(),
    zScore,
    momentumZ,
    momentumHorizonDays: horizon,
    trend,
    surprise,
    surpriseZ,
    daysSinceRelease,
    stale: daysSinceRelease > maxAgeDays(s.frequency),
    nextReleaseEstimate,
    nextReleaseOverdue,
    revisedPeriods: [...periods.values()].filter((c) => c > 1).length,
    estimatedReleases: obs.filter((o) => o.releaseEstimated).length,
    history,
  };
  if (s.region) state.region = s.region;
  if (spec) state.spec = spec;
  return state;
}

export function indicatorStates(series: readonly EconomicSeries[], asOf: Timestamp): IndicatorState[] {
  return series.map((s) => indicatorState(s, asOf)).filter((x): x is IndicatorState => x !== null);
}

// ---------------------------------------------------------------------------
// Macro regime

export type MacroRegime = 'goldilocks' | 'reflation' | 'stagflation' | 'disinflation' | 'mixed' | 'unknown';

export const REGIME_LABEL: Record<MacroRegime, string> = {
  goldilocks: 'Goldilocks (growth up, inflation down)',
  reflation: 'Reflation (growth up, inflation up)',
  stagflation: 'Stagflationary (growth down, inflation up)',
  disinflation: 'Disinflationary slowdown (growth down, inflation down)',
  mixed: 'Mixed / transitioning',
  unknown: 'Unknown (not enough macro data)',
};

export const REGIME_SHORT: Record<MacroRegime, string> = {
  goldilocks: 'Goldilocks',
  reflation: 'Reflation',
  stagflation: 'Stagflationary',
  disinflation: 'Disinflationary slowdown',
  mixed: 'Mixed',
  unknown: 'Unknown',
};

export interface Contribution {
  id: string;
  name: string;
  weight: number;
  momentumZ: number;
  /** weight × momentumZ, the signed contribution to the composite. */
  contribution: number;
}

export interface AxisAssessment {
  composite: number | null;
  direction: 'up' | 'down' | 'flat' | 'unknown';
  contributors: Contribution[];
  /** Share of contributors pointing the same way as the composite (0..1). */
  agreement: number;
}

export interface RegimeAssessment {
  regime: MacroRegime;
  label: string;
  growth: AxisAssessment;
  inflation: AxisAssessment;
  /** Heuristic confidence label, not a probability. */
  confidence: 'low' | 'moderate' | 'high' | 'none';
  excludedStale: string[];
  explanation: string;
}

/** A composite needs at least this many fresh indicators. */
const MIN_AXIS_INDICATORS = 2;
export const AXIS_THRESHOLD = 0.25;

function axis(states: readonly IndicatorState[], key: 'growth' | 'inflation'): AxisAssessment {
  const contributors: Contribution[] = [];
  for (const s of states) {
    const w = s.spec?.[key] ?? 0;
    if (!w || s.stale || s.momentumZ === null) continue;
    const m = Math.max(-3, Math.min(3, s.momentumZ));
    contributors.push({ id: s.id, name: s.name, weight: w, momentumZ: m, contribution: w * m });
  }
  if (contributors.length < MIN_AXIS_INDICATORS) return { composite: null, direction: 'unknown', contributors, agreement: 0 };
  const totalW = contributors.reduce((a, c) => a + Math.abs(c.weight), 0);
  const composite = contributors.reduce((a, c) => a + c.contribution, 0) / totalW;
  const direction = composite >= AXIS_THRESHOLD ? 'up' : composite <= -AXIS_THRESHOLD ? 'down' : 'flat';
  const agreeing = contributors.filter((c) => Math.sign(c.contribution) === Math.sign(composite) && c.contribution !== 0);
  return { composite, direction, contributors, agreement: agreeing.length / contributors.length };
}

export function classifyRegime(states: readonly IndicatorState[]): RegimeAssessment {
  const growth = axis(states, 'growth');
  const inflation = axis(states, 'inflation');
  const excludedStale = states.filter((s) => s.stale && ((s.spec?.growth ?? 0) !== 0 || (s.spec?.inflation ?? 0) !== 0)).map((s) => s.id);
  let regime: MacroRegime;
  if (growth.direction === 'unknown' || inflation.direction === 'unknown') regime = 'unknown';
  else if (growth.direction === 'flat' || inflation.direction === 'flat') regime = 'mixed';
  else if (growth.direction === 'up') regime = inflation.direction === 'down' ? 'goldilocks' : 'reflation';
  else regime = inflation.direction === 'up' ? 'stagflation' : 'disinflation';

  let confidence: RegimeAssessment['confidence'] = 'none';
  if (regime !== 'unknown') {
    const strength = Math.min(Math.abs(growth.composite as number), Math.abs(inflation.composite as number));
    const score = Math.min(growth.agreement, inflation.agreement) * Math.min(1, strength / 0.75);
    confidence = regime === 'mixed' || score < 0.35 ? 'low' : score < 0.65 ? 'moderate' : 'high';
  }
  const fmt = (a: AxisAssessment, name: string) =>
    a.composite === null
      ? `${name}: fewer than ${MIN_AXIS_INDICATORS} fresh indicators`
      : `${name} momentum ${a.composite >= 0 ? '+' : ''}${a.composite.toFixed(2)} (${a.direction}, ${a.contributors.length} indicators, ${(a.agreement * 100).toFixed(0)}% agree)`;
  return {
    regime,
    label: REGIME_LABEL[regime],
    growth,
    inflation,
    confidence,
    excludedStale,
    explanation: `${fmt(growth, 'Growth')}; ${fmt(inflation, 'inflation')}. The regime describes the direction of change, not the level.`,
  };
}

// ---------------------------------------------------------------------------
// Monetary policy and rates

export interface PolicyState {
  rate: number | null;
  rateAsOf: Timestamp | null;
  change6m: number | null;
  stance: 'tightening' | 'easing' | 'on hold' | 'unknown';
  /** Policy rate minus latest headline inflation. */
  realRate: number | null;
  /** 10-year minus 2-year yield. */
  curve: number | null;
  curveInverted: boolean | null;
  lastDecision: { at: Timestamp; change: number; expected: number | null } | null;
}

export function policyState(states: readonly IndicatorState[]): PolicyState {
  const by = (id: string) => states.find((s) => s.id === id || s.spec?.id === id);
  const policy = by('POLICY_RATE');
  const cpi = by('CPI_YOY');
  const y10 = by('YIELD_10Y');
  const y2 = by('YIELD_2Y');
  const out: PolicyState = { rate: null, rateAsOf: null, change6m: null, stance: 'unknown', realRate: null, curve: null, curveInverted: null, lastDecision: null };
  if (policy) {
    out.rate = policy.latest.value;
    out.rateAsOf = policy.latest.releasedAt;
    const before = valueBefore(policy.history.slice(0, -1), policy.latest.period, 182);
    if (before !== null) {
      out.change6m = policy.latest.value - before;
      out.stance = out.change6m >= 0.25 ? 'tightening' : out.change6m <= -0.25 ? 'easing' : 'on hold';
    }
    if (policy.previous !== null) {
      out.lastDecision = {
        at: policy.latest.releasedAt,
        change: policy.latest.value - policy.previous,
        expected: policy.latest.consensus !== undefined ? policy.latest.consensus - policy.previous : null,
      };
    }
    if (cpi && !cpi.stale) out.realRate = policy.latest.value - cpi.latest.value;
  }
  if (y10 && y2) {
    out.curve = y10.latest.value - y2.latest.value;
    out.curveInverted = out.curve < 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Point-in-time regime history

export interface RegimePoint {
  /** Month start; the label uses only data released before this time. */
  t: Timestamp;
  regime: MacroRegime;
  growth: number | null;
  inflation: number | null;
}

/** Regime as it could have been assessed at the start of each month between `from` and `asOf`. */
export function regimeHistory(series: readonly EconomicSeries[], from: Timestamp, asOf: Timestamp): RegimePoint[] {
  const out: RegimePoint[] = [];
  const d = new Date(from);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  while (t <= asOf) {
    const cut = t - 1;
    const r = classifyRegime(indicatorStates(economicAsOf(series, cut), cut));
    out.push({ t, regime: r.regime, growth: r.growth.composite, inflation: r.inflation.composite });
    const n = new Date(t);
    t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Release-day event study

/** Daily bars are assumed to close at 21:00 UTC; later releases are first reflected in the next bar. */
export const ASSUMED_CLOSE_HOUR_UTC = 21;

export interface ReleaseReaction {
  releasedAt: Timestamp;
  period: Timestamp;
  barT: Timestamp;
  /** Standardised surprise used as the regressor. */
  surpriseZ: number;
  /** Log return of the bar that first reflects the release. */
  reaction: number;
}

export interface Sensitivity {
  indicator: string;
  name: string;
  /** What counted as the surprise: actual − consensus, or change versus the previous release. */
  basis: 'consensus' | 'change';
  n: number;
  /** Log return per one standard deviation of surprise. */
  beta: number;
  tStat: number;
  r2: number;
  /** Reported only when n ≥ MIN_SENSITIVITY_N. */
  reportable: boolean;
  smallSample: boolean;
  reactions: ReleaseReaction[];
  /** The most recent release in the sample, standardised like the regressor (it may not have a reaction bar yet). */
  latest: { releasedAt: Timestamp; surpriseZ: number } | null;
}

export const MIN_SENSITIVITY_N = 8;
export const SMALL_SAMPLE_N = 20;

/** Index of the first bar that reflects information released at `t`, or -1. */
export function reactionBarIndex(bars: readonly PriceBar[], t: Timestamp): number {
  const closeOffset = ASSUMED_CLOSE_HOUR_UTC * 3_600_000;
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid] as PriceBar).t + closeOffset >= t) hi = mid;
    else lo = mid + 1;
  }
  if (lo >= bars.length) return -1;
  // A long data gap means the reaction cannot be isolated.
  if ((bars[lo] as PriceBar).t - t > 5 * DAY_MS) return -1;
  return lo;
}

export function releaseSensitivity(bars: readonly PriceBar[], series: EconomicSeries): Sensitivity | null {
  if (bars.length < 30) return null;
  const firsts = firstReleases(series.observations).filter((o) => o.releasedAt >= (bars[0] as PriceBar).t && o.releasedAt <= (bars[bars.length - 1] as PriceBar).t + DAY_MS);
  if (firsts.length < 3) return null;
  const withCons = firsts.filter((o) => o.consensus !== undefined).length;
  const basis: Sensitivity['basis'] = withCons / firsts.length >= 0.7 ? 'consensus' : 'change';
  const all = firstReleases(series.observations);
  const raw: { o: EconomicObservation; x: number }[] = [];
  for (const o of firsts) {
    if (basis === 'consensus') {
      if (o.consensus !== undefined) raw.push({ o, x: o.value - o.consensus });
    } else {
      // Previous period's value as it was known just before this release.
      const prior = all.filter((p) => p.period < o.period && p.releasedAt < o.releasedAt);
      const p = prior[prior.length - 1];
      if (p) raw.push({ o, x: o.value - p.value });
    }
  }
  const sd = stdev(raw.map((r) => r.x));
  if (!(sd > 0)) return null;
  const lastRaw = raw[raw.length - 1];
  const reactions: ReleaseReaction[] = [];
  for (const r of raw) {
    const i = reactionBarIndex(bars, r.o.releasedAt);
    if (i < 1) continue;
    const b = bars[i] as PriceBar;
    const p = bars[i - 1] as PriceBar;
    if (!(b.close > 0 && p.close > 0)) continue;
    reactions.push({ releasedAt: r.o.releasedAt, period: r.o.period, barT: b.t, surpriseZ: r.x / sd, reaction: Math.log(b.close / p.close) });
  }
  const fit = linearRegression(
    reactions.map((r) => r.surpriseZ),
    reactions.map((r) => r.reaction),
  );
  const n = reactions.length;
  return {
    indicator: series.id,
    name: series.name,
    basis,
    n,
    beta: fit.slope,
    tStat: fit.tStat,
    r2: fit.r2,
    reportable: n >= MIN_SENSITIVITY_N && Number.isFinite(fit.slope),
    smallSample: n < SMALL_SAMPLE_N,
    reactions,
    latest: lastRaw ? { releasedAt: lastRaw.o.releasedAt, surpriseZ: lastRaw.x / sd } : null,
  };
}

// ---------------------------------------------------------------------------
// Regime-conditional performance

export interface RegimePerformance {
  regime: MacroRegime;
  months: number;
  meanReturn: number;
  stdev: number;
}

export interface RegimePerformanceSummary {
  byRegime: RegimePerformance[];
  overallMean: number;
  months: number;
  current: MacroRegime;
  /** Welch t-statistic: current-regime months versus all other months. */
  currentVsOthersT: number | null;
}

/**
 * Monthly returns grouped by the regime label known at the start of each month.
 * The label never uses data released after the month began.
 */
export function regimePerformance(bars: readonly PriceBar[], history: readonly RegimePoint[], current: MacroRegime): RegimePerformanceSummary | null {
  if (bars.length < 60 || history.length < 6) return null;
  const closeAt = (t: number): number | null => {
    let lo = 0;
    let hi = bars.length - 1;
    if ((bars[0] as PriceBar).t > t) return null;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((bars[mid] as PriceBar).t <= t) lo = mid;
      else hi = mid - 1;
    }
    return (bars[lo] as PriceBar).close;
  };
  const lastT = (bars[bars.length - 1] as PriceBar).t;
  const rows: { regime: MacroRegime; r: number }[] = [];
  for (let i = 0; i < history.length - 1; i++) {
    const h = history[i] as RegimePoint;
    const next = (history[i + 1] as RegimePoint).t;
    if (next - 1 > lastT) break;
    const a = closeAt(h.t - 1);
    const b = closeAt(next - 1);
    if (a === null || b === null || !(a > 0 && b > 0)) continue;
    rows.push({ regime: h.regime, r: Math.log(b / a) });
  }
  if (rows.length < 6) return null;
  const groups = new Map<MacroRegime, number[]>();
  for (const r of rows) groups.set(r.regime, [...(groups.get(r.regime) ?? []), r.r]);
  const byRegime = [...groups.entries()].map(([regime, rs]) => ({ regime, months: rs.length, meanReturn: mean(rs), stdev: rs.length > 1 ? stdev(rs) : NaN }));
  const cur = rows.filter((r) => r.regime === current).map((r) => r.r);
  const oth = rows.filter((r) => r.regime !== current).map((r) => r.r);
  let t: number | null = null;
  if (cur.length >= 3 && oth.length >= 3) {
    const se = Math.sqrt(stdev(cur) ** 2 / cur.length + stdev(oth) ** 2 / oth.length);
    t = se > 0 ? (mean(cur) - mean(oth)) / se : null;
  }
  return { byRegime: byRegime.sort((x, y) => y.months - x.months), overallMean: mean(rows.map((r) => r.r)), months: rows.length, current, currentVsOthersT: t };
}

// ---------------------------------------------------------------------------
// Release calendar

export interface CalendarEntry {
  id: string;
  name: string;
  at: Timestamp;
  kind: 'released' | 'estimated-next';
  value?: number;
  consensus?: number;
  surpriseZ?: number | null;
  releaseEstimated?: boolean;
  overdue?: boolean;
}

export function releaseCalendar(series: readonly EconomicSeries[], states: readonly IndicatorState[], asOf: Timestamp, lookbackDays = 30): CalendarEntry[] {
  const out: CalendarEntry[] = [];
  const from = asOf - lookbackDays * DAY_MS;
  for (const s of series) {
    const all = firstReleases(s.observations.filter((o) => o.releasedAt <= asOf));
    const surprises = all.filter((o) => o.consensus !== undefined).map((o) => o.value - (o.consensus as number));
    const sd = surprises.length >= 6 ? stdev(surprises) : NaN;
    for (const o of all) {
      if (o.releasedAt < from) continue;
      const e: CalendarEntry = { id: s.id, name: s.name, at: o.releasedAt, kind: 'released', value: o.value };
      if (o.consensus !== undefined) {
        e.consensus = o.consensus;
        e.surpriseZ = sd > 0 ? (o.value - o.consensus) / sd : null;
      }
      if (o.releaseEstimated) e.releaseEstimated = true;
      out.push(e);
    }
  }
  for (const st of states) {
    if (st.nextReleaseEstimate !== null) out.push({ id: st.id, name: st.name, at: st.nextReleaseEstimate, kind: 'estimated-next', overdue: st.nextReleaseOverdue });
  }
  return out.sort((a, b) => a.at - b.at);
}
