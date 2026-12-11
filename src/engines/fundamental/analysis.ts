/**
 * Fundamental analysis primitives. Inputs are filed statements known at the
 * as-of time (point-in-time by filing date, latest restatement known by then)
 * and the as-of price. Every ratio is a plain formula documented in
 * docs/methodology.md; missing inputs give null, never a guessed value.
 */
import type { FinancialStatement, PriceBar, Timestamp } from '../../core/types';
import { latestStatements } from '../../data/point-in-time';
import { mean } from '../../analytics/statistics/descriptive';
import { DAY_MS } from '../../utils/time';

export const ASSUMED_TAX_RATE = 0.21;

type FlowKey = 'revenue' | 'grossProfit' | 'operatingIncome' | 'pretaxIncome' | 'incomeTax' | 'netIncome' | 'eps' | 'interestExpense' | 'operatingCashFlow' | 'capex' | 'dividendsPaid';
const FLOW_KEYS: FlowKey[] = ['revenue', 'grossProfit', 'operatingIncome', 'pretaxIncome', 'incomeTax', 'netIncome', 'eps', 'interestExpense', 'operatingCashFlow', 'capex', 'dividendsPaid'];

export type Flows = Record<FlowKey, number | null>;

export interface TrailingFigures {
  basis: 'ttm' | 'annual';
  periodEnd: Timestamp;
  /** Fiscal periods summed (four quarters, or one annual report). */
  periods: string[];
  flows: Flows;
  /** Statement carrying the balance sheet at the end of the window. */
  balance: FinancialStatement;
}

/** Latest known version of each statement of one symbol, quarterly and annual separately. */
export function symbolStatements(all: readonly FinancialStatement[], symbol: string): { quarters: FinancialStatement[]; annuals: FinancialStatement[] } {
  const own = latestStatements(all.filter((s) => s.symbol === symbol));
  return { quarters: own.filter((s) => s.periodType === 'quarter'), annuals: own.filter((s) => s.periodType === 'annual') };
}

function sumFlows(rows: readonly FinancialStatement[]): Flows {
  const out = {} as Flows;
  for (const k of FLOW_KEYS) {
    let total = 0;
    let ok = true;
    for (const r of rows) {
      const v = r[k];
      if (v === undefined || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      total += v;
    }
    out[k] = ok && rows.length ? total : null;
  }
  return out;
}

/** True if consecutive quarter ends are 80–100 days apart. */
function contiguous(rows: readonly FinancialStatement[]): boolean {
  for (let i = 1; i < rows.length; i++) {
    const gap = ((rows[i] as FinancialStatement).periodEnd - (rows[i - 1] as FinancialStatement).periodEnd) / DAY_MS;
    if (gap < 80 || gap > 100) return false;
  }
  return true;
}

/**
 * Trailing twelve months ending at the `offset`-th most recent quarter (0 = latest),
 * or the matching annual report when it is at least as recent.
 */
export function trailing(quarters: readonly FinancialStatement[], annuals: readonly FinancialStatement[], offsetYears = 0): TrailingFigures | null {
  const end = quarters.length - 4 * offsetYears;
  const window = end >= 4 ? quarters.slice(end - 4, end) : [];
  const ttm: TrailingFigures | null =
    window.length === 4 && contiguous(window)
      ? {
          basis: 'ttm',
          periodEnd: (window[3] as FinancialStatement).periodEnd,
          periods: window.map((w) => w.fiscalPeriod),
          flows: sumFlows(window),
          balance: window[3] as FinancialStatement,
        }
      : null;
  const annual = annuals[annuals.length - 1 - offsetYears];
  const ann: TrailingFigures | null = annual ? { basis: 'annual', periodEnd: annual.periodEnd, periods: [annual.fiscalPeriod], flows: sumFlows([annual]), balance: annual } : null;
  if (ttm && ann) return ann.periodEnd > ttm.periodEnd ? ann : ttm;
  return ttm ?? ann;
}

const div = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a === null || a === undefined || b === null || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || b === 0 ? null : a / b;
const avg = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined ? b : b === undefined ? a : (a + b) / 2);

