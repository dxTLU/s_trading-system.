import type { Engine } from '../../core/engine';
import { ResultBuilder } from '../../core/engine';
import type { PriceBar } from '../../core/types';
import {
  adx,
  atr,
  bollinger,
  detectCandles,
  ema,
  macd,
  obv,
  rateOfChange,
  relativeVolume,
  rollingVwap,
  rsi,
  sma,
  stochastic,
  supportResistance,
  type CandleMatch,
  type Level,
} from '../../analytics/indicators';
import { linearRegression } from '../../analytics/statistics';
import { classifyTrend, type TrendState } from '../market';

export interface IndicatorSet {
  t: number[];
  close: number[];
  sma20: number[];
  sma50: number[];
  sma200: number[];
  ema12: number[];
  ema26: number[];
  rsi14: number[];
  macd: number[];
  macdSignal: number[];
  macdHist: number[];
  bbUpper: number[];
  bbMiddle: number[];
  bbLower: number[];
  bbPercentB: number[];
  bbBandwidth: number[];
  atr14: number[];
  adx14: number[];
  plusDI: number[];
  minusDI: number[];
  obv: number[];
  vwap20: number[];
  relVol20: number[];
  roc10: number[];
  stochK: number[];
  stochD: number[];
}

/** Compute every indicator once, aligned with the bars. */
export function computeIndicators(bars: readonly PriceBar[]): IndicatorSet {
  const close = bars.map((b) => b.close);
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const vol = bars.map((b) => b.volume);
  const m = macd(close);
  const bb = bollinger(close);
  const dx = adx(high, low, close);
  const st = stochastic(high, low, close);
  return {
    t: bars.map((b) => b.t),
    close,
    sma20: sma(close, 20),
    sma50: sma(close, 50),
    sma200: sma(close, 200),
    ema12: ema(close, 12),
    ema26: ema(close, 26),
    rsi14: rsi(close, 14),
    macd: m.macd,
    macdSignal: m.signal,
    macdHist: m.histogram,
    bbUpper: bb.upper,
    bbMiddle: bb.middle,
    bbLower: bb.lower,
    bbPercentB: bb.percentB,
    bbBandwidth: bb.bandwidth,
    atr14: atr(high, low, close),
    adx14: dx.adx,
    plusDI: dx.plusDI,
    minusDI: dx.minusDI,
    obv: obv(close, vol),
    vwap20: rollingVwap(high, low, close, vol, 20),
    relVol20: relativeVolume(vol, 20),
    roc10: rateOfChange(close, 10),
    stochK: st.k,
    stochD: st.d,
  };
}

