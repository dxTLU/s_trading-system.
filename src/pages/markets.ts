import type { Page } from './types';
import type { AssetSnapshot } from '../engines/market';
import { badge, emptyState, esc, panel, table, toneOf } from '../components/ui';
import { fmtCompact, fmtNum, fmtPct } from '../utils/format';
import { formatDate } from '../utils/time';
import { sparkline } from '../charts/sparkline';

type SortKey = 'symbol' | 'd1' | 'd5' | 'd21' | 'd63' | 'd252' | 'vol21' | 'moveZ' | 'relVolume';
let sortKey: SortKey = 'd21';
let sortDesc = true;
let filter = '';

function val(s: AssetSnapshot, k: SortKey): number | string {
  if (k === 'symbol') return s.symbol;
  if (k in s.returns) return s.returns[k as keyof AssetSnapshot['returns']];
  return s[k as 'vol21' | 'moveZ' | 'relVolume'];
}

export const marketsPage: Page = {
  id: 'markets',
  title: 'Markets — Asset & Sector Analysis',
  short: 'Markets',
  modules: [1],
  liveRefresh: true,
  render(el, { app, navigate, refresh }) {
    if (!app.hasData) {
      el.innerHTML = emptyState('No market data', 'Import price data in the Data Center.', '<button class="btn" data-go="data">Open Data Center</button>');
      return;
    }
    const ov = app.overview();
    const watch = new Set(app.config.watchlist);
    const f = filter.toLowerCase();
    const snaps = ov.snapshots
      .filter((s) => !f || s.symbol.toLowerCase().includes(f) || (app.asset(s.symbol)?.name ?? '').toLowerCase().includes(f) || (app.asset(s.symbol)?.sector ?? '').toLowerCase().includes(f))
      .sort((a, b) => {
        const x = val(a, sortKey);
        const y = val(b, sortKey);
        const c = typeof x === 'string' ? x.localeCompare(y as string) : (Number.isFinite(x) ? x : -Infinity) - (Number.isFinite(y as number) ? (y as number) : -Infinity);
        return sortDesc ? -c : c;
      });
    const head = (label: string, k: SortKey) => `<th class="sortable${sortKey === k ? ' active' : ''}" data-sort="${k}">${label}${sortKey === k ? (sortDesc ? ' ▾' : ' ▴') : ''}</th>`;
    const rows = snaps
      .map((s) => {
        const a = app.asset(s.symbol);
        const bars = app.data.prices.get(s.symbol)?.bars.filter((b) => b.t <= app.asOf).slice(-126) ?? [];
        const syn = app.data.prices.get(s.symbol)?.provenance.synthetic;
        return `<tr>
          <td><button class="star${watch.has(s.symbol) ? ' on' : ''}" data-star="${s.symbol}" title="Toggle watchlist">★</button></td>
          <td><a data-sym="${s.symbol}"><b>${s.symbol}</b></a>${syn ? ' <span class="badge warn" title="Synthetic demo data">SYN</span>' : ''}</td>
          <td class="name">${esc(a?.name ?? '—')}</td>
          <td>${esc(a?.sector ?? '—')}</td>
          <td class="num">${fmtNum(s.last)}</td>
          ${(['d1', 'd5', 'd21', 'd63', 'd252'] as const).map((k) => `<td class="num ${toneOf(s.returns[k])}">${fmtPct(s.returns[k], 1)}</td>`).join('')}
          <td>${sparkline(bars.map((b) => b.close), 100, 22)}</td>
          <td>${badge(s.trend, s.trend === 'uptrend' ? 'up' : s.trend === 'downtrend' ? 'down' : 'muted')}</td>
          <td class="num">${fmtPct(s.vol21, 0, false)}</td>
          <td>${badge(s.volRegime, s.volRegime === 'extreme' ? 'down' : s.volRegime === 'elevated' ? 'warn' : 'muted')}</td>
          <td class="num ${Math.abs(s.moveZ) >= 2.5 ? 'warn' : ''}">${fmtNum(s.moveZ, 1)}</td>
          <td class="num ${s.relVolume >= 2 ? 'warn' : ''}">${Number.isFinite(s.relVolume) ? s.relVolume.toFixed(1) + '×' : '—'}</td>
          <td>${badge(s.condition, s.condition === 'unstable' ? 'down' : s.condition === 'trending' ? 'up' : 'muted')}</td>
        </tr>`;
      })
      .join('');
    const universe = panel(
      'Asset universe',
      `<div class="toolbar"><input class="input" id="mk-filter" placeholder="Filter by symbol, name or sector…" value="${esc(filter)}"></div>
       <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th></th>${head('Symbol', 'symbol')}<th>Name</th><th>Sector</th><th class="num">Last</th>${head('1d', 'd1')}${head('5d', 'd5')}${head('21d', 'd21')}${head('63d', 'd63')}${head('1y', 'd252')}<th>6m</th><th>Trend</th>${head('Vol 21d', 'vol21')}<th>Vol regime</th>${head('Move σ', 'moveZ')}${head('Rel vol', 'relVolume')}<th>Condition</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`,
      { subtitle: `${snaps.length} assets · as of ${formatDate(app.asOf)}` },
    );
    const sectorRows = ov.sectors.map((s) => [esc(s.sector), `<span class="${toneOf(s.d5)}">${fmtPct(s.d5)}</span>`, `<span class="${toneOf(s.d21)}">${fmtPct(s.d21)}</span>`, String(s.members)]);
    const liquidity = ov.snapshots.map((s) => {
      const bars = app.data.prices.get(s.symbol)?.bars.filter((b) => b.t <= app.asOf).slice(-21) ?? [];
      const dv = bars.reduce((x, b) => x + b.close * b.volume, 0) / Math.max(1, bars.length);
      return [s.symbol, fmtCompact(dv)];
    });
    el.innerHTML = `<div class="grid g-2-1">${universe}<div class="stack">${panel('Sectors', table(['Sector', '5d', '21d', 'n'], sectorRows, { numeric: [1, 2, 3] }))}${panel('Avg daily traded value (21d)', table(['Asset', 'Value'], liquidity, { numeric: [1] }))}${panel(
      'Method notes',
      `<ul class="plain small">
        <li><b>Trend</b>: drift t-statistic of 50 daily log returns (|t| ≥ 1 with price on the same side of its 50-day mean).</li>
        <li><b>Vol regime</b>: 21-day realised volatility percentile within the past year (≥75th elevated, ≥95th extreme, ≤20th low).</li>
        <li><b>Move σ</b>: latest log return as a z-score vs the previous 60 sessions.</li>
        <li><b>Rel vol</b>: latest volume ÷ average of the prior 20 sessions.</li>
        <li><b>Condition</b>: unstable when volatility is extreme (or elevated with a |z| ≥ 2.5 move); otherwise trending or consolidating.</li>
      </ul>`,
    )}</div></div>`;
    const input = el.querySelector<HTMLInputElement>('#mk-filter');
    input?.addEventListener('input', () => {
      filter = input.value;
      refresh();
      const again = document.querySelector<HTMLInputElement>('#mk-filter');
      again?.focus();
      again?.setSelectionRange(filter.length, filter.length);
    });
    el.querySelectorAll<HTMLElement>('[data-sort]').forEach((th) =>
      th.addEventListener('click', () => {
        const k = th.dataset.sort as SortKey;
        if (k === sortKey) sortDesc = !sortDesc;
        else {
          sortKey = k;
          sortDesc = k !== 'symbol';
        }
        refresh();
      }),
    );
    el.querySelectorAll<HTMLElement>('[data-star]').forEach((b) => b.addEventListener('click', async () => {
      await app.toggleWatch(b.dataset.star as string);
      refresh();
    }));
    el.querySelectorAll<HTMLElement>('[data-sym]').forEach((a) => a.addEventListener('click', () => {
      app.setSymbol(a.dataset.sym as string);
      navigate('technical');
    }));
  },
};
