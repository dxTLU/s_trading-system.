import { describe, expect, it } from 'vitest';
import type { AnalysisContext, AssetInfo, FinancialStatement, PriceBar, Provenance } from '../../src/core/types';
import { importText } from '../../src/data/import-manager';
import { statementsAsOf } from '../../src/data/point-in-time';
import { buildContext } from '../../src/core/intelligence-coordinator';
import {
  comparePeers,
  computeMetrics,
  fundamentalEngine,
  midrankPercentile,
  piotroski,
  symbolStatements,
  trailing,
  type PeerRow,
} from '../../src/engines/fundamental';
import { DAY_MS } from '../../src/utils/time';

const prov: Provenance = { source: 'test', datasetId: 'ds_t', importedAt: 0, synthetic: false };
const QEND = [Date.UTC(2022, 2, 31), Date.UTC(2022, 5, 30), Date.UTC(2022, 8, 30), Date.UTC(2022, 11, 31), Date.UTC(2023, 2, 31), Date.UTC(2023, 5, 30), Date.UTC(2023, 8, 30), Date.UTC(2023, 11, 31)];

/** Eight quarters with round numbers so every ratio can be checked by hand. */
function fixture(symbol = 'ABC'): FinancialStatement[] {
  return QEND.map((periodEnd, q) => {
    const cur = q >= 4;
    return {
      id: `${symbol}${q}`,
      symbol,
      periodType: 'quarter',
      fiscalPeriod: `Q${q}`,
      periodEnd,
      filedAt: periodEnd + 30 * DAY_MS,
      revenue: cur ? 120 : 100,
      grossProfit: cur ? 54 : 40,
      operatingIncome: cur ? 18 : 10,
      interestExpense: 2,
      pretaxIncome: cur ? 16 : 8,
      incomeTax: cur ? 3.2 : 1.6,
      netIncome: cur ? 12.8 : 6.4,
      eps: cur ? 1.28 : 0.64,
      operatingCashFlow: cur ? 15 : 8,
      capex: 5,
      dividendsPaid: 1,
      totalAssets: cur ? 500 : 480,
      totalLiabilities: 200,
      totalEquity: cur ? 300 : 280,
      cash: cur ? 50 : 40,
      totalDebt: cur ? 100 : 110,
      currentAssets: cur ? 150 : 120,
      currentLiabilities: 100,
      sharesOutstanding: 10,
      provenance: prov,
    } satisfies FinancialStatement;
  });
}

const bars = (close: number, until: number): PriceBar[] => [
  { t: until - 2 * DAY_MS, open: close, high: close, low: close, close: close * 0.9, volume: 1 },
  { t: until, open: close, high: close, low: close, close, volume: 1 },
];

describe('fundamentals import', () => {
  it('estimates missing filing dates, detects annual reports and stores restatements', () => {
    const csv = [
      'symbol,fiscal_period,period_end,revenue,net_income,total_assets,total_liabilities,total_equity',
      'XYZ,2024-Q1,2024-03-31,100,10,500,300,200',
      'XYZ,FY2023,2023-12-31,380,35,480,290,190',
      'XYZ,2024-Q2,2024-06-30,-5,1,500,300,200', // negative revenue
    ].join('\n');
    const r = importText(csv, { fileName: 'f.csv', importedAt: 1 });
    if (r.kind !== 'fundamentals') throw new Error(`wrong kind ${r.kind}`);
    expect(r.statements).toHaveLength(2);
    const q1 = r.statements.find((s) => s.fiscalPeriod === '2024-Q1')!;
    expect(q1.filingEstimated).toBe(true);
    expect(q1.filedAt).toBe(Date.UTC(2024, 2, 31) + 45 * DAY_MS);
    const fy = r.statements.find((s) => s.periodType === 'annual')!;
    expect(fy.filedAt).toBe(Date.UTC(2023, 11, 31) + 75 * DAY_MS);
    expect(r.report.rejected).toBe(1);
  });

  it('flags balance sheets that do not add up', () => {
    const csv = ['symbol,period_end,filed_at,revenue,total_assets,total_liabilities,total_equity', 'XYZ,2024-03-31,2024-04-30,100,500,300,100'].join('\n');
    const r = importText(csv, { fileName: 'f.csv', importedAt: 1 });
    expect(r.report.issues.some((i) => /assets ≠ liabilities \+ equity/.test(i.message))).toBe(true);
  });
});

