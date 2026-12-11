import type { Page } from './types';
import type { EngineResult, FinancialStatement } from '../core/types';
import { PEER_METRICS, type FundamentalDetails, type FundamentalMetrics } from '../engines/fundamental';
import { badge, emptyState, esc, evidenceList, limitationsList, panel, stat, table } from '../components/ui';
import { symbolBar, bindSymbolBar } from './symbol-bar';
import { renderLevelChart, THEME } from '../charts/price-chart';
import { fmtCompact, fmtNum, fmtPct } from '../utils/format';
import { formatDate } from '../utils/time';

const ratio = (v: number | null, d = 1, suffix = '×') => (v === null || !Number.isFinite(v) ? '—' : `${v.toFixed(d)}${suffix}`);
const pct = (v: number | null, d = 1) => (v === null || !Number.isFinite(v) ? '—' : fmtPct(v, d, false));
const spct = (v: number | null, d = 1) => (v === null || !Number.isFinite(v) ? '—' : fmtPct(v, d));
const tone = (v: number | null, good: 'pos' | 'neg' = 'pos'): 'up' | 'down' | '' => (v === null || !Number.isFinite(v) || v === 0 ? '' : (v > 0) === (good === 'pos') ? 'up' : 'down');

function metricStats(m: FundamentalMetrics, fin: boolean, fscore: string): string {
  const f = m.current.flows;
  const basis = m.basis === 'ttm' ? `TTM to ${m.periods[m.periods.length - 1]}` : `FY ${m.periods[0]}`;
  const ccy = m.currency ? ` ${m.currency}` : '';
  return `<div class="stats">
    ${stat('Basis', esc(basis), '', `Periods: ${m.periods.join(', ')}; filed by ${formatDate(m.filedAt)}`)}
    ${stat('Revenue', fmtCompact(f.revenue) + ccy)}
    ${stat('Revenue growth', spct(m.revenueGrowth), tone(m.revenueGrowth), 'Trailing year vs the year before')}
    ${stat('Net income', fmtCompact(f.netIncome) + ccy, tone(f.netIncome))}
    ${stat('NI growth', spct(m.netIncomeGrowth), tone(m.netIncomeGrowth), 'n/a when the prior year was a loss')}
    ${fin ? '' : stat('Gross margin', pct(m.grossMargin))}
    ${stat('Operating margin', pct(m.operatingMargin), '', m.operatingMarginChange !== null ? `${(m.operatingMarginChange * 100).toFixed(1)} pp vs prior year` : '')}
    ${stat('Op. margin Δ', m.operatingMarginChange === null ? '—' : `${m.operatingMarginChange >= 0 ? '+' : ''}${(m.operatingMarginChange * 100).toFixed(1)} pp`, tone(m.operatingMarginChange))}
    ${stat('Net margin', pct(m.netMargin))}
    ${stat('ROE', pct(m.roe), '', 'Net income / average equity')}
    ${stat('ROA', pct(m.roa, 2))}
    ${fin ? '' : stat('ROIC', pct(m.roic), '', m.taxRateAssumed ? 'Uses an assumed 21% tax rate' : `Effective tax rate ${pct(m.taxRate)}`)}
    ${fin ? '' : stat('Free cash flow', fmtCompact(m.freeCashFlow) + ccy, tone(m.freeCashFlow), 'Operating cash flow − capex')}
    ${fin ? '' : stat('FCF margin', pct(m.fcfMargin))}
    ${stat('Cash conversion', ratio(m.cashConversion, 2), m.cashConversion !== null && m.cashConversion < 0.7 ? 'warn' : '', 'Operating cash flow / net income (profitable companies only)')}
    ${stat('Accruals', pct(m.accrualsRatio), '', '(Net income − CFO) / average assets; high values = earnings less backed by cash')}
    ${fin ? '' : stat('Debt / equity', ratio(m.debtToEquity, 2))}
    ${fin ? '' : stat('Net debt / EBIT', ratio(m.netDebtToEbit), m.netDebtToEbit !== null && m.netDebtToEbit > 4 ? 'down' : '')}
    ${fin ? '' : stat('Interest cover', ratio(m.interestCoverage), m.interestCoverage !== null && m.interestCoverage < 2 ? 'down' : '', 'EBIT / interest expense')}
    ${fin ? '' : stat('Current ratio', ratio(m.currentRatio, 2), m.currentRatio !== null && m.currentRatio < 1 ? 'down' : '')}
    ${m.cashRunwayYears !== null ? stat('Cash runway', `${m.cashRunwayYears.toFixed(1)} y`, m.cashRunwayYears < 2 ? 'down' : 'warn', 'Cash / annual free-cash-flow burn') : ''}
    ${stat('Price', m.price === null ? '—' : fmtNum(m.price, 2), '', m.priceAt ? `Close on ${formatDate(m.priceAt)} (as-of price)` : '')}
    ${stat('Market cap', fmtCompact(m.marketCap) + ccy, '', 'Price × latest shares outstanding')}
    ${stat('P/E', m.pe === null ? 'n/m' : m.pe.toFixed(1), '', 'n/m = not meaningful (loss)')}
    ${stat('P/S', ratio(m.ps, 2, ''))}
    ${stat('P/B', ratio(m.pb, 2, ''))}
    ${fin ? '' : stat('EV / EBIT', m.evToEbit === null ? 'n/m' : m.evToEbit.toFixed(1))}
    ${fin ? '' : stat('FCF yield', pct(m.fcfYield))}
    ${stat('Dividend yield', pct(m.dividendYield, 2))}
    ${stat('Shares Δ 1y', spct(m.shareChange), m.shareChange !== null && m.shareChange > 0.05 ? 'down' : '')}
    ${stat('Piotroski', fscore)}
  </div>`;
}

