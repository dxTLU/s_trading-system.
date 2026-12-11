import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { parseCsv, parseCsvObjects } from '../../src/data/csv';
import { importText, ImportError } from '../../src/data/import-manager';
import { parseTimestamp, DAY_MS } from '../../src/utils/time';
import { IndexedDbStore, MemoryStore } from '../../src/data/database';
import { generateDemoDataset } from '../../src/data/datasets/synthetic-demo';

describe('CSV parsing', () => {
  it('handles quotes, escaped quotes, embedded delimiters and CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y","he said ""hi"""\r\n1,2')).toEqual([['a', 'b'], ['x, y', 'he said "hi"'], ['1', '2']]);
  });
  it('detects semicolons and normalises headers', () => {
    const { headers, records } = parseCsvObjects('Date;Adj Close\n2024-01-02;10');
    expect(headers).toEqual(['date', 'adj_close']);
    expect(records[0]?.adj_close).toBe('10');
  });
});

describe('timestamps', () => {
  it('parses dates as UTC and rejects invalid ones', () => {
    expect(parseTimestamp('2024-01-02')).toBe(Date.UTC(2024, 0, 2));
    expect(parseTimestamp('2024-02-30')).toBeNull();
    expect(parseTimestamp('2024-01-02 14:30')).toBe(Date.UTC(2024, 0, 2, 14, 30));
    expect(parseTimestamp('2024-01-02T14:30:00+02:00')).toBe(Date.UTC(2024, 0, 2, 12, 30));
    expect(parseTimestamp('1704153600')).toBe(Date.UTC(2024, 0, 2));
    expect(parseTimestamp('yesterday')).toBeNull();
  });
});

describe('price import validation and normalisation', () => {
  const csv = [
    'Date,Ticker,Open,High,Low,Close,Volume',
    '2024-01-03,abc,10,11,9,10.5,1000',
    '2024-01-02,ABC,9,10,8.5,9.5,900', // out of order
    '2024-01-03,ABC,10,11,9,10.6,1000', // duplicate date (correction)
    '2024-01-04,ABC,10,9,11,10,1000', // high < low
    'not-a-date,ABC,1,1,1,1,1',
    '2024-01-05,ABC,10,11,9,,1000', // missing close
    '2024-01-08,ABC,10.6,"1,000.5",9,10.8,1100', // thousands separator; high fine
  ].join('\n');
  it('rejects invalid rows, sorts, de-duplicates and reports every issue', () => {
    const r = importText(csv, { fileName: 'abc.csv', importedAt: 1 });
    expect(r.kind).toBe('prices');
    if (r.kind !== 'prices') return;
    const s = r.series[0]!;
    expect(s.symbol).toBe('ABC');
    expect(s.bars.map((b) => b.close)).toEqual([9.5, 10.6, 10.8]);
    expect(r.report.rejected).toBe(3);
    const msgs = r.report.issues.map((i) => i.message).join(' | ');
    expect(msgs).toMatch(/high is below/);
    expect(msgs).toMatch(/Unparseable date/);
    expect(msgs).toMatch(/Missing or non-numeric close/);
    expect(msgs).toMatch(/duplicate timestamp/);
    expect(msgs).toMatch(/not in chronological order/);
    expect(s.provenance).toMatchObject({ source: 'file:abc.csv', synthetic: false, importedAt: 1 });
  });
  it('requires a symbol when the file has no symbol column', () => {
    expect(() => importText('date,close\n2024-01-02,10', { fileName: 'x.csv' })).toThrow(ImportError);
    const r = importText('date,close\n2024-01-02,10', { fileName: 'x.csv', defaultSymbol: 'XYZ' });
    expect(r.meta.symbols).toEqual(['XYZ']);
  });
  it('back-adjusts OHLC with adjusted close', () => {
    const r = importText('date,symbol,open,high,low,close,adj_close,volume\n2024-01-02,A,100,110,90,100,50,1', { fileName: 'a.csv' });
    if (r.kind !== 'prices') throw new Error();
    expect(r.series[0]!.bars[0]).toMatchObject({ open: 50, high: 55, low: 45, close: 50 });
  });
});