describe('trailing twelve months', () => {
  it('sums four contiguous quarters and compares with the year before', () => {
    const { quarters, annuals } = symbolStatements(fixture(), 'ABC');
    const cur = trailing(quarters, annuals, 0)!;
    const prior = trailing(quarters, annuals, 1)!;
    expect(cur.basis).toBe('ttm');
    expect(cur.flows.revenue).toBe(480);
    expect(prior.flows.revenue).toBe(400);
    expect(cur.flows.netIncome).toBeCloseTo(51.2);
    expect(cur.balance.fiscalPeriod).toBe('Q7');
  });
  it('refuses to sum quarters with a gap', () => {
    const f = fixture().filter((s) => s.fiscalPeriod !== 'Q5');
    const { quarters, annuals } = symbolStatements(f, 'ABC');
    expect(trailing(quarters, annuals, 0)).toBeNull();
  });
  it('prefers a more recent annual report', () => {
    const fy: FinancialStatement = { ...fixture()[7]!, id: 'fy', periodType: 'annual', fiscalPeriod: 'FY2024', periodEnd: Date.UTC(2024, 11, 31), filedAt: Date.UTC(2025, 2, 1), revenue: 600 };
    const { quarters, annuals } = symbolStatements([...fixture(), fy], 'ABC');
    const t = trailing(quarters, annuals, 0)!;
    expect(t.basis).toBe('annual');
    expect(t.flows.revenue).toBe(600);
  });
});

describe('ratios (hand-checked)', () => {
  const asOf = Date.UTC(2024, 1, 15);
  const m = computeMetrics('ABC', fixture(), bars(20, asOf), asOf)!;
  it('growth and margins', () => {
    expect(m.revenueGrowth).toBeCloseTo(0.2);
    expect(m.netIncomeGrowth).toBeCloseTo(1.0);
    expect(m.grossMargin).toBeCloseTo(0.45);
    expect(m.operatingMargin).toBeCloseTo(0.15);
    expect(m.operatingMarginChange).toBeCloseTo(0.05);
  });
  it('cash flow, leverage and returns', () => {
    expect(m.freeCashFlow).toBeCloseTo(40);
    expect(m.cashConversion).toBeCloseTo(60 / 51.2);
    expect(m.accrualsRatio).toBeCloseTo((51.2 - 60) / 490);
    expect(m.debtToEquity).toBeCloseTo(100 / 300);
    expect(m.netDebtToEbit).toBeCloseTo(50 / 72);
    expect(m.interestCoverage).toBeCloseTo(9);
    expect(m.currentRatio).toBeCloseTo(1.5);
    expect(m.roe).toBeCloseTo(51.2 / 290);
    expect(m.roa).toBeCloseTo(51.2 / 490);
    expect(m.taxRate).toBeCloseTo(0.2);
    expect(m.taxRateAssumed).toBe(false);
    expect(m.roic).toBeCloseTo((72 * 0.8) / 350);
  });
  it('valuation uses the last price at or before the as-of date', () => {
    expect(m.price).toBe(20);
    expect(m.marketCap).toBe(200);
    expect(m.pe).toBeCloseTo(200 / 51.2);
    expect(m.ps).toBeCloseTo(200 / 480);
    expect(m.pb).toBeCloseTo(200 / 300);
    expect(m.evToEbit).toBeCloseTo(250 / 72);
    expect(m.fcfYield).toBeCloseTo(0.2);
    expect(m.dividendYield).toBeCloseTo(0.02);
    expect(m.unitsCheck).toBeCloseTo(1);
    // A later price must not leak into an earlier valuation.
    const early = computeMetrics('ABC', fixture(), [...bars(20, asOf), { t: asOf + DAY_MS, open: 99, high: 99, low: 99, close: 99, volume: 1 }], asOf)!;
    expect(early.price).toBe(20);
  });
  it('leaves ratios undefined rather than guessing', () => {
    const loss = fixture().map((s) => ({ ...s, operatingIncome: -5, netIncome: -8, pretaxIncome: -7, incomeTax: 0 }));
    const lm = computeMetrics('ABC', loss, bars(20, asOf), asOf)!;
    expect(lm.pe).toBeNull();
    expect(lm.interestCoverage).toBeNull();
    expect(lm.evToEbit).toBeNull();
    expect(lm.netIncomeGrowth).toBeNull();
  });
});

describe('Piotroski F-score', () => {
  it('scores an improving company 9/9', () => {
    const m = computeMetrics('ABC', fixture(), bars(20, Date.UTC(2024, 1, 15)), Date.UTC(2024, 1, 15))!;
    const f = piotroski(m);
    expect(f.tested).toBe(9);
    expect(f.score).toBe(9);
  });
  it('excludes untestable items from the denominator', () => {
    const f0 = fixture().map(({ grossProfit: _g, currentAssets: _c, ...rest }) => rest as FinancialStatement);
    const m = computeMetrics('ABC', f0, undefined, Date.UTC(2024, 1, 15))!;
    const f = piotroski(m);
    expect(f.tested).toBe(7);
    expect(f.tests.find((t) => t.id === 'dmargin')!.pass).toBeNull();
  });
});

