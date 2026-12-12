import type { Page } from './types';
import type { ApexApplication } from '../core/application';
import type { FeedSnapshot, Tick } from '../live/live-feed';
import type { HistoryRange, LiveQuote } from '../live/protocol';
import { parseSymbolList } from '../live/protocol';
import { quoteChange } from '../live/live-bars';
import { badge, esc, panel } from '../components/ui';
import { fmtCompact, fmtNum, fmtPct } from '../utils/format';

const MAX_WATCH = 50;

function fmtAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d`;
}

const timeOf = (t: number) => new Date(t).toISOString().slice(11, 19);

/** Intraday price path from ticks seen this session, with the previous close as a dashed reference. */
function intradaySpark(ticks: readonly Tick[], prevClose: number | null, width = 120, height = 28): string {
  if (ticks.length < 2) return `<span class="muted small">${ticks.length ? '1 tick' : '—'}</span>`;
  const ps = ticks.map((t) => t.p);
  const lo = Math.min(...ps, prevClose ?? Infinity);
  const hi = Math.max(...ps, prevClose ?? -Infinity);
  const span = hi - lo || 1;
  const t0 = (ticks[0] as Tick).t;
  const t1 = (ticks[ticks.length - 1] as Tick).t;
  const x = (t: number) => (t1 > t0 ? ((t - t0) / (t1 - t0)) * (width - 4) + 2 : width / 2);
  const y = (p: number) => height - 3 - ((p - lo) / span) * (height - 6);
  const pts = ticks.map((t) => `${x(t.t).toFixed(1)},${y(t.p).toFixed(1)}`).join(' ');
  const lastP = (ticks[ticks.length - 1] as Tick).p;
  const ref = prevClose ?? (ticks[0] as Tick).p;
  const tone = lastP >= ref ? 'var(--up)' : 'var(--down)';
  const refLine = prevClose !== null ? `<line x1="0" x2="${width}" y1="${y(prevClose).toFixed(1)}" y2="${y(prevClose).toFixed(1)}" stroke="var(--dim)" stroke-width="1" stroke-dasharray="3 3"/>` : '';
  const title = `${ticks.length} prices observed ${timeOf(t0)}–${timeOf(t1)} UTC · low ${fmtNum(Math.min(...ps))} · high ${fmtNum(Math.max(...ps))}${prevClose !== null ? ` · previous close ${fmtNum(prevClose)} (dashed)` : ''}`;
  return `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title>${refLine}<polyline fill="none" stroke="${tone}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/><circle cx="${x(t1).toFixed(1)}" cy="${y(lastP).toFixed(1)}" r="2.5" fill="${tone}"/></svg>`;
}

function stateBadge(s: FeedSnapshot): string {
  switch (s.state) {
    case 'streaming':
      return badge('STREAMING', 'up');
    case 'polling':
      return badge('POLLING', 'info');
    case 'connecting':
      return badge('CONNECTING', 'muted');
    case 'error':
      return badge('OFFLINE', 'down');
    default:
      return badge('DISCONNECTED', 'muted');
  }
}

function statusHtml(s: FeedSnapshot, now: number): string {
  const st = s.status;
  const rows: string[] = [`<tr><th>State</th><td>${stateBadge(s)}${s.state === 'polling' ? ' <span class="small muted">event stream unavailable; polling at the backend\'s interval</span>' : ''}</td></tr>`];
  if (st) {
    const p = st.provider;
    const kind = p.synthetic ? badge('SIMULATED — NOT MARKET DATA', 'warn') : p.delayed ? badge('MAY BE DELAYED', 'muted') : badge('REAL-TIME (PROVIDER)', 'up');
    rows.push(`<tr><th>Provider</th><td>${esc(p.label)} ${kind}<div class="small muted">${esc(p.delayNote)}</div></td></tr>`);
    const eff = Math.round(st.effectiveIntervalMs / 1000);
    const req = Math.round(st.requestedIntervalMs / 1000);
    rows.push(`<tr><th>Refresh</th><td><b>every ${eff}s</b>${eff !== req ? ` <span class="warn">(requested ${req}s)</span>` : ''} · ${st.symbols.length}/${st.maxSymbols} symbols polled on the backend${st.intervalReason ? `<div class="small warn">${esc(st.intervalReason)}</div>` : ''}</td></tr>`);
    if (st.lastError) rows.push(`<tr><th>Last error</th><td class="down small">${esc(st.lastError)}</td></tr>`);
    rows.push(`<tr><th>Terms</th><td class="small muted">${esc(p.terms)}</td></tr>`);
  }
  rows.push(`<tr><th>Last message</th><td><span data-age="${s.lastMessageAt ?? ''}">${s.lastMessageAt ? `${fmtAge(now - s.lastMessageAt)} ago` : '—'}</span></td></tr>`);
  if (s.message) rows.push(`<tr><th>Note</th><td class="small ${s.state === 'error' ? 'down' : 'muted'}">${esc(s.message)}</td></tr>`);
  return `<table class="kv">${rows.join('')}</table>`;
}