describe('news and asset import', () => {
  it('imports JSON news, splits symbol lists and skips exact duplicates', () => {
    const json = JSON.stringify([
      { published_at: '2024-01-02T10:00:00Z', source: 'Wire', headline: 'ABC beats estimates', tickers: ['ABC', 'XYZ'] },
      { published_at: '2024-01-02T10:00:00Z', source: 'Wire', headline: 'ABC beats estimates' },
      { published_at: '', source: 'Wire', headline: 'no date' },
    ]);
    const r = importText(json, { fileName: 'n.json' });
    if (r.kind !== 'news') throw new Error('expected news');
    expect(r.items).toHaveLength(1);
    expect(r.items[0]!.symbols).toEqual(['ABC', 'XYZ']);
    expect(r.report.rejected).toBe(2);
  });
  it('imports assets with aliases', () => {
    const r = importText('symbol,name,sector,aliases\nabc,ABC Corp,Tech,ABC;Alpha Beta', { fileName: 'a.csv' });
    if (r.kind !== 'assets') throw new Error();
    expect(r.assets[0]).toMatchObject({ symbol: 'ABC', name: 'ABC Corp', sector: 'Tech', aliases: ['ABC', 'Alpha Beta'], assetClass: 'equity' });
  });
  it('rejects unrecognised files', () => {
    expect(() => importText('foo,bar\n1,2', { fileName: 'z.csv' })).toThrow(/recognise/);
  });
});

describe('storage', () => {
  for (const [name, make] of [
    ['MemoryStore', async () => new MemoryStore()],
    ['IndexedDbStore', async () => IndexedDbStore.open(indexedDB, `apex-test-${Math.random()}`)],
  ] as const) {
    it(`${name}: round-trips data and cascades dataset deletion`, async () => {
      const store = await make();
      const demo = generateDemoDataset(1, 120, 5);
      await store.putPrices(demo.series);
      await store.putNews(demo.news);
      await store.putAssets(demo.assets);
      await store.putEconomic(demo.economic);
      await store.putFundamentals(demo.fundamentals);
      await store.putDataset(demo.meta[0]!);
      await store.putSetting('k', { a: 1 });
      expect((await store.getAllPrices()).length).toBe(10);
      expect((await store.getAllNews()).length).toBe(demo.news.length);
      const byId = (x: { id: string }, y: { id: string }) => x.id.localeCompare(y.id);
      expect((await store.getAllEconomic()).sort(byId)).toEqual([...demo.economic].sort(byId));
      expect((await store.getAllFundamentals()).length).toBe(demo.fundamentals.length);
      expect(await store.getSetting('k')).toEqual({ a: 1 });
      await store.deleteDataset(demo.meta[0]!.id);
      expect(await store.getAllPrices()).toHaveLength(0);
      expect(await store.getAllNews()).toHaveLength(0);
      expect(await store.getAllEconomic()).toHaveLength(0);
      expect(await store.getAllFundamentals()).toHaveLength(0);
      expect(await store.listDatasets()).toHaveLength(0);
      expect(await store.getSetting('k')).toEqual({ a: 1 });
    });
  }
});

describe('synthetic demo data', () => {
  it('is deterministic, internally consistent and labelled synthetic', () => {
    const a = generateDemoDataset(42, 200, 0);
    const b = generateDemoDataset(42, 200, 0);
    expect(a.series[0]!.bars).toEqual(b.series[0]!.bars);
    for (const s of a.series) {
      expect(s.provenance.synthetic).toBe(true);
      for (const bar of s.bars) {
        expect(bar.high).toBeGreaterThanOrEqual(Math.max(bar.open, bar.close) - 0.011);
        expect(bar.low).toBeLessThanOrEqual(Math.min(bar.open, bar.close) + 0.011);
      }
    }
    expect(a.news.every((n) => n.provenance.synthetic)).toBe(true);
    expect(a.economic).toEqual(b.economic);
    expect(a.fundamentals).toEqual(b.fundamentals);
    expect(a.economic.every((s) => s.provenance.synthetic)).toBe(true);
    expect(a.fundamentals.every((f) => f.provenance.synthetic)).toBe(true);
  });

  it('keeps macro releases and filings point-in-time consistent', () => {
    const d = generateDemoDataset(42, 300, 0);
    const end = d.series[0]!.bars.at(-1)!.t + DAY_MS;
    for (const s of d.economic) for (const o of s.observations) {
      expect(o.releasedAt).toBeGreaterThan(o.period);
      expect(o.releasedAt).toBeLessThanOrEqual(end);
    }
    for (const f of d.fundamentals) {
      expect(f.filedAt).toBeGreaterThan(f.periodEnd);
      expect(f.filedAt).toBeLessThanOrEqual(end);
    }
    // Earnings news is published on filing days, never before the statement exists.
    const filings = new Set(d.fundamentals.map((f) => Math.floor(f.filedAt / DAY_MS)));
    const earnings = d.news.filter((n) => /quarterly earnings expectations|misses earnings estimates|results in line/.test(n.headline));
    expect(earnings.length).toBeGreaterThan(0);
    for (const n of earnings) expect(filings.has(Math.floor(n.publishedAt / DAY_MS))).toBe(true);
  });
});
