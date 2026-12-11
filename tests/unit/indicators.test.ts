import { describe, expect, it } from 'vitest';
import { sma, ema, rsi, macd, bollinger, atr, obv, relativeVolume, rollingVwap, trueRange, adx, supportResistance, detectCandles, rateOfChange } from '../../src/analytics/indicators';

const close = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03, 46.41, 46.22, 45.64];

describe('moving averages', () => {
  it('SMA matches hand calculation and is NaN during warm-up', () => {
    const s = sma([1, 2, 3, 4, 5], 3);
    expect(s.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(s.slice(2)).toEqual([2, 3, 4]);
  });
  it('EMA is seeded with the SMA and uses alpha = 2/(n+1)', () => {
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e[2]).toBeCloseTo(2);
    expect(e[3]).toBeCloseTo(0.5 * 4 + 0.5 * 2);
    expect(e[4]).toBeCloseTo(0.5 * 5 + 0.5 * 3);
  });
  it('never uses future values (prefix invariance)', () => {
    const full = ema(close, 5);
    const prefix = ema(close.slice(0, 12), 5);
    prefix.forEach((v, i) => (Number.isNaN(v) ? expect(full[i]).toBeNaN() : expect(v).toBeCloseTo(full[i] as number, 12)));
  });
});

describe('RSI', () => {
  it('matches Wilder’s reference value (StockCharts example ≈ 70.53 at bar 14)', () => {
    const r = rsi(close, 14);
    expect(r[13]).toBeNaN();
    expect(r[14]).toBeCloseTo(70.46, 0);
  });
  it('is 100 for monotonic gains and stays within [0, 100]', () => {
    const r = rsi(Array.from({ length: 30 }, (_, i) => 10 + i), 14);
    expect(r[29]).toBe(100);
    for (const v of rsi(close, 5)) if (Number.isFinite(v)) expect(v >= 0 && v <= 100).toBe(true);
  });
});

describe('MACD', () => {
  it('histogram equals macd minus signal', () => {
    const series = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 5) * 5 + i * 0.1);
    const m = macd(series);
    for (let i = 0; i < series.length; i++) if (Number.isFinite(m.histogram[i] as number)) expect(m.histogram[i]).toBeCloseTo((m.macd[i] as number) - (m.signal[i] as number));
    expect(Number.isFinite(m.signal[33] as number)).toBe(true);
    expect(Number.isNaN(m.signal[32] as number)).toBe(true);
  });
});

describe('volatility indicators', () => {
  it('Bollinger bands use the population standard deviation', () => {
    const b = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
    expect(b.middle[7]).toBe(5);
    expect(b.upper[7]).toBeCloseTo(9);
    expect(b.lower[7]).toBeCloseTo(1);
    expect(b.percentB[7]).toBeCloseTo(1);
  });
  it('true range accounts for gaps', () => {
    expect(trueRange([10, 12], [9, 11], [9.5, 11.5])).toEqual([1, 2.5]);
  });
  it('ATR of constant range equals the range', () => {
    const n = 30;
    const a = atr(Array(n).fill(11), Array(n).fill(9), Array(n).fill(10), 14);
    expect(a[14]).toBeCloseTo(2);
    expect(a[29]).toBeCloseTo(2);
  });
});

describe('volume indicators', () => {
  it('OBV accumulates signed volume', () => {
    expect(obv([1, 2, 2, 1, 3], [10, 20, 30, 40, 50])).toEqual([0, 20, 20, -20, 30]);
  });
  it('relative volume excludes the current bar from its baseline', () => {
    const rv = relativeVolume([100, 100, 100, 400], 3);
    expect(rv[3]).toBeCloseTo(4);
    expect(rv[2]).toBeNaN();
  });
  it('rolling VWAP of constant price equals that price', () => {
    const v = rollingVwap([10, 10, 10], [10, 10, 10], [10, 10, 10], [1, 5, 9], 3);
    expect(v[2]).toBe(10);
  });
  it('rate of change', () => {
    expect(rateOfChange([100, 110, 121], 1)[2]).toBeCloseTo(0.1);
  });
});

describe('trend and structure', () => {
  it('ADX is high and +DI > −DI in a steady uptrend', () => {
    const n = 80;
    const c = Array.from({ length: n }, (_, i) => 100 + i);
    const r = adx(c.map((x) => x + 0.5), c.map((x) => x - 0.5), c, 14);
    expect(r.adx[n - 1] as number).toBeGreaterThan(50);
    expect(r.plusDI[n - 1] as number).toBeGreaterThan(r.minusDI[n - 1] as number);
  });
  it('support/resistance finds repeated swing levels', () => {
    const base = [10, 11, 12, 13, 14, 15, 14, 13, 12, 11, 10];
    const c = [...base, ...base.slice(1), ...base.slice(1), 12];
    const levels = supportResistance(c.map((x) => x + 0.1), c.map((x) => x - 0.1), c, 3);
    expect(levels.some((l) => l.kind === 'resistance' && Math.abs(l.price - 15.1) < 0.2 && l.touches >= 2)).toBe(true);
  });
  it('recognises a bullish engulfing pattern', () => {
    const m = detectCandles([
      { t: 0, open: 10, high: 10.2, low: 9.4, close: 9.5, volume: 1 },
      { t: 1, open: 9.4, high: 10.6, low: 9.3, close: 10.5, volume: 1 },
    ]);
    expect(m.some((x) => x.pattern === 'bullish-engulfing' && x.index === 1)).toBe(true);
  });
});
