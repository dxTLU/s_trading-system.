import type { Page } from './types';
import type { EngineId } from '../core/types';
import { MODULES } from '../core/module-registry';
import { DEFAULT_CONFIG } from '../core/configuration';
import { logger } from '../core/logging';
import { badge, esc, panel, table } from '../components/ui';
import { formatDateTime } from '../utils/time';

export const settingsPage: Page = {
  id: 'settings',
  title: 'Settings — System Configuration',
  short: 'Settings',
  render(el, { app, refresh }) {
    const w = app.config.decision.weights;
    const weightRow = (id: EngineId, label: string, note: string) =>
      `<tr><th>${label}</th><td><input class="input sm" type="number" min="0" max="3" step="0.1" data-w="${id}" value="${w[id] ?? 0}"></td><td class="small muted">${note}</td></tr>`;
    el.innerHTML = `<div class="grid g-2">
      ${panel(
        'Decision engine weights',
        `<table class="kv">
          ${weightRow('market', 'Market', 'Trend, relative strength, unusual moves')}
          ${weightRow('technical', 'Technical', 'Indicator-based evidence')}
          ${weightRow('news', 'News', 'Story-level event evidence (deduplicated)')}
          ${weightRow('sentiment', 'Sentiment', 'Default 0: derived from the same headlines as News — counting both double-counts')}
        </table>
        <p class="small muted">Weights are user choices, not fitted parameters. Changing them changes the evidence balance; it does not make the assessment more accurate. Out-of-sample validation arrives with the Backtesting engine.</p>
        <table class="kv">
          <tr><th>News lookback (Overview / News Center)</th><td><input class="input sm" type="number" min="1" max="365" id="lb" value="${app.config.newsLookbackDays}"> days</td></tr>
          <tr><th>Default asset</th><td><select class="input sm" id="defsym"><option value="">auto</option>${app.symbols.map((s) => `<option${s === app.config.defaultSymbol ? ' selected' : ''}>${s}</option>`).join('')}</select></td></tr>
        </table>
        <div class="row gap"><button class="btn primary" data-act="save">Save settings</button><button class="btn" data-act="reset">Reset to defaults</button></div>`,
      )}
      ${panel(
        'Intelligence modules',
        table(
          ['#', 'Module', 'Stage', 'Status'],
          MODULES.map((m) => [String(m.number), esc(m.name), String(m.stage), m.status === 'active' ? badge('active', 'up') : badge('planned', 'muted')]),
        ),
        { subtitle: `${MODULES.filter((m) => m.status === 'active').length}/16 active` },
      )}
      ${panel(
        'Principles enforced in this build',
        `<ol class="small">
          <li>No fake market data presented as real — synthetic data is tagged at the record level and bannered in the UI.</li>
          <li>No fabricated accuracy — no probability or hit-rate is shown for unvalidated methods.</li>
          <li>All analysis runs in this browser. The only network access is the optional backend, used only after you press Connect (Live page) or Download (Data Sources page). It fetches free quotes, price history, news, US economic series and SEC filings, and any API key stays on that backend.</li>
          <li>No real-money trading.</li>
          <li>Every conclusion lists its evidence, method, data date and dataset reference.</li>
          <li>Point-in-time analysis — engines only see data up to the as-of date.</li>
          <li>Every record keeps its source and import timestamp.</li>
        </ol>`,
      )}
      ${panel(
        'System log',
        `<div class="log">${[...logger.list()].reverse().slice(0, 120).map((l) => `<div class="${l.level}"><span class="time">${formatDateTime(l.t)}</span> [${esc(l.scope)}] ${esc(l.message)}</div>`).join('') || '<p class="muted">Empty.</p>'}</div>`,
      )}
    </div>`;
    el.querySelector('[data-act=save]')?.addEventListener('click', async () => {
      const weights = { ...app.config.decision.weights };
      el.querySelectorAll<HTMLInputElement>('[data-w]').forEach((i) => {
        const v = Number(i.value);
        weights[i.dataset.w as EngineId] = Number.isFinite(v) ? Math.max(0, Math.min(3, v)) : 0;
      });
      const lb = Number((el.querySelector('#lb') as HTMLInputElement).value);
      const def = (el.querySelector('#defsym') as HTMLSelectElement).value || null;
      await app.saveConfig({ ...app.config, decision: { weights }, newsLookbackDays: Number.isFinite(lb) && lb > 0 ? Math.min(365, lb) : 30, defaultSymbol: def });
      app.notify('info', 'Settings saved.');
      refresh();
    });
    el.querySelector('[data-act=reset]')?.addEventListener('click', async () => {
      await app.saveConfig({ ...DEFAULT_CONFIG, watchlist: app.config.watchlist });
      refresh();
    });
  },
};
