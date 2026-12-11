import type { Page } from './types';
import type { ImportResult } from '../data/import-manager';
import { ImportError } from '../data/import-manager';
import { badge, download, esc, panel, table } from '../components/ui';
import { toCsv } from '../data/csv';
import { formatDate, formatDateTime } from '../utils/time';
import { fmtCompact } from '../utils/format';

const lastImports: { file: string; result?: ImportResult; error?: string }[] = [];
const opts = { symbol: '', useAdjusted: true };

const TEMPLATES: Record<string, string> = {
  'apex-prices-template.csv': toCsv([
    ['date', 'symbol', 'open', 'high', 'low', 'close', 'adj_close', 'volume'],
    ['2024-01-02', 'XYZ', '100.00', '101.50', '99.20', '101.10', '101.10', '1250000'],
    ['2024-01-03', 'XYZ', '101.10', '102.00', '100.40', '100.80', '100.80', '980000'],
  ]),
  'apex-news-template.csv': toCsv([
    ['published_at', 'source', 'headline', 'body', 'symbols', 'url'],
    ['2024-01-03T14:05:00Z', 'Example Wire', 'XYZ Corp beats quarterly earnings expectations', 'Optional article text…', 'XYZ', 'https://example.com/article'],
  ]),
  'apex-assets-template.csv': toCsv([
    ['symbol', 'name', 'asset_class', 'sector', 'industry', 'aliases'],
    ['XYZ', 'XYZ Corporation', 'equity', 'Technology', 'Software', 'XYZ Corp;XYZ'],
  ]),
  'apex-economic-template.csv': toCsv([
    ['indicator', 'period', 'released_at', 'value', 'consensus', 'unit', 'frequency', 'region'],
    ['CPI_YOY', '2024-01-01', '2024-02-13T13:30:00Z', '3.1', '2.9', '%', 'monthly', 'Example economy'],
    ['CPI_YOY', '2024-02-01', '2024-03-12T12:30:00Z', '3.2', '3.1', '%', 'monthly', 'Example economy'],
    ['GDP_QOQ_SAAR', '2024-01-01', '2024-04-25T12:30:00Z', '1.6', '2.5', '%', 'quarterly', 'Example economy'],
    ['GDP_QOQ_SAAR', '2024-01-01', '2024-05-30T12:30:00Z', '1.3', '', '%', 'quarterly', 'Example economy'],
  ]),
  'apex-fundamentals-template.csv': toCsv([
    ['symbol', 'fiscal_period', 'period_type', 'period_end', 'filed_at', 'currency', 'revenue', 'gross_profit', 'operating_income', 'pretax_income', 'income_tax', 'net_income', 'eps', 'interest_expense', 'operating_cash_flow', 'capex', 'dividends_paid', 'total_assets', 'total_liabilities', 'total_equity', 'cash', 'total_debt', 'current_assets', 'current_liabilities', 'shares_outstanding'],
    ['XYZ', '2024-Q1', 'quarter', '2024-03-31', '2024-04-25T20:05:00Z', 'USD', '1250', '640', '310', '298', '60', '238', '1.19', '18', '340', '90', '40', '5200', '2600', '2600', '900', '1100', '1800', '950', '200'],
  ]),
};

function reportHtml(entry: (typeof lastImports)[number]): string {
  if (entry.error) return `<div class="import-res error"><b>${esc(entry.file)}</b> — import failed: ${esc(entry.error)}</div>`;
  const r = entry.result as ImportResult;
  const rep = r.report;
  return `<div class="import-res"><b>${esc(entry.file)}</b> → ${r.kind}: ${rep.accepted}/${rep.totalRows} rows accepted${rep.rejected ? `, <span class="down">${rep.rejected} rejected</span>` : ''}; ${r.meta.symbols.length} symbol(s)${r.meta.range ? `, ${formatDate(r.meta.range.from)} → ${formatDate(r.meta.range.to)}` : ''}.
    ${rep.issues.length ? `<ul class="issues">${rep.issues.slice(0, 40).map((i) => `<li class="${i.severity}"><span class="sev">${i.severity.toUpperCase()}</span>${i.row ? ` row ${i.row}` : ''}${i.field ? ` [${esc(i.field)}]` : ''}: ${esc(i.message)}</li>`).join('')}${rep.issues.length > 40 || rep.truncatedIssues ? `<li class="muted">… ${rep.issues.length - 40 + rep.truncatedIssues} more</li>` : ''}</ul>` : '<p class="up small">No validation issues.</p>'}
  </div>`;
}

