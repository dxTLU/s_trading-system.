/**
 * SYNTHETIC DEMO DATA GENERATOR
 *
 * Produces a deterministic, entirely fictional market (companies, prices, news,
 * outlets) so that APEX can be explored before the user imports real data.
 * Every record is tagged `provenance.synthetic = true` and the UI labels it as
 * synthetic wherever it is shown. None of it describes a real company or market.
 *
 * Model: regime-switching market factor (calm / sideways / stressed) + sector
 * factors + idiosyncratic noise, with scheduled corporate events that create
 * price jumps, volume spikes and multi-outlet news coverage (including
 * near-duplicate reports of the same event and mixed-signal headlines).
 */
import type { AssetClass, AssetInfo, NewsItem, PriceBar, PriceSeries, Provenance } from '../../core/types';
import type { DatasetMeta } from '../import-manager';
import { gaussian, mulberry32 } from '../../utils/prng';
import { hashString } from '../../utils/ids';
import { DAY_MS } from '../../utils/time';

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

type Regime = 'calm' | 'sideways' | 'stressed';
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

const EVENTS: EventTemplate[] = [
  { type: 'earnings-beat', shock: 4, volumeMult: 3.2, headlines: [
    '{name} beats quarterly earnings expectations as revenue climbs {pct}%',
    '{name} posts stronger-than-expected profit, revenue up {pct}%',
    '{alias} tops analyst estimates on robust demand',
    '{name} quarterly results exceed forecasts; shares rise',
  ] },
  { type: 'earnings-miss', shock: -4.5, volumeMult: 3.5, headlines: [
    '{name} misses earnings estimates as margins shrink',
    '{name} reports disappointing quarter, profit falls short of forecasts',
    '{alias} earnings miss expectations amid weak demand',
  ] },
  { type: 'mixed-guidance', shock: -2.5, volumeMult: 2.8, headlines: [
    '{name} revenue increases {pct}%, but management lowers full-year outlook',
    '{name} beats on revenue but cuts guidance for the year',
    '{alias} sales grow, however company warns of slower growth ahead',
  ] },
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

const MACRO: { headline: string; shock: number }[] = [
  { headline: 'Central bank raises interest rates by 50 basis points to fight persistent inflation', shock: -1.6 },
  { headline: 'Inflation slows more than expected, easing pressure on policymakers', shock: 1.4 },
  { headline: 'Unemployment rises unexpectedly as hiring slows', shock: -1.1 },
  { headline: 'Manufacturing activity contracts for third straight month', shock: -0.9 },
  { headline: 'Central bank holds rates steady, signals possible cuts later this year', shock: 1.2 },
  { headline: 'GDP growth beats forecasts on strong consumer spending', shock: 1.0 },
  { headline: 'Oil prices surge after supply disruption fears', shock: -0.6 },
];

export interface DemoDataset {
  meta: DatasetMeta[];
  series: PriceSeries[];
  news: NewsItem[];
  assets: AssetInfo[];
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
  const sectors = [...new Set(ASSETS.map((a) => a.sector))];

  // Regimes and factor returns
  let regime: Regime = 'calm';
  const regimes: Regime[] = [];
  const market: number[] = [];
  const sectorRet: Record<string, number[]> = Object.fromEntries(sectors.map((s) => [s, [] as number[]]));
  const macroShock = new Array<number>(days).fill(0);
  const news: NewsItem[] = [];
  const pushNews = (dayIdx: number, minute: number, source: string, headline: string, symbols?: string[]) => {
    const publishedAt = (dates[dayIdx] as number) + (13 * 60 + 30 + minute) * 60_000;
    const id = `n_${hashString(`${publishedAt}|${source}|${headline}`)}`;
    const item: NewsItem = { id, publishedAt, source, headline, provenance };
    if (symbols) item.symbols = symbols;
    news.push(item);
  };

  for (let d = 0; d < days; d++) {
    const cfg = REGIMES[regime];
    if (rand() > cfg.stay) {
      const options = (Object.keys(REGIMES) as Regime[]).filter((r) => r !== regime);
      regime = options[Math.floor(rand() * options.length)] as Regime;
    }
    regimes.push(regime);
    if (d > 5 && rand() < 0.03) {
      const m = MACRO[Math.floor(rand() * MACRO.length)] as (typeof MACRO)[number];
      macroShock[d] = m.shock * REGIMES[regime].sigma;
      const outlets = 1 + Math.floor(rand() * 3);
      for (let o = 0; o < outlets; o++) pushNews(d, o * 7, OUTLETS[o] as string, m.headline);
    }
    const r = REGIMES[regime];
    market.push(r.mu + r.sigma * n() + (macroShock[d] as number));
    for (const s of sectors) (sectorRet[s] as number[]).push(0.006 * n());
  }

  // Corporate events
  const eventsByAsset = new Map<string, Map<number, EventTemplate>>();
  for (const a of ASSETS.filter((x) => x.assetClass === 'equity')) {
    const ev = new Map<number, EventTemplate>();
    let d = 20 + Math.floor(rand() * 40);
    while (d < days - 1) {
      const roll = rand();
      const quarterly = roll < 0.55;
      const pool = quarterly
        ? EVENTS.filter((e) => e.type.startsWith('earnings') || e.type === 'mixed-guidance')
        : EVENTS.filter((e) => !e.type.startsWith('earnings') && e.type !== 'mixed-guidance');
      const tpl = pool[Math.floor(rand() * pool.length)] as EventTemplate;
      ev.set(d, tpl);
      const outlets = 1 + Math.floor(rand() * Math.min(4, tpl.headlines.length + 1));
      const pct = (4 + rand() * 18).toFixed(0);
      const bn = (0.5 + rand() * 4).toFixed(1);
      for (let o = 0; o < outlets; o++) {
        const h = (tpl.headlines[o % tpl.headlines.length] as string)
          .replace('{name}', a.name)
          .replace('{alias}', a.aliases[0] ?? a.name)
          .replace('{pct}', pct)
          .replace('{bn}', bn);
        // Some outlets tag symbols, others don't — the news engine must link via names.
        pushNews(d, o * 11 + Math.floor(rand() * 9), OUTLETS[(o + d) % OUTLETS.length] as string, h, rand() < 0.5 ? [a.symbol] : undefined);
      }
      d += 25 + Math.floor(rand() * 45);
    }
    eventsByAsset.set(a.symbol, ev);
  }

  // Prices
  const series: PriceSeries[] = ASSETS.map((a) => {
    const ev = eventsByAsset.get(a.symbol);
    const bars: PriceBar[] = [];
    let prevClose = a.start;
    for (let d = 0; d < days; d++) {
      const e = ev?.get(d);
      const sectorR = a.sectorBeta ? (sectorRet[a.sector] as number[])[d] as number : 0;
      const shock = e ? e.shock * a.idioVol * (0.7 + rand() * 0.6) : 0;
      const ret = a.drift + a.beta * (market[d] as number) + a.sectorBeta * sectorR + a.idioVol * n() + shock;
      const gap = (e ? shock * 0.6 : 0) + 0.25 * a.idioVol * n();
      const open = prevClose * (1 + gap);
      const close = Math.max(0.5, prevClose * (1 + ret));
      const span = Math.abs(n()) * (a.idioVol + REGIMES[regimes[d] as Regime].sigma * Math.abs(a.beta)) * 0.6;
      const high = Math.max(open, close) * (1 + span * rand());
      const low = Math.min(open, close) * (1 - span * rand());
      const sigma = a.idioVol + REGIMES[regimes[d] as Regime].sigma * Math.abs(a.beta);
      const volume = Math.round(
        a.baseVolume * (1 + 0.6 * Math.abs(ret) / sigma) * Math.exp(0.25 * n()) * (e ? e.volumeMult : 1) * (regimes[d] === 'stressed' ? 1.4 : 1),
      );
      bars.push({ t: dates[d] as number, open: round(open), high: round(high), low: round(low), close: round(close), volume });
      prevClose = close;
    }
    return { symbol: a.symbol, bars, provenance };
  });

  news.sort((x, y) => x.publishedAt - y.publishedAt);
  const assets: AssetInfo[] = ASSETS.map((a) => ({
    symbol: a.symbol,
    name: a.name,
    assetClass: a.assetClass,
    sector: a.sector,
    industry: a.industry,
    aliases: a.aliases,
    provenance,
  }));

  const from = dates[0] as number;
  const to = dates[dates.length - 1] as number;
  const common = { source: provenance.source, importedAt, synthetic: true, notes: provenance.notes as string, validation: { errors: 0, warnings: 0, rejected: 0 } };
  const symbols = ASSETS.map((a) => a.symbol).sort();
  // News and assets share the dataset id so deleting the demo removes everything.
  return {
    meta: [
      {
        ...common,
        id: datasetId,
        name: 'APEX synthetic demo (prices, news, assets)',
        kind: 'prices',
        recordCount: days * ASSETS.length + news.length + assets.length,
        symbols,
        range: { from, to },
      },
    ],
    series,
    news,
    assets,
  };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
