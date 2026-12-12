import type { Page } from './types';
import type { DecisionReport, HorizonAssessment } from '../engines/decision';
import { badge, dirBadge, download, emptyState, esc, evidenceList, limitationsList, panel, stat, table } from '../components/ui';
import { symbolBar, bindSymbolBar } from './symbol-bar';
import { reportToMarkdown } from '../services/report-export';
import { formatDate } from '../utils/time';
import { fmtNum } from '../utils/format';

const biasCls = (b: string) => (b === 'positive' ? 'up' : b === 'negative' ? 'down' : b === 'conflicted' ? 'warn' : 'muted');
const levelCls = (l: string) => (l === 'high' ? 'down' : l === 'elevated' ? 'warn' : l === 'low' ? 'up' : '');

function horizonCard(h: HorizonAssessment): string {
  return `<div class="horizon ${biasCls(h.bias)}"><div class="h-name">${h.horizon}</div><div class="h-desc">${esc(h.description)}</div><div class="h-bias">${h.bias === 'insufficient' ? 'not assessed' : h.bias}${h.bias !== 'insufficient' ? ` <span class="muted">(${h.balance.toFixed(2)})</span>` : ''}</div><div class="h-basis">${esc(h.basis)}</div></div>`;
}

export function renderReport(r: DecisionReport): string {
  const header = `<div class="report-head">
    <div><div class="report-sym">${esc(r.symbol)} <span class="muted">${esc(r.assetName ?? '')}</span></div><div class="muted small">Research scenario as of ${formatDate(r.asOf)} — illustrative research assessment, not a live trading signal.</div></div>
    <div class="report-bias ${biasCls(r.bias)}">${esc(r.biasLabel)}</div>
  </div>
  <div class="balance-bar" title="Evidence balance ${r.balance.toFixed(2)} — (support − opposition) / total weight. Descriptive, not a probability."><span class="mid"></span><i style="left:${((r.balance + 1) / 2) * 100}%"></i></div>
  <div class="balance-legend"><span>negative</span><span>evidence balance ${r.balance.toFixed(2)}</span><span>positive</span></div>
  <div class="stats">
    ${stat('Evidence quality', r.evidenceQuality.toUpperCase(), r.evidenceQuality === 'high' ? 'up' : r.evidenceQuality === 'low' ? 'down' : 'warn', r.evidenceQualityReasons.join('; '))}
    ${stat('Risk assessment', r.risk.level.toUpperCase(), levelCls(r.risk.level) as 'up', r.risk.reasons.join('; '))}
    ${stat('Data completeness', r.dataCompleteness.toUpperCase(), r.dataCompleteness === 'minimal' ? 'down' : 'warn', [...r.missing, ...(r.notBuilt ?? [])].join('\n'))}
    ${stat('Data freshness', r.freshness.label.toUpperCase(), r.freshness.label === 'fresh' ? 'up' : 'warn', `Last bar ${r.freshness.lastBar ? formatDate(r.freshness.lastBar) : '—'}; last news ${r.freshness.lastNews ? formatDate(r.freshness.lastNews) : '—'}`)}
    ${stat('Model reliability', 'UNVALIDATED', 'warn', r.modelReliability)}
  </div>`;
  const conclusion = panel('System conclusion', `<p class="conclusion">${esc(r.conclusion)}</p><p class="small muted">${esc(r.modelReliability)}</p>`);
  const horizons = panel('Horizons', `<div class="horizons">${r.horizons.map(horizonCard).join('')}</div>`, { subtitle: 'uncalibrated research framing' });
  const engines = panel(
    'Engine agreement',
    table(
      ['Engine', 'Status', 'Stance', 'Weight', 'Summary'],
      r.engines.map((e) => [esc(e.name), badge(e.status, e.status === 'ok' ? 'up' : 'warn'), dirBadge(e.stance), fmtNum(e.weight, 1), esc(e.summary)]),
    ) + (r.disagreements.length ? `<div class="disagree"><b>Disagreements</b><ul>${r.disagreements.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></div>` : '<p class="small muted">No engine disagreements.</p>'),
    { subtitle: 'engines may disagree — that is reported, not hidden' },
  );
  return `${header}
    <div class="grid g-2">
      ${conclusion}${horizons}
      ${panel('Evidence supporting the assessment', evidenceList(r.supporting), { subtitle: `${r.supporting.length} items` })}
      ${panel('Evidence against the assessment', evidenceList(r.conflicting), { subtitle: `${r.conflicting.length} items` })}
      ${engines}
      ${panel('Context (non-directional)', evidenceList(r.contextual.slice(0, 12)))}
      ${panel('Limitations & missing information', limitationsList(r.limitations) + `<ul class="plain small">${r.missing.map((m) => `<li>• Missing: ${esc(m)}</li>`).join('')}${(r.notBuilt ?? []).map((m) => `<li>• ${esc(m)}</li>`).join('')}</ul>`)}
      ${panel('Audit trail — methods applied', `<ul class="plain small">${r.methods.map((m) => `<li><b>${m.engine}</b>: ${esc(m.methods.join(', ') || '—')}</li>`).join('')}</ul>`)}
    </div>`;
}

export const predictionsPage: Page = {
  id: 'predictions',
  title: 'Research Scenarios — Decision Intelligence',
  short: 'Scenarios',
  modules: [12],
  liveRefresh: true,
  render(el, { app, navigate }) {
    const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
    const saved = params.get('report') ? app.reports.find((x) => x.id === params.get('report')) : undefined;
    if (saved) {
      const r = saved.payload as DecisionReport;
      el.innerHTML = `<div class="notice">Saved report from ${formatDate(saved.createdAt)} (analysis as of ${formatDate(saved.asOf)}). It reflects the data and settings at that time. <a data-back>Back to live analysis</a> · <a data-del>Delete</a></div>${renderReport(r)}`;
      el.querySelector('[data-back]')?.addEventListener('click', () => navigate('predictions'));
      el.querySelector('[data-del]')?.addEventListener('click', async () => {
        await app.deleteReport(saved.id);
        navigate('predictions');
      });
      return;
    }
    const run = app.analyse();
    if (!run || !run.report) {
      el.innerHTML = emptyState('No analysis available', 'Import price data (and ideally news) in the Data Center.', '<button class="btn" data-go="data">Open Data Center</button>');
      return;
    }
    const r = run.report;
    const actions = `<div class="row gap"><button class="btn" data-act="save">Save to research memory</button><button class="btn" data-act="md">Export Markdown</button><button class="btn" data-act="json">Export JSON</button><button class="btn" data-ask>Ask about this</button></div>`;
    el.innerHTML = symbolBar(app, actions) + renderReport(r) + `<p class="small muted">Computed in ${run.durationMs.toFixed(0)} ms.</p>`;
    bindSymbolBar(el, app);
    el.querySelector('[data-act=save]')?.addEventListener('click', async () => {
      await app.saveReport(run);
      app.notify('info', `Saved ${r.symbol} report to research memory.`);
    });
    el.querySelector('[data-act=md]')?.addEventListener('click', () => download(`apex-${r.symbol}-${formatDate(r.asOf)}.md`, reportToMarkdown(r), 'text/markdown'));
    el.querySelector('[data-act=json]')?.addEventListener('click', () => download(`apex-${r.symbol}-${formatDate(r.asOf)}.json`, JSON.stringify(r, null, 2), 'application/json'));
    el.querySelector('[data-ask]')?.addEventListener('click', () => navigate(`assistant?q=${encodeURIComponent(`Which parts of the ${r.symbol} analysis are uncertain?`)}`));
  },
};
