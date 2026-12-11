/**
 * SYNTHETIC DEMO DATA GENERATOR
 *
 * Produces a deterministic, entirely fictional market (companies, prices, news,
 * outlets, macro releases, financial statements) so that APEX can be explored
 * before the user imports real data. Every record is tagged
 * `provenance.synthetic = true` and the UI labels it as synthetic wherever it is
 * shown. None of it describes a real company, economy or market.
 *
 * Model: regime-switching market factor (calm / sideways / stressed) + sector
 * factors + idiosyncratic noise. A fictional economy (synthetic-macro.ts)
 * publishes releases with consensus forecasts; surprises move prices on the
 * release day. Fictional companies file quarterly statements
 * (synthetic-fundamentals.ts); filing days carry earnings news whose tone follows
 * the reported numbers. Other corporate events create jumps, volume spikes and
 * multi-outlet coverage (including near-duplicate reports and mixed signals).
 */
import type { AssetClass, AssetInfo, EconomicSeries, FinancialStatement, NewsItem, PriceBar, PriceSeries, Provenance } from '../../core/types';
import type { DatasetMeta } from '../import-manager';
import { gaussian, mulberry32 } from '../../utils/prng';
import { hashString } from '../../utils/ids';
import { DAY_MS } from '../../utils/time';
import { generateMacro, type Regime } from './synthetic-macro';
import { generateFundamentals, restate, type QuarterFacts } from './synthetic-fundamentals';

interface DemoAsset {
  symbol: string;
  name: string;
  aliases: string[];
  assetClass: AssetClass;
  sector: string;
  industry: string;
  beta: number;
  sectorBeta: number;
  idioVol: number;
  start: number;
  baseVolume: number;
  drift: number;
}

const ASSETS: DemoAsset[] = [
  { symbol: 'NWSC', name: 'Northwind Semiconductor', aliases: ['Northwind'], assetClass: 'equity', sector: 'Technology', industry: 'Semiconductors', beta: 1.35, sectorBeta: 1.0, idioVol: 0.014, start: 84, baseVolume: 6.2e6, drift: 0.0003 },
  { symbol: 'QBIT', name: 'Quillon Software', aliases: ['Quillon'], assetClass: 'equity', sector: 'Technology', industry: 'Application Software', beta: 1.2, sectorBeta: 0.9, idioVol: 0.012, start: 142, baseVolume: 3.1e6, drift: 0.0002 },
  { symbol: 'HLEN', name: 'Halcyon Energy', aliases: ['Halcyon'], assetClass: 'equity', sector: 'Energy', industry: 'Integrated Oil & Gas', beta: 0.85, sectorBeta: 1.0, idioVol: 0.011, start: 58, baseVolume: 4.4e6, drift: 0.0001 },
  { symbol: 'BRPT', name: 'Bramble Petroleum', aliases: ['Bramble'], assetClass: 'equity', sector: 'Energy', industry: 'Exploration & Production', beta: 1.0, sectorBeta: 1.2, idioVol: 0.016, start: 31, baseVolume: 2.7e6, drift: 0 },
  { symbol: 'CVBK', name: 'Covewater Bank', aliases: ['Covewater'], assetClass: 'equity', sector: 'Financials', industry: 'Regional Banks', beta: 1.1, sectorBeta: 1.0, idioVol: 0.01, start: 47, baseVolume: 3.6e6, drift: 0.0001 },
  { symbol: 'MRDX', name: 'Meridax Therapeutics', aliases: ['Meridax'], assetClass: 'equity', sector: 'Healthcare', industry: 'Biotechnology', beta: 0.8, sectorBeta: 0.8, idioVol: 0.022, start: 22, baseVolume: 1.9e6, drift: 0.0001 },
  { symbol: 'LTFD', name: 'Lattice Foods', aliases: ['Lattice'], assetClass: 'equity', sector: 'Consumer Staples', industry: 'Packaged Foods', beta: 0.55, sectorBeta: 0.7, idioVol: 0.008, start: 66, baseVolume: 2.2e6, drift: 0.0001 },
  { symbol: 'DMIX', name: 'APEX Demo Market Index', aliases: [], assetClass: 'index', sector: 'Broad Market', industry: 'Index', beta: 1.0, sectorBeta: 0, idioVol: 0.0005, start: 4000, baseVolume: 9.0e8, drift: 0 },
  { symbol: 'DGLD', name: 'Demo Gold Trust', aliases: [], assetClass: 'commodity', sector: 'Commodities', industry: 'Precious Metals', beta: -0.15, sectorBeta: 0, idioVol: 0.009, start: 172, baseVolume: 5.5e6, drift: 0.0002 },
  { symbol: 'DBND', name: 'Demo Treasury Bond Fund', aliases: [], assetClass: 'bond', sector: 'Fixed Income', industry: 'Government Bonds', beta: -0.2, sectorBeta: 0, idioVol: 0.003, start: 101, baseVolume: 7.0e6, drift: 0 },
];

