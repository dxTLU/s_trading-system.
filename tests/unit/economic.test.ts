import { describe, expect, it } from 'vitest';
import type { AnalysisContext, EconomicObservation, EconomicSeries, PriceBar, Provenance } from '../../src/core/types';
import { importText } from '../../src/data/import-manager';
import { economicAsOf, firstReleases, latestVintages } from '../../src/data/point-in-time';
import {
  classifyRegime,
  economicEngine,
  indicatorState,
  indicatorStates,
  policyState,
  reactionBarIndex,
  regimeHistory,
  releaseSensitivity,
} from '../../src/engines/economic';
import { mulberry32, gaussian } from '../../src/utils/prng';
import { DAY_MS } from '../../src/utils/time';

const H = 3_600_000;
const prov: Provenance = { source: 'test', datasetId: 'ds_t', importedAt: 0, synthetic: false };
const month = (y: number, m: number) => Date.UTC(y, m, 1);
const series = (id: string, obs: EconomicObservation[], frequency: EconomicSeries['frequency'] = 'monthly'): EconomicSeries => ({ id, name: id, category: 'other', unit: '', frequency, observations: obs, provenance: prov });

/** Monthly series released on the 10th of the following month, values from fn(i). */
function monthly(id: string, n: number, fn: (i: number) => number, consensus?: (i: number) => number): EconomicSeries {
  const obs: EconomicObservation[] = [];
  for (let i = 0; i < n; i++) {
    const o: EconomicObservation = { period: month(2020, i), releasedAt: Date.UTC(2020, i + 1, 10, 12, 30), value: fn(i) };
    if (consensus) o.consensus = consensus(i);
    obs.push(o);
  }
  return series(id, obs);
}

describe('economic import', () => {
  it('estimates missing release dates conservatively and flags them', () => {
    const csv = ['indicator,period,value', 'CPI,2024-01-01,3.1', 'CPI,2024-02-01,3.2'].join('\n');
    const r = importText(csv, { fileName: 'cpi.csv', importedAt: 1 });
    expect(r.kind).toBe('economic');
    if (r.kind !== 'economic') return;
    const s = r.series[0]!;
    expect(s.id).toBe('CPI_YOY'); // alias resolved through the catalogue
    expect(s.observations.every((o) => o.releaseEstimated)).toBe(true);
    expect(s.observations[0]!.releasedAt).toBe(Date.UTC(2024, 0, 1) + 45 * DAY_MS);
    expect(r.report.issues.some((i) => i.severity === 'warning' && /no release date/.test(i.message))).toBe(true);
  });

  it('keeps revisions as separate vintages and rejects releases before their period', () => {
    const csv = [
      'indicator,period,released_at,value,consensus',
      'GDP,2024-01-01,2024-04-25T12:30:00Z,1.6,2.5',
      'GDP,2024-01-01,2024-05-30T12:30:00Z,1.3,',
      'GDP,2024-04-01,2024-03-01,9.9,', // released before the period started
    ].join('\n');
    const r = importText(csv, { fileName: 'gdp.csv', importedAt: 1 });
    if (r.kind !== 'economic') throw new Error('wrong kind');
    const obs = r.series[0]!.observations;
    expect(obs).toHaveLength(2);
    expect(obs[0]!.consensus).toBe(2.5);
    expect(r.report.rejected).toBe(1);
    expect(r.report.issues.some((i) => /revision/.test(i.message))).toBe(true);
  });
});

describe('point-in-time vintages', () => {
  const gdp = series('GDP_QOQ_SAAR', [
    { period: month(2024, 0), releasedAt: Date.UTC(2024, 3, 25, 12, 30), value: 1.6, consensus: 2.5 },
    { period: month(2024, 0), releasedAt: Date.UTC(2024, 4, 30, 12, 30), value: 1.3 },
  ], 'quarterly');
  it('shows the first estimate before the revision and the revision afterwards', () => {
    const before = economicAsOf([gdp], Date.UTC(2024, 4, 1));
    expect(latestVintages(before[0]!.observations)[0]!.value).toBe(1.6);
    const after = economicAsOf([gdp], Date.UTC(2024, 5, 1));
    expect(latestVintages(after[0]!.observations)[0]!.value).toBe(1.3);
    expect(firstReleases(after[0]!.observations)[0]!.value).toBe(1.6);
  });
  it('hides a series entirely before its first release', () => {
    expect(economicAsOf([gdp], Date.UTC(2024, 3, 25, 12, 0))).toHaveLength(0);
  });
});

