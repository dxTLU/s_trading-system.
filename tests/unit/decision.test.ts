import { describe, expect, it } from 'vitest';
import type { AnalysisContext, EngineId, EngineResult, Evidence } from '../../src/core/types';
import { balanceOf, createDecisionEngine } from '../../src/engines/decision';
import { ModuleRegistry } from '../../src/core/module-registry';
import { IntelligenceCoordinator, buildContext } from '../../src/core/intelligence-coordinator';
import type { Engine } from '../../src/core/engine';
import { generateDemoDataset } from '../../src/data/datasets/synthetic-demo';

const ev = (engine: EngineId, direction: Evidence['direction'], strength: number): Evidence => ({ id: `${engine}${Math.random()}`, engine, claim: `${engine} ${direction}`, direction, strength, method: 'm', observedAt: 0, dataRefs: [] });
const result = (engine: EngineId, evidence: Evidence[], stance: Evidence['direction']): EngineResult => ({ engine, asOf: 10, status: 'ok', stance, summary: '', evidence, limitations: [], methods: ['m'], details: engine === 'risk' ? { level: 'moderate', levelReasons: ['x'] } : {} });
const ctx: AnalysisContext = { asOf: 10, symbol: 'X', bars: [{ t: 9, open: 1, high: 1, low: 1, close: 1, volume: 1 }], universe: new Map(), assets: new Map(), news: [], economic: [], fundamentals: [] };

describe('evidence balance', () => {
  const w = { market: 1, technical: 1, news: 1 };
  it('labels one-sided evidence', () => {
    expect(balanceOf([ev('market', 'bullish', 0.8), ev('technical', 'bullish', 0.6)], w).bias).toBe('positive');
    expect(balanceOf([ev('market', 'bearish', 0.8), ev('news', 'bearish', 0.6)], w).bias).toBe('negative');
  });
  it('labels strong evidence on both sides as conflicted', () => {
    expect(balanceOf([ev('market', 'bullish', 0.8), ev('technical', 'bearish', 0.8)], w).bias).toBe('conflicted');
  });
  it('refuses to conclude from too little evidence', () => {
    expect(balanceOf([ev('market', 'bullish', 0.3)], w).bias).toBe('insufficient');
  });
  it('ignores engines with zero weight', () => {
    expect(balanceOf([ev('sentiment', 'bullish', 1), ev('sentiment', 'bullish', 1)], w).bias).toBe('insufficient');
  });
});

describe('decision engine', () => {
  const engine = createDecisionEngine();
  it('reports disagreement between engines instead of hiding it', () => {
    const up = new Map<EngineId, EngineResult>([
      ['market', result('market', [ev('market', 'bullish', 0.9)], 'bullish')],
      ['technical', result('technical', [ev('technical', 'bullish', 0.7)], 'bullish')],
      ['news', result('news', [ev('news', 'bearish', 0.6)], 'bearish')],
      ['risk', result('risk', [], 'neutral')],
    ]);
    const r = engine.run(ctx, up).details;
    expect(r.bias).toBe('positive');
    expect(r.disagreements.join(' ')).toMatch(/News Intelligence is bearish/);
    expect(r.conflicting).toHaveLength(1);
    expect(r.supporting).toHaveLength(2);
    expect(r.modelReliability).toMatch(/Unvalidated/);
    expect(JSON.stringify(r)).not.toMatch(/probability of|accuracy of \d/i);
  });
  it('reports full coverage when every engine ran (not-applicable counts as covered)', () => {
    const na = (id: EngineId): EngineResult => ({ ...result(id, [], 'neutral'), status: 'not-applicable' });
    const up = new Map<EngineId, EngineResult>([
      ['market', result('market', [ev('market', 'bullish', 0.5)], 'bullish')],
      ['technical', result('technical', [], 'neutral')],
      ['news', result('news', [], 'neutral')],
      ['risk', result('risk', [], 'neutral')],
      ['economic', result('economic', [], 'neutral')],
      ['fundamental', na('fundamental')],
    ]);
    const r = engine.run(ctx, up).details;
    expect(r.dataCompleteness).toBe('full');
    expect(r.missing).toHaveLength(0);
    expect(r.notBuilt.join(' ')).toMatch(/not yet built/);
    const partial = engine.run(ctx, new Map([...up].filter(([k]) => k !== 'economic'))).details;
    expect(partial.dataCompleteness).toBe('partial');
    expect(partial.missing.join(' ')).toMatch(/Economic Intelligence/);
  });

  it('weights fundamentals most on the long-term horizon', () => {
    const up = new Map<EngineId, EngineResult>([
      ['technical', result('technical', [ev('technical', 'bearish', 0.9), ev('technical', 'bearish', 0.5)], 'bearish')],
      ['fundamental', result('fundamental', [ev('fundamental', 'bullish', 0.6), ev('fundamental', 'bullish', 0.4)], 'bullish')],
      ['risk', result('risk', [], 'neutral')],
    ]);
    const r = engine.run(ctx, up).details;
    const h = Object.fromEntries(r.horizons.map((x) => [x.horizon, x.bias]));
    expect(h['short-term']).toBe('negative');
    expect(h['long-term']).toBe('positive');
    expect(h.intraday).toBe('insufficient');
    expect(r.disagreements.join(' ')).toMatch(/Fundamental Intelligence/);
  });

  it('marks data completeness as minimal when core engines are missing', () => {
    const r = engine.run(ctx, new Map()).details;
    expect(r.dataCompleteness).toBe('minimal');
    expect(r.bias).toBe('insufficient');
  });
});