const OUTLETS = ['Demo Wire', 'Ledger Daily (demo)', 'Market Courier (demo)', 'Ticker Tribune (demo)', 'Harbor Business Review (demo)'];

const REGIMES: Record<Regime, { mu: number; sigma: number; stay: number }> = {
  calm: { mu: 0.0006, sigma: 0.0075, stay: 0.985 },
  sideways: { mu: 0.0, sigma: 0.011, stay: 0.975 },
  stressed: { mu: -0.0012, sigma: 0.021, stay: 0.96 },
};

interface EventTemplate {
  type: string;
  /** Price shock in units of the asset's idiosyncratic volatility. */
  shock: number;
  volumeMult: number;
  headlines: string[];
}

/** Earnings outcomes; which one is used is decided by the filed numbers. */
const EARNINGS: Record<'beat' | 'miss' | 'mixed' | 'inline', EventTemplate> = {
  beat: { type: 'earnings-beat', shock: 4, volumeMult: 3.2, headlines: [
    '{name} beats quarterly earnings expectations; revenue {rev} year on year',
    '{name} posts stronger-than-expected profit, revenue {rev}',
    '{alias} tops analyst estimates on robust demand',
    '{name} quarterly results exceed forecasts; shares rise',
  ] },
  miss: { type: 'earnings-miss', shock: -4.5, volumeMult: 3.5, headlines: [
    '{name} misses earnings estimates; revenue {rev} year on year',
    '{name} reports disappointing quarter, profit falls short of forecasts',
    '{alias} earnings miss expectations amid weak demand',
  ] },
  mixed: { type: 'mixed-guidance', shock: -2.5, volumeMult: 2.8, headlines: [
    '{name} revenue increases {pct}%, but management lowers full-year outlook',
    '{name} beats on revenue but cuts guidance for the year',
    '{alias} sales grow, however company warns of slower growth ahead',
  ] },
  inline: { type: 'earnings-inline', shock: 0, volumeMult: 2.0, headlines: [
    '{name} quarterly results in line with expectations; revenue {rev} year on year',
    '{alias} reports quarter broadly in line with forecasts',
  ] },
};

const RESTATEMENT: EventTemplate = { type: 'restatement', shock: -3, volumeMult: 2.6, headlines: [
  '{name} restates prior-quarter results, cutting reported revenue and profit',
  '{alias} revises earlier quarterly results lower after accounting review',
] };

