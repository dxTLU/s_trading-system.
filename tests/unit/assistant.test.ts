import { describe, expect, it } from 'vitest';
import { interpret, extractSymbols } from '../../src/assistant/query-interpreter';
import { answer } from '../../src/assistant/research-assistant';
import { ApexApplication } from '../../src/core/application';
import { MemoryStore } from '../../src/data/database';
import type { AssetInfo } from '../../src/core/types';

const prov = { source: 't', datasetId: 'd', importedAt: 0, synthetic: false };
const assets: AssetInfo[] = [
  { symbol: 'NWSC', name: 'Northwind Semiconductor', aliases: ['Northwind'], assetClass: 'equity', provenance: prov },
  { symbol: 'QBIT', name: 'Quillon Software', aliases: ['Quillon'], assetClass: 'equity', provenance: prov },
];

describe('query interpreter', () => {
  it.each([
    ['Why did NWSC move today?', 'why-move'],
    ['What recent news might affect Quillon?', 'news'],
    ['What are the biggest risks facing NWSC?', 'risks'],
    ['Compare NWSC and QBIT', 'compare'],
    ['What is happening across the broader market?', 'market'],
    ['Which parts of my analysis are uncertain?', 'uncertainty'],
    ['Which economic indicators could influence this sector?', 'economic'],
    ['NWSC', 'assessment'],
  ])('%s → %s', (q, intent) => {
    expect(interpret(q, assets, ['NWSC', 'QBIT']).intent).toBe(intent);
  });
  it('extracts symbols from tickers and names in order', () => {
    expect(extractSymbols('Is Quillon better than nwsc?', assets, ['NWSC', 'QBIT'])).toEqual(['QBIT', 'NWSC']);
  });
});

describe('research assistant answers', () => {
  it('answers from engine output and admits unbuilt modules', async () => {
    const app = new ApexApplication(new MemoryStore());
    await app.init();
    await app.loadDemo();
    const a = answer(app, 'Why did NWSC move?');
    expect(a.intent).toBe('why-move');
    expect(a.paragraphs.join(' ')).toMatch(/moved/);
    const f = answer(app, 'How is the valuation of NWSC?');
    expect(f.intent).toBe('fundamentals');
    expect(f.sources).toContain('Fundamental Intelligence');
    expect(f.table?.rows.some((r) => r[0] === 'P/E · P/S')).toBe(true);
    const e = answer(app, 'How does inflation affect DBND?');
    expect(e.intent).toBe('economic');
    expect(e.paragraphs.join(' ')).toMatch(/Regime:/);
    // Fundamentals do not apply to a bond fund: the assistant says so rather than inventing figures.
    const nf = answer(app, 'What do the fundamentals of DBND look like?');
    expect(nf.paragraphs.join(' ')).toMatch(/not applicable/i);
    const pat = answer(app, 'Find historical analogues for NWSC');
    expect(pat.paragraphs.join(' ')).toMatch(/not built yet/);
    const c = answer(app, 'Compare HLEN and BRPT');
    expect(c.table?.rows).toHaveLength(2);
    expect(c.table?.headers).toContain('F-score');
  });
});