/** Resample daily bars to weekly bars (week starting Monday, UTC). */
export function toWeekly(bars: readonly PriceBar[]): PriceBar[] {
  const out: PriceBar[] = [];
  let cur: PriceBar | null = null;
  let curWeek = -1;
  for (const b of bars) {
    const d = new Date(b.t);
    const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    if (monday !== curWeek) {
      if (cur) out.push(cur);
      cur = { ...b, t: monday };
      curWeek = monday;
    } else if (cur) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const last = (xs: number[], k = 1) => xs[xs.length - k] as number;
const ok = (...v: number[]) => v.every(Number.isFinite);

export interface TechnicalDetails {
  indicators: IndicatorSet;
  levels: Level[];
  nearestSupport: Level | null;
  nearestResistance: Level | null;
  candles: CandleMatch[];
  weeklyTrend: TrendState;
  dailyTrend: TrendState;
  breakout: 'up' | 'down' | null;
}

/** Module 5 — Technical Intelligence. */
export const technicalEngine: Engine<TechnicalDetails> = {
  id: 'technical',
  name: 'Technical Intelligence',
  version: '0.1.0',
  dependsOn: [],
  run(ctx) {
    const b = new ResultBuilder<TechnicalDetails>('technical', ctx);
    const bars = ctx.bars;
    const ind = computeIndicators(bars);
    const levels = bars.length >= 30 ? supportResistance(bars.map((x) => x.high), bars.map((x) => x.low), ind.close).slice(0, 12) : [];
    const price = last(ind.close);
    const supports = levels.filter((l) => l.kind === 'support').sort((a, c) => c.price - a.price);
    const resist = levels.filter((l) => l.kind === 'resistance').sort((a, c) => a.price - c.price);
    const details: TechnicalDetails = {
      indicators: ind,
      levels,
      nearestSupport: supports[0] ?? null,
      nearestResistance: resist[0] ?? null,
      candles: detectCandles(bars).filter((c) => c.index >= bars.length - 5),
      weeklyTrend: classifyTrend(toWeekly(bars).map((x) => x.close)).trend,
      dailyTrend: classifyTrend(ind.close).trend,
      breakout: null,
    };
    if (bars.length < 35) {
      b.limit('critical', `Only ${bars.length} bars — technical indicators need at least 35 observations.`);
      return b.build('insufficient-data', 'Insufficient history for technical analysis.', details);
    }
    if (bars.length < 200) b.limit('warning', 'Fewer than 200 bars: the 200-day average is unavailable.');
    if (bars.every((x) => x.high === x.low)) b.limit('warning', 'Bars have no high/low range (close-only data): ATR, ADX, stochastics and candlestick patterns are not meaningful.');

    // Moving average structure
    const s20 = last(ind.sma20), s50 = last(ind.sma50), s200 = last(ind.sma200);
    if (ok(s20, s50, s200)) {
      const stacked = price > s20 && s20 > s50 && s50 > s200 ? 'bullish' : price < s20 && s20 < s50 && s50 < s200 ? 'bearish' : null;
      if (stacked) b.add({ claim: `Moving averages are fully ${stacked === 'bullish' ? 'bullishly' : 'bearishly'} stacked (price ${stacked === 'bullish' ? '>' : '<'} SMA20 ${stacked === 'bullish' ? '>' : '<'} SMA50 ${stacked === 'bullish' ? '>' : '<'} SMA200).`, direction: stacked, strength: 0.6, method: 'SMA(20/50/200) alignment' });
      // Golden/death cross within last 10 bars
      for (let k = 1; k <= 10; k++) {
        const a0 = last(ind.sma50, k), a1 = last(ind.sma50, k + 1), c0 = last(ind.sma200, k), c1 = last(ind.sma200, k + 1);
        if (!ok(a0, a1, c0, c1)) break;
        if (a1 <= c1 && a0 > c0) { b.add({ claim: `SMA50 crossed above SMA200 ${k - 1} sessions ago ("golden cross").`, direction: 'bullish', strength: 0.45, method: 'SMA(50/200) crossover' }); break; }
        if (a1 >= c1 && a0 < c0) { b.add({ claim: `SMA50 crossed below SMA200 ${k - 1} sessions ago ("death cross").`, direction: 'bearish', strength: 0.45, method: 'SMA(50/200) crossover' }); break; }
      }
    }
    // RSI
    const r = last(ind.rsi14);
    if (Number.isFinite(r)) {
      if (r >= 70) b.add({ claim: `RSI(14) at ${r.toFixed(0)} — overbought. Strong trends can remain overbought; on its own this is weak evidence of a reversal.`, direction: 'bearish', strength: 0.25 + (r - 70) / 60, method: 'RSI(14)', values: { rsi: +r.toFixed(1) } });
      else if (r <= 30) b.add({ claim: `RSI(14) at ${r.toFixed(0)} — oversold. Weak trends can remain oversold; on its own this is weak evidence of a rebound.`, direction: 'bullish', strength: 0.25 + (30 - r) / 60, method: 'RSI(14)', values: { rsi: +r.toFixed(1) } });
      else if (r >= 55 || r <= 45) b.add({ claim: `RSI(14) at ${r.toFixed(0)} indicates ${r >= 55 ? 'positive' : 'negative'} momentum.`, direction: r >= 55 ? 'bullish' : 'bearish', strength: 0.2, method: 'RSI(14)', values: { rsi: +r.toFixed(1) } });
    }
    // MACD
    const h0 = last(ind.macdHist), h1 = last(ind.macdHist, 2), m0 = last(ind.macd);
    if (ok(h0, h1, m0)) {
      if (h1 <= 0 && h0 > 0) b.add({ claim: 'MACD crossed above its signal line in the latest session.', direction: 'bullish', strength: 0.45, method: 'MACD(12,26,9)' });
      else if (h1 >= 0 && h0 < 0) b.add({ claim: 'MACD crossed below its signal line in the latest session.', direction: 'bearish', strength: 0.45, method: 'MACD(12,26,9)' });
      else b.add({ claim: `MACD histogram ${h0 > 0 ? 'positive' : 'negative'} and ${Math.abs(h0) > Math.abs(h1) ? 'widening' : 'narrowing'}.`, direction: h0 > 0 ? 'bullish' : 'bearish', strength: Math.abs(h0) > Math.abs(h1) ? 0.3 : 0.15, method: 'MACD(12,26,9)' });
    }
    // Bollinger
    const pb = last(ind.bbPercentB);
    const bw = ind.bbBandwidth.filter(Number.isFinite);
    if (Number.isFinite(pb)) {
      if (pb > 1) b.add({ claim: 'Close is above the upper Bollinger Band (2σ) — an extended move.', direction: 'mixed', strength: 0.35, method: 'Bollinger(20,2)', values: { percentB: +pb.toFixed(2) } });
      else if (pb < 0) b.add({ claim: 'Close is below the lower Bollinger Band (2σ) — an extended move.', direction: 'mixed', strength: 0.35, method: 'Bollinger(20,2)', values: { percentB: +pb.toFixed(2) } });
      if (bw.length >= 120) {
        const cur = last(bw);
        const pct = bw.slice(-126).filter((v) => v <= cur).length / Math.min(126, bw.length);
        if (pct <= 0.1) b.add({ claim: `Bollinger bandwidth is in its lowest decile of the past 6 months — a volatility squeeze, which often precedes larger moves (direction unknown).`, direction: 'neutral', strength: 0.4, method: 'Bollinger bandwidth percentile' });
      }
    }
    // ADX trend strength
    const a = last(ind.adx14), pdi = last(ind.plusDI), mdi = last(ind.minusDI);
    if (ok(a, pdi, mdi)) {
      if (a >= 25) b.add({ claim: `ADX(14) ${a.toFixed(0)} indicates a strong trend; +DI ${pdi > mdi ? '>' : '<'} −DI points ${pdi > mdi ? 'upward' : 'downward'}.`, direction: pdi > mdi ? 'bullish' : 'bearish', strength: Math.min(0.7, (a - 15) / 40), method: 'ADX(14)', values: { adx: +a.toFixed(1) } });
      else if (a < 18) b.add({ claim: `ADX(14) ${a.toFixed(0)} — weak or absent trend.`, direction: 'neutral', strength: 0.2, method: 'ADX(14)' });
    }
    // Breakout: close beyond prior 55-bar extremes
    if (bars.length > 56) {
      const prior = bars.slice(-56, -1);
      const hi = Math.max(...prior.map((x) => x.high));
      const lo = Math.min(...prior.map((x) => x.low));
      const rv = last(ind.relVol20);
      const conf = Number.isFinite(rv) && rv >= 1.5 ? ` on ${rv.toFixed(1)}× average volume` : Number.isFinite(rv) ? ' without volume confirmation' : '';
      if (price > hi) { details.breakout = 'up'; b.add({ claim: `Breakout: close above the prior 55-session high (${hi.toFixed(2)})${conf}.`, direction: 'bullish', strength: rv >= 1.5 ? 0.6 : 0.35, method: '55-day channel breakout' }); }
      else if (price < lo) { details.breakout = 'down'; b.add({ claim: `Breakdown: close below the prior 55-session low (${lo.toFixed(2)})${conf}.`, direction: 'bearish', strength: rv >= 1.5 ? 0.6 : 0.35, method: '55-day channel breakout' }); }
    }
    // Volume–price divergence (20 bars): price slope vs OBV slope
    if (bars.length >= 40) {
      const xs = Array.from({ length: 20 }, (_, i) => i);
      const ps = linearRegression(xs, ind.close.slice(-20)).slope;
      const os = linearRegression(xs, ind.obv.slice(-20)).slope;
      if (ps > 0 && os < 0) b.add({ claim: 'Price rose over 20 sessions while On-Balance Volume fell — rising prices on weakening volume.', direction: 'bearish', strength: 0.3, method: 'Price/OBV slope divergence (20d)' });
      else if (ps < 0 && os > 0) b.add({ claim: 'Price fell over 20 sessions while On-Balance Volume rose — possible accumulation.', direction: 'bullish', strength: 0.3, method: 'Price/OBV slope divergence (20d)' });
    }
    // VWAP
    const vw = last(ind.vwap20);
    if (Number.isFinite(vw) && bars.some((x) => x.volume > 0)) {
      const d = price / vw - 1;
      if (Math.abs(d) > 0.02) b.add({ claim: `Price is ${(Math.abs(d) * 100).toFixed(1)}% ${d > 0 ? 'above' : 'below'} its 20-day VWAP.`, direction: d > 0 ? 'bullish' : 'bearish', strength: Math.min(0.4, Math.abs(d) * 4), method: 'Rolling VWAP(20)' });
    }
    // Multi-timeframe agreement
    if (details.dailyTrend !== 'range' && details.weeklyTrend !== 'range') {
      if (details.dailyTrend === details.weeklyTrend) b.add({ claim: `Daily and weekly trends agree (${details.dailyTrend}).`, direction: details.dailyTrend === 'uptrend' ? 'bullish' : 'bearish', strength: 0.45, method: 'Multi-timeframe trend (daily/weekly)' });
      else b.add({ claim: `Daily trend (${details.dailyTrend}) conflicts with weekly trend (${details.weeklyTrend}).`, direction: 'mixed', strength: 0.35, method: 'Multi-timeframe trend (daily/weekly)' });
    }
    // Support / resistance proximity
    const at = last(ind.atr14);
    if (details.nearestResistance && Number.isFinite(at) && details.nearestResistance.price - price < at)
      b.add({ claim: `Price is within one ATR of resistance near ${details.nearestResistance.price.toFixed(2)} (${details.nearestResistance.touches} touches).`, direction: 'bearish', strength: 0.2, method: 'Swing-point support/resistance' });
    if (details.nearestSupport && Number.isFinite(at) && price - details.nearestSupport.price < at)
      b.add({ claim: `Price is within one ATR of support near ${details.nearestSupport.price.toFixed(2)} (${details.nearestSupport.touches} touches).`, direction: 'bullish', strength: 0.2, method: 'Swing-point support/resistance' });
    // Candles in the latest bar
    for (const c of details.candles.filter((c) => c.index === bars.length - 1))
      b.add({ claim: `Latest bar forms a ${c.pattern.replace('-', ' ')} pattern (descriptive; predictive value unverified).`, direction: c.bias, strength: 0.15, method: 'Candlestick pattern rules' });

    b.limit('info', 'Indicator thresholds (RSI 70/30, ADX 25, 55-day channel) are conventional defaults, not optimised or validated for this asset.');
    const summary = `Daily ${details.dailyTrend}, weekly ${details.weeklyTrend}; RSI ${Number.isFinite(r) ? r.toFixed(0) : '—'}, ADX ${Number.isFinite(a) ? a.toFixed(0) : '—'}${details.breakout ? `, ${details.breakout === 'up' ? 'breakout' : 'breakdown'}` : ''}.`;
    return b.build('ok', summary, details);
  },
};