export const dataCenterPage: Page = {
  id: 'data',
  title: 'Data Center — Dataset Management',
  short: 'Data Center',
  render(el, { app, refresh }) {
    const hasDemo = app.datasets.some((d) => d.synthetic);
    const rows = app.datasets.map((d) => [
      `${esc(d.name)}${d.synthetic ? ' ' + badge('SYNTHETIC', 'warn') : ''}`,
      d.kind,
      fmtCompact(d.recordCount),
      `<span title="${esc(d.symbols.join(', '))}">${esc(d.symbols.slice(0, 6).join(', '))}${d.symbols.length > 6 ? ` +${d.symbols.length - 6}` : ''}</span>`,
      d.range ? `${formatDate(d.range.from)} → ${formatDate(d.range.to)}` : '—',
      `<span class="mono small">${esc(d.source)}</span>`,
      `${d.validation.errors ? `<span class="down">${d.validation.errors} err</span> ` : ''}${d.validation.warnings ? `<span class="warn">${d.validation.warnings} warn</span> ` : ''}${d.validation.rejected ? `${d.validation.rejected} rejected` : ''}${!d.validation.errors && !d.validation.warnings ? '<span class="up">clean</span>' : ''}`,
      formatDateTime(d.importedAt),
      `<button class="btn xs danger" data-del="${d.id}">Delete</button>`,
    ]);
    const prices = [...app.data.prices.values()];
    const totalBars = prices.reduce((n, p) => n + p.bars.length, 0);

    el.innerHTML = `<div class="grid g-2-1">
      <div class="stack">
        ${panel(
          'Import data',
          `<div class="dropzone" id="drop">
             <p><b>Drop CSV or JSON files here</b> or <label class="link"><input type="file" id="file" multiple accept=".csv,.json,.txt,.tsv" hidden>browse</label></p>
             <p class="small muted">The dataset type is detected from its columns: <b>prices</b> (date + close, optional open/high/low/volume/adj_close/symbol), <b>news</b> (published_at + headline, optional source/body/symbols/url), <b>assets</b> (symbol + name, optional asset_class/sector/industry/aliases), <b>economic</b> (indicator + value + period and/or released_at, optional consensus/unit/frequency — one row per release; a revised value is a new row with a later released_at), <b>fundamentals</b> (symbol + period_end + revenue/net_income/total_assets, plus filed_at and other statement lines; a restatement is a new row with a later filed_at).</p>
             <p class="small muted">Point-in-time: economic values are used only after <code>released_at</code> and statements only after <code>filed_at</code>. When those are missing APEX estimates a conservative date and flags it.</p>
           </div>
           <div class="toolbar">
             <label>Symbol for price files without a symbol column <input class="input sm" id="opt-sym" value="${esc(opts.symbol)}" placeholder="e.g. XYZ"></label>
             <label class="chk"><input type="checkbox" id="opt-adj"${opts.useAdjusted ? ' checked' : ''}> Back-adjust OHLC with adj_close when present</label>
           </div>
           <p class="small muted">Pipeline: import → validation (timestamps, missing values, OHLC consistency, duplicates, gaps, extreme moves) → normalisation (UTC dates, sorted, de-duplicated, provenance attached) → storage in this browser (IndexedDB) → analysis.</p>
           ${lastImports.length ? `<h3>Last import</h3>${lastImports.map(reportHtml).join('')}` : ''}`,
        )}
        ${panel('Datasets', rows.length ? table(['Dataset', 'Kind', 'Records', 'Symbols', 'Range', 'Source', 'Validation', 'Imported', ''], rows) : '<p class="muted">No datasets yet.</p>', { subtitle: `${app.datasets.length} datasets` })}
      </div>
      <div class="stack">
        ${panel(
          'Synthetic demo',
          `<p>A deterministic, fictional market (10 assets, ~3 years, multi-outlet news with duplicates and mixed-signal headlines, a fictional economy with 11 macro series, consensus forecasts and revisions, and quarterly filings for 7 fictional companies including a restatement) for exploring APEX. It is labelled <b>SYNTHETIC</b> everywhere it appears.</p>
           <div class="row gap">${hasDemo ? '<button class="btn danger" data-act="del-demo">Remove demo data</button>' : '<button class="btn primary" data-act="demo">Load synthetic demo</button>'}</div>`,
        )}
        ${panel('Templates', `<ul class="plain">${Object.keys(TEMPLATES).map((f) => `<li><a class="link" data-tpl="${f}">${f}</a></li>`).join('')}</ul><p class="small muted">Dates: YYYY-MM-DD or ISO-8601; times without a zone are read as UTC.</p>`)}
        ${panel(
          'Storage',
          `<table class="kv"><tr><th>Backend</th><td>${app.store.kind === 'indexeddb' ? 'IndexedDB (this browser only)' : 'In-memory (not persisted — IndexedDB unavailable)'}</td></tr>
           <tr><th>Price series</th><td>${prices.length} (${fmtCompact(totalBars)} bars)</td></tr>
           <tr><th>News items</th><td>${app.data.news.length}</td></tr>
           <tr><th>Assets</th><td>${app.data.assets.size}</td></tr>
           <tr><th>Economic series</th><td>${app.data.economic.length} (${fmtCompact(app.data.economic.reduce((n, s) => n + s.observations.length, 0))} observations)</td></tr>
           <tr><th>Financial statements</th><td>${app.data.fundamentals.length} (${new Set(app.data.fundamentals.map((f) => f.symbol)).size} companies)</td></tr>
           <tr><th>Saved reports</th><td>${app.reports.length}</td></tr></table>
           <p class="small muted">Nothing is uploaded anywhere. Data is private to this browser profile and is not shared between users or devices.</p>
           <button class="btn danger" data-act="clear">Erase all local data</button>`,
        )}
      </div>
    </div>`;

    const handleFiles = async (files: FileList | File[]) => {
      lastImports.length = 0;
      for (const f of Array.from(files)) {
        try {
          const text = await f.text();
          const result = await app.importFile(text, { fileName: f.name, useAdjusted: opts.useAdjusted, ...(opts.symbol.trim() ? { defaultSymbol: opts.symbol.trim().toUpperCase() } : {}) });
          lastImports.push({ file: f.name, result });
        } catch (e) {
          lastImports.push({ file: f.name, error: e instanceof ImportError ? e.message : `Unexpected error: ${(e as Error).message}` });
        }
      }
      const ok = lastImports.filter((x) => x.result).length;
      app.notify(ok === lastImports.length ? 'info' : 'warning', `Imported ${ok}/${lastImports.length} file(s).`);
      refresh();
    };
    el.querySelector<HTMLInputElement>('#file')?.addEventListener('change', (e) => {
      const files = (e.target as HTMLInputElement).files;
      if (files?.length) void handleFiles(files);
    });
    const drop = el.querySelector<HTMLElement>('#drop') as HTMLElement;
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      if (e.dataTransfer?.files.length) void handleFiles(e.dataTransfer.files);
    });
    el.querySelector<HTMLInputElement>('#opt-sym')?.addEventListener('input', (e) => (opts.symbol = (e.target as HTMLInputElement).value));
    el.querySelector<HTMLInputElement>('#opt-adj')?.addEventListener('change', (e) => (opts.useAdjusted = (e.target as HTMLInputElement).checked));
    el.querySelectorAll<HTMLElement>('[data-tpl]').forEach((a) => a.addEventListener('click', () => download(a.dataset.tpl as string, TEMPLATES[a.dataset.tpl as string] as string, 'text/csv')));
    el.querySelectorAll<HTMLElement>('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const d = app.datasets.find((x) => x.id === b.dataset.del);
      if (d && confirm(`Delete dataset "${d.name}" and all of its records?`)) {
        await app.deleteDataset(d.id);
        refresh();
      }
    }));
    el.querySelector('[data-act=demo]')?.addEventListener('click', async () => {
      await app.loadDemo();
      app.notify('info', 'Synthetic demo dataset loaded.');
      refresh();
    });
    el.querySelector('[data-act=del-demo]')?.addEventListener('click', async () => {
      for (const d of app.datasets.filter((x) => x.synthetic)) await app.deleteDataset(d.id);
      refresh();
    });
    el.querySelector('[data-act=clear]')?.addEventListener('click', async () => {
      if (confirm('Erase ALL local APEX data (datasets, reports, settings)? This cannot be undone.')) {
        await app.clearAll();
        lastImports.length = 0;
        refresh();
      }
    });
  },
};