const LINES: { key: keyof FinancialStatement; label: string; sep?: boolean }[] = [
  { key: 'revenue', label: 'Revenue' },
  { key: 'grossProfit', label: 'Gross profit' },
  { key: 'operatingIncome', label: 'Operating income' },
  { key: 'interestExpense', label: 'Interest expense' },
  { key: 'pretaxIncome', label: 'Pre-tax income' },
  { key: 'incomeTax', label: 'Income tax' },
  { key: 'netIncome', label: 'Net income' },
  { key: 'eps', label: 'EPS' },
  { key: 'operatingCashFlow', label: 'Operating cash flow', sep: true },
  { key: 'capex', label: 'Capex' },
  { key: 'dividendsPaid', label: 'Dividends paid' },
  { key: 'cash', label: 'Cash', sep: true },
  { key: 'currentAssets', label: 'Current assets' },
  { key: 'totalAssets', label: 'Total assets' },
  { key: 'currentLiabilities', label: 'Current liabilities' },
  { key: 'totalDebt', label: 'Total debt' },
  { key: 'totalLiabilities', label: 'Total liabilities' },
  { key: 'totalEquity', label: 'Total equity' },
  { key: 'sharesOutstanding', label: 'Shares outstanding' },
];

function statementsTable(rows: FinancialStatement[], all: readonly FinancialStatement[]): string {
  const cols = rows.slice(-8);
  const restated = (s: FinancialStatement) => all.some((o) => o.symbol === s.symbol && o.periodType === s.periodType && o.periodEnd === s.periodEnd && o.filedAt < s.filedAt);
  const head = `<tr><th></th>${cols.map((c) => `<th class="num">${esc(c.fiscalPeriod)}${c.periodType === 'annual' ? ' FY' : ''}</th>`).join('')}</tr>`;
  const meta = `<tr><td class="label">Period end</td>${cols.map((c) => `<td class="num">${formatDate(c.periodEnd)}</td>`).join('')}</tr>
    <tr><td class="label">Filed</td>${cols.map((c) => `<td class="num">${formatDate(c.filedAt)}${c.filingEstimated ? ' <span class="warn" title="Filing date estimated at import">est.</span>' : ''}${restated(c) ? ' <span class="warn" title="This is a restated version; the original filing was used before this date">restated</span>' : ''}</td>`).join('')}</tr>`;
  const body = LINES.filter((l) => cols.some((c) => c[l.key] !== undefined))
    .map(
      (l) =>
        `<tr class="${l.sep ? 'sep' : ''}"><td class="label">${esc(l.label)}</td>${cols
          .map((c) => {
            const v = c[l.key];
            return `<td class="num">${typeof v === 'number' ? (l.key === 'eps' ? v.toFixed(2) : fmtCompact(v)) : '—'}</td>`;
          })
          .join('')}</tr>`,
    )
    .join('');
  return `<div class="tbl-wrap"><table class="tbl fin-tbl">${head}${meta}${body}</table></div>`;
}

