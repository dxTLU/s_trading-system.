/**
 * SYNTHETIC macro data for the demo market. Fictional economy: latent growth and
 * inflation processes drive monthly/quarterly releases with consensus forecasts,
 * a central bank reacting to both, and GDP revisions (later vintages).
 * Surprises are returned so the price generator can make markets react to them.
 */
import type { EconomicObservation, EconomicSeries, Provenance } from '../../core/types';
import { gaussian } from '../../utils/prng';
import { lookupIndicator } from '../../engines/economic/catalogue';
import { DAY_MS } from '../../utils/time';

export type Regime = 'calm' | 'sideways' | 'stressed';

export interface MacroRelease {
  indicator: string;
  releasedAt: number;
  /** Standardised surprise (actual − consensus) / typical forecast error. */
  surpriseZ: number;
  headline: string;
}

export interface MacroResult {
  series: EconomicSeries[];
  releases: MacroRelease[];
  /** Latent monthly state (month start, growth factor, inflation). Generator-internal truth. */
  latent: { t: number; g: number; pi: number }[];
}

const H = 3_600_000;
const monthStart = (y: number, m: number) => Date.UTC(y, m, 1);

/** Roll a timestamp forward to a weekday, keeping the time of day. */
function weekday(t: number): number {
  let x = t;
  while ([0, 6].includes(new Date(x).getUTCDay())) x += DAY_MS;
  return x;
}