function quoteRow(app: ApexApplication, sym: string, q: LiveQuote | undefined, err: string | undefined, ticks: readonly Tick[], now: number): string {
  const series = app.data.prices.get(sym);
  const ch = q ? quoteChange(q, series) : null;
  const tone = ch ? (ch.change > 0 ? 'up' : ch.change < 0 ? 'down' : '') : '';
  const hasHistory = app.data.prices.has(sym);
  const refusal = app.liveMerge.get(sym);
  let analysis: string;
  if (!q) analysis = '—';
  else if (refusal === null) analysis = `<span title="Today's provisional bar in the analysis uses this price">${badge('IN ANALYSIS', 'up')}</span>`;
  else analysis = `<span title="${esc(refusal ?? '')}">${badge(hasHistory ? 'NOT MERGED' : 'NO HISTORY', 'muted')}</span>`;
  const actions = `${hasHistory ? `<a data-analyse="${esc(sym)}">analyse</a> · ` : ''}<a data-imp="${esc(sym)}">${hasHistory ? 'refresh history' : 'import history'}</a>`;
  if (!q)
    return `<tr><td><b>${esc(sym)}</b></td><td colspan="9" class="small ${err ? 'down' : 'muted'}">${esc(err ?? 'waiting for the first quote…')}</td><td>${actions}</td></tr>`;
  const range = q.low !== null && q.high !== null ? `${fmtNum(q.low)} – ${fmtNum(q.high)}` : '—';
  const lag = q.receivedAt - q.marketTime;
  const state = q.marketState === 'regular' ? '' : q.marketState === 'unknown' ? '' : ` ${badge(q.marketState.toUpperCase(), 'muted')}`;
  return `<tr>
    <td><b>${esc(sym)}</b>${q.synthetic ? ` ${badge('SIM', 'warn')}` : ''}${state}${err ? ` <span class="down" title="${esc(err)}">⚠</span>` : ''}</td>
    <td class="num"><b>${fmtNum(q.price)}</b> <span class="muted small">${esc(q.currency ?? '')}</span></td>
    <td class="num ${tone}">${ch ? `${ch.change > 0 ? '+' : ''}${fmtNum(ch.change)}` : '—'}</td>
    <td class="num ${tone}">${ch ? fmtPct(ch.pct) : '—'}</td>
    <td class="num">${range}</td>
    <td class="num">${q.volume !== null ? fmtCompact(q.volume) : '—'}</td>
    <td class="num" title="Exchange-reported time of the price (UTC), trading day ${esc(q.tradingDay)}">${timeOf(q.marketTime)}</td>
    <td class="num" title="How old the price was when the backend received it — the provider's own delay">${q.marketState === 'regular' ? fmtAge(lag) : '—'}</td>
    <td class="num"><span data-recv="${q.receivedAt}">${fmtAge(now - q.receivedAt)}</span></td>
    <td>${intradaySpark(ticks, q.previousClose)}</td>
    <td>${analysis}<div class="small">${actions}</div></td>
  </tr>`;
}