export interface FundamentalMetrics {
  symbol: string;
  basis: 'ttm' | 'annual';
  periods: string[];
  periodEnd: Timestamp;
  /** Latest filing time among statements used. */
  filedAt: Timestamp;
  daysSincePeriodEnd: number;
  currency?: string;
  current: TrailingFigures;
  prior: TrailingFigures | null;
  // growth
  revenueGrowth: number | null;
  netIncomeGrowth: number | null;
  // margins
  grossMargin: number | null;
  operatingMargin: number | null;
  netMargin: number | null;
  operatingMarginPrior: number | null;
  operatingMarginChange: number | null;
  // cash flow
  freeCashFlow: number | null;
  fcfMargin: number | null;
  cashConversion: number | null;
  accrualsRatio: number | null;
  // balance sheet
  debtToEquity: number | null;
  netDebt: number | null;
  netDebtToEbit: number | null;
  interestCoverage: number | null;
  currentRatio: number | null;
  /** Years of cash at the current free-cash-flow burn; null if FCF ≥ 0. */
  cashRunwayYears: number | null;
  // returns
  roe: number | null;
  roa: number | null;
  roic: number | null;
  taxRate: number | null;
  taxRateAssumed: boolean;
  // valuation (as-of price)
  price: number | null;
  priceAt: Timestamp | null;
  marketCap: number | null;
  pe: number | null;
  ps: number | null;
  pb: number | null;
  evToEbit: number | null;
  fcfYield: number | null;
  dividendYield: number | null;
  /** Share count change versus a year earlier (dilution if positive). */
  shareChange: number | null;
  /** Restated statements filed in the last 365 days (by filing date). */
  recentRestatements: number;
  estimatedFilings: number;
  /** Ratio of trailing EPS to net income / shares; ≈1 when units are consistent. */
  unitsCheck: number | null;
  notes: string[];
}

/** Last close at or before `asOf`. */
export function priceAsOf(bars: readonly PriceBar[] | undefined, asOf: Timestamp): { price: number; t: Timestamp } | null {
  if (!bars) return null;
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i] as PriceBar;
    if (b.t <= asOf) return { price: b.close, t: b.t };
  }
  return null;
}