/** n-th weekday (0=Sun…6=Sat) of a month, e.g. first Friday. */
function nthWeekday(y: number, m: number, dow: number, nth: number): number {
  let t = Date.UTC(y, m, 1);
  while (new Date(t).getUTCDay() !== dow) t += DAY_MS;
  return t + (nth - 1) * 7 * DAY_MS;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

export function generateMacro(
  rand: () => number,
  monthRegime: (t: number) => Regime,
  fromYear: number,
  endTime: number,
  provenance: Provenance,
): MacroResult {
  const n = () => gaussian(rand);
  const obs: Record<string, EconomicObservation[]> = {};
  const releases: MacroRelease[] = [];
  const push = (id: string, o: EconomicObservation) => {
    if (o.releasedAt > endTime) return;
    (obs[id] ??= []).push(o);
  };
  const release = (r: MacroRelease) => {
    if (r.releasedAt <= endTime) releases.push(r);
  };

  // Latent monthly state.
  let g = 0.3;
  let pi = 3.6;
  let oil = 72;
  let unemp = 4.2;
  let prevCpi = pi;
  let prevPmi = 51;
  let rate = 1.0;
  const rateHistory: { t: number; rate: number }[] = [];
  const monthly: { t: number; g: number; pi: number }[] = [];
  const regimeMean: Record<Regime, number> = { calm: 0.6, sideways: 0, stressed: -1.1 };
  const endDate = new Date(endTime);
  const months = (endDate.getUTCFullYear() - fromYear) * 12 + endDate.getUTCMonth() + 1;

  for (let m = 0; m < months; m++) {
    const y = fromYear + Math.floor(m / 12);
    const mo = m % 12;
    const t = monthStart(y, mo);
    const reg = monthRegime(t);
    g = 0.7 * g + 0.3 * regimeMean[reg] + 0.35 * n();
    const piBar = 2.4 + 2.2 * Math.exp(-m / 20);
    pi = pi + 0.12 * (piBar - pi) + 0.08 * g + 0.12 * n();
    oil = oil * Math.exp(0.012 * g + 0.07 * n());
    monthly.push({ t, g, pi });
    const ny = mo === 11 ? y + 1 : y;
    const nm = (mo + 1) % 12;

    // CPI and core CPI: ~12th of next month, 12:30 UTC.
    const cpiAt = weekday(Date.UTC(ny, nm, 11)) + 12.5 * H;
    const cpi = r1(pi + 0.12 * n());
    const cpiCons = r1(prevCpi + 0.6 * (pi - prevCpi) + 0.08 * n());
    push('CPI_YOY', { period: t, releasedAt: cpiAt, value: cpi, consensus: cpiCons });
    const cpiZ = (cpi - cpiCons) / 0.15;
    release({
      indicator: 'CPI_YOY',
      releasedAt: cpiAt,
      surpriseZ: cpiZ,
      headline:
        cpi > cpiCons
          ? `Inflation rises to ${cpi.toFixed(1)}%, hotter-than-expected (forecast ${cpiCons.toFixed(1)}%)`
          : cpi < cpiCons
            ? `Inflation cools to ${cpi.toFixed(1)}%, below the ${cpiCons.toFixed(1)}% forecast`
            : `Inflation at ${cpi.toFixed(1)}%, in line with forecasts`,
    });
    const core = r1(0.65 * pi + 0.35 * 2.8 + 0.08 * n());
    push('CORE_CPI_YOY', { period: t, releasedAt: cpiAt, value: core, consensus: r1(core + 0.08 * n()) });
    prevCpi = cpi;

    // PMI: first business day of next month, 14:00 UTC.
    const pmiAt = weekday(Date.UTC(ny, nm, 1)) + 14 * H;
    const pmi = r1(50 + 3.2 * g + 0.8 * n());
    const pmiCons = r1(prevPmi + 0.5 * (50 + 3.2 * g - prevPmi) + 0.6 * n());
    push('PMI_MFG', { period: t, releasedAt: pmiAt, value: pmi, consensus: pmiCons });
    release({
      indicator: 'PMI_MFG',
      releasedAt: pmiAt,
      surpriseZ: (pmi - pmiCons) / 1.0,
      headline: pmi < 50 ? `Manufacturing PMI at ${pmi.toFixed(1)}, signalling contraction` : `Manufacturing PMI at ${pmi.toFixed(1)}, factory activity expands`,
    });
    prevPmi = pmi;

    // Labour: first Friday of next month, 12:30 UTC.
    const jobsAt = nthWeekday(ny, nm, 5, 1) + 12.5 * H;
    unemp = Math.max(3, Math.min(9, unemp - 0.06 * g + 0.05 * n()));
    const ur = r1(unemp);
    push('UNEMPLOYMENT', { period: t, releasedAt: jobsAt, value: ur, consensus: r1(unemp + 0.06 * n()) });
    const jobs = Math.round(150 + 120 * g + 60 * n());
    const jobsCons = Math.round(150 + 90 * g + 30 * n());
    push('PAYROLLS', { period: t, releasedAt: jobsAt, value: jobs, consensus: jobsCons });
    release({
      indicator: 'PAYROLLS',
      releasedAt: jobsAt,
      surpriseZ: (jobs - jobsCons) / 65,
      headline: jobs >= jobsCons ? `Employers add ${jobs}k jobs, beating expectations; unemployment ${ur.toFixed(1)}%` : `Hiring slows: ${jobs}k jobs added, missing expectations; unemployment ${ur.toFixed(1)}%`,
    });

    // Consumer confidence: ~26th of the same month, 14:00 UTC.
    const ccAt = weekday(Date.UTC(y, mo, 26)) + 14 * H;
    const cc = r1(100 + 6 * g - 2.5 * (pi - 2.5) + 2 * n());
    push('CONSUMER_CONFIDENCE', { period: t, releasedAt: ccAt, value: cc, consensus: r1(cc + 2 * n()) });

    // Oil (monthly average) and yields (monthly average): 2nd business day of next month, after the close.
    const lateAt = weekday(Date.UTC(ny, nm, 2)) + 21.5 * H;
    push('OIL', { period: t, releasedAt: lateAt, value: r2(oil) });
    const target = 2 + 1.5 * (pi - 2.5) + 0.5 * g;
    push('YIELD_2Y', { period: t, releasedAt: lateAt, value: r2(rate + 0.4 * (target - rate) + 0.1 * n()) });
    push('YIELD_10Y', { period: t, releasedAt: lateAt, value: r2(0.55 * rate + 0.45 * 3.6 + 0.25 + 0.15 * n()) });

    // GDP: quarterly, advance estimate ~28 days after quarter end, revised a month later.
    if (mo % 3 === 2) {
      const qStart = monthStart(y, mo - 2);
      const qg = monthly.slice(-3).reduce((a, x) => a + x.g, 0) / 3;
      const adv = r1(1.9 + 1.6 * qg + 0.4 * n());
      const cons = r1(adv + 0.5 * n());
      const advAt = weekday(Date.UTC(ny, nm, 28)) + 12.5 * H;
      push('GDP_QOQ_SAAR', { period: qStart, releasedAt: advAt, value: adv, consensus: cons });
      push('GDP_QOQ_SAAR', { period: qStart, releasedAt: weekday(advAt + 30 * DAY_MS), value: r1(adv + 0.3 * n()) });
      release({ indicator: 'GDP_QOQ_SAAR', releasedAt: advAt, surpriseZ: (adv - cons) / 0.5, headline: adv >= 0 ? `GDP grows at ${adv.toFixed(1)}% annualised pace${adv > cons ? ', beating forecasts' : ''}` : `Economy contracts at ${Math.abs(adv).toFixed(1)}% annualised pace` });
    }
  }

  // Central bank: a meeting every 7 weeks (Wednesdays), 18:00 UTC.
  for (let t = Date.UTC(fromYear, 0, 27); t <= endTime; t += 49 * DAY_MS) {
    const known = monthly.filter((x) => x.t < t - 20 * DAY_MS);
    const last = known[known.length - 1];
    if (!last) continue;
    const target = Math.max(0.25, 2 + 1.5 * (last.pi - 2.5) + 0.5 * last.g);
    const gap = target - rate;
    const expectedMove = Math.abs(gap) < 0.25 ? 0 : Math.sign(gap) * (Math.abs(gap) > 1 ? 0.5 : 0.25);
    let move = expectedMove;
    if (rand() < 0.15) move += rand() < 0.5 ? 0.25 : -0.25;
    const at = t + 18 * H;
    const expected = r2(rate + expectedMove);
    rate = Math.max(0.25, r2(rate + move));
    push('POLICY_RATE', { period: t, releasedAt: at, value: rate, consensus: expected });
    rateHistory.push({ t, rate });
    const z = (rate - expected) / 0.25;
    release({
      indicator: 'POLICY_RATE',
      releasedAt: at,
      surpriseZ: z,
      headline:
        move > 0
          ? `Central bank raises interest rates by ${Math.round(move * 100)} basis points to ${rate.toFixed(2)}%${z > 0 ? ', a larger-than-expected hike' : ''}`
          : move < 0
            ? `Central bank cuts interest rates by ${Math.round(-move * 100)} basis points to ${rate.toFixed(2)}%${z < 0 ? ', a surprise cut' : ''}`
            : `Central bank holds rates steady at ${rate.toFixed(2)}%${z !== 0 ? ', surprising markets' : ''}`,
    });
  }

  const series: EconomicSeries[] = Object.entries(obs).map(([id, o]) => {
    const spec = lookupIndicator(id);
    return {
      id,
      name: spec?.name ?? id,
      category: spec?.category ?? 'other',
      unit: spec?.unit ?? '',
      frequency: id === 'POLICY_RATE' ? 'irregular' : id === 'GDP_QOQ_SAAR' ? 'quarterly' : 'monthly',
      region: 'Demo economy',
      observations: o.sort((a, b) => a.period - b.period || a.releasedAt - b.releasedAt),
      provenance,
    };
  });
  releases.sort((a, b) => a.releasedAt - b.releasedAt);
  return { series, releases, latent: monthly };
}
