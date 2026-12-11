import { describe, expect, it } from 'vitest';
import { ApexApplication } from '../../src/core/application';
import { MemoryStore } from '../../src/data/database';
import { DAY_MS } from '../../src/utils/time';

describe('end-to-end pipeline on synthetic demo data', () => {
  it('loads the demo, analyses every symbol, and produces a decision report', async () => {
    const app = new ApexApplication(new MemoryStore());
    await app.init();
    await app.loadDemo();
    expect(app.symbols.length).toBe(10);
    expect(app.usesSyntheticData).toBe(true);
    for (const s of app.symbols) {
      const run = app.analyse(s);
      expect(run).not.toBeNull();
      const report = run!.report!;
      expect(report.symbol).toBe(s);
      expect(report.syntheticData).toBe(true);
      expect(report.limitations[0]?.message).toMatch(/SYNTHETIC/);
      expect(['positive', 'negative', 'neutral', 'conflicted', 'insufficient']).toContain(report.bias);
      expect(report.balance).toBeGreaterThanOrEqual(-1);
      expect(report.balance).toBeLessThanOrEqual(1);
      expect(report.conclusion.length).toBeGreaterThan(20);
      // No engine may produce evidence observed after the as-of time.
      for (const r of run!.results.values()) for (const e of r.evidence) expect(e.observedAt).toBeLessThanOrEqual(run!.asOf);
    }
  });

  it('respects the as-of date (point-in-time analysis)', async () => {
    const app = new ApexApplication(new MemoryStore());
    await app.init();
    await app.loadDemo();
    const latest = app.latestDataTime!;
    const past = latest - 200 * DAY_MS;
    await app.setAsOf(past);
    const run = app.analyse('NWSC')!;
    const market = run.results.get('market')!;
    const snap = (market.details as { snapshot: { lastTime: number } }).snapshot;
    expect(snap.lastTime).toBeLessThanOrEqual(run.asOf);
    expect(run.asOf).toBeLessThan(latest);
    const news = run.results.get('news')!;
    for (const e of news.evidence) expect(e.observedAt).toBeLessThanOrEqual(run.asOf);
    const ov = app.overview();
    for (const s of ov.snapshots) expect(s.lastTime).toBeLessThanOrEqual(run.asOf);
  });

  it('runs economic and fundamental intelligence point-in-time', async () => {
    const app = new ApexApplication(new MemoryStore());
    await app.init();
    await app.loadDemo();
    const run = app.analyse('NWSC')!;
    expect(run.results.get('economic')!.status).toBe('ok');
    expect(run.results.get('fundamental')!.status).toBe('ok');
    expect(run.results.get('fundamental')!.limitations.some((l) => l.severity === 'critical')).toBe(false);
    expect(run.report!.dataCompleteness).toBe('full');
    expect(app.analyse('DMIX')!.results.get('fundamental')!.status).toBe('not-applicable');
    const macro = app.macroOverview()!;
    expect(macro.indicators.length).toBeGreaterThanOrEqual(10);
    expect(macro.history.length).toBeGreaterThan(12);
    // The generator makes inflation surprises hurt the demo market; the event study should find that.
    const dmixCpi = macro.sensitivities.get('DMIX')!.find((s) => s.indicator === 'CPI_YOY')!;
    expect(dmixCpi.beta).toBeLessThan(0);
    expect(dmixCpi.tStat).toBeLessThan(-2);

    // Moving the as-of date back hides later filings and releases.
    const past = app.latestDataTime! - 300 * DAY_MS;
    await app.setAsOf(past);
    const pastRun = app.analyse('NWSC')!;
    const fd = pastRun.results.get('fundamental')!.details as { statements: { filedAt: number }[] };
    expect(fd.statements.every((s) => s.filedAt <= pastRun.asOf)).toBe(true);
    const pastMacro = app.macroOverview()!;
    for (const i of pastMacro.indicators) expect(i.latest.releasedAt).toBeLessThanOrEqual(pastRun.asOf);
    for (const r of pastRun.results.values()) for (const e of r.evidence) expect(e.observedAt).toBeLessThanOrEqual(pastRun.asOf);
  });

  it('groups duplicate reports into stories', async () => {
    const app = new ApexApplication(new MemoryStore());
    await app.init();
    await app.loadDemo();
    const stories = app.stories(120);
    const articles = stories.reduce((n, s) => n + s.articleIds.length, 0);
    expect(stories.length).toBeLessThan(articles);
    expect(stories.some((s) => s.sources.length >= 2)).toBe(true);
  });
});