const EVENTS: EventTemplate[] = [
  { type: 'lawsuit', shock: -2.2, volumeMult: 2.2, headlines: [
    '{name} faces class-action lawsuit over disclosure practices',
    'Investors sue {name} alleging misleading statements',
  ] },
  { type: 'product-launch', shock: 1.8, volumeMult: 1.9, headlines: [
    '{name} unveils new product line, expands into new markets',
    '{alias} launches next-generation platform',
  ] },
  { type: 'acquisition', shock: 3.0, volumeMult: 3.0, headlines: [
    '{name} agrees to acquire smaller rival in all-cash deal',
    '{name} announces acquisition to expand capacity',
    '{alias} to buy competitor in deal valued at ${bn} billion',
  ] },
  { type: 'management-change', shock: -1.2, volumeMult: 1.7, headlines: [
    '{name} chief executive to step down; interim CEO named',
    '{alias} announces CEO departure, launches search for successor',
  ] },
  { type: 'regulatory', shock: -2.0, volumeMult: 2.1, headlines: [
    'Regulators open investigation into {name}',
    '{name} under regulatory scrutiny over compliance concerns',
  ] },
  { type: 'upgrade', shock: 1.5, volumeMult: 1.6, headlines: [
    'Analyst upgrades {name} to outperform, citing strong growth outlook',
  ] },
];

/** Occasional commodity headlines (no scheduled release behind them). */
const OIL_NEWS: { headline: string; market: number; energy: number }[] = [
  { headline: 'Oil prices surge after supply disruption fears', market: -0.004, energy: 0.02 },
  { headline: 'Oil prices slide as supply concerns ease', market: 0.002, energy: -0.018 },
];

/** Market return per 1 standardised surprise, by indicator (the generator's ground truth). */
export const MARKET_SURPRISE_LOAD: Record<string, number> = {
  CPI_YOY: -0.006,
  PAYROLLS: 0.002,
  PMI_MFG: 0.002,
  POLICY_RATE: -0.008,
  GDP_QOQ_SAAR: 0.0015,
};

/** Extra asset-specific return per 1 standardised surprise (on top of beta × market). */
export const ASSET_SURPRISE_LOAD: Record<string, Record<string, number>> = {
  DBND: { CPI_YOY: -0.003, POLICY_RATE: -0.005 },
  CVBK: { POLICY_RATE: 0.012 },
  DGLD: { CPI_YOY: 0.003, POLICY_RATE: -0.003 },
  HLEN: { PMI_MFG: 0.002 },
  BRPT: { PMI_MFG: 0.003 },
};

export interface DemoDataset {
  meta: DatasetMeta[];
  series: PriceSeries[];
  news: NewsItem[];
  assets: AssetInfo[];
  economic: EconomicSeries[];
  fundamentals: FinancialStatement[];
}

/** Business days (Mon–Fri) starting at `start`. */
function businessDays(start: number, count: number): number[] {
  const out: number[] = [];
  let t = start;
  while (out.length < count) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(t);
    t += DAY_MS;
  }
  return out;
}

const dayOf = (t: number) => Math.floor(t / DAY_MS) * DAY_MS;