export function computeMetrics(
  symbol: string,
  statements: readonly FinancialStatement[],
  bars: readonly PriceBar[] | undefined,
  asOf: Timestamp,
): FundamentalMetrics | null {
  const { quarters, annuals } = symbolStatements(statements, symbol);
  const current = trailing(quarters, annuals, 0);
  if (!current) return null;
  const prior = trailing(quarters, annuals, 1);
  const f = current.flows;
  const p = prior?.flows;
  const bal = current.balance;
  const balPrior = prior?.balance;
  const notes: string[] = [];

  const used = current.basis === 'ttm' ? quarters.slice(-4) : [bal];
  const filedAt = Math.max(...used.map((s) => s.filedAt));

  const growth = (a: number | null, b: number | null | undefined) => (a === null || b === null || b === undefined || b <= 0 ? null : a / b - 1);
  const operatingMargin = div(f.operatingIncome, f.revenue);
  const operatingMarginPrior = p ? div(p.operatingIncome, p.revenue) : null;
  const fcf = f.operatingCashFlow !== null && f.capex !== null ? f.operatingCashFlow - f.capex : null;

  let taxRate = f.pretaxIncome !== null && f.incomeTax !== null && f.pretaxIncome > 0 ? f.incomeTax / f.pretaxIncome : null;
  let taxRateAssumed = false;
  if (taxRate === null || taxRate < 0 || taxRate > 0.5) {
    taxRate = ASSUMED_TAX_RATE;
    taxRateAssumed = true;
  }
  const investedCapital = bal.totalEquity !== undefined && bal.totalDebt !== undefined ? bal.totalEquity + bal.totalDebt - (bal.cash ?? 0) : null;

  const px = priceAsOf(bars, asOf);
  const shares = bal.sharesOutstanding;
  const marketCap = px && shares !== undefined && shares > 0 ? px.price * shares : null;
  const netDebt = bal.totalDebt !== undefined ? bal.totalDebt - (bal.cash ?? 0) : null;
  const ev = marketCap !== null && netDebt !== null ? marketCap + netDebt : null;

  const avgEquity = avg(bal.totalEquity, balPrior?.totalEquity);
  const avgAssets = avg(bal.totalAssets, balPrior?.totalAssets);
  const ni = f.netIncome;

  let unitsCheck: number | null = null;
  if (f.eps !== null && ni !== null && shares && ni !== 0) {
    unitsCheck = f.eps / (ni / shares);
    if (!(unitsCheck > 0.75 && unitsCheck < 1.33)) notes.push('Reported EPS does not match net income / shares outstanding; check that statement figures and share counts use the same units.');
  }

  const recentRestatements = new Set(
    statements
      .filter((s) => s.symbol === symbol && s.filedAt > asOf - 365 * DAY_MS)
      .filter((s) => statements.some((o) => o.symbol === symbol && o.periodType === s.periodType && o.periodEnd === s.periodEnd && o.filedAt < s.filedAt))
      .map((s) => s.periodEnd),
  ).size;

  const m: FundamentalMetrics = {
    symbol,
    basis: current.basis,
    periods: current.periods,
    periodEnd: current.periodEnd,
    filedAt,
    daysSincePeriodEnd: (asOf - current.periodEnd) / DAY_MS,
    current,
    prior,
    revenueGrowth: growth(f.revenue, p?.revenue),
    netIncomeGrowth: growth(ni, p?.netIncome),
    grossMargin: div(f.grossProfit, f.revenue),
    operatingMargin,
    netMargin: div(ni, f.revenue),
    operatingMarginPrior,
    operatingMarginChange: operatingMargin !== null && operatingMarginPrior !== null ? operatingMargin - operatingMarginPrior : null,
    freeCashFlow: fcf,
    fcfMargin: div(fcf, f.revenue),
    cashConversion: ni !== null && ni > 0 ? div(f.operatingCashFlow, ni) : null,
    accrualsRatio: ni !== null && f.operatingCashFlow !== null ? div(ni - f.operatingCashFlow, avgAssets) : null,
    debtToEquity: bal.totalEquity !== undefined && bal.totalEquity > 0 ? div(bal.totalDebt, bal.totalEquity) : null,
    netDebt,
    netDebtToEbit: f.operatingIncome !== null && f.operatingIncome > 0 ? div(netDebt, f.operatingIncome) : null,
    // Not meaningful when operating income is negative.
    interestCoverage: f.interestExpense !== null && f.interestExpense > 0 && f.operatingIncome !== null && f.operatingIncome > 0 ? div(f.operatingIncome, f.interestExpense) : null,
    currentRatio: div(bal.currentAssets, bal.currentLiabilities),
    cashRunwayYears: fcf !== null && fcf < 0 && bal.cash !== undefined ? bal.cash / -fcf : null,
    roe: avgEquity !== undefined && avgEquity > 0 ? div(ni, avgEquity) : null,
    roa: div(ni, avgAssets),
    roic: f.operatingIncome !== null && investedCapital !== null && investedCapital > 0 ? (f.operatingIncome * (1 - taxRate)) / investedCapital : null,
    taxRate,
    taxRateAssumed,
    price: px?.price ?? null,
    priceAt: px?.t ?? null,
    marketCap,
    pe: ni !== null && ni > 0 ? div(marketCap, ni) : null,
    ps: f.revenue !== null && f.revenue > 0 ? div(marketCap, f.revenue) : null,
    pb: bal.totalEquity !== undefined && bal.totalEquity > 0 ? div(marketCap, bal.totalEquity) : null,
    evToEbit: f.operatingIncome !== null && f.operatingIncome > 0 ? div(ev, f.operatingIncome) : null,
    fcfYield: div(fcf, marketCap),
    dividendYield: div(f.dividendsPaid, marketCap),
    shareChange: shares !== undefined && balPrior?.sharesOutstanding ? shares / balPrior.sharesOutstanding - 1 : null,
    recentRestatements,
    estimatedFilings: used.filter((s) => s.filingEstimated).length,
    unitsCheck,
    notes,
  };
  if (bal.currency) m.currency = bal.currency;
  if (!px) notes.push('No price at or before the as-of date: valuation ratios unavailable.');
  if (taxRateAssumed && m.roic !== null) notes.push(`Effective tax rate unavailable or unusual; ROIC uses an assumed ${(ASSUMED_TAX_RATE * 100).toFixed(0)}% rate.`);
  return m;
}

// ---------------------------------------------------------------------------
// Piotroski F-score

export interface PiotroskiTest {
  id: string;
  label: string;
  pass: boolean | null;
  detail: string;
}

export interface PiotroskiResult {
  score: number;
  tested: number;
  tests: PiotroskiTest[];
}

/**
 * Piotroski (2000) nine binary tests comparing the latest trailing year with the
 * year before. A test with missing inputs is reported as null and not counted.
 */
