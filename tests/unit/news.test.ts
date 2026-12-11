import { describe, expect, it } from 'vitest';
import type { AssetInfo, NewsItem, Provenance } from '../../src/core/types';
import { classifyEvent, clusterStories, buildStories, buildEntityMatchers, linkEntities } from '../../src/engines/news';

const prov: Provenance = { source: 'test', datasetId: 'ds', importedAt: 0, synthetic: false };
const H = 3_600_000;
const item = (id: string, t: number, headline: string, source = 'A', symbols?: string[]): NewsItem => ({ id, publishedAt: t, headline, source, provenance: prov, ...(symbols ? { symbols } : {}) });
const assets: AssetInfo[] = [
  { symbol: 'ACME', name: 'Acme Corporation', aliases: ['Acme'], assetClass: 'equity', provenance: prov },
  { symbol: 'GLOBEX', name: 'Globex Inc', assetClass: 'equity', provenance: prov },
];

describe('event classification', () => {
  it.each([
    ['Acme beats quarterly earnings expectations', 'earnings'],
    ['Acme lowers full-year outlook', 'guidance'],
    ['Acme agrees to acquire Globex in all-cash deal', 'merger-acquisition'],
    ['Investors sue Acme over disclosures', 'legal'],
    ['Regulators open investigation into Acme', 'regulatory'],
    ['Acme CEO steps down', 'management'],
    ['Acme unveils new product line', 'product'],
    ['Central bank raises interest rates by 50 basis points', 'monetary-policy'],
    ['Inflation slows more than expected', 'macro-data'],
    ['Analyst upgrades Acme to outperform', 'analyst-rating'],
  ])('%s → %s', (h, type) => {
    expect(classifyEvent(h).primary).toBe(type);
  });
  it('returns low confidence for unclassifiable text', () => {
    const c = classifyEvent('A quiet day');
    expect(c.primary).toBe('other');
    expect(c.confidence).toBeLessThan(0.3);
  });
});

describe('entity linking', () => {
  const m = buildEntityMatchers(assets);
  it('links by tag, name, alias and ticker', () => {
    expect(linkEntities(item('1', 0, 'Acme posts profit'), m).map((l) => l.symbol)).toEqual(['ACME']);
    expect(linkEntities(item('2', 0, 'Shares of GLOBEX slide'), m).map((l) => l.symbol)).toEqual(['GLOBEX']);
    expect(linkEntities(item('3', 0, 'Markets rally', 'A', ['ACME']), m)[0]).toMatchObject({ symbol: 'ACME', via: 'tag' });
    expect(linkEntities(item('4', 0, 'Central bank holds rates'), m)).toHaveLength(0);
  });
  it('dilutes relevance when several companies are mentioned', () => {
    const l = linkEntities(item('5', 0, 'Acme agrees to acquire Globex'), m);
    expect(l).toHaveLength(2);
    expect(l.every((x) => x.relevance < 1)).toBe(true);
  });
});

describe('duplicate story detection', () => {
  it('groups reports of the same event, keeps different events apart', () => {
    const items = [
      item('a', 0, 'Acme beats quarterly earnings expectations as revenue climbs 12%', 'Wire'),
      item('b', 1 * H, 'Acme posts stronger-than-expected profit, revenue up 12%', 'Daily'),
      item('c', 2 * H, 'Acme Corporation quarterly results exceed forecasts; shares rise', 'Courier'),
      item('d', 3 * H, 'Regulators open investigation into Acme', 'Wire'),
      item('e', 80 * H, 'Acme beats quarterly earnings expectations again', 'Wire'), // outside window
      item('f', 1 * H, 'Globex beats quarterly earnings expectations', 'Wire'), // different company
    ];
    const stories = buildStories(items, assets, 100 * H, 30);
    const earnings = stories.find((s) => s.articleIds.includes('a'))!;
    expect(earnings.articleIds.sort()).toEqual(['a', 'b', 'c']);
    expect(earnings.sources).toHaveLength(3);
    expect(stories.find((s) => s.articleIds.includes('d'))!.articleIds).toEqual(['d']);
    expect(stories.find((s) => s.articleIds.includes('e'))!.articleIds).toEqual(['e']);
    expect(stories.find((s) => s.articleIds.includes('f'))!.articleIds).toEqual(['f']);
  });
  it('ignores news published after the as-of time', () => {
    const stories = buildStories([item('x', 10 * H, 'Acme beats estimates')], assets, 5 * H, 30);
    expect(stories).toHaveLength(0);
  });
  it('clusterStories is transitive', () => {
    const s = clusterStories([
      { item: item('1', 0, 'alpha beta gamma delta'), entities: ['X'], eventType: 'other' },
      { item: item('2', H, 'alpha beta gamma delta epsilon'), entities: ['X'], eventType: 'other' },
      { item: item('3', 2 * H, 'beta gamma delta epsilon zeta'), entities: ['X'], eventType: 'other' },
    ]);
    expect(s).toHaveLength(1);
  });
});