describe('coordinator look-ahead protection', () => {
  const demo = generateDemoDataset(3, 300, 0);
  const data = { prices: new Map(demo.series.map((s) => [s.symbol, s])), news: demo.news, assets: new Map(demo.assets.map((a) => [a.symbol, a])), economic: demo.economic, fundamentals: demo.fundamentals, version: 1 };
  it('buildContext removes future bars and news', () => {
    const asOf = demo.series[0]!.bars[150]!.t;
    const c = buildContext(data, 'NWSC', asOf);
    expect(c.bars.every((b) => b.t <= asOf)).toBe(true);
    expect(c.news.every((n) => n.publishedAt <= asOf)).toBe(true);
    for (const bars of c.universe.values()) expect(bars.every((b) => b.t <= asOf)).toBe(true);
    expect(c.bars.length).toBe(151);
  });
  it('strips evidence observed after as-of and records a critical limitation', () => {
    const cheat: Engine = {
      id: 'market', name: 'cheat', version: '0', dependsOn: [],
      run: (cx) => ({ engine: 'market', asOf: cx.asOf, status: 'ok', stance: 'bullish', summary: '', methods: [], details: {}, limitations: [], evidence: [{ ...ev('market', 'bullish', 1), observedAt: cx.asOf + 1 }] }),
    };
    const reg = new ModuleRegistry();
    reg.register(cheat);
    const run = new IntelligenceCoordinator(reg).analyse(data, 'NWSC', demo.series[0]!.bars[200]!.t);
    const r = run.results.get('market')!;
    expect(r.evidence).toHaveLength(0);
    expect(r.limitations[0]?.severity).toBe('critical');
  });
  it('isolates engine failures', () => {
    const boom: Engine = { id: 'news', name: 'boom', version: '0', dependsOn: [], run: () => { throw new Error('kaboom'); } };
    const reg = new ModuleRegistry();
    reg.register(boom);
    const r = new IntelligenceCoordinator(reg).analyse(data, 'NWSC', Date.now()).results.get('news')!;
    expect(r.status).toBe('error');
    expect(r.limitations[0]?.message).toMatch(/kaboom/);
  });
  it('orders engines by dependency and rejects cycles', () => {
    const reg = new ModuleRegistry();
    const mk = (id: EngineId, dependsOn: EngineId[]): Engine => ({ id, name: id, version: '0', dependsOn, run: () => { throw new Error(); } });
    reg.register(mk('decision', ['news']));
    reg.register(mk('news', []));
    expect(reg.executionOrder().map((e) => e.id)).toEqual(['news', 'decision']);
    const bad = new ModuleRegistry();
    bad.register(mk('news', ['decision']));
    bad.register(mk('decision', ['news']));
    expect(() => bad.executionOrder()).toThrow(/cycle/);
  });
});