export function piotroski(m: FundamentalMetrics): PiotroskiResult {
  const c = m.current;
  const p = m.prior;
  const cb = c.balance;
  const pb = p?.balance;
  const roa = (fl: Flows, assets: number | undefined) => div(fl.netIncome, assets);
  const fmt = (v: number | null, digits = 3) => (v === null ? 'n/a' : v.toFixed(digits));
  const roaNow = roa(c.flows, cb.totalAssets);
  const roaPrev = p ? roa(p.flows, pb?.totalAssets) : null;
  const lev = (b: FinancialStatement | undefined) => (b ? div(b.totalDebt, b.totalAssets) : null);
  const cr = (b: FinancialStatement | undefined) => (b ? div(b.currentAssets, b.currentLiabilities) : null);
  const gm = (fl: Flows | undefined) => (fl ? div(fl.grossProfit, fl.revenue) : null);
  const turn = (fl: Flows | undefined, b: FinancialStatement | undefined) => (fl && b ? div(fl.revenue, b.totalAssets) : null);
  const cmp = (a: number | null, b: number | null, better: 'higher' | 'lower') => (a === null || b === null ? null : better === 'higher' ? a > b : a < b);
  const tests: PiotroskiTest[] = [
    { id: 'roa', label: 'Positive return on assets', pass: roaNow === null ? null : roaNow > 0, detail: `ROA ${fmt(roaNow)}` },
    { id: 'cfo', label: 'Positive operating cash flow', pass: c.flows.operatingCashFlow === null ? null : c.flows.operatingCashFlow > 0, detail: `CFO ${fmt(c.flows.operatingCashFlow, 0)}` },
    { id: 'droa', label: 'ROA improved', pass: cmp(roaNow, roaPrev, 'higher'), detail: `${fmt(roaPrev)} → ${fmt(roaNow)}` },
    {
      id: 'accrual',
      label: 'Cash flow exceeds net income',
      pass: c.flows.operatingCashFlow === null || c.flows.netIncome === null ? null : c.flows.operatingCashFlow > c.flows.netIncome,
      detail: `CFO ${fmt(c.flows.operatingCashFlow, 0)} vs NI ${fmt(c.flows.netIncome, 0)}`,
    },
    { id: 'dlever', label: 'Leverage (debt/assets) fell', pass: cmp(lev(cb), lev(pb), 'lower'), detail: `${fmt(lev(pb))} → ${fmt(lev(cb))}` },
    { id: 'dliquid', label: 'Current ratio rose', pass: cmp(cr(cb), cr(pb), 'higher'), detail: `${fmt(cr(pb), 2)} → ${fmt(cr(cb), 2)}` },
    {
      id: 'eq_offer',
      label: 'No new shares issued',
      pass: cb.sharesOutstanding === undefined || pb?.sharesOutstanding === undefined ? null : cb.sharesOutstanding <= pb.sharesOutstanding * 1.001,
      detail: `${fmt(pb?.sharesOutstanding ?? null, 1)} → ${fmt(cb.sharesOutstanding ?? null, 1)}`,
    },
    { id: 'dmargin', label: 'Gross margin improved', pass: cmp(gm(c.flows), gm(p?.flows), 'higher'), detail: `${fmt(gm(p?.flows))} → ${fmt(gm(c.flows))}` },
    { id: 'dturn', label: 'Asset turnover improved', pass: cmp(turn(c.flows, cb), turn(p?.flows, pb), 'higher'), detail: `${fmt(turn(p?.flows, pb))} → ${fmt(turn(c.flows, cb))}` },
  ];
  const tested = tests.filter((t) => t.pass !== null);
  return { score: tested.filter((t) => t.pass).length, tested: tested.length, tests };
}

// ---------------------------------------------------------------------------
// Peer comparison

export type PeerMetricKey = 'revenueGrowth' | 'netIncomeGrowth' | 'operatingMargin' | 'roe' | 'fcfMargin' | 'cashConversion' | 'piotroski' | 'debtToEquity' | 'interestCoverage' | 'currentRatio' | 'earningsYield' | 'salesYield' | 'fcfYield';

export const PEER_METRICS: { key: PeerMetricKey; label: string; better: 'higher' | 'lower'; composite: 'growth' | 'quality' | 'value' | 'strength'; leverage?: boolean }[] = [
  { key: 'revenueGrowth', label: 'Revenue growth', better: 'higher', composite: 'growth' },
  { key: 'netIncomeGrowth', label: 'Net income growth', better: 'higher', composite: 'growth' },
  { key: 'operatingMargin', label: 'Operating margin', better: 'higher', composite: 'quality' },
  { key: 'roe', label: 'Return on equity', better: 'higher', composite: 'quality' },
  { key: 'fcfMargin', label: 'FCF margin', better: 'higher', composite: 'quality', leverage: true },
  { key: 'piotroski', label: 'Piotroski F-score', better: 'higher', composite: 'quality' },
  { key: 'earningsYield', label: 'Earnings yield (1/PE)', better: 'higher', composite: 'value' },
  { key: 'salesYield', label: 'Sales yield (1/PS)', better: 'higher', composite: 'value' },
  { key: 'fcfYield', label: 'FCF yield', better: 'higher', composite: 'value', leverage: true },
  { key: 'debtToEquity', label: 'Debt / equity', better: 'lower', composite: 'strength', leverage: true },
  { key: 'interestCoverage', label: 'Interest coverage', better: 'higher', composite: 'strength', leverage: true },
  { key: 'currentRatio', label: 'Current ratio', better: 'higher', composite: 'strength', leverage: true },
];

