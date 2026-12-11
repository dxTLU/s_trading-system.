import {
  createChart,
  ColorType,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { PriceBar } from '../core/types';
import type { IndicatorSet } from '../engines/technical';
import type { Level } from '../analytics/indicators';

export const THEME = {
  bg: '#0b0f14',
  grid: '#151c25',
  text: '#8b97a7',
  up: '#26c281',
  down: '#ff5964',
  amber: '#ffab2e',
  blue: '#4ea3ff',
  purple: '#b48cff',
  cyan: '#3dd6d0',
  muted: '#5b6675',
};

const ts = (t: number) => Math.floor(t / 1000) as UTCTimestamp;

function line(values: number[], times: number[]) {
  const out: { time: UTCTimestamp; value: number }[] = [];
  values.forEach((v, i) => {
    if (Number.isFinite(v)) out.push({ time: ts(times[i] as number), value: v });
  });
  return out;
}

function baseChart(el: HTMLElement, height: number): IChartApi {
  return createChart(el, {
    height,
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: THEME.bg }, textColor: THEME.text, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11 },
    grid: { vertLines: { color: THEME.grid }, horzLines: { color: THEME.grid } },
    crosshair: { mode: CrosshairMode.Normal },
    rightPriceScale: { borderColor: THEME.grid },
    timeScale: { borderColor: THEME.grid, timeVisible: false },
  });
}

export interface OverlayOptions {
  sma20: boolean;
  sma50: boolean;
  sma200: boolean;
  bollinger: boolean;
  vwap: boolean;
  levels: boolean;
}

export interface TechnicalCharts {
  destroy(): void;
}