export const fundamentalsPage: Page = {
  id: 'fundamentals',
  title: 'Fundamentals — Company Research',
  short: 'Fundamentals',
  modules: [6],
  render(el, { app, navigate }) {
    const run = app.analyse();
    if (!run) {
      el.innerHTML = emptyState('No price data', 'Import price data in the Data Center.', '<button class="btn" data-go="data">Open Data Center</button>');
      return;
    }
    const res = run.results.get('fundamental') as EngineResult<FundamentalDetails> | undefined;
    if (!res || res.status !== 'ok' || !res.details.metrics) {
      const withFilings = [...new Set(app.data.fundamentals.map((s) => s.symbol))].filter((s) => app.data.prices.has(s)).sort();
      el.innerHTML = `${symbolBar(app)}
        ${panel(
          'Fundamentals',
          `${emptyState(
            res?.status === 'not-applicable' ? 'Not applicable' : 'No usable filings',
            esc(res?.summary ?? 'Fundamental engine did not run.'),
            withFilings.length ? `<p class="small">Assets with filings: ${withFilings.map((s) => `<a data-sym="${esc(s)}">${esc(s)}</a>`).join(' · ')}</p>` : '<button class="btn" data-go="data">Import fundamentals</button>',
          )}${res ? limitationsList(res.limitations) : ''}`,
        )}`;
      bindSymbolBar(el, app);
      el.querySelectorAll<HTMLElement>('[data-sym]').forEach((a) => a.addEventListener('click', () => { app.setSymbol(a.dataset.sym as string); navigate('fundamentals'); }));
      return;
    }
    const d = res.details;
    const m = d.metrics as FundamentalMetrics;
    const f = d.piotroski;
    const fscore = f ? `${f.score}/${f.tested}` : '—';

    const pioRows = (f?.tests ?? []).map((t) => [esc(t.label), t.pass === null ? badge('n/a', 'muted') : t.pass ? badge('PASS', 'up') : badge('FAIL', 'down'), `<span class="mono small">${esc(t.detail)}</span>`]);

    const peers = d.peers;
    let peerHtml = '<p class="muted">No peer comparison available.</p>';
    if (peers) {
      const metrics = PEER_METRICS.filter((p) => peers.peers.some((r) => r.values[p.key] !== undefined));
      const fmtVal = (k: string, v: number | undefined) =>
        v === undefined ? '—' : k === 'piotroski' ? `${Math.round(v * 9)}/9` : ['debtToEquity', 'interestCoverage', 'currentRatio', 'salesYield'].includes(k) ? v.toFixed(2) : fmtPct(v, 1, false);
      const rows = peers.peers.map((r) => [
        `<a data-sym="${esc(r.symbol)}" class="${r.symbol === run.symbol ? 'cur' : ''}">${esc(r.symbol)}</a>${r.financials ? ' <span class="muted small" title="Financials: leverage and cash-flow metrics excluded">fin.</span>' : ''}`,
        ...metrics.map((p) => fmtVal(p.key, r.values[p.key])),
      ]);
      rows.push([
        `<b>${esc(run.symbol)} percentile</b>`,
        ...metrics.map((p) => {
          const v = peers.percentiles[p.key];
          return v === undefined ? '—' : `<span class="pct-bar"><i style="width:${v.toFixed(0)}%"></i></span>${v.toFixed(0)}`;
        }),
      ]);
      const comp = (['growth', 'quality', 'value', 'strength'] as const)
        .map((k) => stat(`${k} percentile`, peers.composites[k] === null ? '—' : (peers.composites[k] as number).toFixed(0), '', 'Mean of the metric percentiles in this group (higher = better on that dimension)'))
        .join('');
      peerHtml = `<div class="stats">${comp}</div>
        ${table(['Symbol', ...metrics.map((p) => p.label)], rows, { numeric: metrics.map((_, i) => i + 1) })}
        <p class="small muted">Group: ${esc(peers.groupName)} (${peers.peers.length} companies). Percentiles are mid-rank, oriented so higher = better (cheaper, stronger, faster-growing). Earnings and sales yields are inverses of P/E and P/S (sales yield shown as a ratio). Piotroski is scaled to 9 tests when some are untestable.</p>`;
    }

    const quarters = d.statements.filter((s) => s.periodType === 'quarter');
    el.innerHTML = `${symbolBar(app)}
      ${panel('Key metrics', metricStats(m, d.financials, fscore) + (m.notes.length ? `<ul class="plain small muted">${m.notes.map((n) => `<li>• ${esc(n)}</li>`).join('')}</ul>` : ''), { subtitle: `filings known by ${formatDate(run.asOf)} · valuation at the as-of price` })}
      <div class="grid g-2" style="margin-top:10px">
        ${panel('Quarterly revenue', '<div id="ch-rev" class="chart sm2"></div>', { subtitle: 'latest known version of each quarter' })}
        ${panel('Quarterly operating margin (%)', '<div id="ch-margin" class="chart sm2"></div>')}
        ${panel('Financial statements', statementsTable(d.statements, app.data.fundamentals.filter((s) => s.filedAt <= run.asOf)), { cls: 'span-2', subtitle: 'last 8 periods · figures as filed (restatements replace originals from their filing date)' })}
        ${panel('Piotroski F-score', `<div class="regime-label">${fscore}</div>${table(['Test', 'Result', 'Detail'], pioRows)}<p class="small muted">Nine binary tests comparing the trailing year with the year before (Piotroski, 2000). Untestable items are excluded from the denominator.</p>`)}
        ${panel('Fundamental evidence', evidenceList(res.evidence, 'No fundamental evidence.') + '<h3>Limitations</h3>' + limitationsList(res.limitations))}
        ${panel('Peer comparison', peerHtml, { cls: 'span-2' })}
      </div>`;
    bindSymbolBar(el, app);
    el.querySelectorAll<HTMLElement>('[data-sym]').forEach((a) => a.addEventListener('click', () => { app.setSymbol(a.dataset.sym as string); navigate('fundamentals'); }));
    const charts = [
      renderLevelChart(el.querySelector('#ch-rev') as HTMLElement, quarters.filter((q) => q.revenue !== undefined).map((q) => ({ t: q.periodEnd, v: q.revenue as number })), THEME.amber, 220),
      renderLevelChart(
        el.querySelector('#ch-margin') as HTMLElement,
        quarters.filter((q) => q.revenue && q.operatingIncome !== undefined).map((q) => ({ t: q.periodEnd, v: ((q.operatingIncome as number) / (q.revenue as number)) * 100 })),
        THEME.blue,
        220,
        { value: 0, title: '0%' },
      ),
    ];
    return () => charts.forEach((c) => c.destroy());
  },
};
