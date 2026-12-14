import './styles/main.css';
import { ApexApplication } from './core/application';
import { openStore } from './data/database';
import { logger } from './core/logging';
import { MODULES } from './core/module-registry';
import { PAGES, PLANNED_IDS } from './pages';
import type { PageContext } from './pages/types';
import { esc, syntheticBanner } from './components/ui';
import { formatDate } from './utils/time';
import { LiveFeed } from './live/live-feed';
import { APEX_VERSION } from './core/version';

const PAGE_ALIASES: Record<string, string> = {
  TECH: 'technical', TA: 'technical', GP: 'technical', RISK: 'risk', NEWS: 'news', N: 'news', DES: 'predictions', REP: 'predictions', REPORT: 'predictions',
  MKT: 'markets', MARKETS: 'markets', OV: 'overview', HOME: 'overview', DATA: 'data', ASK: 'assistant', HELP: 'assistant', SET: 'settings',
  LIVE: 'live', RT: 'live', QUOTE: 'live', ML: 'ml', PRED: 'ml', PROB: 'ml',
};

async function boot(): Promise<void> {
  const root = document.getElementById('app') as HTMLElement;
  const store = await openStore();
  const app = new ApexApplication(store);
  await app.init();
  const feed = new LiveFeed({
    fetch: (url, init) => fetch(url, init),
    createEventSource: typeof EventSource !== 'undefined' ? (url) => new EventSource(url) : undefined,
    pageUrl: location.href,
  });
  app.live = feed;

  root.innerHTML = `
    <header class="topbar">
      <div class="brand"><span class="logo">APEX</span><span class="tag">Market Intelligence & Quantitative Research</span></div>
      <form class="cmd" id="cmd" autocomplete="off"><span class="prompt">›</span><input id="cmd-in" list="cmd-list" placeholder="Symbol or command (e.g. NWSC TECH) — press /"><datalist id="cmd-list"></datalist></form>
      <div class="asof"><label for="asof-in">AS OF</label><input type="date" id="asof-in"><button class="btn xs" id="asof-latest">LATEST</button></div>
      <div id="live-badge"></div>
      <div id="data-badge"></div>
      <div class="clock" id="clock"></div>
    </header>
    <nav class="sidebar" id="nav"></nav>
    <main class="main"><div class="page-title" id="page-title"></div><div id="banner"></div><div id="page" class="page"></div></main>
    <footer class="statusbar" id="status"></footer>
    <div class="toasts" id="toasts"></div>`;

  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  let current = 'overview';
  let cleanup: void | (() => void);
  let scheduled = false;

  const navigate = (route: string) => {
    location.hash = `#/${route}`;
  };

  const ctx: PageContext = { app, navigate, refresh: () => render() };

  function renderNav(): void {
    $('nav').innerHTML = PAGES.map((p, i) => {
      const planned = PLANNED_IDS.has(p.id);
      return `<a href="#/${p.id}" class="${p.id === current ? 'active' : ''}${planned ? ' planned' : ''}" title="${esc(p.title)}${planned ? ' (planned)' : ''}"><span class="fk">${String(i + 1).padStart(2, '0')}</span>${esc(p.short)}${planned ? '<span class="dot" aria-label="planned"></span>' : ''}</a>`;
    }).join('');
  }

  function renderChrome(): void {
    const asIn = $<HTMLInputElement>('asof-in');
    const lo = app.earliestDataTime;
    const hi = app.latestDataTime;
    asIn.value = formatDate(app.asOf);
    if (lo !== null) asIn.min = formatDate(lo);
    if (hi !== null) asIn.max = formatDate(hi);
    $('asof-latest').classList.toggle('on', app.asOfIsLatest);
    const badge = !app.hasData ? '<span class="badge muted">NO DATA</span>' : app.usesSyntheticData ? '<span class="badge warn" title="Synthetic demo data loaded">SYNTHETIC DATA</span>' : '<span class="badge up">IMPORTED DATA</span>';
    $('data-badge').innerHTML = badge + (!app.asOfIsLatest ? ' <span class="badge info" title="Point-in-time mode: engines only see data up to this date">POINT-IN-TIME</span>' : '');
    $<HTMLDataListElement>('cmd-list').innerHTML = app.symbols.map((s) => `<option value="${s}">${esc(app.asset(s)?.name ?? '')}</option>`).join('') + PAGES.map((p) => `<option value="${p.short}">`).join('');
    const active = MODULES.filter((m) => m.status === 'active').length;
    const feed = app.live?.snapshot();
    const net = feed && feed.state !== 'off' ? `LIVE BACKEND ${esc(feed.baseUrl || 'same origin')}` : 'LIVE FEED OFF';
    $('status').innerHTML = `<span>STORAGE ${app.store.kind === 'indexeddb' ? 'IndexedDB (local)' : 'memory (not persisted)'}</span><span>DATASETS ${app.datasets.length}</span><span>ASSETS ${app.symbols.length}</span><span>NEWS ${app.data.news.length}</span><span>ENGINES ${active}/16 ACTIVE</span><span>${net}</span><span class="grow"></span><span>APEX v${APEX_VERSION} · research software, not investment advice</span>`;
    $('banner').innerHTML = app.usesSyntheticData ? syntheticBanner() : '';
    renderLiveBadge();
  }

  function renderLiveBadge(): void {
    const s = app.live?.snapshot();
    const el = $('live-badge');
    if (!s || s.state === 'off') {
      el.innerHTML = '';
      return;
    }
    const secs = s.status ? Math.round(s.status.effectiveIntervalMs / 1000) : null;
    const sim = s.status?.provider.synthetic;
    const label =
      s.state === 'streaming' || s.state === 'polling'
        ? `${sim ? 'SIMULATED FEED' : 'LIVE'}${secs ? ` · ${secs}s` : ''}`
        : s.state === 'connecting'
          ? 'LIVE · CONNECTING'
          : 'LIVE · OFFLINE';
    const cls = s.state === 'error' ? 'down' : s.state === 'connecting' ? 'muted' : sim ? 'warn' : 'up';
    const title = [s.status?.provider.label, s.state === 'polling' ? 'polling (stream unavailable)' : s.state, s.message, s.status?.intervalReason].filter(Boolean).join(' — ');
    el.innerHTML = `<a class="badge ${cls} live-pill" data-go="live" title="${esc(title)}"><i class="pulse ${s.state === 'streaming' || s.state === 'polling' ? 'on' : ''}"></i>${esc(label)}</a>`;
  }

  function render(): void {
    const [path = 'overview'] = location.hash.replace(/^#\/?/, '').split('?');
    const page = PAGES.find((p) => p.id === path) ?? PAGES[0];
    if (!page) return;
    current = page.id;
    if (typeof cleanup === 'function') cleanup();
    cleanup = undefined;
    renderNav();
    renderChrome();
    $('page-title').innerHTML = `<h1>${esc(page.title)}</h1>${page.modules ? `<span class="mods">${page.modules.map((n) => `M${n}`).join(' · ')}</span>` : ''}`;
    // A fresh element per render, so listeners a page attaches to its root never
    // outlive it (or pile up across re-renders).
    const old = $('page');
    const el = old.cloneNode(false) as HTMLElement;
    old.replaceWith(el);
    try {
      cleanup = page.render(el, ctx);
    } catch (e) {
      logger.error('ui', `render ${page.id}: ${(e as Error).stack ?? e}`);
      el.innerHTML = `<div class="empty"><h3>Something went wrong rendering this page</h3><p class="mono small">${esc((e as Error).message)}</p></div>`;
    }
  }

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      render();
    });
  };

  window.addEventListener('hashchange', () => {
    window.scrollTo(0, 0);
    render();
  });
  app.bus.on('data:changed', schedule);
  app.bus.on('asof:changed', schedule);
  app.bus.on('symbol:changed', schedule);
  app.bus.on('config:changed', schedule);

  // Live data: feed → application overlay → status pill and (opted-in) page refresh.
  let lastFeedState = feed.snapshot().state;
  feed.onUpdate((snap, changed) => {
    app.applyLiveQuotes(changed);
    renderLiveBadge();
    if (snap.state !== lastFeedState) {
      lastFeedState = snap.state;
      if (snap.state === 'off') app.clearLiveQuotes();
    }
  });
  app.bus.on('live:updated', ({ merged }) => {
    const page = PAGES.find((p) => p.id === current);
    if (!page?.liveRefresh || !merged.length) return;
    // Do not pull the page out from under someone who is typing or choosing.
    if (document.activeElement?.closest('#page input, #page select, #page textarea')) return;
    schedule();
  });
  app.syncLiveFeed();

  app.bus.on('notify', ({ level, message }) => {
    const t = document.createElement('div');
    t.className = `toast ${level}`;
    t.textContent = message;
    $('toasts').appendChild(t);
    setTimeout(() => t.remove(), 4000);
  });

  // Global delegation for "go to page" links.
  document.addEventListener('click', (e) => {
    const go = (e.target as HTMLElement).closest<HTMLElement>('[data-go]');
    if (go) {
      e.preventDefault();
      navigate(go.dataset.go as string);
    }
  });

  $<HTMLInputElement>('asof-in').addEventListener('change', (e) => {
    const v = (e.target as HTMLInputElement).value;
    const t = Date.parse(v);
    if (Number.isFinite(t)) void app.setAsOf(t);
  });
  $('asof-latest').addEventListener('click', () => void app.setAsOf(null));

  $('cmd').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('cmd-in');
    const raw = input.value.trim();
    input.value = '';
    if (!raw) return;
    const tokens = raw.toUpperCase().split(/\s+/);
    const sym = tokens.find((t) => app.symbols.includes(t));
    const pageTok = tokens.find((t) => PAGE_ALIASES[t]);
    const byName = PAGES.find((p) => p.short.toUpperCase() === raw.toUpperCase() || p.id.toUpperCase() === raw.toUpperCase());
    if (sym) app.setSymbol(sym);
    if (pageTok) navigate(PAGE_ALIASES[pageTok] as string);
    else if (byName) navigate(byName.id);
    else if (sym) navigate(['technical', 'risk', 'predictions'].includes(current) ? current : 'predictions');
    else navigate(`assistant?q=${encodeURIComponent(raw)}`);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !(e.target as HTMLElement).closest('input, textarea, select')) {
      e.preventDefault();
      $<HTMLInputElement>('cmd-in').focus();
    }
  });
  const tick = () => ($('clock').textContent = new Date().toISOString().slice(11, 19) + ' UTC');
  tick();
  setInterval(tick, 1000);

  if (!location.hash) location.hash = '#/overview';
  render();
}

boot().catch((e) => {
  console.error(e);
  const root = document.getElementById('app');
  if (root) root.innerHTML = `<div class="fatal"><h1>APEX failed to start</h1><pre>${String((e as Error).stack ?? e)}</pre></div>`;
});