describe('indicator state', () => {
  it('computes change, surprise, momentum and next release from cadence', () => {
    const s = monthly('CPI_YOY', 24, (i) => 2 + i * 0.1 + (i % 2 ? 0.05 : 0), (i) => 2 + i * 0.1);
    const asOf = Date.UTC(2022, 0, 11);
    const st = indicatorState(s, asOf)!;
    expect(st.latest.value).toBeCloseTo(2 + 23 * 0.1 + 0.05);
    expect(st.change).toBeCloseTo(0.1 + 0.05);
    expect(st.surprise).toBeCloseTo(0.05);
    // Momentum is the 3-month change relative to the typical size of 3-month changes (not demeaned): a steady climb is "rising".
    expect(st.trend).toBe('rising');
    expect(st.stale).toBe(false);
    // Next release extrapolated about one month after the latest.
    expect(st.nextReleaseEstimate! - st.latest.releasedAt).toBeGreaterThan(27 * DAY_MS);
    expect(st.nextReleaseEstimate! - st.latest.releasedAt).toBeLessThan(32 * DAY_MS);
  });
  it('marks a series stale when releases stop', () => {
    const s = monthly('PMI_MFG', 12, () => 50);
    expect(indicatorState(s, Date.UTC(2021, 6, 1))!.stale).toBe(true);
  });
});

describe('macro regime', () => {
  // Growth indicators accelerate in the last months, inflation indicators decelerate.
  const n = 30;
  const accel = (i: number) => (i < n - 4 ? Math.sin(i) * 0.2 : (i - (n - 5)) * 1.0);
  const decel = (i: number) => 3 + (i < n - 4 ? Math.cos(i) * 0.05 : -(i - (n - 5)) * 0.3);
  const data = [
    monthly('PMI_MFG', n, (i) => 50 + accel(i)),
    monthly('PAYROLLS', n, (i) => 150 + 40 * accel(i)),
    monthly('CPI_YOY', n, decel),
    monthly('CORE_CPI_YOY', n, (i) => decel(i) - 0.5),
  ];
  const asOf = Date.UTC(2022, 6, 11);
  it('classifies rising growth with falling inflation as goldilocks', () => {
    const r = classifyRegime(indicatorStates(data, asOf));
    expect(r.growth.direction).toBe('up');
    expect(r.inflation.direction).toBe('down');
    expect(r.regime).toBe('goldilocks');
    expect(r.growth.contributors.map((c) => c.id).sort()).toEqual(['PAYROLLS', 'PMI_MFG']);
  });
  it('refuses to classify with fewer than two indicators per axis', () => {
    expect(classifyRegime(indicatorStates([data[0]!, data[2]!], asOf)).regime).toBe('unknown');
  });
  it('builds history using only data released before each month', () => {
    const full = regimeHistory(data, Date.UTC(2021, 0, 1), asOf);
    // Truncating the data after a month must not change that month's label.
    const cut = Date.UTC(2021, 9, 1);
    const truncated = regimeHistory(economicAsOf(data, cut - 1), Date.UTC(2021, 0, 1), cut - 1);
    const fullUpTo = full.filter((h) => h.t <= cut - 1);
    expect(truncated.map((h) => h.regime)).toEqual(fullUpTo.map((h) => h.regime));
  });
});

