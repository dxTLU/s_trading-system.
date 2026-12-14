import { describe, expect, it } from 'vitest';
import { decodeEntities, parseRss, textOf } from '../../server/sources/rss.ts';
import { createNewsFetcher, dedupeNews, finnhubRows, googleRows, yahooRows } from '../../server/sources/news.ts';
import { alfredRows, createFredFetcher, fredCsvRows, FRED_PRESETS, PRESET_BY_ID } from '../../server/sources/fred.ts';
import { buildProfile, buildStatements, createSecFetcher, nameAliases, sectorFromSic, secTicker, type CompanyFacts, type XbrlFact } from '../../server/sources/sec.ts';
import { TtlCache } from '../../server/sources/cache.ts';
import { lookupIndicator } from '../../src/engines/economic/catalogue.ts';
import { importEconomic, importFundamentals, importNews, importAssets } from '../../src/data/import-manager.ts';
import type { FetchLike } from '../../server/providers/types.ts';

const signal = new AbortController().signal;
const NOW = Date.UTC(2026, 11, 14, 12);

function fakeFetch(answer: (url: string) => { status?: number; body: string | object } | Error) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const a = answer(url);
    if (a instanceof Error) throw a;
    const status = a.status ?? 200;
    return { ok: status < 400, status, headers: { get: () => null }, text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)) };
  };
  return { f, calls };
}

const records = (rows: object[]) => ({ headers: Object.keys(rows[0] as object), records: rows as unknown as Record<string, string>[] });

/* ------------------------------------------------------------------ */
/* News                                                                */
/* ------------------------------------------------------------------ */

