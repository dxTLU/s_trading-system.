import type { Page } from './types';
import type { EngineResult } from '../core/types';
import type { TechnicalDetails } from '../engines/technical';
import { emptyState, evidenceList, limitationsList, panel, table, dirBadge } from '../components/ui';
import { renderTechnicalCharts, type OverlayOptions } from '../charts/price-chart';
import { symbolBar, bindSymbolBar } from './symbol-bar';
import { fmtNum, fmtPct, fmtCompact } from '../utils/format';
import { formatDate } from '../utils/time';

const overlays: OverlayOptions = { sma20: false, sma50: true, sma200: true, bollinger: true, vwap: false, levels: true };

export const technicalPage: Page = {
  id: 'technical',
  title: 'Technical Lab — Technical Intelligence',
  short: 'Technical Lab',
  modules: [5],
  render(el, { app, refresh }) {
    const run = app.analyse();
    if (!run) {
      el.innerHTML = emptyState('No price data', 'Import price data in the Data Center.', '<button class="btn" data-go="data">Open Data Center</button>');
      return;
    }
    const tech = run.results.get('technical') as EngineResult<TechnicalDetails>;
    const d = tech.details;
    const ind = d.indicators;
    const bars = app.data.prices.get(run.symbol)?.bars.filter((b) => b.t <= run.asOf) ?? [];
    const L = (xs: number[]) => xs[xs.length - 1] as number;
    const toggles = (Object.keys(overlays) as (keyof OverlayOptions)[])
      .map((k) => `<label class="chk"><input type="checkbox" data-ov="${k}"${overlays[k] ? ' checked' : ''}> ${k.toUpperCase()}</label>`)
      .join('');
    const readings = table(
      ['Indicator', 'Value', 'Reading'],
      [
        ['Close', fmtNum(L(ind.close)), ''],
        ['SMA 20 / 50 / 200', `${fmtNum(L(ind.sma20))} / ${fmtNum(L(ind.sma50))} / ${fmtNum(L(ind.sma200))}`, ''],
        ['EMA 12 / 26', `${fmtNum(L(ind.ema12))} / ${fmtNum(L(ind.ema26))}`, ''],
        ['RSI (14)', fmtNum(L(ind.rsi14), 1), L(ind.rsi14) >= 70 ? 'overbought' : L(ind.rsi14) <= 30 ? 'oversold' : 'neutral zone'],
        ['MACD / signal / hist', `${fmtNum(L(ind.macd), 3)} / ${fmtNum(L(ind.macdSignal), 3)} / ${fmtNum(L(ind.macdHist), 3)}`, L(ind.macdHist) > 0 ? 'above signal' : 'below signal'],
        ['Bollinger %B / bandwidth', `${fmtNum(L(ind.bbPercentB), 2)} / ${fmtPct(L(ind.bbBandwidth), 1, false)}`, ''],
        ['ATR (14)', `${fmtNum(L(ind.atr14))} (${fmtPct(L(ind.atr14) / L(ind.close), 2, false)})`, ''],
        ['ADX / +DI / −DI', `${fmtNum(L(ind.adx14), 1)} / ${fmtNum(L(ind.plusDI), 1)} / ${fmtNum(L(ind.minusDI), 1)}`, L(ind.adx14) >= 25 ? 'strong trend' : L(ind.adx14) < 18 ? 'weak trend' : 'moderate'],
        ['Stochastic %K / %D', `${fmtNum(L(ind.stochK), 1)} / ${fmtNum(L(ind.stochD), 1)}`, ''],
        ['VWAP (20d rolling)', fmtNum(L(ind.vwap20)), ''],
        ['OBV', fmtCompact(L(ind.obv)), ''],
        ['Relative volume (20d)', Number.isFinite(L(ind.relVol20)) ? L(ind.relVol20).toFixed(2) + '×' : '—', ''],
        ['ROC (10)', fmtPct(L(ind.roc10)), ''],
        ['Trend daily / weekly', `${d.dailyTrend} / ${d.weeklyTrend}`, d.dailyTrend === d.weeklyTrend ? 'aligned' : 'divergent'],
      ],
      { numeric: [1] },
    );
    const levels = d.levels.length
      ? table(['Level', 'Kind', 'Touches', 'Last touch', 'Distance'], d.levels.slice(0, 8).map((l) => [fmtNum(l.price), l.kind, String(l.touches), formatDate((bars[l.lastTouchIndex]?.t ?? 0)), fmtPct(l.price / L(ind.close) - 1, 1)]), { numeric: [0, 2, 4] })
      : '<p class="muted">No confirmed swing levels.</p>';
    const candles = d.candles.length ? `<ul class="plain">${d.candles.map((c) => `<li>${formatDate(bars[c.index]?.t ?? 0)} · ${c.pattern} ${dirBadge(c.bias)}</li>`).join('')}</ul>` : '<p class="muted">No recognised patterns in the last 5 bars.</p>';

    el.innerHTML = `${symbolBar(app)}
    <div class="grid g-2-1">
      ${panel('Price, volume & overlays', `<div class="toolbar">${toggles}</div><div id="ch-price" class="chart"></div><div class="chart-label">RSI (14)</div><div id="ch-rsi" class="chart sm"></div><div class="chart-label">MACD (12, 26, 9)</div><div id="ch-macd" class="chart sm"></div>`, { subtitle: `${bars.length} bars through ${formatDate(run.asOf)}`, cls: 'span-rows' })}
      <div class="stack">
        ${panel('Technical assessment', `<p>${dirBadge(tech.stance)} ${tech.summary}</p>${evidenceList(tech.evidence)}`)}
        ${panel('Indicator readings', readings)}
        ${panel('Support & resistance', levels, { subtitle: 'clustered swing points' })}
        ${panel('Candlestick patterns', candles)}
        ${panel('Limitations', limitationsList(tech.limitations))}
      </div>
    </div>`;
    bindSymbolBar(el, app);
    const markers = d.candles.filter((c) => c.bias !== 'neutral').map((c) => ({ t: bars[c.index]?.t ?? 0, text: c.pattern, up: c.bias === 'bullish' }));
    const charts = renderTechnicalCharts(
      { price: el.querySelector('#ch-price') as HTMLElement, rsi: el.querySelector('#ch-rsi') as HTMLElement, macd: el.querySelector('#ch-macd') as HTMLElement },
      bars,
      ind,
      overlays,
      d.levels,
      markers,
    );
    el.querySelectorAll<HTMLInputElement>('[data-ov]').forEach((c) => c.addEventListener('change', () => {
      overlays[c.dataset.ov as keyof OverlayOptions] = c.checked;
      refresh();
    }));
    return () => charts.destroy();
  },
};
