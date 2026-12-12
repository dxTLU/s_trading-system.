import type { Page } from './types';
import type { EngineResult } from '../core/types';
import type { RiskDetails } from '../engines/risk';
import { badge, emptyState, evidenceList, limitationsList, panel, stat, table } from '../components/ui';
import { symbolBar, bindSymbolBar } from './symbol-bar';
import { fmtCompact, fmtNum, fmtPct } from '../utils/format';
import { renderLineChart, THEME } from '../charts/price-chart';
import { simpleReturns, mean, stdev } from '../analytics/statistics';

const lvl = (l: string) => (l === 'high' ? 'down' : l === 'elevated' ? 'warn' : l === 'low' ? 'up' : 'muted');

export const riskPage: Page = {
  id: 'risk',
  title: 'Risk Center — Risk Intelligence',
  short: 'Risk Center',
  modules: [10],
  liveRefresh: true,
  render(el, { app, navigate }) {
    const run = app.analyse();
    if (!run) {
      el.innerHTML = emptyState('No price data', 'Import price data in the Data Center.', '<button class="btn" data-go="data">Open Data Center</button>');
      return;
    }
    const risk = run.results.get('risk') as EngineResult<RiskDetails>;
    const d = risk.details;
    const bars = app.data.prices.get(run.symbol)?.bars.filter((b) => b.t <= run.asOf) ?? [];
    // Drawdown curve
    let peak = -Infinity;
    const dd = bars.map((b) => {
      peak = Math.max(peak, b.close);
      return { t: b.t, v: -(1 - b.close / peak) * 100 };
    });
    // Return histogram (last 252)
    const rets = simpleReturns(bars.map((b) => b.close)).slice(-252);
    const bins = 25;
    const lo = Math.min(...rets);
    const hi = Math.max(...rets);
    const counts = new Array<number>(bins).fill(0);
    for (const r of rets) {
      const k = Math.min(bins - 1, Math.floor(((r - lo) / (hi - lo || 1)) * bins));
      counts[k] = (counts[k] ?? 0) + 1;
    }
    const maxC = Math.max(...counts, 1);
    const varCut = -d.var95;
    const hist = rets.length > 20
      ? `<div class="histo">${counts.map((c, i) => {
          const x0 = lo + ((hi - lo) * i) / bins;
          return `<div class="bar${x0 + (hi - lo) / bins <= varCut ? ' tail' : ''}" style="height:${(c / maxC) * 100}%" title="${fmtPct(x0, 2)} … ${fmtPct(x0 + (hi - lo) / bins, 2)}: ${c} days"></div>`;
        }).join('')}</div><div class="histo-axis"><span>${fmtPct(lo, 1)}</span><span>mean ${fmtPct(mean(rets), 2)} · sd ${fmtPct(stdev(rets), 2, false)}</span><span>${fmtPct(hi, 1)}</span></div><p class="small muted">Red bars: returns beyond the 95% historical VaR.</p>`
      : '<p class="muted">Not enough returns.</p>';

    const metrics = risk.status === 'ok'
      ? `<div class="stats">
          ${stat('Risk level', d.level.toUpperCase(), lvl(d.level) as 'up', d.levelReasons.join('; '))}
          ${stat('Vol 21d (ann.)', fmtPct(d.vol21, 1, false))}${stat('Vol 63d', fmtPct(d.vol63, 1, false))}${stat('Vol 1y', fmtPct(d.vol252, 1, false))}
          ${stat('Vol percentile', fmtPct(d.volPercentile, 0, false), d.volPercentile >= 0.75 ? 'warn' : '')}
          ${stat('Max drawdown', fmtPct(-d.maxDrawdown, 1), 'down')}${stat('Max DD 1y', fmtPct(-d.maxDrawdown1y, 1), 'down')}${stat('Current DD', fmtPct(-d.currentDrawdown, 1), d.currentDrawdown > 0.1 ? 'down' : '')}
          ${stat('VaR 95% (1d)', fmtPct(d.var95, 2, false))}${stat('VaR 99% (1d)', fmtPct(d.var99, 2, false))}${stat('ES 95%', fmtPct(d.es95, 2, false))}${stat('ES 97.5%', fmtPct(d.es975, 2, false))}
          ${stat('Gaussian VaR 95%', fmtPct(d.parametricVar95, 2, false), '', 'Assumes normal returns; compare with historical VaR')}
          ${stat('Skew', fmtNum(d.skew, 2))}${stat('Excess kurtosis', fmtNum(d.kurtosis, 2), d.kurtosis > 3 ? 'warn' : '')}
          ${stat('Sharpe 1y', fmtNum(d.sharpe1y, 2), '', 'rf = 0; historical, not predictive')}${stat('Sortino 1y', fmtNum(d.sortino1y, 2))}
          ${stat('Beta', fmtNum(d.beta, 2))}${stat('Avg traded value', fmtCompact(d.avgDollarVolume21))}${stat('Liquidity', d.liquidity)}
        </div>`
      : limitationsList(risk.limitations);

    // Universe risk table
    const rows = app.symbols.map((s) => {
      const r = app.analyse(s)?.results.get('risk') as EngineResult<RiskDetails> | undefined;
      if (!r || r.status !== 'ok') return [`<a data-sym="${s}">${s}</a>`, badge('n/a', 'muted'), '—', '—', '—', '—', '—', '—'];
      const x = r.details;
      return [`<a data-sym="${s}">${s}</a>`, badge(x.level, lvl(x.level)), fmtPct(x.vol21, 0, false), fmtPct(x.volPercentile, 0, false), fmtPct(x.var95, 2, false), fmtPct(x.es95, 2, false), fmtPct(x.maxDrawdown1y, 0, false), fmtNum(x.beta, 2)];
    });

    el.innerHTML = `${symbolBar(app)}
      <div class="grid g-2">
        ${panel('Risk profile', metrics + evidenceList(risk.evidence))}
        ${panel('Drawdown from running peak', '<div id="ch-dd" class="chart sm2"></div>')}
        ${panel('Daily return distribution (1y)', hist)}
        ${panel('Limitations', limitationsList(risk.limitations))}
        ${panel('Universe risk', table(['Asset', 'Level', 'Vol 21d', 'Vol pct', 'VaR95', 'ES95', 'Max DD 1y', 'Beta'], rows, { numeric: [2, 3, 4, 5, 6, 7] }), { cls: 'span-2', subtitle: 'portfolio-level risk (concentration, stress tests) arrives with Portfolio Intelligence' })}
      </div>`;
    bindSymbolBar(el, app);
    el.querySelectorAll<HTMLElement>('[data-sym]').forEach((a) => a.addEventListener('click', () => {
      app.setSymbol(a.dataset.sym as string);
      navigate('risk');
    }));
    const chart = renderLineChart(el.querySelector('#ch-dd') as HTMLElement, dd, THEME.down, 220);
    return () => chart.destroy();
  },
};
