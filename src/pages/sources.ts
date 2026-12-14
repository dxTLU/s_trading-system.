import type { Page } from './types';
import type { BackendDataLine } from '../core/application';
import type { HistoryRange, SourcesResponse } from '../live/protocol';
import { parseSymbolList } from '../live/protocol';
import { badge, esc, panel, table } from '../components/ui';

const MAX_SYMBOLS = 25;

/** Survives re-renders while the user moves between pages. */
const state: {
  symbols: string | null;
  prices: HistoryRange | 'none';
  news: boolean;
  fundamentals: boolean;
  fundamentalYears: number;
  economic: Set<string> | null;
  economicYears: number;
  lines: BackendDataLine[];
  running: boolean;
} = { symbols: null, prices: '5y', news: true, fundamentals: true, fundamentalYears: 10, economic: null, economicYears: 15, lines: [], running: false };

const KIND_LABEL: Record<BackendDataLine['kind'], string> = { prices: 'Prices', news: 'News', fundamentals: 'Statements', profile: 'Profile', economic: 'Economic' };

function sourcesHtml(s: SourcesResponse): string {
  const on = (b: boolean) => (b ? badge('ON', 'up') : badge('OFF', 'muted'));
  const rows: string[][] = [
    ['Prices', esc(s.prices.label), on(true), s.prices.history ? 'Quotes every 20 s and daily history.' : 'Quotes only; this provider has no free history.'],
    ...s.news.map((n) => ['News', esc(n.label), on(n.enabled), esc(n.note)]),
    ['Economic', esc(s.economic.label), on(true), esc(s.economic.note)],
    ['Statements & profiles', esc(s.fundamentals.label), on(s.fundamentals.enabled), esc(s.fundamentals.note)],
  ];
  return table(['Data', 'Source', 'Status', 'Notes'], rows);
}

function linesHtml(lines: BackendDataLine[], running: boolean): string {
  if (!lines.length) return `<p class="small muted">${running ? 'Working…' : 'Nothing downloaded in this session yet.'}</p>`;
  return table(
    ['Data', 'For', 'Result', 'Details'],
    lines.map((l) => [KIND_LABEL[l.kind], `<span class="mono">${esc(l.target)}</span>`, l.ok ? badge('STORED', 'up') : badge('FAILED', 'down'), `<span class="small">${esc(l.detail)}</span>`]),
  ) + (running ? '<p class="small muted">Working…</p>' : '');
}