describe('policy', () => {
  it('detects tightening, real rate and curve inversion', () => {
    const rate = series('POLICY_RATE', [0, 1, 2, 3, 4].map((k) => ({ period: Date.UTC(2023, 0, 1) + k * 49 * DAY_MS, releasedAt: Date.UTC(2023, 0, 1) + k * 49 * DAY_MS + 18 * H, value: 1 + k * 0.25 })), 'irregular');
    const cpi = monthly('CPI_YOY', 43, () => 3);
    const y10 = monthly('YIELD_10Y', 43, () => 3.5);
    const y2 = monthly('YIELD_2Y', 43, () => 4);
    const p = policyState(indicatorStates([rate, cpi, y10, y2], Date.UTC(2023, 7, 1)));
    expect(p.rate).toBe(2);
    expect(p.stance).toBe('tightening');
    expect(p.realRate).toBeCloseTo(-1);
    expect(p.curve).toBeCloseTo(-0.5);
    expect(p.curveInverted).toBe(true);
    expect(p.lastDecision?.change).toBeCloseTo(0.25);
  });
});

describe('release-day event study', () => {
  const bars: PriceBar[] = [];
  const rand = mulberry32(7);
  const days: number[] = [];
  for (let t = Date.UTC(2020, 0, 1); days.length < 900; t += DAY_MS) if (![0, 6].includes(new Date(t).getUTCDay())) days.push(t);

  it('maps releases after the assumed close to the next bar', () => {
    const b = days.slice(0, 5).map((t) => ({ t, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    const d0 = b[0]!.t;
    expect(reactionBarIndex(b, d0 + 12.5 * H)).toBe(0);
    expect(reactionBarIndex(b, d0 + 21.5 * H)).toBe(1);
  });

  it('recovers a known reaction to surprises', () => {
    // Releases on the 10th of each month at 12:30; true reaction 0.8% per unit surprise.
    const obs: EconomicObservation[] = [];
    const shock = new Map<number, number>();
    for (let i = 0; i < 40; i++) {
      const releasedAt = Date.UTC(2020, i + 1, 10, 12, 30);
      const surprise = gaussian(rand);
      obs.push({ period: month(2020, i), releasedAt, value: 2 + surprise, consensus: 2 });
      shock.set(Math.floor(releasedAt / DAY_MS) * DAY_MS, surprise);
    }
    let close = 100;
    for (const t of days) {
      const s = shock.get(t);
      // Weekend releases have no same-day bar; their reaction lands on Monday.
      close *= Math.exp(0.006 * gaussian(rand) + (s ?? 0) * 0.008);
      bars.push({ t, open: close, high: close, low: close, close, volume: 1 });
    }
    // Remove weekend releases so the truth is unambiguous.
    const s = series('CPI_YOY', obs.filter((o) => ![0, 6].includes(new Date(o.releasedAt).getUTCDay())));
    const res = releaseSensitivity(bars, s)!;
    expect(res.basis).toBe('consensus');
    expect(res.reportable).toBe(true);
    // beta is per 1σ of the surprise; the surprise σ here is ~1.
    expect(res.beta).toBeGreaterThan(0.005);
    expect(res.beta).toBeLessThan(0.011);
    expect(res.tStat).toBeGreaterThan(4);
  });
});

describe('economic engine', () => {
  const base: AnalysisContext = { asOf: Date.UTC(2022, 6, 11), symbol: 'X', bars: [], universe: new Map(), assets: new Map(), news: [], economic: [], fundamentals: [] };
  it('reports insufficient data without macro series', () => {
    const r = economicEngine.run(base, new Map());
    expect(r.status).toBe('insufficient-data');
  });
  it('produces context evidence that never post-dates the as-of time', () => {
    const data = [monthly('PMI_MFG', 30, (i) => 50 + Math.sin(i)), monthly('PAYROLLS', 30, (i) => 150 + 10 * i), monthly('CPI_YOY', 30, (i) => 3 - i * 0.02), monthly('CORE_CPI_YOY', 30, () => 2.5)];
    const ctx = { ...base, economic: economicAsOf(data, base.asOf) };
    const r = economicEngine.run(ctx, new Map());
    expect(r.status).toBe('ok');
    expect(r.evidence.length).toBeGreaterThan(0);
    expect(r.evidence.every((e) => e.observedAt <= base.asOf)).toBe(true);
    expect(r.limitations.some((l) => /in-sample/.test(l.message))).toBe(true);
  });
});
