import type { Page } from './types';
import { emptyState, esc, panel, stat, table, toneOf, dirBadge, badge } from '../components/ui';
import { fmtNum, fmtPct } from '../utils/format';
import { formatDate } from '../utils/time';
import { sparkline, corrColor } from '../charts/sparkline';

export const overviewPage: Page = {
  id: 'overview',
  title: 'Overview — Global Market Intelligence',
  short: 'Overview',
  modules: [1, 2, 12],
  liveRefresh: true,
  render(el, { app, navigate }) {
    if (!app.hasData) {
      el.innerHTML = emptyState(
        'No data loaded',
        'APEX analyses data you import, and fetches nothing from the internet unless you connect the optional live backend. Import CSV/JSON price and news files in the Data Center, download real daily history and stream quotes on the Live page, or load the clearly-labelled synthetic demo to explore.',
        `<div class="row gap"><button class="btn primary" data-act="demo">Load synthetic demo</button><button class="btn" data-go="data">Open Data Center</button><button class="btn" data-go="live">Connect live data</button></div>`,
      );
      el.querySelector('[data-act=demo]')?.addEventListener('click', async () => {
        await app.loadDemo();
        app.notify('info', 'Synthetic demo dataset loaded.');
      });
      return;
    }
    const ov = app.overview();
    const bench = ov.benchmark ? ov.snapshots.find((s) => s.symbol === ov.benchmark) : undefined;
    const watch = app.config.watchlist.length ? app.config.watchlist : ov.snapshots.slice(0, 8).map((s) => s.symbol);
    const stories = app.stories().slice(0, 10);
    const macro = app.macroOverview();

    const regime = panel(
      'Market regime',
      `<div class="regime"><div class="regime-label">${esc(ov.regime.label)}</div><p>${esc(ov.regime.explanation)}</p></div>
       <div class="stats">
         ${bench ? stat(`${bench.symbol} 1d`, fmtPct(bench.returns.d1), toneOf(bench.returns.d1)) + stat(`${bench.symbol} 21d`, fmtPct(bench.returns.d21), toneOf(bench.returns.d21)) : ''}
         ${stat('Breadth >SMA50', fmtPct(ov.breadth50, 0, false), '', 'Share of assets above their 50-day average')}
         ${stat('Breadth >SMA200', fmtPct(ov.breadth200, 0, false))}
         ${stat('Avg correlation (63d)', fmtNum(ov.averageCorrelation, 2), ov.averageCorrelation > 0.6 ? 'warn' : '')}
         ${stat('Assets', String(ov.snapshots.length))}
       </div>
       ${macro ? `<p class="small">Macro (Economic Intelligence): <b>${esc(macro.regime.label)}</b>, ${esc(macro.regime.confidence)} confidence${macro.policy.rate !== null ? ` · policy rate ${macro.policy.rate.toFixed(2)}% (${esc(macro.policy.stance)})` : ''} · <a data-go="economic">Economic Center →</a></p>` : ''}`,
      { subtitle: `as of ${formatDate(app.asOf)}` },
    );

    const unusual = panel(
      'Deserves investigation',
      ov.unusual.length
        ? table(
            ['Asset', '1d', 'Move σ', 'Rel. vol', 'Volatility', ''],
            ov.unusual.slice(0, 10).map((u) => [
              `<a data-sym="${u.symbol}">${u.symbol}</a>`,
              `<span class="${toneOf(u.returns.d1)}">${fmtPct(u.returns.d1)}</span>`,
              fmtNum(u.moveZ, 1),
              Number.isFinite(u.relVolume) ? u.relVolume.toFixed(1) + '×' : '—',
              badge(u.volRegime, u.volRegime === 'extreme' ? 'down' : u.volRegime === 'elevated' ? 'warn' : ''),
              `<a data-ask="Why did ${u.symbol} move?">why?</a>`,
            ]),
            { numeric: [1, 2, 3] },
          )
        : '<p class="muted">No unusual moves (|z| ≥ 2.5), volume spikes (≥ 2×) or extreme-volatility regimes in the latest session.</p>',
      { subtitle: 'unusual moves, volume, volatility' },
    );

    const sectors = panel(
      'Sector performance',
      table(
        ['Sector', '5d', '21d', 'n'],
        ov.sectors.map((s) => [esc(s.sector), `<span class="${toneOf(s.d5)}">${fmtPct(s.d5)}</span>`, `<span class="${toneOf(s.d21)}">${fmtPct(s.d21)}</span>`, String(s.members)]),
        { numeric: [1, 2, 3] },
      ),
      { subtitle: 'equal-weight' },
    );

    const watchRows = watch
      .map((sym) => ov.snapshots.find((s) => s.symbol === sym))
      .filter((s): s is NonNullable<typeof s> => !!s)
      .map((s) => {
        const bars = app.data.prices.get(s.symbol)?.bars.filter((b) => b.t <= app.asOf).slice(-63) ?? [];
        const run = app.analyse(s.symbol);
        return [
          `<a data-sym="${s.symbol}">${s.symbol}</a>`,
          fmtNum(s.last),
          `<span class="${toneOf(s.returns.d1)}">${fmtPct(s.returns.d1)}</span>`,
          `<span class="${toneOf(s.returns.d21)}">${fmtPct(s.returns.d21)}</span>`,
          sparkline(bars.map((b) => b.close)),
          esc(s.trend),
          run?.report ? `<span title="${esc(run.report.conclusion)}">${dirBadge(run.results.get('decision')?.stance ?? 'neutral')}</span>` : '—',
        ];
      });
    const watchlist = panel(
      'Watchlist',
      table(['Asset', 'Last', '1d', '21d', '63d', 'Trend', 'Assessment'], watchRows, { numeric: [1, 2, 3] }),
      { subtitle: app.config.watchlist.length ? '' : 'default — star assets in Markets to customise' },
    );

    const news = panel(
      'Latest stories',
      stories.length
        ? `<ul class="stories">${stories
            .map(
              (s) => `<li><span class="time">${formatDate(s.firstReportedAt)}</span> ${badge(s.eventType)} ${badge(s.sentiment.label, s.sentiment.label === 'positive' ? 'up' : s.sentiment.label === 'negative' ? 'down' : s.sentiment.label === 'mixed' ? 'warn' : 'muted')}
              ${s.entities.map((e) => `<a data-sym="${e.symbol}" class="sym">${e.symbol}</a>`).join(' ')} ${esc(s.headline)}
              ${s.articleIds.length > 1 ? `<span class="muted"> · ${s.articleIds.length} reports</span>` : ''}</li>`,
            )
            .join('')}</ul>`
        : '<p class="muted">No news in the lookback window.</p>',
      { subtitle: `${app.config.newsLookbackDays}d, deduplicated`, actions: '<a data-go="news" class="link">News Center →</a>' },
    );

    const n = Math.min(ov.correlation.labels.length, 12);
    const corr = panel(
      'Correlation (63d returns)',
      `<div class="tbl-wrap"><table class="heat"><thead><tr><th></th>${ov.correlation.labels.slice(0, n).map((l) => `<th>${l}</th>`).join('')}</tr></thead><tbody>${ov.correlation.matrix
        .slice(0, n)
        .map((row, i) => `<tr><th>${ov.correlation.labels[i]}</th>${row.slice(0, n).map((v) => `<td style="background:${corrColor(v)}" title="${fmtNum(v, 2)}">${fmtNum(v, 2)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table></div>`,
    );

    const reports = panel(
      'Research memory',
      app.reports.length
        ? `<ul class="plain">${app.reports.slice(0, 8).map((r) => `<li><a data-report="${r.id}">${esc(r.title)}</a> <span class="muted">as of ${formatDate(r.asOf)} · saved ${formatDate(r.createdAt)}</span></li>`).join('')}</ul>`
        : '<p class="muted">Saved research reports appear here. Save one from Research Scenarios.</p>',
    );

    el.innerHTML = `<div class="grid g-overview">${regime}${unusual}${watchlist}${sectors}${news}${corr}${reports}</div>`;
    el.querySelectorAll<HTMLElement>('[data-sym]').forEach((a) =>
      a.addEventListener('click', () => {
        app.setSymbol(a.dataset.sym as string);
        navigate('predictions');
      }),
    );
    el.querySelectorAll<HTMLElement>('[data-ask]').forEach((a) => a.addEventListener('click', () => navigate(`assistant?q=${encodeURIComponent(a.dataset.ask as string)}`)));
    el.querySelectorAll<HTMLElement>('[data-report]').forEach((a) => a.addEventListener('click', () => navigate(`predictions?report=${a.dataset.report}`)));
  },
};