const YAHOO_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Yahoo! Finance: AAPL News</title>
<item><title><![CDATA[Apple beats estimates & raises dividend]]></title><link>https://finance.yahoo.com/news/apple-beats-1.html?.tsrc=rss</link>
<description>Apple&#39;s quarterly revenue rose 8%&lt;br/&gt;Shares climbed.</description><guid isPermaLink="false">apple-beats-1</guid><pubDate>Thu, 10 Dec 2026 21:05:00 +0000</pubDate></item>
<item><title>No date item</title><link>https://x</link></item>
<item><title>Apple faces &quot;antitrust&quot; probe in EU</title><link>https://finance.yahoo.com/news/eu-probe.html</link><description></description><pubDate>Fri, 11 Dec 2026 08:00:00 GMT</pubDate></item>
</channel></rss>`;

const GOOGLE_RSS = `<rss version="2.0"><channel>
<item><title>Apple beats estimates &amp; raises dividend - Reuters</title><link>https://news.google.com/rss/articles/abc</link><pubDate>Thu, 10 Dec 2026 21:30:00 GMT</pubDate><description>&lt;a href="https://reuters.com/x"&gt;Apple beats&lt;/a&gt;</description><source url="https://www.reuters.com">Reuters</source></item>
<item><title>iPhone demand slows in China - Bloomberg.com</title><link>https://news.google.com/rss/articles/def</link><pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate></item>
</channel></rss>`;

describe('news sources', () => {
  it('reads RSS items: CDATA, entities, embedded HTML, and skips undated items', () => {
    const items = parseRss(YAHOO_RSS);
    expect(items.map((i) => i.title)).toEqual(['Apple beats estimates & raises dividend', 'No date item', 'Apple faces "antitrust" probe in EU']);
    expect(items[0]?.description).toBe("Apple's quarterly revenue rose 8% Shares climbed.");
    expect(items[0]?.pubDate).toBe(Date.UTC(2026, 11, 10, 21, 5));
    const rows = yahooRows(items, 'AAPL');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ published_at: '2026-12-10T21:05:00.000Z', source: 'Yahoo Finance', symbols: 'AAPL' });
    expect(() => parseRss('<html>blocked</html>')).toThrow(/Not an RSS feed/);
    expect(decodeEntities('&#x2019;&#8212;&bogus;')).toBe('’—&bogus;');
    expect(textOf('<![CDATA[<b>Bold</b> &amp; plain]]>')).toBe('Bold & plain');
  });

  it('takes the publisher from Google News and strips it from the headline', () => {
    const rows = googleRows(parseRss(GOOGLE_RSS), 'AAPL');
    expect(rows.map((r) => [r.headline, r.source])).toEqual([
      ['Apple beats estimates & raises dividend', 'Reuters'],
      ['iPhone demand slows in China', 'Bloomberg.com'],
    ]);
  });

  it('reads Finnhub company news and keeps related tickers', () => {
    const rows = finnhubRows(
      [
        { datetime: 1_765_400_000, headline: 'Apple and Microsoft in AI deal', source: 'MarketWatch', summary: 'Details…', url: 'https://mw/1', related: 'AAPL,MSFT' },
        { datetime: 0, headline: 'bad' },
        { datetime: 1_765_400_100, headline: '  ' },
      ],
      'AAPL',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'MarketWatch', symbols: 'AAPL;MSFT', body: 'Details…' });
  });

  it('removes the same story seen twice (same URL, or same headline within a day)', () => {
    const a = yahooRows(parseRss(YAHOO_RSS), 'AAPL');
    const g = googleRows(parseRss(GOOGLE_RSS), 'AAPL');
    const out = dedupeNews([...a, ...g, { ...(a[0] as (typeof a)[number]), url: 'https://finance.yahoo.com/news/apple-beats-1.html?other' }]);
    expect(out.map((r) => r.headline)).toEqual(['iPhone demand slows in China', 'Apple beats estimates & raises dividend', 'Apple faces "antitrust" probe in EU']);
    // The earliest copy (Yahoo, 21:05) is the one kept.
    expect(out[1]?.source).toBe('Yahoo Finance');
  });

  it('combines sources, reports a failing one, and only fails when all do', async () => {
    const r = fakeFetch((url) => (url.includes('yahoo') ? { body: YAHOO_RSS } : url.includes('google') ? { status: 503, body: '' } : new Error('x')));
    const fetcher = createNewsFetcher({ fetch: r.f, userAgent: 'ua', sources: ['yahoo', 'google', 'finnhub'], finnhubKey: null, now: () => NOW });
    expect(fetcher.sources.map((s) => s.id)).toEqual(['yahoo', 'google']); // finnhub needs a key
    const res = await fetcher.news('AAPL', 'Apple Inc.', signal);
    expect(res.rows).toHaveLength(2);
    expect(res.sources).toEqual([
      { id: 'yahoo', label: expect.any(String), count: 2, error: null },
      { id: 'google', label: expect.any(String), count: 0, error: 'Upstream HTTP 503' },
    ]);
    expect(r.calls.find((c) => c.url.includes('google'))?.url).toContain(encodeURIComponent('"Apple Inc." OR AAPL stock'));
    const down = createNewsFetcher({ fetch: fakeFetch(() => ({ status: 500, body: '' })).f, userAgent: 'ua', sources: ['yahoo'], finnhubKey: null });
    await expect(down.news('AAPL', null, signal)).rejects.toThrow(/Every news source failed/);
  });

  it('produces rows the news importer accepts', () => {
    const rows = dedupeNews([...yahooRows(parseRss(YAHOO_RSS), 'AAPL'), ...googleRows(parseRss(GOOGLE_RSS), 'AAPL')]);
    const { headers, records: recs } = records(rows);
    const res = importNews(headers, recs, { fileName: 'AAPL news', source: 'backend:news' });
    expect(res.items).toHaveLength(3);
    expect(res.items.every((i) => i.symbols?.[0] === 'AAPL')).toBe(true);
    expect(new Set(res.items.map((i) => i.source))).toEqual(new Set(['Yahoo Finance', 'Bloomberg.com']));
    expect(res.meta.validation.errors).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* FRED                                                                */
/* ------------------------------------------------------------------ */

describe('FRED economic series', () => {
  const cpi = PRESET_BY_ID.get('CPI_YOY')!;

  it('maps every preset to an indicator the Economic engine interprets', () => {
    for (const p of FRED_PRESETS) expect(lookupIndicator(p.id)?.id, p.id).toBe(p.id);
  });

  it('keeps each vintage as a release, and leaves bulk-loaded history for APEX to estimate', () => {
    const rows = alfredRows(
      [
        { date: '1990-01-01', realtime_start: '1996-12-01', realtime_end: '9999-12-31', value: '5.2' },
        { date: '2026-09-01', realtime_start: '2026-10-15', realtime_end: '2026-11-12', value: '3.0' },
        { date: '2026-09-01', realtime_start: '2026-11-13', realtime_end: '9999-12-31', value: '3.1' },
        { date: '2026-10-01', realtime_start: '2026-11-13', realtime_end: '9999-12-31', value: '.' },
      ],
      cpi,
    );
    expect(rows.map((r) => [r.period, r.released_at, r.value])).toEqual([
      ['1990-01-01', '', '5.2'],
      ['2026-09-01', '2026-10-15T23:59:00Z', '3'],
      ['2026-09-01', '2026-11-13T23:59:00Z', '3.1'],
    ]);
    const res = importEconomic(...(Object.values(records(rows)) as [string[], Record<string, string>[]]), { fileName: 'fred', source: 'backend:fred-alfred' });
    const s = res.series[0]!;
    expect(s.id).toBe('CPI_YOY');
    // The September value: first published 3.0, revised to 3.1.
    expect(s.observations.filter((o) => o.period === Date.UTC(2026, 8, 1)).map((o) => o.value)).toEqual([3, 3.1]);
  });

  it('reads the keyless CSV (old and new header), skipping gaps and old rows', () => {
    const csv = 'observation_date,CPIAUCSL_PC1\n2010-01-01,2.6\n2025-01-01,3.0\n2025-02-01,.\n2025-03-01,2.4\n';
    expect(fredCsvRows(csv, cpi, '2020-01-01').map((r) => [r.period, r.value, r.released_at])).toEqual([
      ['2025-01-01', '3', ''],
      ['2025-03-01', '2.4', ''],
    ]);
    expect(fredCsvRows('DATE,UNRATE\n2025-01-01,4.0', PRESET_BY_ID.get('UNEMPLOYMENT')!, '2020-01-01')).toHaveLength(1);
    expect(() => fredCsvRows('<html>', cpi, '2020-01-01')).toThrow(/unexpected/);
  });

  it('uses ALFRED with a key and the CSV without, and reports per-series failures', async () => {
    const withKey = fakeFetch((url) => (url.includes('UNRATE') ? { status: 400, body: { error_message: 'Bad series' } } : { body: { observations: [{ date: '2026-09-01', realtime_start: '2026-10-15', value: '3.0' }] } }));
    const fred = createFredFetcher({ fetch: withKey.f, apiKey: 'k3y', userAgent: 'ua', now: () => NOW });
    const res = await fred.series(['CPI_YOY', 'UNEMPLOYMENT'], 5, signal);
    expect(res.vintages).toBe(true);
    expect(res.series.map((s) => [s.id, s.observations, !!s.error])).toEqual([
      ['CPI_YOY', 1, false],
      ['UNEMPLOYMENT', 0, true],
    ]);
    expect(withKey.calls[0]?.url).toMatch(/api\.stlouisfed\.org\/fred\/series\/observations\?series_id=CPIAUCSL&units=pc1&observation_start=2021-12-14&realtime_start=1776-07-04/);

    const noKey = fakeFetch(() => ({ body: 'observation_date,X\n2025-01-01,1' }));
    const csv = await createFredFetcher({ fetch: noKey.f, apiKey: null, userAgent: 'ua', now: () => NOW }).series(['PAYROLLS'], 5, signal);
    expect(csv.vintages).toBe(false);
    expect(noKey.calls[0]?.url).toBe('https://fred.stlouisfed.org/graph/fredgraph.csv?id=PAYEMS&cosd=2021-12-14&transformation=chg');
  });
});

/* ------------------------------------------------------------------ */
/* SEC EDGAR                                                           */
/* ------------------------------------------------------------------ */

type F = Partial<XbrlFact> & { end: string; val: number; filed: string };
const fact = (start: string | undefined, end: string, val: number, filed: string, form: string, fy: number, fp: string): F => ({ ...(start ? { start } : {}), end, val, filed, form, fy, fp, accn: `${filed}-${form}` });

/** Calendar fiscal year 2024 as a company would file it, plus a restated Q1 in 2025. */
function companyFacts(): CompanyFacts {
  const q1 = '2024-04-25', q2 = '2024-07-25', q3 = '2024-10-24', k = '2025-02-01', q1n = '2025-04-24';
  return {
    cik: 1234,
    entityName: 'Example Corp',
    facts: {
      'us-gaap': {
        RevenueFromContractWithCustomerExcludingAssessedTax: {
          units: {
            USD: [
              fact('2024-01-01', '2024-03-31', 100, q1, '10-Q', 2024, 'Q1'),
              fact('2024-04-01', '2024-06-30', 110, q2, '10-Q', 2024, 'Q2'),
              fact('2024-01-01', '2024-06-30', 210, q2, '10-Q', 2024, 'Q2'),
              fact('2024-07-01', '2024-09-30', 120, q3, '10-Q', 2024, 'Q3'),
              fact('2024-01-01', '2024-09-30', 330, q3, '10-Q', 2024, 'Q3'),
              fact('2024-01-01', '2024-12-31', 450, k, '10-K', 2024, 'FY'),
              // Comparative in next year's Q1 10-Q: restated.
              fact('2024-01-01', '2024-03-31', 105, q1n, '10-Q', 2025, 'Q1'),
              // Not a periodic report: ignored.
              fact('2024-01-01', '2024-03-31', 999, '2024-04-20', '8-K', 2024, 'Q1'),
            ],
          },
        },
        NetIncomeLoss: {
          units: {
            USD: [
              fact('2024-01-01', '2024-03-31', 10, q1, '10-Q', 2024, 'Q1'),
              fact('2024-04-01', '2024-06-30', 11, q2, '10-Q', 2024, 'Q2'),
              fact('2024-07-01', '2024-09-30', 12, q3, '10-Q', 2024, 'Q3'),
              fact('2024-01-01', '2024-09-30', 33, q3, '10-Q', 2024, 'Q3'),
              fact('2024-01-01', '2024-12-31', 48, k, '10-K', 2024, 'FY'),
            ],
          },
        },
        NetCashProvidedByUsedInOperatingActivities: {
          units: {
            USD: [
              fact('2024-01-01', '2024-03-31', 30, q1, '10-Q', 2024, 'Q1'),
              fact('2024-01-01', '2024-06-30', 70, q2, '10-Q', 2024, 'Q2'),
              fact('2024-01-01', '2024-09-30', 100, q3, '10-Q', 2024, 'Q3'),
              fact('2024-01-01', '2024-12-31', 150, k, '10-K', 2024, 'FY'),
            ],
          },
        },
        EarningsPerShareDiluted: { units: { 'USD/shares': [fact('2024-01-01', '2024-03-31', 0.5, q1, '10-Q', 2024, 'Q1'), fact('2024-01-01', '2024-12-31', 2.4, k, '10-K', 2024, 'FY')] } },
        Assets: { units: { USD: [fact(undefined, '2024-03-31', 1000, q1, '10-Q', 2024, 'Q1'), fact(undefined, '2024-12-31', 1100, k, '10-K', 2024, 'FY')] } },
        LiabilitiesAndStockholdersEquity: { units: { USD: [fact(undefined, '2024-12-31', 1100, k, '10-K', 2024, 'FY')] } },
        StockholdersEquity: { units: { USD: [fact(undefined, '2024-03-31', 600, q1, '10-Q', 2024, 'Q1'), fact(undefined, '2024-12-31', 650, k, '10-K', 2024, 'FY')] } },
        LongTermDebtNoncurrent: { units: { USD: [fact(undefined, '2024-12-31', 200, k, '10-K', 2024, 'FY')] } },
        LongTermDebtCurrent: { units: { USD: [fact(undefined, '2024-12-31', 20, k, '10-K', 2024, 'FY')] } },
        CommercialPaper: { units: { USD: [fact(undefined, '2024-12-31', 5, k, '10-K', 2024, 'FY')] } },
      },
    },
  };
}

describe('SEC EDGAR statements', () => {
  const built = buildStatements('EXM', companyFacts(), 10, NOW);
  const q = (end: string) => built.rows.filter((r) => r.period_type === 'quarter' && r.period_end === end);

  it('emits one quarter per period, deriving year-to-date cash flows and the fourth quarter', () => {
    const firsts = ['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31'].map((e) => q(e)[0]!);
    expect(firsts.map((r) => r.fiscal_period)).toEqual(['2024-Q1', '2024-Q2', '2024-Q3', '2024-Q4']);
    expect(firsts.map((r) => r.revenue)).toEqual(['100', '110', '120', '120']);
    expect(firsts.map((r) => r.net_income)).toEqual(['10', '11', '12', '15']);
    expect(firsts.map((r) => r.operating_cash_flow)).toEqual(['30', '40', '30', '50']);
    expect(firsts.map((r) => r.filed_at)).toEqual(['2024-04-25T23:59:00Z', '2024-07-25T23:59:00Z', '2024-10-24T23:59:00Z', '2025-02-01T23:59:00Z']);
    // Per-share figures are not additive: Q4 EPS is left empty rather than derived.
    expect(firsts.map((r) => r.eps)).toEqual(['0.5', '', '', '']);
    expect(firsts[0]?.currency).toBe('USD');
  });

  it('adds a later row for a restated period, dated by the restating filing', () => {
    expect(q('2024-03-31').map((r) => [r.revenue, r.filed_at])).toEqual([
      ['100', '2024-04-25T23:59:00Z'],
      ['105', '2025-04-24T23:59:00Z'],
    ]);
  });

  it('builds the annual statement and derives missing balance-sheet totals', () => {
    const fy = built.rows.filter((r) => r.period_type === 'annual');
    expect(fy).toHaveLength(1);
    expect(fy[0]).toMatchObject({ fiscal_period: 'FY2024', revenue: '450', net_income: '48', operating_cash_flow: '150', eps: '2.4', total_assets: '1100', total_liabilities: '450', total_equity: '650', total_debt: '225' });
  });

  it('produces rows the fundamentals importer accepts, with the restatement recognised', () => {
    const { headers, records: recs } = records(built.rows);
    const res = importFundamentals(headers, recs, { fileName: 'EXM statements (SEC)', source: 'backend:sec-edgar' });
    expect(res.meta.validation.errors).toBe(0);
    expect(res.statements).toHaveLength(built.rows.length);
    const q1 = res.statements.filter((s) => s.periodType === 'quarter' && s.periodEnd === Date.UTC(2024, 2, 31));
    expect(q1.map((s) => s.revenue)).toEqual([100, 105]);
    expect(q1[1]?.filedAt).toBe(Date.parse('2025-04-24T23:59:00Z'));
  });

  it('refuses companies without US-GAAP data', () => {
    expect(() => buildStatements('FRGN', { facts: { 'ifrs-full': {} } }, 10, NOW)).toThrow(/IFRS/);
  });
});

describe('SEC EDGAR profile', () => {
  it.each([
    ['3571', 'Technology'],
    ['7372', 'Technology'],
    ['2834', 'Health Care'],
    ['6022', 'Financials'],
    ['4911', 'Utilities'],
    ['2911', 'Energy'],
    ['5331', 'Consumer Discretionary'],
    ['2080', 'Consumer Staples'],
    ['5411', 'Consumer Staples'],
    ['3721', 'Industrials'],
    ['', ''],
  ])('SIC %s → %s', (sic, sector) => {
    expect(sectorFromSic(sic)).toBe(sector);
  });

  it('derives short names for news linking', () => {
    expect(nameAliases('Apple Inc.')).toEqual(['Apple']);
    expect(nameAliases('The Coca-Cola Company')).toEqual(['Coca-Cola']);
    expect(nameAliases('Alphabet Inc.', ['Google Inc.'])).toEqual(['Alphabet', 'Google Inc.', 'Google']);
    expect(nameAliases('Meta Platforms, Inc.')).toEqual(['Meta Platforms']);
  });

  it('builds an asset row the asset importer accepts', () => {
    const p = buildProfile('AAPL', { name: 'Apple Inc.', sic: '3571', sicDescription: 'Electronic Computers', formerNames: [{ name: 'APPLE COMPUTER INC' }] });
    expect(p).toEqual({ symbol: 'AAPL', name: 'Apple Inc.', asset_class: 'equity', sector: 'Technology', industry: 'Electronic Computers', aliases: 'Apple;Apple Computer Inc;Apple Computer' });
    const res = importAssets(...(Object.values(records([p])) as [string[], Record<string, string>[]]), { fileName: 'AAPL profile', source: 'backend:sec-edgar' });
    expect(res.assets[0]).toMatchObject({ symbol: 'AAPL', sector: 'Technology', aliases: ['Apple', 'Apple Computer Inc', 'Apple Computer'] });
  });

  it('looks up the CIK, identifies itself to the SEC, and explains unknown tickers', async () => {
    const r = fakeFetch((url) => {
      if (url.endsWith('company_tickers.json')) return { body: { '0': { cik_str: 1234, ticker: 'EXM', title: 'Example Corp' }, '1': { cik_str: 1067983, ticker: 'BRK-B', title: 'Berkshire Hathaway' } } };
      if (url.includes('companyfacts')) return { body: companyFacts() };
      if (url.includes('submissions')) return { body: { name: 'Example Corp', sic: '3571', sicDescription: 'Electronic Computers' } };
      return { status: 404, body: '' };
    });
    const sec = createSecFetcher({ fetch: r.f, userAgent: 'APEX test test@example.com', now: () => NOW, minGapMs: 0 });
    const res = await sec.fundamentals('EXM', 10, signal);
    expect(res).toMatchObject({ symbol: 'EXM', cik: '0000001234', provider: 'sec-edgar', profile: { name: 'Example Corp', sector: 'Technology' } });
    expect(r.calls.map((c) => c.url)).toEqual([
      'https://www.sec.gov/files/company_tickers.json',
      'https://data.sec.gov/api/xbrl/companyfacts/CIK0000001234.json',
      'https://data.sec.gov/submissions/CIK0000001234.json',
    ]);
    expect(r.calls.every((c) => c.headers['user-agent'] === 'APEX test test@example.com')).toBe(true);
    expect(secTicker('BRK.B')).toBe('BRK-B');
    expect(await sec.companyName('BRK.B', signal)).toBe('Berkshire Hathaway');
    await expect(sec.fundamentals('SPY', 10, signal)).rejects.toMatchObject({ name: 'SymbolError', message: expect.stringMatching(/not in the SEC's list/) });
    expect(r.calls.filter((c) => c.url.endsWith('company_tickers.json'))).toHaveLength(1); // ticker list cached
  });

  it('is off, and says why, without a contact User-Agent', async () => {
    const sec = createSecFetcher({ fetch: fakeFetch(() => ({ body: {} })).f, userAgent: null });
    expect(sec.enabled).toBe(false);
    expect(sec.note).toMatch(/APEX_SEC_USER_AGENT/);
    await expect(sec.fundamentals('AAPL', 10, signal)).rejects.toThrow(/APEX_SEC_USER_AGENT/);
    expect(await sec.companyName('AAPL', signal)).toBeNull();
  });
});

describe('cache', () => {
  it('shares in-flight loads, expires entries, and does not cache failures', async () => {
    let t = 0;
    let loads = 0;
    const c = new TtlCache<number>(1000, 10, () => t);
    const load = async () => ++loads;
    const [a, b] = await Promise.all([c.get('k', load), c.get('k', load)]);
    expect([a, b, loads]).toEqual([1, 1, 1]);
    t = 999;
    expect(await c.get('k', load)).toBe(1);
    t = 1000;
    expect(await c.get('k', load)).toBe(2);
    await expect(c.get('bad', async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await c.get('bad', load)).toBe(3);
  });
});