export function generateDemoDataset(seed = 20260101, days = 760, importedAt = Date.now()): DemoDataset {
  const rand = mulberry32(seed);
  const n = () => gaussian(rand);
  const datasetId = `ds_demo_${seed}`;
  const provenance: Provenance = {
    source: 'synthetic:apex-demo-generator',
    datasetId,
    importedAt,
    synthetic: true,
    notes: `Fictional market generated with seed ${seed}. Not real market data.`,
  };
  const dates = businessDays(Date.UTC(2023, 0, 2), days);
  const first = dates[0] as number;
  const last = dates[days - 1] as number;
  const endT = last + DAY_MS - 1;
  const dayIndex = new Map(dates.map((t, i) => [t, i]));
  /** Index of the first trading day on/after `t`'s day (releases after the close roll to the next day). */
  const tradingDayFor = (t: number): number | undefined => {
    let d = dayOf(t);
    if ((t - d) / 3_600_000 >= 21) d += DAY_MS;
    for (let k = 0; k < 5; k++, d += DAY_MS) {
      const i = dayIndex.get(d);
      if (i !== undefined) return i;
    }
    return undefined;
  };
  const sectors = [...new Set(ASSETS.map((a) => a.sector))];

  // 1. Market regimes, simulated from 2021 so the macro history has a past.
  const regimeDays: number[] = [];
  for (let t = Date.UTC(2021, 0, 4); t <= last; t += DAY_MS) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) regimeDays.push(t);
  }
  const allRegimes: Regime[] = [];
  const monthRegimes = new Map<number, Regime>();
  let regime: Regime = 'calm';
  for (const t of regimeDays) {
    if (rand() > REGIMES[regime].stay) {
      const options = (Object.keys(REGIMES) as Regime[]).filter((r) => r !== regime);
      regime = options[Math.floor(rand() * options.length)] as Regime;
    }
    allRegimes.push(regime);
    const dt = new Date(t);
    const key = dt.getUTCFullYear() * 12 + dt.getUTCMonth();
    if (dt.getUTCDate() >= 15 && !monthRegimes.has(key)) monthRegimes.set(key, regime);
  }
  const monthRegime = (t: number): Regime => {
    const dt = new Date(t);
    return monthRegimes.get(dt.getUTCFullYear() * 12 + dt.getUTCMonth()) ?? regime;
  };
  const regimes = allRegimes.slice(regimeDays.indexOf(first));

  // 2. Fictional economy.
  const macro = generateMacro(rand, monthRegime, 2021, endT, provenance);
  const growthAt = (qEnd: number) => {
    const m = macro.latent.filter((x) => x.t <= qEnd && x.t > qEnd - 92 * DAY_MS);
    return m.length ? m.reduce((a, x) => a + x.g, 0) / m.length : 0;
  };

  // 3. Company filings.
  const assetBySymbol = new Map(ASSETS.map((a) => [a.symbol, a]));
  const filings = generateFundamentals(rand, 2021, endT, first, growthAt, (s) => assetBySymbol.get(s)?.start ?? 1, provenance);
  const fundamentals: FinancialStatement[] = [];
  for (const facts of filings.values()) fundamentals.push(...facts.map((f) => f.statement));

  // 4. News and corporate events.
  const news: NewsItem[] = [];
  const pushNewsAt = (publishedAt: number, source: string, headline: string, symbols?: string[]) => {
    const id = `n_${hashString(`${publishedAt}|${source}|${headline}`)}`;
    const item: NewsItem = { id, publishedAt, source, headline, provenance };
    if (symbols) item.symbols = symbols;
    news.push(item);
  };
  const pushNews = (dayIdx: number, minute: number, source: string, headline: string, symbols?: string[]) =>
    pushNewsAt((dates[dayIdx] as number) + (13 * 60 + 30 + minute) * 60_000, source, headline, symbols);
  const fill = (tpl: string, a: DemoAsset, vars: Record<string, string>) =>
    Object.entries({ name: a.name, alias: a.aliases[0] ?? a.name, ...vars }).reduce((h, [k, v]) => h.replace(`{${k}}`, v), tpl);

  interface DayEvent { tpl: EventTemplate; scale: number }
  const eventsByAsset = new Map<string, Map<number, DayEvent>>();
  const publishEvent = (a: DemoAsset, d: number, tpl: EventTemplate, vars: Record<string, string>, minuteOffset = 0) => {
    const outlets = 1 + Math.floor(rand() * Math.min(4, tpl.headlines.length + 1));
    for (let o = 0; o < outlets; o++) {
      const h = fill(tpl.headlines[o % tpl.headlines.length] as string, a, vars);
      // Some outlets tag symbols, others don't: the news engine must link via names.
      pushNews(d, minuteOffset + o * 11 + Math.floor(rand() * 9), OUTLETS[(o + d) % OUTLETS.length] as string, h, rand() < 0.5 ? [a.symbol] : undefined);
    }
  };

  for (const a of ASSETS.filter((x) => x.assetClass === 'equity')) {
    const ev = new Map<number, DayEvent>();
    const facts: QuarterFacts[] = filings.get(a.symbol) ?? [];
    // Earnings: the reaction and the tone follow the filed numbers (plus noise standing in for expectations).
    facts.forEach((f, i) => {
      const d = tradingDayFor(f.statement.filedAt);
      if (d === undefined || f.statement.filedAt < first) return;
      const prev = facts[i - 1];
      const accel = f.revYoY !== null && prev?.revYoY != null ? f.revYoY - prev.revYoY : 0;
      const marginChange = f.omYoY ?? 0;
      const score = accel / 0.03 + Math.max(-2, Math.min(2, marginChange / 0.02)) + 0.7 * n();
      const outcome = f.revYoY !== null && f.revYoY > 0.02 && marginChange < -0.015 && rand() < 0.7 ? 'mixed' : score > 0.8 ? 'beat' : score < -0.8 ? 'miss' : 'inline';
      const tpl = EARNINGS[outcome];
      const rev = f.revYoY === null || Math.abs(f.revYoY) < 0.005 ? 'flat' : `${f.revYoY >= 0 ? 'up' : 'down'} ${Math.abs(f.revYoY * 100).toFixed(0)}%`;
      ev.set(d, { tpl, scale: outcome === 'inline' ? 0.4 * Math.sign(score) : 1 });
      publishEvent(a, d, tpl, { rev, pct: f.revYoY === null ? '0' : (f.revYoY * 100).toFixed(0) });
    });
    // One restatement (Quillon): a later filing revises an earlier quarter lower.
    if (a.symbol === 'QBIT') {
      const inWindow = facts.filter((f) => f.statement.filedAt >= first);
      const target = inWindow[Math.floor(inWindow.length * 0.6)];
      if (target) {
        let at = target.statement.filedAt + 52 * DAY_MS;
        while ([0, 6].includes(new Date(at).getUTCDay())) at += DAY_MS;
        const d = tradingDayFor(at);
        if (at <= endT && d !== undefined && !ev.has(d)) {
          fundamentals.push(restate(target.statement, at, 0.94));
          ev.set(d, { tpl: RESTATEMENT, scale: 1 });
          publishEvent(a, d, RESTATEMENT, {});
        }
      }
    }
    // Other corporate events, kept away from filing days.
    const busy = (d: number) => [-2, -1, 0, 1, 2].some((k) => ev.has(d + k));
    let d = 20 + Math.floor(rand() * 60);
    while (d < days - 1) {
      if (!busy(d)) {
        const tpl = EVENTS[Math.floor(rand() * EVENTS.length)] as EventTemplate;
        ev.set(d, { tpl, scale: 1 });
        publishEvent(a, d, tpl, { bn: (0.5 + rand() * 4).toFixed(1) });
      }
      d += 55 + Math.floor(rand() * 70);
    }
    eventsByAsset.set(a.symbol, ev);
  }

  // 5. Macro releases: news at the release time, price reaction on the trading day that first sees them.
  const marketMacro = new Array<number>(days).fill(0);
  const assetMacro = new Map<string, number[]>(ASSETS.map((a) => [a.symbol, new Array<number>(days).fill(0)]));
  const releaseDay = new Array<boolean>(days).fill(false);
  for (const r of macro.releases) {
    if (r.releasedAt < first) continue;
    const d = tradingDayFor(r.releasedAt);
    if (d === undefined) continue;
    const z = Math.max(-3, Math.min(3, r.surpriseZ));
    marketMacro[d] = (marketMacro[d] as number) + (MARKET_SURPRISE_LOAD[r.indicator] ?? 0) * z;
    for (const [sym, loads] of Object.entries(ASSET_SURPRISE_LOAD)) {
      const arr = assetMacro.get(sym) as number[];
      arr[d] = (arr[d] as number) + (loads[r.indicator] ?? 0) * z;
    }
    releaseDay[d] = true;
    const outlets = 1 + Math.floor(rand() * 3);
    for (let o = 0; o < outlets; o++) pushNewsAt(r.releasedAt + o * 4 * 60_000, OUTLETS[o] as string, r.headline);
  }

  // 6. Factor returns.
  const market: number[] = [];
  const sectorRet: Record<string, number[]> = Object.fromEntries(sectors.map((s) => [s, [] as number[]]));
  for (let d = 0; d < days; d++) {
    const r = REGIMES[regimes[d] as Regime];
    let oil = 0;
    let energy = 0;
    if (d > 5 && rand() < 0.006) {
      const o = OIL_NEWS[Math.floor(rand() * OIL_NEWS.length)] as (typeof OIL_NEWS)[number];
      oil = o.market;
      energy = o.energy;
      const outlets = 1 + Math.floor(rand() * 3);
      for (let k = 0; k < outlets; k++) pushNews(d, k * 7, OUTLETS[k] as string, o.headline);
    }
    market.push(r.mu + r.sigma * n() + (marketMacro[d] as number) + oil);
    for (const s of sectors) (sectorRet[s] as number[]).push(0.006 * n() + (s === 'Energy' ? energy : 0));
  }

  // 7. Prices.
  const series: PriceSeries[] = ASSETS.map((a) => {
    const ev = eventsByAsset.get(a.symbol);
    const own = assetMacro.get(a.symbol) as number[];
    const bars: PriceBar[] = [];
    let prevClose = a.start;
    for (let d = 0; d < days; d++) {
      const e = ev?.get(d);
      const sectorR = a.sectorBeta ? ((sectorRet[a.sector] as number[])[d] as number) : 0;
      const shock = e ? e.tpl.shock * e.scale * a.idioVol * (0.7 + rand() * 0.6) + (e.tpl.shock === 0 ? e.scale * a.idioVol : 0) : 0;
      const ret = a.drift + a.beta * (market[d] as number) + a.sectorBeta * sectorR + a.idioVol * n() + shock + (own[d] as number);
      const gap = (e ? shock * 0.6 : 0) + 0.25 * a.idioVol * n();
      const open = prevClose * (1 + gap);
      const close = Math.max(0.5, prevClose * (1 + ret));
      const sigma = a.idioVol + REGIMES[regimes[d] as Regime].sigma * Math.abs(a.beta);
      const span = Math.abs(n()) * sigma * 0.6;
      const high = Math.max(open, close) * (1 + span * rand());
      const low = Math.min(open, close) * (1 - span * rand());
      const volume = Math.round(
        a.baseVolume *
          (1 + (0.6 * Math.abs(ret)) / sigma) *
          Math.exp(0.25 * n()) *
          (e ? e.tpl.volumeMult : 1) *
          (releaseDay[d] ? 1.15 : 1) *
          (regimes[d] === 'stressed' ? 1.4 : 1),
      );
      bars.push({ t: dates[d] as number, open: round(open), high: round(high), low: round(low), close: round(close), volume });
      prevClose = close;
    }
    return { symbol: a.symbol, bars, provenance };
  });

  news.sort((x, y) => x.publishedAt - y.publishedAt);
  fundamentals.sort((x, y) => x.symbol.localeCompare(y.symbol) || x.periodEnd - y.periodEnd || x.filedAt - y.filedAt);
  const assets: AssetInfo[] = ASSETS.map((a) => ({
    symbol: a.symbol,
    name: a.name,
    assetClass: a.assetClass,
    sector: a.sector,
    industry: a.industry,
    aliases: a.aliases,
    provenance,
  }));
  const economic = macro.series;

  const common = { source: provenance.source, importedAt, synthetic: true, notes: provenance.notes as string, validation: { errors: 0, warnings: 0, rejected: 0 } };
  const symbols = ASSETS.map((a) => a.symbol).sort();
  const observations = economic.reduce((acc, s) => acc + s.observations.length, 0);
  // Every record shares the dataset id so deleting the demo removes everything.
  return {
    meta: [
      {
        ...common,
        id: datasetId,
        name: 'APEX synthetic demo (prices, news, assets, macro, fundamentals)',
        kind: 'prices',
        recordCount: days * ASSETS.length + news.length + assets.length + observations + fundamentals.length,
        symbols,
        range: { from: first, to: last },
      },
    ],
    series,
    news,
    assets,
    economic,
    fundamentals,
  };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
