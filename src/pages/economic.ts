import type { Page } from './types';
import type { EngineResult } from '../core/types';
import type { MacroOverview } from '../core/application';
import { REGIME_LABEL, REGIME_SHORT, type EconomicDetails, type IndicatorState, type MacroRegime, type Sensitivity } from '../engines/economic';
import { badge, emptyState, esc, evidenceList, limitationsList, panel, stat, table } from '../components/ui';
import { symbolBar, bindSymbolBar } from './symbol-bar';
import { sparkline } from '../charts/sparkline';
import { renderLevelChart, renderMultiLineChart, THEME } from '../charts/price-chart';
import { fmtNum, fmtPct } from '../utils/format';
import { formatDate, formatDateTime } from '../utils/time';

/** Validated categorical slots (blue, orange) for the two composites on the dark surface. */
const GROWTH_COLOR = '#338ced';
const INFLATION_COLOR = '#e76624';

const REGIME_LETTER: Record<MacroRegime, string> = { goldilocks: 'G', reflation: 'R', stagflation: 'S', disinflation: 'D', mixed: 'M', unknown: '?' };
const REGIMES: MacroRegime[] = ['goldilocks', 'reflation', 'stagflation', 'disinflation', 'mixed'];

const signed = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}`);
const trendBadge = (s: IndicatorState) =>
  s.trend === null ? badge('n/a', 'muted') : badge(`${s.trend === 'rising' ? '▲' : s.trend === 'falling' ? '▼' : '■'} ${signed(s.momentumZ, 1)}`, s.trend === 'flat' ? 'muted' : 'info');

/** Diverging fill for a sensitivity cell: orange pole positive, blue pole negative, faded when not significant. */
function sensColor(s: Sensitivity | undefined): string {
  if (!s || !s.reportable || !Number.isFinite(s.tStat)) return 'transparent';
  const strength = Math.min(1, Math.abs(s.tStat) / 4);
  const alpha = Math.abs(s.tStat) >= 2 ? 0.25 + 0.55 * strength : 0.08;
  return s.beta >= 0 ? `rgba(231,102,36,${alpha.toFixed(2)})` : `rgba(51,140,237,${alpha.toFixed(2)})`;
}

function regimeStrip(m: MacroOverview): string {
  const cells = m.history
    .map(
      (h) =>
        `<span class="rg-cell${h.regime === 'mixed' || h.regime === 'unknown' ? ' rg-dim' : ''}" title="${formatDate(h.t)}: ${esc(REGIME_LABEL[h.regime])} — growth ${signed(h.growth)}, inflation ${signed(h.inflation)} (data released before this month)">${REGIME_LETTER[h.regime]}</span>`,
    )
    .join('');
  const first = m.history[0];
  const last = m.history[m.history.length - 1];
  return `<div class="rg-strip" role="img" aria-label="Monthly regime labels">${cells}</div>
    <div class="histo-axis"><span>${first ? formatDate(first.t) : ''}</span><span>${last ? formatDate(last.t) : ''}</span></div>
    <p class="small muted">${REGIMES.map((r) => `<b>${REGIME_LETTER[r]}</b> ${esc(REGIME_SHORT[r])}`).join(' · ')} · <b>?</b> unknown. Each month is labelled with data released before it began.</p>`;
}

export const economicPage: Page = {
  id: 'economic',
  title: 'Economic Center — Economic Intelligence',
  short: 'Economic Center',
  modules: [4],
  render(el, { app, navigate }) {
    const m = app.macroOverview();
    if (!m) {
      el.innerHTML = emptyState(
        'No economic data',
        'Import macro series (CSV with indicator, period, released_at, value, consensus) or load the synthetic demo in the Data Center. APEX uses each value only after its release time.',
        '<button class="btn" data-go="data">Open Data Center</button>',
      );
      return;
    }
    const run = app.analyse();
    const eco = run?.results.get('economic') as EngineResult<EconomicDetails> | undefined;
    const sym = app.symbol ?? '';
    const p = m.policy;
    const r = m.regime;
    const tone = (v: number | null) => (v === null ? 'muted' : v > 0 ? 'up' : v < 0 ? 'down' : '');

    const stats = `<div class="stats">
      ${stat('Macro regime', esc(REGIME_SHORT[r.regime]), 'warn', r.label)}
      ${stat('Confidence', r.confidence.toUpperCase(), r.confidence === 'high' ? 'up' : r.confidence === 'low' || r.confidence === 'none' ? 'muted' : '', 'Heuristic: agreement of contributing indicators × strength of the composites. Not a probability.')}
      ${stat('Growth momentum', signed(r.growth.composite), tone(r.growth.composite) as 'up', 'Weighted mean of standardised 3-month changes (quarterly series: 6-month)')}
      ${stat('Inflation momentum', signed(r.inflation.composite), (r.inflation.composite ?? 0) > 0 ? 'down' : 'up', 'Positive = inflation accelerating')}
      ${stat('Policy rate', p.rate === null ? '—' : `${p.rate.toFixed(2)}%`, '', p.rateAsOf ? `as of ${formatDate(p.rateAsOf)}` : '')}
      ${stat('Policy stance', p.stance.toUpperCase(), p.stance === 'tightening' ? 'down' : p.stance === 'easing' ? 'up' : 'muted', p.change6m !== null ? `${signed(p.change6m)} pp over 6 months` : '')}
      ${stat('Real policy rate', p.realRate === null ? '—' : `${signed(p.realRate)} pp`, '', 'Policy rate minus latest headline inflation')}
      ${stat('10Y − 2Y curve', p.curve === null ? '—' : `${signed(p.curve)} pp`, p.curveInverted ? 'down' : '', p.curveInverted ? 'Inverted' : '')}
      ${stat('Last decision', p.lastDecision ? `${signed(p.lastDecision.change * 100, 0)} bp` : '—', '', p.lastDecision ? `${formatDate(p.lastDecision.at)}; expected ${p.lastDecision.expected === null ? 'n/a' : `${signed(p.lastDecision.expected * 100, 0)} bp`}` : '')}
    </div>`;

    const contribRows = (axis: 'growth' | 'inflation') =>
      r[axis].contributors.map((c) => [esc(c.id), fmtNum(c.weight, 1), signed(c.momentumZ), `<span class="${c.contribution >= 0 ? (axis === 'growth' ? 'up' : 'down') : axis === 'growth' ? 'down' : 'up'}">${signed(c.contribution)}</span>`]);
    const regimePanel = `<p>${esc(r.explanation)}</p>
      <h3>Growth contributors</h3>${table(['Indicator', 'Weight', 'Momentum (z)', 'Contribution'], contribRows('growth'), { numeric: [1, 2, 3] })}
      <h3>Inflation contributors</h3>${table(['Indicator', 'Weight', 'Momentum (z)', 'Contribution'], contribRows('inflation'), { numeric: [1, 2, 3] })}
      ${r.excludedStale.length ? `<p class="small muted">Excluded as stale: ${esc(r.excludedStale.join(', '))}.</p>` : ''}
      <p class="small muted">Axis direction needs |composite| ≥ 0.25; otherwise the regime is "Mixed". The regime describes the direction of change, not the level.</p>`;

    const indRows = m.indicators.map((s) => {
      const flags = [
        s.stale ? badge('stale', 'warn') : '',
        s.revisedPeriods ? badge(`${s.revisedPeriods} revised`, 'muted') : '',
        s.estimatedReleases ? badge('est. release', 'warn') : '',
        !s.spec ? badge('uncatalogued', 'muted') : '',
      ].join(' ');
      return [
        `<a data-ind="${esc(s.id)}" title="${esc(s.name)}">${esc(s.id)}</a>`,
        `${fmtNum(s.latest.value, 2)} <span class="muted small">${esc(s.unit)}</span>`,
        formatDate(s.latest.period),
        formatDateTime(s.latest.releasedAt),
        signed(s.change),
        signed(s.changeYear),
        s.zScore === null ? '—' : signed(s.zScore, 1),
        trendBadge(s),
        s.surpriseZ === null ? '—' : `<span class="${Math.abs(s.surpriseZ) >= 1 ? 'warn' : ''}">${signed(s.surpriseZ, 1)}σ</span>`,
        s.nextReleaseEstimate ? `${formatDate(s.nextReleaseEstimate)}${s.nextReleaseOverdue ? ' <span class="warn">(overdue)</span>' : ''}` : '—',
        sparkline(s.history.slice(-36).map((h) => h.value)),
        flags,
      ];
    });

    const cal = m.calendar;
    const calRows = cal.map((c) => [
      `${formatDateTime(c.at)}${c.releaseEstimated ? ' <span class="warn small">est.</span>' : ''}`,
      esc(c.id),
      c.kind === 'released' ? badge('released', 'muted') : badge(c.overdue ? 'expected (overdue)' : 'expected (est.)', c.overdue ? 'warn' : 'info'),
      c.value === undefined ? '—' : fmtNum(c.value, 2),
      c.consensus === undefined ? '—' : fmtNum(c.consensus, 2),
      c.surpriseZ === undefined || c.surpriseZ === null ? '—' : `${signed(c.surpriseZ, 1)}σ`,
    ]);

    // Sensitivity heatmap: assets × indicators
    const indicatorIds = m.indicators.map((s) => s.id);
    const heatHead = `<tr><th></th>${indicatorIds.map((id) => `<th title="${esc(id)}">${esc(id.replace(/_YOY|_QOQ_SAAR/g, '').slice(0, 8))}</th>`).join('')}</tr>`;
    const heatBody = [...m.sensitivities.entries()]
      .map(([s, list]) => {
        const by = new Map(list.map((x) => [x.indicator, x]));
        return `<tr><th class="${s === sym ? 'warn' : ''}"><a data-sym="${esc(s)}">${esc(s)}</a></th>${indicatorIds
          .map((id) => {
            const x = by.get(id);
            const text = x && x.reportable ? (x.beta * 100).toFixed(2) : '';
            const tip = x
              ? `${s} on ${id} release days: ${fmtPct(x.beta, 2)} per 1σ ${x.basis === 'consensus' ? 'surprise vs consensus' : 'change'} · t=${fmtNum(x.tStat, 1)} · n=${x.n}${x.smallSample ? ' (small sample)' : ''}${x.reportable ? '' : ' · not reported (n < 8)'}`
              : `${s} / ${id}: not enough overlapping releases`;
            const dim = !x || !x.reportable || Math.abs(x.tStat) < 2;
            return `<td style="background:${sensColor(x)};${dim ? 'color:var(--dim)' : ''}" title="${esc(tip)}">${text}</td>`;
          })
          .join('')}</tr>`;
      })
      .join('');
    const heat = `<div class="tbl-wrap"><table class="heat">${heatHead}${heatBody}</table></div>
      <p class="small muted">Cell = log return on the release day per 1σ surprise, in %. Orange = asset rose on positive surprises, blue = fell. Bright cells have |t| ≥ 2; faded text is not statistically clear. In-sample, data up to the as-of date. Hover for t and n.</p>`;

    // Regime-conditional performance
    const perfRows = [...m.regimePerformance.entries()].map(([s, perf]) => {
      if (!perf) return [`<a data-sym="${esc(s)}">${esc(s)}</a>`, ...REGIMES.map(() => '—'), '—'];
      const by = new Map(perf.byRegime.map((x) => [x.regime, x]));
      return [
        `<a data-sym="${esc(s)}">${esc(s)}</a>`,
        ...REGIMES.map((rg) => {
          const x = by.get(rg);
          if (!x) return '<span class="muted">—</span>';
          const cls = x.meanReturn > 0 ? 'up' : x.meanReturn < 0 ? 'down' : '';
          return `<span class="${cls}${rg === r.regime ? ' cur' : ''}" title="${x.months} months">${fmtPct(x.meanReturn, 1)}</span> <span class="muted small">${x.months}</span>`;
        }),
        perf.currentVsOthersT === null ? '—' : fmtNum(perf.currentVsOthersT, 1),
      ];
    });

    el.innerHTML = `${symbolBar(app)}
      ${panel('Macro dashboard', stats, { subtitle: `point-in-time as of ${formatDate(m.asOf)}` })}
      <div class="grid g-2" style="margin-top:10px;align-items:start">
        ${panel('Regime assessment', `<div class="regime-label">${esc(r.label)}</div>${regimePanel}`)}
        ${panel('Regime history', `${regimeStrip(m)}
          <div class="chart-legend"><span><i style="background:${GROWTH_COLOR}"></i>Growth momentum</span><span><i style="background:${INFLATION_COLOR}"></i>Inflation momentum</span></div>
          <div id="ch-comp" class="chart sm2"></div>`, { subtitle: 'labels use only data released before each month' })}
        ${panel('Indicators', table(['Indicator', 'Latest', 'Period', 'Released', 'Δ prev', 'Δ 1y', 'z (level)', 'Momentum (z)', 'Surprise', 'Next (est.)', 'History', 'Flags'], indRows, { numeric: [1, 4, 5, 6, 8] }), { cls: 'span-2', subtitle: 'latest vintage per period · click an indicator to chart it' })}
        ${panel('Indicator history', `<div class="chart-label" id="ind-label"></div><div id="ch-ind" class="chart sm2"></div><p class="small muted" id="ind-note"></p>`)}
        ${panel('Release calendar', calRows.length ? table(['Time (UTC)', 'Indicator', 'Status', 'Actual', 'Consensus', 'Surprise'], calRows, { numeric: [3, 4, 5] }) : '<p class="muted">No releases in the last 45 days.</p>', { subtitle: 'last 45 days + next releases extrapolated from past cadence (estimates, not an official schedule)' })}
        ${panel('Release-day sensitivity', heat, { cls: 'span-2', subtitle: 'empirical event study: how each asset moved on release days' })}
        ${panel('Regime-conditional monthly returns', table(['Asset', ...REGIMES.map((x) => REGIME_SHORT[x]), `t (${REGIME_SHORT[r.regime]} vs rest)`], perfRows, { numeric: [1, 2, 3, 4, 5, 6] }) + '<p class="small muted">Mean log return per month, grouped by the regime label known at the start of the month; small grey numbers are month counts. Descriptive history, not a forecast.</p>', { cls: 'span-2' })}
        ${panel(`Economic evidence for ${sym}`, eco ? evidenceList(eco.evidence, 'No economic evidence for this asset.') : '<p class="muted">No asset selected.</p>')}
        ${panel('Limitations', eco ? limitationsList(eco.limitations) : '')}
      </div>`;
    bindSymbolBar(el, app);
    el.querySelectorAll<HTMLElement>('[data-sym]').forEach((a) =>
      a.addEventListener('click', () => {
        app.setSymbol(a.dataset.sym as string);
        navigate('economic');
      }),
    );

    const charts: { destroy(): void }[] = [];
    charts.push(
      renderMultiLineChart(
        el.querySelector('#ch-comp') as HTMLElement,
        [
          { name: 'Growth', color: GROWTH_COLOR, points: m.history.filter((h) => h.growth !== null).map((h) => ({ t: h.t, v: h.growth as number })) },
          { name: 'Inflation', color: INFLATION_COLOR, points: m.history.filter((h) => h.inflation !== null).map((h) => ({ t: h.t, v: h.inflation as number })) },
        ],
        200,
        true,
      ),
    );
    let indChart: { destroy(): void } | null = null;
    const showIndicator = (id: string) => {
      const s = m.indicators.find((x) => x.id === id);
      if (!s) return;
      indChart?.destroy();
      (el.querySelector('#ind-label') as HTMLElement).textContent = `${s.name} (${s.unit}) — by reference period`;
      (el.querySelector('#ind-note') as HTMLElement).textContent =
        `${s.history.length} periods · ${s.revisedPeriods} revised · latest released ${formatDateTime(s.latest.releasedAt)}${s.spec?.neutral !== undefined ? ` · dotted line = neutral level ${s.spec.neutral}` : ''}. Values shown are the latest vintage known at the as-of date.`;
      indChart = renderLevelChart(el.querySelector('#ch-ind') as HTMLElement, s.history.map((h) => ({ t: h.period, v: h.value })), THEME.amber, 220, s.spec?.neutral !== undefined ? { value: s.spec.neutral, title: 'neutral' } : undefined);
    };
    el.querySelectorAll<HTMLElement>('[data-ind]').forEach((a) => a.addEventListener('click', () => showIndicator(a.dataset.ind as string)));
    showIndicator(m.indicators.find((s) => s.id === 'CPI_YOY')?.id ?? m.indicators[0]?.id ?? '');
    return () => {
      charts.forEach((c) => c.destroy());
      indChart?.destroy();
    };
  },
};