describe('peer comparison', () => {
  it('uses mid-rank percentiles', () => {
    expect(midrankPercentile(3, [1, 2, 3, 4])).toBeCloseTo(62.5);
    expect(midrankPercentile(1, [1, 1])).toBeCloseTo(50);
  });
  it('falls back from industry to sector to all equities and orients "lower is better"', () => {
    const row = (symbol: string, de: number, g: number): PeerRow => ({ symbol, financials: false, values: { debtToEquity: de, revenueGrowth: g } });
    const rows = [row('A', 0.1, 0.3), row('B', 0.5, 0.2), row('C', 1.0, 0.1), row('D', 2.0, 0.0)];
    const member = (r: PeerRow) => (r.symbol === 'A' || r.symbol === 'B' ? { industry: 'Chips', sector: 'Tech' } : { industry: 'Oil', sector: 'Energy' });
    const p = comparePeers('A', rows, { industry: 'Chips', sector: 'Tech' }, member)!;
    expect(p.group).toBe('all equities');
    expect(p.percentiles.debtToEquity).toBeCloseTo(100 - 12.5); // lowest leverage = best
    expect(p.percentiles.revenueGrowth).toBeCloseTo(87.5);
    expect(p.smallGroup).toBe(true);
  });
});

describe('fundamental engine', () => {
  const asset = (symbol: string, over: Partial<AssetInfo> = {}): AssetInfo => ({ symbol, name: symbol, assetClass: 'equity', sector: 'Technology', industry: 'Software', provenance: prov, ...over });
  const asOf = Date.UTC(2024, 1, 15);
  const ctxFor = (statements: FinancialStatement[], a: AssetInfo, at = asOf): AnalysisContext => ({
    asOf: at,
    symbol: a.symbol,
    asset: a,
    bars: bars(20, at),
    universe: new Map([[a.symbol, bars(20, at)]]),
    assets: new Map([[a.symbol, a]]),
    news: [],
    economic: [],
    fundamentals: statementsAsOf(statements, at),
  });

  it('is not applicable to indices and says so', () => {
    const r = fundamentalEngine.run(ctxFor(fixture('IDX'), asset('IDX', { assetClass: 'index' })), new Map());
    expect(r.status).toBe('not-applicable');
  });

  it('reports growth, margin expansion and a high F-score as evidence', () => {
    const r = fundamentalEngine.run(ctxFor(fixture(), asset('ABC')), new Map());
    expect(r.status).toBe('ok');
    const claims = r.evidence.map((e) => e.claim).join(' | ');
    expect(claims).toMatch(/Revenue grew 20\.0%/);
    expect(claims).toMatch(/Operating margin expanded 5\.0 pp/);
    expect(claims).toMatch(/Piotroski F-score 9\/9/);
    expect(r.evidence.every((e) => e.observedAt <= asOf)).toBe(true);
  });

  it('excludes leverage evidence for financials and explains why', () => {
    const levered = fixture('BNK').map((s) => ({ ...s, totalDebt: 5000, interestExpense: 40 }));
    const r = fundamentalEngine.run(ctxFor(levered, asset('BNK', { sector: 'Financials', industry: 'Banks' })), new Map());
    expect(r.evidence.some((e) => /Leverage is high/.test(e.claim))).toBe(false);
    expect(r.limitations.some((l) => /Financials/.test(l.message))).toBe(true);
    const nonBank = fundamentalEngine.run(ctxFor(fixture('IND').map((s) => ({ ...s, totalDebt: 5000, interestExpense: 40 })), asset('IND')), new Map());
    expect(nonBank.evidence.some((e) => /Leverage is high/.test(e.claim))).toBe(true);
  });

  it('flags stale filings', () => {
    const r = fundamentalEngine.run(ctxFor(fixture(), asset('ABC'), Date.UTC(2024, 6, 1)), new Map());
    expect(r.limitations.some((l) => /newer filing may be missing/.test(l.message))).toBe(true);
  });
});

describe('point-in-time filings', () => {
  const restated: FinancialStatement = { ...fixture()[7]!, id: 'ABC7r', revenue: 130, filedAt: Date.UTC(2024, 2, 20) };
  const all = [...fixture(), restated];
  const a: AssetInfo = { symbol: 'ABC', name: 'ABC', assetClass: 'equity', provenance: prov };
  const data = {
    prices: new Map([['ABC', { symbol: 'ABC', bars: bars(20, Date.UTC(2024, 5, 1)), provenance: prov }]]),
    news: [],
    assets: new Map([['ABC', a]]),
    economic: [],
    fundamentals: all,
    version: 1,
  };
  const ttmRevenue = (asOf: number) => {
    const ctx = buildContext(data, 'ABC', asOf);
    return computeMetrics('ABC', ctx.fundamentals, ctx.bars, asOf)?.current.flows.revenue;
  };
  it('excludes statements filed after the as-of date', () => {
    // Q7 (period end 2023-12-31) is filed 2024-01-30.
    expect(ttmRevenue(Date.UTC(2024, 0, 29))).toBe(100 + 120 * 3);
    expect(ttmRevenue(Date.UTC(2024, 0, 31))).toBe(480);
  });
  it('uses a restatement only from its own filing date', () => {
    expect(ttmRevenue(Date.UTC(2024, 2, 19))).toBe(480);
    expect(ttmRevenue(Date.UTC(2024, 2, 21))).toBe(490);
  });
});
