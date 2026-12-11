/**
 * Economic Intelligence engine (module 4). Reads released macro data only
 * (point-in-time), classifies the growth/inflation regime, summarises monetary
 * policy, and measures — empirically, on this asset's own history — how the asset
 * has reacted to surprises in each indicator. Evidence is only directional when
 * a measured historical relationship supports it.
 */
import type { Engine } from '../../core/engine';
import { ResultBuilder } from '../../core/engine';
import type { AnalysisContext, Direction, EconomicSeries, PriceBar } from '../../core/types';
import { DAY_MS, formatDate } from '../../utils/time';
import {
  classifyRegime,
  indicatorStates,
  policyState,
  regimeHistory,
  regimePerformance,
  releaseCalendar,
  releaseSensitivity,
  REGIME_SHORT,
  type CalendarEntry,
  type IndicatorState,
  type PolicyState,
  type RegimeAssessment,
  type RegimePerformanceSummary,
  type RegimePoint,
  type Sensitivity,
} from './analysis';

export * from './analysis';
export * from './catalogue';

export interface EconomicDetails {
  indicators: IndicatorState[];
  regime: RegimeAssessment;
  policy: PolicyState;
  history: RegimePoint[];
  /** This asset's release-day sensitivities (reportable ones first, by |t|). */
  sensitivities: Sensitivity[];
  regimePerformance: RegimePerformanceSummary | null;
  calendar: CalendarEntry[];
}

/** Releases within this many days can contribute surprise evidence; strength halves every 7 days. */
const SURPRISE_WINDOW_DAYS = 10;
const SURPRISE_HALF_LIFE_DAYS = 7;
const SIGNIFICANT_T = 2;
const MIN_N_FOR_EVIDENCE = 12;

