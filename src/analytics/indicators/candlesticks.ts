import type { PriceBar } from '../../core/types';

export type CandlePattern =
  | 'doji'
  | 'hammer'
  | 'shooting-star'
  | 'bullish-engulfing'
  | 'bearish-engulfing'
  | 'bullish-marubozu'
  | 'bearish-marubozu';

export interface CandleMatch {
  index: number;
  pattern: CandlePattern;
  bias: 'bullish' | 'bearish' | 'neutral';
}

/**
 * Rule-based single/two-bar candlestick recognition. Patterns are descriptive;
 * their predictive value must be established by historical testing, not assumed.
 */
export function detectCandles(bars: readonly PriceBar[]): CandleMatch[] {
  const out: CandleMatch[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i] as PriceBar;
    const range = b.high - b.low;
    if (range <= 0) continue;
    const body = Math.abs(b.close - b.open);
    const upper = b.high - Math.max(b.open, b.close);
    const lower = Math.min(b.open, b.close) - b.low;
    if (body / range < 0.1) out.push({ index: i, pattern: 'doji', bias: 'neutral' });
    else if (lower >= 2 * body && upper <= body * 0.5) out.push({ index: i, pattern: 'hammer', bias: 'bullish' });
    else if (upper >= 2 * body && lower <= body * 0.5) out.push({ index: i, pattern: 'shooting-star', bias: 'bearish' });
    else if (body / range > 0.9) out.push({ index: i, pattern: b.close > b.open ? 'bullish-marubozu' : 'bearish-marubozu', bias: b.close > b.open ? 'bullish' : 'bearish' });
    const p = bars[i - 1];
    if (p) {
      const pBull = p.close > p.open;
      const bull = b.close > b.open;
      if (!pBull && bull && b.open <= p.close && b.close >= p.open && body > Math.abs(p.close - p.open))
        out.push({ index: i, pattern: 'bullish-engulfing', bias: 'bullish' });
      if (pBull && !bull && b.open >= p.close && b.close <= p.open && body > Math.abs(p.close - p.open))
        out.push({ index: i, pattern: 'bearish-engulfing', bias: 'bearish' });
    }
  }
  return out;
}