export const livePage: Page = {
  id: 'live',
  title: 'Live Market — Streaming Quotes (optional backend)',
  short: 'Live',
  modules: [1],
  render(el, { app, navigate }) {
    const feed = app.live;
    if (!feed) {
      el.innerHTML = '<div class="empty"><h3>Live data is unavailable in this environment</h3></div>';
      return;
    }
    const cfg = app.config.live;
    const pageIsHttps = location.protocol === 'https:';

    el.innerHTML = `<div class="grid g-2">
      ${panel(
        'Connection',
        `<table class="kv">
          <tr><th><label for="lv-url">Backend URL</label></th><td><input class="input" id="lv-url" style="width:100%" placeholder="empty = this site · e.g. http://localhost:8787" value="${esc(cfg.url)}"></td></tr>
          <tr><th><label for="lv-syms">Symbols</label></th><td><input class="input" id="lv-syms" style="width:100%" placeholder="SPY, AAPL, MSFT, ^GSPC, BTC-USD" value="${esc(cfg.symbols.join(', '))}"><div class="small muted">Up to ${MAX_WATCH}. Use the provider's tickers (Yahoo: ^GSPC, EURUSD=X, BTC-USD, 7203.T).</div></td></tr>
          <tr><th>Analysis</th><td>
            <label class="chk"><input type="checkbox" id="lv-merge"${cfg.merge ? ' checked' : ''}> apply live prices to the analysis (provisional bar for today)</label>
          </td></tr>
        </table>
        <p class="small muted">Once connected, APEX reconnects automatically when it opens, until you disconnect. Nothing is fetched unless you connect.</p>
        <div class="row gap"><button class="btn primary" data-act="connect">${feed.active ? 'Reconnect' : 'Connect'}</button><button class="btn" data-act="disconnect"${feed.active ? '' : ' disabled'}>Disconnect</button><button class="btn" data-act="test">Test backend</button><button class="btn" data-act="imported" title="Watch every symbol that has stored price history">Use stored symbols</button></div>
        <div id="lv-warn"></div>
        <div id="lv-status"></div>`,
        { subtitle: 'browser ⇄ your APEX backend ⇄ free data source' },
      )}
      ${panel(
        'Daily history from the backend',
        `<p class="small">The analysis engines need daily history. Download it for every watched symbol through the normal import pipeline (validation, split/dividend adjustment, provenance <span class="mono">backend:&lt;provider&gt;</span>). Today's unfinished session is not stored; live quotes supply it.</p>
        <div class="row gap"><select class="input sm" id="lv-range">${(['1y', '2y', '5y', '10y'] as HistoryRange[]).map((r) => `<option${r === '5y' ? ' selected' : ''}>${r}</option>`).join('')}</select><button class="btn" data-act="import-all">Import history for watched symbols</button></div>
        <div id="lv-imp" class="small"></div>
        <h3 class="small" style="margin-top:12px">How live data works</h3>
        <ul class="plain small">
          <li>• The backend polls a <b>free</b> source (Yahoo Finance by default; Stooq, Finnhub's free tier or a simulator are options) every <b>20 seconds</b>, and pushes quotes to the browser as soon as they arrive.</li>
          <li>• One upstream call serves every open browser. If the free source's request budget cannot cover all symbols at 20 s, the interval is stretched and the reason is shown above — never silently.</li>
          <li>• <b>Age</b> is the provider's own delay (exchange time to receipt); <b>Received</b> is how long ago the backend got it.</li>
          <li>• With "apply live prices" on, each symbol's current session becomes a <b>provisional</b> daily bar: close = latest price, volume = volume so far. Real quotes are never merged into synthetic history, and implausible jumps (&gt; 40% from the last close) are held back.</li>
          <li>• GitHub Pages cannot run a backend or keep keys secret: run <span class="mono">npm run server</span> locally, or deploy the Docker image (see docs/live-data.md).</li>
        </ul>`,
      )}
      <div class="span-2">${panel('Quotes', '<div id="lv-table"></div>', { subtitle: 'updates in place as quotes arrive' })}</div>
    </div>`;

    const $ = <T extends HTMLElement>(sel: string) => el.querySelector(sel) as T;

    const warn = () => {
      const url = $<HTMLInputElement>('#lv-url').value.trim();
      const msgs: string[] = [];
      if (url && !/^https?:\/\/[^\s/]+/i.test(url)) msgs.push('The URL should start with http:// or https://.');
      else if (pageIsHttps && /^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(url))
        msgs.push('This page is served over HTTPS, so browsers block a plain-HTTP backend (mixed content). Use an HTTPS backend URL, or localhost.');
      $('#lv-warn').innerHTML = msgs.map((m) => `<p class="small warn">${esc(m)}</p>`).join('');
    };

    const renderStatus = () => {
      $('#lv-status').innerHTML = statusHtml(feed.snapshot(), Date.now());
    };

    const renderTable = () => {
      const snap = feed.snapshot();
      const now = Date.now();
      const syms = snap.symbols.length ? snap.symbols : app.config.live.symbols;
      if (!syms.length) {
        $('#lv-table').innerHTML = '<p class="muted">No symbols. Add some above and connect.</p>';
        return;
      }
      const rows = syms.map((s) => quoteRow(app, s, snap.quotes.get(s), snap.errors.get(s), feed.ticksFor(s), now)).join('');
      $('#lv-table').innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Symbol</th><th class="num">Last</th><th class="num">Change</th><th class="num">%</th><th class="num">Day range</th><th class="num">Volume</th><th class="num">Quote time (UTC)</th><th class="num">Age</th><th class="num">Received</th><th>Session</th><th>Analysis</th></tr></thead><tbody>${rows}</tbody></table></div>${snap.state === 'off' ? '<p class="small muted">Not connected — showing the last known quotes, if any.</p>' : ''}`;
    };

    const tickAges = () => {
      const now = Date.now();
      el.querySelectorAll<HTMLElement>('[data-recv]').forEach((n) => (n.textContent = fmtAge(now - Number(n.dataset.recv))));
      el.querySelectorAll<HTMLElement>('[data-age]').forEach((n) => {
        const t = Number(n.dataset.age);
        if (t) n.textContent = `${fmtAge(now - t)} ago`;
      });
    };

    const readForm = () => {
      const url = $<HTMLInputElement>('#lv-url').value.trim().replace(/\/+$/, '');
      const parsed = parseSymbolList($<HTMLInputElement>('#lv-syms').value, MAX_WATCH);
      if (parsed.rejected.length) app.notify('warning', `Ignored: ${parsed.rejected.join(', ')}`);
      return { url, symbols: parsed.symbols, merge: $<HTMLInputElement>('#lv-merge').checked };
    };

    const importHistory = async (symbols: string[]) => {
      const form = readForm();
      if (form.url !== app.config.live.url) await app.saveLiveSettings({ ...app.config.live, url: form.url });
      const range = $<HTMLSelectElement>('#lv-range').value as HistoryRange;
      $('#lv-imp').innerHTML = `<p class="muted">Downloading ${symbols.length} symbol${symbols.length > 1 ? 's' : ''} (${range})…</p>`;
      el.querySelectorAll<HTMLButtonElement>('[data-act=import-all]').forEach((b) => (b.disabled = true));
      const res = await app.importBackendHistory(symbols, range);
      const msg = [
        res.imported.length ? `Imported ${res.imported.map((i) => `${i.symbol} (${i.bars} bars)`).join(', ')}.` : '',
        res.failed.length ? `Failed: ${res.failed.map((f) => `${f.symbol} — ${f.error}`).join('; ')}` : '',
      ].filter(Boolean).join(' ');
      app.notify(res.failed.length ? (res.imported.length ? 'warning' : 'error') : 'info', msg || 'Nothing imported.');
    };

    el.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const imp = target.closest<HTMLElement>('[data-imp]');
      if (imp) return void importHistory([imp.dataset.imp as string]);
      const an = target.closest<HTMLElement>('[data-analyse]');
      if (an) {
        app.setSymbol(an.dataset.analyse as string);
        return navigate('predictions');
      }
      const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
      if (!act) return;
      const form = readForm();
      if (act === 'connect') {
        if (!form.symbols.length) return app.notify('warning', 'Enter at least one valid symbol.');
        void app.saveLiveSettings({ url: form.url, symbols: form.symbols, merge: form.merge, enabled: true });
        $<HTMLButtonElement>('[data-act=disconnect]').disabled = false;
      } else if (act === 'disconnect') {
        void app.saveLiveSettings({ ...app.config.live, url: form.url, symbols: form.symbols, merge: form.merge, enabled: false });
        $<HTMLButtonElement>('[data-act=disconnect]').disabled = true;
      } else if (act === 'test') {
        feed
          .health(form.url)
          .then((h) => app.notify('info', `Backend OK: v${h.version}, ${h.status.provider.label}, refresh ${Math.round(h.status.effectiveIntervalMs / 1000)}s.`))
          .catch((err: Error) => app.notify('error', `No APEX backend at ${form.url || 'this site'}: ${err.message}`));
      } else if (act === 'imported') {
        const stored = app.symbols.filter((s) => !app.data.prices.get(s)?.provenance.synthetic).slice(0, MAX_WATCH);
        if (!stored.length) return app.notify('warning', 'No stored (non-synthetic) price history yet. Synthetic demo symbols are fictional and have no live quotes.');
        $<HTMLInputElement>('#lv-syms').value = stored.join(', ');
      } else if (act === 'import-all') {
        if (!form.symbols.length) return app.notify('warning', 'Enter at least one valid symbol.');
        void importHistory(form.symbols);
      }
    });
    el.querySelector('#lv-merge')?.addEventListener('change', (e) => void app.saveLiveSettings({ ...app.config.live, merge: (e.target as HTMLInputElement).checked }));
    el.querySelector('#lv-url')?.addEventListener('input', warn);

    warn();
    renderStatus();
    renderTable();
    const offFeed = feed.onUpdate(() => {
      renderStatus();
      renderTable();
    });
    const offLive = app.bus.on('live:updated', renderTable);
    const clock = setInterval(tickAges, 1000);
    return () => {
      offFeed();
      offLive();
      clearInterval(clock);
    };
  },
};