const pct = (v: number, d = 2) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`;
const signed = (v: number, d = 2) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;

/** All sensitivities of one asset, strongest first. */
export function assetSensitivities(bars: readonly PriceBar[], series: readonly EconomicSeries[]): Sensitivity[] {
  return series
    .map((s) => releaseSensitivity(bars, s))
    .filter((x): x is Sensitivity => x !== null)
    .sort((a, b) => Number(b.reportable) - Number(a.reportable) || Math.abs(b.tStat || 0) - Math.abs(a.tStat || 0));
}

export const economicEngine: Engine<EconomicDetails> = {
  id: 'economic',
  name: 'Economic Intelligence',
  version: '1.0.0',
  dependsOn: [],
  run(ctx: AnalysisContext) {
    const b = new ResultBuilder<EconomicDetails>('economic', ctx);
    const empty: EconomicDetails = {
      indicators: [],
      regime: classifyRegime([]),
      policy: policyState([]),
      history: [],
      sensitivities: [],
      regimePerformance: null,
      calendar: [],
    };
    if (!ctx.economic.length) {
      b.limit('warning', 'No economic data released by the as-of date. Import macro series (Data Center) to enable this module.');
      return b.build('insufficient-data', 'No economic data available as of this date.', empty);
    }
    const asOf = ctx.asOf;
    const states = indicatorStates(ctx.economic, asOf);
    const regime = classifyRegime(states);
    const policy = policyState(states);
    const firstBar = ctx.bars[0]?.t ?? asOf;
    const earliestRelease = Math.min(...ctx.economic.map((s) => s.observations[0]?.releasedAt ?? asOf));
    const history = regimeHistory(ctx.economic, Math.max(earliestRelease, firstBar - 365 * DAY_MS), asOf);
    const sensitivities = assetSensitivities(ctx.bars, ctx.economic);
    const perf = regimePerformance(ctx.bars, history, regime.regime);
    const calendar = releaseCalendar(ctx.economic, states, asOf);
    const sym = ctx.symbol;

    // Context (non-directional): where the macro cycle stands.
    b.add({
      claim: `Macro regime: ${regime.label} — ${regime.confidence} confidence. ${regime.explanation}`,
      direction: 'neutral',
      strength: 0.2,
      method: 'Growth/inflation momentum composites',
      observedAt: Math.max(...states.map((s) => s.latest.releasedAt)),
      values: { growth: regime.growth.composite ?? NaN, inflation: regime.inflation.composite ?? NaN },
    });
    if (policy.rate !== null) {
      const parts = [`Policy rate ${policy.rate.toFixed(2)}% (${policy.stance}${policy.change6m !== null ? `, ${signed(policy.change6m)} pp over 6 months` : ''})`];
      if (policy.realRate !== null) parts.push(`real rate ${signed(policy.realRate)} pp vs headline inflation`);
      if (policy.curve !== null) parts.push(`10Y−2Y curve ${signed(policy.curve)} pp${policy.curveInverted ? ' (inverted)' : ''}`);
      b.add({ claim: `${parts.join('; ')}.`, direction: 'neutral', strength: 0.2, method: 'Policy and yield-curve summary', observedAt: policy.rateAsOf ?? undefined });
    }

    // Directional evidence 1: a recent surprise in an indicator this asset has measurably reacted to.
    for (const s of sensitivities) {
      if (!s.reportable || s.n < MIN_N_FOR_EVIDENCE || !(Math.abs(s.tStat) >= SIGNIFICANT_T)) continue;
      const st = states.find((x) => x.id === s.indicator);
      if (!st || !s.latest) continue;
      const z = s.latest.surpriseZ;
      const age = (asOf - s.latest.releasedAt) / DAY_MS;
      if (age > SURPRISE_WINDOW_DAYS || Math.abs(z) < 0.5) continue;
      const implied = s.beta * z;
      const decay = 0.5 ** (age / SURPRISE_HALF_LIFE_DAYS);
      const direction: Direction = implied > 0 ? 'bullish' : 'bearish';
      b.add({
        claim: `${st.name} released ${formatDate(s.latest.releasedAt)} was a ${signed(z, 1)}σ ${s.basis === 'consensus' ? 'surprise versus consensus' : 'change'}. On past release days ${sym} moved ${pct(s.beta)} per 1σ (t=${s.tStat.toFixed(1)}, n=${s.n}), so this release has historically been ${implied > 0 ? 'favourable' : 'unfavourable'} for it.`,
        direction,
        strength: Math.min(0.55, (Math.min(1, Math.abs(s.tStat) / 4) * Math.min(1, Math.abs(z) / 2) * decay) * 0.8 + 0.05),
        method: 'Release-day event study (OLS of reaction on standardised surprise)',
        observedAt: s.latest.releasedAt,
        values: { beta: s.beta, t: s.tStat, n: s.n, surpriseZ: z },
      });
    }

    // Directional evidence 2: policy direction × measured sensitivity to policy surprises.
    const pol = sensitivities.find((s) => s.indicator === 'POLICY_RATE');
    if (pol && pol.reportable && pol.n >= MIN_N_FOR_EVIDENCE && Math.abs(pol.tStat) >= SIGNIFICANT_T && (policy.stance === 'tightening' || policy.stance === 'easing')) {
      const sign = policy.stance === 'tightening' ? 1 : -1;
      const direction: Direction = pol.beta * sign > 0 ? 'bullish' : 'bearish';
      b.add({
        claim: `Policy is ${policy.stance}. ${sym} has historically ${pol.beta > 0 ? 'risen' : 'fallen'} on hawkish policy surprises (${pct(pol.beta)} per 1σ, t=${pol.tStat.toFixed(1)}, n=${pol.n}), which makes the current policy direction a ${direction === 'bullish' ? 'tailwind' : 'headwind'}.`,
        direction,
        strength: 0.3,
        method: 'Policy stance × release-day policy sensitivity',
        observedAt: policy.rateAsOf ?? undefined,
        values: { beta: pol.beta, t: pol.tStat, n: pol.n },
      });
    }

    // Directional evidence 3 (weak): performance in past months with the same regime label.
    if (perf && perf.currentVsOthersT !== null && regime.regime !== 'unknown' && regime.regime !== 'mixed') {
      const cur = perf.byRegime.find((r) => r.regime === regime.regime);
      if (cur && cur.months >= 6 && Math.abs(perf.currentVsOthersT) >= 1.5) {
        b.add({
          claim: `In the ${cur.months} past months labelled ${REGIME_SHORT[regime.regime]} (label known at the start of each month), ${sym} averaged ${pct(cur.meanReturn, 1)} per month versus ${pct(perf.overallMean, 1)} overall (Welch t=${perf.currentVsOthersT.toFixed(1)}).`,
          direction: perf.currentVsOthersT > 0 ? 'bullish' : 'bearish',
          strength: Math.min(0.35, 0.1 + 0.08 * Math.abs(perf.currentVsOthersT)),
          method: 'Regime-conditional monthly returns',
          values: { months: cur.months, mean: cur.meanReturn, t: perf.currentVsOthersT },
        });
      }
    }

    // Limitations
    b.limit('info', 'Sensitivities are in-sample estimates on data up to the as-of date. They describe past release-day reactions and are not validated forecasts.');
    b.limit('info', `Daily bars are assumed to close at 21:00 UTC; releases after that are matched to the next bar. Releases sharing a day (e.g. headline and core inflation) are not separated.`);
    const estimated = states.filter((s) => s.estimatedReleases > 0);
    if (estimated.length) b.limit('warning', `Release times were estimated at import for ${estimated.map((s) => s.id).join(', ')}. Point-in-time accuracy for those series depends on the estimate.`);
    if (regime.excludedStale.length) b.limit('info', `Stale indicators excluded from the regime: ${regime.excludedStale.join(', ')}.`);
    if (regime.regime === 'unknown') b.limit('warning', 'The regime cannot be classified: each axis needs at least two fresh growth or inflation indicators with enough history.');
    const small = sensitivities.filter((s) => s.reportable && s.smallSample);
    if (small.length) b.limit('info', `Small samples (n < 20) for ${small.map((s) => s.indicator).join(', ')}: treat those sensitivities with extra caution.`);
    if (ctx.bars.length < 60) b.limit('warning', `${sym} has only ${ctx.bars.length} bars; release-day sensitivities need a longer price history.`);
    const unknown = states.filter((s) => !s.spec);
    if (unknown.length) b.limit('info', `Series not in the indicator catalogue are shown but not used in the regime: ${unknown.map((s) => s.id).join(', ')}.`);

    const significant = sensitivities.filter((s) => s.reportable && Math.abs(s.tStat) >= SIGNIFICANT_T);
    const summary = `${REGIME_SHORT[regime.regime]} regime (${regime.confidence} confidence); policy ${policy.stance}. ${
      significant.length
        ? `${sym} has measurable release-day sensitivity to ${significant.slice(0, 3).map((s) => s.indicator).join(', ')}.`
        : `No statistically clear release-day sensitivity found for ${sym}.`
    }`;
    return b.build('ok', summary, { indicators: states, regime, policy, history, sensitivities, regimePerformance: perf, calendar });
  },
};
