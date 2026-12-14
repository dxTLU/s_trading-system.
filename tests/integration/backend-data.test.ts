import { describe, expect, it } from 'vitest';
import { ApexApplication } from '../../src/core/application';
import { MemoryStore } from '../../src/data/database';
import { LiveFeed } from '../../src/live/live-feed';
import type { EconomicResponse, FundamentalRow, FundamentalsResponse, HistoryResponse, NewsResponse } from '../../src/live/protocol';

const DAY = 86_400_000;

/** History ending on Friday 2026-12-11: 400 weekdays of a gentle uptrend. */
function history(symbol: string): HistoryResponse {
  const bars: HistoryResponse['bars'] = [];
  let t = Date.UTC(2026, 11, 11);
  let p = 120;
  while (bars.length < 400) {
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) {
      bars.unshift({ date: new Date(t).toISOString().slice(0, 10), open: p, high: p * 1.01, low: p * 0.99, close: p, adjClose: p, volume: 1_000_000 });
      p /= 1.0005;
    }
    t -= DAY;
  }
  return { symbol, name: 'Example Corp', assetClass: 'equity', currency: 'USD', exchange: 'NYSE', range: '2y', bars, provider: 'yahoo', synthetic: false, fetchedAt: Date.UTC(2026, 11, 12), lastBarPartial: false };
}

const blank: Omit<FundamentalRow, 'symbol' | 'fiscal_period' | 'period_type' | 'period_end' | 'filed_at' | 'currency'> = {
  revenue: '', gross_profit: '', operating_income: '', pretax_income: '', income_tax: '', net_income: '', eps: '', interest_expense: '', operating_cash_flow: '', capex: '', dividends_paid: '',
  total_assets: '', total_liabilities: '', total_equity: '', cash: '', total_debt: '', current_assets: '', current_liabilities: '', shares_outstanding: '',
};

function quarter(i: number, revenue: number, filed?: string): FundamentalRow {
  const ends = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31'];
  const end = ends[i] as string;
  const f = filed ?? new Date(Date.parse(end) + 40 * DAY).toISOString().slice(0, 10);
  return { ...blank, symbol: 'EXM', fiscal_period: `Q${(i % 4) + 1}`, period_type: 'quarter', period_end: end, filed_at: `${f}T23:59:00Z`, currency: 'USD', revenue: String(revenue), net_income: String(revenue / 10), total_assets: '5000', total_equity: '2500', total_liabilities: '2500', shares_outstanding: '100', operating_cash_flow: String(revenue / 8) };
}

function fundamentals(): FundamentalsResponse {
  return {
    symbol: 'EXM',
    cik: '0000000042',
    profile: { symbol: 'EXM', name: 'Example Corp', asset_class: 'equity', sector: 'Technology', industry: 'Prepackaged Software', aliases: 'Example' },
    // Seven quarters known by the as-of date, plus a restatement of the first.
    rows: [...[0, 1, 2, 3, 4, 5, 6].map((i) => quarter(i, 1000 + 50 * i)), quarter(0, 990, '2026-04-30')],
    notes: ['test'],
    provider: 'sec-edgar',
    fetchedAt: Date.UTC(2026, 11, 12),
  };
}

function news(at: number, symbol = 'EXM'): NewsResponse {
  return {
    symbol,
    rows: [{ published_at: new Date(at).toISOString(), headline: `Example Corp raises guidance ${at}`, source: 'Reuters', body: '', url: `https://r/${at}`, symbols: symbol }],
    sources: [
      { id: 'yahoo', label: 'Yahoo', count: 1, error: null },
      { id: 'google', label: 'Google', count: 0, error: 'Upstream HTTP 503' },
    ],
    fetchedAt: at,
  };
}

const economic: EconomicResponse = {
  rows: [
    { indicator: 'UNEMPLOYMENT', name: 'Unemployment rate', period: '2026-09-01', released_at: '2026-10-03T23:59:00Z', value: '4.3', unit: '%', frequency: 'monthly', region: 'United States' },
    { indicator: 'UNEMPLOYMENT', name: 'Unemployment rate', period: '2026-10-01', released_at: '2026-11-07T23:59:00Z', value: '4.4', unit: '%', frequency: 'monthly', region: 'United States' },
  ],
  series: [
    { id: 'UNEMPLOYMENT', sourceId: 'UNRATE', observations: 2, vintages: true, error: null },
    { id: 'CPI_YOY', sourceId: 'CPIAUCSL', observations: 0, vintages: true, error: 'Bad series' },
  ],
  vintages: true,
  provider: 'fred-alfred',
  fetchedAt: 0,
};