/** Price (candles + volume + overlays) with synchronised RSI and MACD panes. */
export function renderTechnicalCharts(
  container: { price: HTMLElement; rsi: HTMLElement; macd: HTMLElement },
  bars: readonly PriceBar[],
  ind: IndicatorSet,
  overlays: OverlayOptions,
  levels: Level[],
  markers: { t: number; text: string; up: boolean }[] = [],
): TechnicalCharts {
  const charts: IChartApi[] = [];
  const price = baseChart(container.price, 380);
  charts.push(price);
  const candles = price.addCandlestickSeries({ upColor: THEME.up, downColor: THEME.down, borderVisible: false, wickUpColor: THEME.up, wickDownColor: THEME.down });
  candles.setData(bars.map((b) => ({ time: ts(b.t), open: b.open, high: b.high, low: b.low, close: b.close })));
  const vol = price.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' } });
  price.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  vol.setData(bars.map((b, i) => ({ time: ts(b.t), value: b.volume, color: i > 0 && b.close < (bars[i - 1] as PriceBar).close ? 'rgba(255,89,100,0.35)' : 'rgba(38,194,129,0.35)' })));
  const t = ind.t;
  const addLine = (vals: number[], color: string, width: 1 | 2 = 1, style: LineStyle = LineStyle.Solid) => {
    const s = price.addLineSeries({ color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    s.setData(line(vals, t));
    return s;
  };
  if (overlays.sma20) addLine(ind.sma20, THEME.cyan);
  if (overlays.sma50) addLine(ind.sma50, THEME.amber);
  if (overlays.sma200) addLine(ind.sma200, THEME.purple, 2);
  if (overlays.vwap) addLine(ind.vwap20, THEME.blue, 1, LineStyle.Dotted);
  if (overlays.bollinger) {
    addLine(ind.bbUpper, THEME.muted, 1, LineStyle.Dashed);
    addLine(ind.bbLower, THEME.muted, 1, LineStyle.Dashed);
  }
  if (overlays.levels)
    for (const l of levels.slice(0, 6))
      candles.createPriceLine({ price: l.price, color: l.kind === 'support' ? 'rgba(38,194,129,0.6)' : 'rgba(255,89,100,0.6)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: `${l.kind === 'support' ? 'S' : 'R'}×${l.touches}` });
  if (markers.length)
    candles.setMarkers(
      markers
        .sort((a, b) => a.t - b.t)
        .map((m): SeriesMarker<Time> => ({ time: ts(m.t), position: m.up ? 'belowBar' : 'aboveBar', color: m.up ? THEME.up : THEME.down, shape: m.up ? 'arrowUp' : 'arrowDown', text: m.text })),
    );

  const rsiC = baseChart(container.rsi, 120);
  charts.push(rsiC);
  const rsiS = rsiC.addLineSeries({ color: THEME.amber, lineWidth: 1, priceLineVisible: false });
  rsiS.setData(line(ind.rsi14, t));
  rsiS.createPriceLine({ price: 70, color: THEME.down, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '70' });
  rsiS.createPriceLine({ price: 30, color: THEME.up, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '30' });

  const macdC = baseChart(container.macd, 120);
  charts.push(macdC);
  const hist = macdC.addHistogramSeries({ priceLineVisible: false });
  hist.setData(ind.macdHist.map((v, i) => ({ v, i })).filter((x) => Number.isFinite(x.v)).map((x) => ({ time: ts(t[x.i] as number), value: x.v, color: x.v >= 0 ? 'rgba(38,194,129,0.6)' : 'rgba(255,89,100,0.6)' })));
  macdC.addLineSeries({ color: THEME.blue, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }).setData(line(ind.macd, t));
  macdC.addLineSeries({ color: THEME.amber, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }).setData(line(ind.macdSignal, t));

  // Synchronise visible ranges across panes.
  let syncing = false;
  for (const c of charts) {
    c.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncing || !range) return;
      syncing = true;
      for (const o of charts) if (o !== c) o.timeScale().setVisibleLogicalRange(range);
      syncing = false;
    });
  }
  const visible = Math.min(bars.length, 260);
  price.timeScale().setVisibleLogicalRange({ from: bars.length - visible, to: bars.length + 2 });
  return { destroy: () => charts.forEach((c) => c.remove()) };
}

/** Simple area/line chart for an equity curve or price history. */
export function renderLineChart(el: HTMLElement, points: { t: number; v: number }[], color = THEME.amber, height = 200): { destroy(): void } {
  const c = baseChart(el, height);
  const s: ISeriesApi<'Area'> = c.addAreaSeries({ lineColor: color, topColor: color + '40', bottomColor: color + '05', lineWidth: 2, priceLineVisible: false });
  s.setData(points.map((p) => ({ time: ts(p.t), value: p.v })));
  c.timeScale().fitContent();
  return { destroy: () => c.remove() };
}

export interface LineSeriesSpec {
  name: string;
  color: string;
  points: { t: number; v: number }[];
}

/**
 * Several series sharing one value axis (only use for series in the same unit).
 * The caller renders the legend; a dotted zero line is drawn when `zeroLine` is set.
 */
export function renderMultiLineChart(el: HTMLElement, series: LineSeriesSpec[], height = 200, zeroLine = false): { destroy(): void } {
  const c = baseChart(el, height);
  series.forEach((spec, i) => {
    const s = c.addLineSeries({ color: spec.color, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, title: spec.name });
    s.setData(spec.points.filter((p) => Number.isFinite(p.v)).map((p) => ({ time: ts(p.t), value: p.v })));
    if (zeroLine && i === 0) s.createPriceLine({ price: 0, color: THEME.muted, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
  });
  c.timeScale().fitContent();
  return { destroy: () => c.remove() };
}

/** Line chart without area fill, for levels such as an economic indicator. */
export function renderLevelChart(el: HTMLElement, points: { t: number; v: number }[], color = THEME.amber, height = 200, reference?: { value: number; title: string }): { destroy(): void } {
  const c = baseChart(el, height);
  const s = c.addLineSeries({ color, lineWidth: 2, priceLineVisible: false, pointMarkersVisible: points.length < 80 });
  s.setData(points.filter((p) => Number.isFinite(p.v)).map((p) => ({ time: ts(p.t), value: p.v })));
  if (reference) s.createPriceLine({ price: reference.value, color: THEME.muted, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: reference.title });
  c.timeScale().fitContent();
  return { destroy: () => c.remove() };
}