export interface PeerRow {
  symbol: string;
  name?: string;
  financials: boolean;
  values: Partial<Record<PeerMetricKey, number>>;
}

export interface PeerComparison {
  group: 'industry' | 'sector' | 'all equities';
  groupName: string;
  peers: PeerRow[];
  /** Percentile (0–100, higher = better) of the subject on each metric with ≥ 3 values. */
  percentiles: Partial<Record<PeerMetricKey, number>>;
  composites: Record<'growth' | 'quality' | 'value' | 'strength', number | null>;
  smallGroup: boolean;
}

export function peerValues(m: FundamentalMetrics, f: PiotroskiResult | null, financials: boolean): PeerRow['values'] {
  const v: PeerRow['values'] = {};
  const set = (k: PeerMetricKey, x: number | null) => {
    if (x !== null && Number.isFinite(x)) v[k] = x;
  };
  set('revenueGrowth', m.revenueGrowth);
  set('netIncomeGrowth', m.netIncomeGrowth);
  set('operatingMargin', m.operatingMargin);
  set('roe', m.roe);
  set('cashConversion', m.cashConversion);
  if (f && f.tested >= 6) set('piotroski', f.score / f.tested);
  set('earningsYield', m.pe !== null ? 1 / m.pe : m.marketCap && m.current.flows.netIncome !== null ? m.current.flows.netIncome / m.marketCap : null);
  set('salesYield', m.ps !== null ? 1 / m.ps : null);
  if (!financials) {
    set('fcfMargin', m.fcfMargin);
    set('fcfYield', m.fcfYield);
    set('debtToEquity', m.debtToEquity);
    set('interestCoverage', m.interestCoverage);
    set('currentRatio', m.currentRatio);
  }
  return v;
}

/** Mid-rank percentile of `x` within `xs` (0–100). */
export function midrankPercentile(x: number, xs: readonly number[]): number {
  let below = 0;
  let equal = 0;
  for (const v of xs) {
    if (v < x) below++;
    else if (v === x) equal++;
  }
  return xs.length ? ((below + equal / 2) / xs.length) * 100 : NaN;
}

export function comparePeers(
  subject: string,
  rows: readonly PeerRow[],
  groups: { industry?: string; sector?: string },
  membership: (row: PeerRow) => { industry?: string; sector?: string },
): PeerComparison | null {
  const self = rows.find((r) => r.symbol === subject);
  if (!self) return null;
  let group: PeerComparison['group'] = 'all equities';
  let groupName = 'All equities with filings';
  let peers = [...rows];
  const ind = rows.filter((r) => groups.industry && membership(r).industry === groups.industry);
  const sec = rows.filter((r) => groups.sector && membership(r).sector === groups.sector);
  if (ind.length >= 4) {
    group = 'industry';
    groupName = groups.industry as string;
    peers = ind;
  } else if (sec.length >= 4) {
    group = 'sector';
    groupName = groups.sector as string;
    peers = sec;
  }
  const percentiles: PeerComparison['percentiles'] = {};
  for (const def of PEER_METRICS) {
    const x = self.values[def.key];
    if (x === undefined) continue;
    const xs = peers.map((p) => p.values[def.key]).filter((v): v is number => v !== undefined);
    if (xs.length < 3) continue;
    const pct = midrankPercentile(x, xs);
    percentiles[def.key] = def.better === 'higher' ? pct : 100 - pct;
  }
  const composite = (name: 'growth' | 'quality' | 'value' | 'strength') => {
    const vals = PEER_METRICS.filter((d) => d.composite === name)
      .map((d) => percentiles[d.key])
      .filter((v): v is number => v !== undefined);
    return vals.length ? mean(vals) : null;
  };
  return {
    group,
    groupName,
    peers,
    percentiles,
    composites: { growth: composite('growth'), quality: composite('quality'), value: composite('value'), strength: composite('strength') },
    smallGroup: peers.length < 5,
  };
}