async function setup() {
  let newsAt = Date.UTC(2026, 11, 10, 15);
  const app = new ApexApplication(new MemoryStore());
  await app.init();
  app.live = new LiveFeed({
    pageUrl: 'http://localhost/',
    fetch: async (url) => {
      const u = new URL(url);
      const sym = u.searchParams.get('symbol');
      const route = u.pathname.split('/').pop();
      const body: unknown =
        route === 'history' ? (sym === 'EXM' ? history('EXM') : null)
        : route === 'news' ? news(newsAt, sym ?? 'EXM')
        : route === 'fundamentals' ? (sym === 'EXM' ? fundamentals() : null)
        : route === 'economic' ? economic
        : null;
      return { ok: body !== null, status: body === null ? 404 : 200, json: async () => body ?? { error: `${sym}: not found` } };
    },
  });
  return { app, nextNews: () => (newsAt += DAY) };
}

const request = { symbols: ['EXM', 'NOPE'], prices: '2y' as const, news: true, fundamentals: true, fundamentalYears: 10, economic: ['UNEMPLOYMENT', 'CPI_YOY'], economicYears: 5 };

describe('downloading from the backend data sources', () => {
  it('stores every kind of data through the import pipeline and reports each result', async () => {
    const { app } = await setup();
    const progress: string[] = [];
    const lines = await app.importBackendData(request, (l) => progress.push(`${l.kind}:${l.target}`));
    const summary = lines.map((l) => `${l.kind}:${l.target}:${l.ok ? 'ok' : 'fail'}`);
    expect(summary).toEqual([
      'prices:EXM:ok',
      'prices:NOPE:fail',
      'news:EXM:ok',
      'fundamentals:EXM:ok',
      'profile:EXM:ok',
      'news:NOPE:ok',
      'fundamentals:NOPE:fail',
      'economic:CPI_YOY:fail',
      'economic:UNEMPLOYMENT:ok',
    ]);
    expect(progress).toHaveLength(lines.length);
    expect(lines.find((l) => l.kind === 'news')?.detail).toMatch(/1 articles \(yahoo 1\); failed: google: Upstream HTTP 503/);
    expect(lines.find((l) => l.kind === 'fundamentals' && l.ok)?.detail).toBe('8 statements (CIK 0000000042)');

    expect(app.asset('EXM')).toMatchObject({ name: 'Example Corp', sector: 'Technology', aliases: ['Example'] });
    expect(app.data.fundamentals.filter((s) => s.symbol === 'EXM')).toHaveLength(8);
    expect(app.data.economic.find((e) => e.id === 'UNEMPLOYMENT')?.observations).toHaveLength(2);
    expect(app.data.news.some((n) => n.source === 'Reuters')).toBe(true);
    const sources = new Set(app.datasets.map((d) => d.source));
    expect(sources).toEqual(new Set(['backend:yahoo', 'backend:news', 'backend:sec-edgar', 'backend:fred-alfred']));
    expect(app.usesSyntheticData).toBe(false);
  });

  it('feeds the engines: the analysis uses downloaded filings, news and macro data', async () => {
    const { app } = await setup();
    await app.importBackendData(request);
    const run = app.analyse('EXM');
    expect(run).not.toBeNull();
    const fund = run!.results.get('fundamental');
    expect(fund?.status).toBe('ok');
    expect(fund?.evidence.length).toBeGreaterThan(0);
    expect(run!.report?.syntheticData).toBe(false);
  });

  it('replaces statements, profile and prices on a second download, and accumulates news', async () => {
    const { app, nextNews } = await setup();
    await app.importBackendData(request);
    const count = (kind: string) => app.datasets.filter((d) => d.kind === kind).length;
    const before = { prices: count('prices'), fundamentals: count('fundamentals'), assets: count('assets'), economic: count('economic'), news: app.data.news.length };
    nextNews();
    await app.importBackendData(request);
    expect(count('prices')).toBe(before.prices);
    expect(count('fundamentals')).toBe(before.fundamentals);
    expect(count('assets')).toBe(before.assets);
    expect(count('economic')).toBe(before.economic);
    expect(app.data.fundamentals.filter((s) => s.symbol === 'EXM')).toHaveLength(8);
    expect(app.data.news.length).toBe(before.news + 1);
    // The price download does not overwrite the profile from filings.
    expect(app.asset('EXM')).toMatchObject({ sector: 'Technology', industry: 'Prepackaged Software' });
    // The same article fetched for two symbols is tagged with both.
    expect(app.data.news.every((n) => n.symbols?.includes('EXM') && n.symbols.includes('NOPE'))).toBe(true); // one new article (NOPE gets the same one as EXM)
  });

  it('keeps statements point-in-time: a restatement is invisible before its filing date', async () => {
    const { app } = await setup();
    await app.importBackendData({ ...request, news: false, economic: [] });
    const q1 = app.data.fundamentals.filter((s) => s.symbol === 'EXM' && s.periodEnd === Date.UTC(2025, 2, 31));
    expect(q1.map((s) => [s.revenue, new Date(s.filedAt).toISOString().slice(0, 10)])).toEqual([
      [1000, '2025-05-10'],
      [990, '2026-04-30'],
    ]);
  });
});