export const sourcesPage: Page = {
  id: 'sources',
  title: 'Data Sources — Free Market, News, Economic and Filing Data',
  short: 'Data Sources',
  render(el, { app }) {
    if (state.symbols === null) {
      const real = app.symbols.filter((s) => !app.data.prices.get(s)?.provenance.synthetic);
      state.symbols = (real.length ? real : app.config.live.symbols).slice(0, MAX_SYMBOLS).join(', ');
    }
    const backend = app.config.live.url || 'this site (same origin)';
    el.innerHTML = `<div class="grid g-2">
      ${panel(
        'Download',
        `<table class="kv">
          <tr><th><label for="ds-syms">Symbols</label></th><td><input class="input" id="ds-syms" style="width:100%" placeholder="AAPL, MSFT, NVDA" value="${esc(state.symbols)}"><div class="small muted">Up to ${MAX_SYMBOLS}. News and prices work for any ticker the sources know; statements and profiles only for US-listed companies that file with the SEC.</div></td></tr>
          <tr><th>Prices</th><td><select class="input sm" id="ds-prices" style="min-width:9em">${(['none', '1y', '2y', '5y', '10y'] as const).map((r) => `<option value="${r}"${state.prices === r ? ' selected' : ''}>${r === 'none' ? 'skip' : `daily, ${r}`}</option>`).join('')}</select></td></tr>
          <tr><th>News</th><td><label class="chk"><input type="checkbox" id="ds-news"${state.news ? ' checked' : ''}> recent articles for each symbol</label></td></tr>
          <tr><th>Filings</th><td><label class="chk"><input type="checkbox" id="ds-fund"${state.fundamentals ? ' checked' : ''}> quarterly and annual statements, and the company profile</label> <select class="input sm" id="ds-fyears">${[5, 10, 15, 20].map((y) => `<option value="${y}"${state.fundamentalYears === y ? ' selected' : ''}>${y} years</option>`).join('')}</select></td></tr>
          <tr><th>Economic</th><td><div id="ds-eco" class="small muted">Loading the list of series…</div><select class="input sm" id="ds-eyears">${[5, 10, 15, 25, 40].map((y) => `<option value="${y}"${state.economicYears === y ? ' selected' : ''}>${y} years</option>`).join('')}</select></td></tr>
        </table>
        <div class="row gap"><button class="btn primary" data-act="go"${state.running ? ' disabled' : ''}>Download and store</button><span class="small muted">Backend: ${esc(backend)} (set on the Live page)</span></div>
        <p class="small muted">Everything goes through the Data Center's import pipeline: validation, point-in-time dating (news by publication time, statements by filing date, economic values by release date) and provenance <span class="mono">backend:&lt;source&gt;</span>. Downloading again replaces a symbol's statements, profile and prices; news accumulates.</p>
        <div id="ds-lines">${linesHtml(state.lines, state.running)}</div>`,
        { subtitle: 'through your APEX backend · free sources only' },
      )}
      ${panel('Sources on this backend', '<div id="ds-src" class="small muted">Asking the backend…</div>', { subtitle: 'configured by environment variables; see docs/backend.md' })}
    </div>`;

    const $ = <T extends HTMLElement>(sel: string) => el.querySelector(sel) as T;
    let alive = true;

    const renderEconomic = (s: SourcesResponse) => {
      if (state.economic === null) state.economic = new Set(s.economic.presets.map((p) => p.id));
      $('#ds-eco').classList.remove('muted');
      $('#ds-eco').innerHTML =
        `<div class="row gap small" style="flex-wrap:wrap">${s.economic.presets
          .map((p) => `<label class="chk" title="FRED ${esc(p.sourceId)} · ${esc(p.transformation)}"><input type="checkbox" data-eco="${esc(p.id)}"${state.economic?.has(p.id) ? ' checked' : ''}> ${esc(p.name)}</label>`)
          .join('')}</div><div class="small muted">US series from FRED. ${s.economic.vintages ? 'Real release dates and revisions (FRED key set).' : 'No FRED key on the backend: latest values with estimated release dates.'}</div>`;
    };

    const backendUrl = app.config.live.url;
    if (app.live)
      app.live
        .sources(backendUrl)
        .then((s) => {
          if (!alive) return;
          $('#ds-src').classList.remove('muted');
          $('#ds-src').innerHTML = sourcesHtml(s);
          renderEconomic(s);
        })
        .catch((e: Error) => {
          if (!alive) return;
          const msg = `No APEX backend with data sources at ${esc(backendUrl || 'this site')}: ${esc(e.message)}. Start one with <span class="mono">npm run server</span> (see docs/backend.md) and set its URL on the Live page.`;
          $('#ds-src').innerHTML = `<p class="down small">${msg}</p>`;
          $('#ds-eco').innerHTML = '<span class="muted">Unavailable without a backend.</span>';
        });

    const readForm = () => {
      state.symbols = $<HTMLInputElement>('#ds-syms').value;
      state.prices = $<HTMLSelectElement>('#ds-prices').value as HistoryRange | 'none';
      state.news = $<HTMLInputElement>('#ds-news').checked;
      state.fundamentals = $<HTMLInputElement>('#ds-fund').checked;
      state.fundamentalYears = Number($<HTMLSelectElement>('#ds-fyears').value);
      state.economicYears = Number($<HTMLSelectElement>('#ds-eyears').value);
      const boxes = el.querySelectorAll<HTMLInputElement>('[data-eco]');
      if (boxes.length) state.economic = new Set([...boxes].filter((b) => b.checked).map((b) => b.dataset.eco as string));
    };
    el.addEventListener('change', readForm);

    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-act=go]') === null || state.running) return;
      readForm();
      const parsed = parseSymbolList(state.symbols, MAX_SYMBOLS);
      if (parsed.rejected.length) app.notify('warning', `Ignored: ${parsed.rejected.join(', ')}`);
      const economic = [...(state.economic ?? [])];
      const wantsSymbolData = state.prices !== 'none' || state.news || state.fundamentals;
      if (!(wantsSymbolData && parsed.symbols.length) && !economic.length) return app.notify('warning', 'Choose symbols and at least one kind of data, or some economic series.');
      state.running = true;
      state.lines = [];
      $<HTMLButtonElement>('[data-act=go]').disabled = true;
      // The page re-renders when stored data changes mid-download, so look the box up each time.
      const paint = () => {
        const box = document.getElementById('ds-lines');
        if (box) box.innerHTML = linesHtml(state.lines, state.running);
      };
      paint();
      void app
        .importBackendData(
          {
            symbols: parsed.symbols,
            prices: state.prices === 'none' ? null : state.prices,
            news: state.news,
            fundamentals: state.fundamentals,
            fundamentalYears: state.fundamentalYears,
            economic,
            economicYears: state.economicYears,
          },
          (line) => {
            state.lines.push(line);
            paint();
          },
        )
        .then((lines) => {
          state.lines = lines;
          const failed = lines.filter((l) => !l.ok).length;
          app.notify(failed ? (failed === lines.length ? 'error' : 'warning') : 'info', `Stored ${lines.length - failed} download(s)${failed ? `; ${failed} failed (see Data Sources)` : ''}.`);
        })
        .catch((err: Error) => app.notify('error', `Download failed: ${err.message}`))
        .finally(() => {
          state.running = false;
          paint();
          const b = document.querySelector<HTMLButtonElement>('#page [data-act=go]');
          if (b) b.disabled = false;
        });
    });

    return () => {
      alive = false;
    };
  },
};
