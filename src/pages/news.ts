import type { Page } from './types';
import { badge, emptyState, esc, panel, stat } from '../components/ui';
import { analyseSentiment } from '../engines/sentiment';
import { classifyEvent } from '../engines/news';
import { formatDateTime, formatDate } from '../utils/time';
import { fmtNum } from '../utils/format';

const state = { symbol: '', type: '', tone: '', lookback: 30, open: new Set<string>(), probe: 'Company revenue increased, but management lowered its future outlook.' };

const toneCls = (l: string) => (l === 'positive' ? 'up' : l === 'negative' ? 'down' : l === 'mixed' ? 'warn' : 'muted');

function probePanel(): string {
  const s = analyseSentiment(state.probe);
  const c = classifyEvent(state.probe);
  return panel(
    'Sentiment & event probe',
    `<p class="small muted">Type any headline to see exactly how the rule-based engines read it.</p>
     <textarea id="probe" class="input" rows="2">${esc(state.probe)}</textarea>
     <div class="stats">${stat('Tone', `${s.label.toUpperCase()} ${s.score.toFixed(2)}`, toneCls(s.label) as 'up')}${stat('Mixed signals', s.mixed ? 'YES' : 'no', s.mixed ? 'warn' : '')}${stat('Uncertainty', fmtNum(s.uncertainty, 2))}${stat('Forward-looking', s.forwardLooking ? 'yes' : 'no')}${stat('Event', c.primary)}${stat('Class. confidence', fmtNum(c.confidence, 2), '', 'Heuristic, not a probability')}</div>
     <p>${esc(s.explanation)}</p>
     <table class="tbl small"><thead><tr><th>Clause</th><th>Role</th><th class="num">Score</th><th class="num">Weight</th><th>Terms</th></tr></thead><tbody>${s.clauses
       .map((cl) => `<tr><td>${esc(cl.text)}</td><td>${cl.role}${cl.forwardLooking ? ' · fwd' : ''}</td><td class="num ${cl.score > 0 ? 'up' : cl.score < 0 ? 'down' : ''}">${cl.score.toFixed(2)}</td><td class="num">${cl.weight.toFixed(2)}</td><td>${cl.terms.map((t) => `${esc(t.term)}${t.negated ? ' (negated)' : ''} ${t.score.toFixed(2)}`).join(', ') || '—'}</td></tr>`)
       .join('')}</tbody></table>
     <p class="small muted">Event rule matches: ${c.matches.map((m) => `${m.type}: “${esc(m.text)}”`).join('; ') || 'none'}</p>`,
  );
}

export const newsPage: Page = {
  id: 'news',
  title: 'News Center — News & Sentiment Intelligence',
  short: 'News Center',
  modules: [2, 3],
  render(el, { app, navigate, refresh }) {
    if (app.data.news.length === 0) {
      el.innerHTML = `<div class="grid g-2-1">${panel('News', emptyState('No news data', 'Import a news CSV/JSON (columns: published_at, headline, source, optional body/symbols/url) in the Data Center, or load the synthetic demo.', '<button class="btn" data-go="data">Open Data Center</button>'))}${probePanel()}</div>`;
      bindProbe(el, refresh);
      return;
    }
    const all = app.stories(state.lookback);
    const stories = all.filter(
      (s) => (!state.symbol || s.entities.some((e) => e.symbol === state.symbol) || (state.symbol === '__macro' && s.scope === 'macro')) && (!state.type || s.eventType === state.type) && (!state.tone || s.sentiment.label === state.tone),
    );
    const articles = all.reduce((n, s) => n + s.articleIds.length, 0);
    const types = [...new Set(all.map((s) => s.eventType))].sort();
    const syms = [...new Set(all.flatMap((s) => s.entities.map((e) => e.symbol)))].sort();
    const toneCounts = { positive: 0, negative: 0, mixed: 0, neutral: 0 };
    for (const s of all) toneCounts[s.sentiment.label]++;

    const list = stories
      .map((s) => {
        const open = state.open.has(s.id);
        const arts = open ? app.newsFor(s.articleIds) : [];
        return `<li class="story${open ? ' open' : ''}">
          <div class="story-h" data-toggle="${s.id}">
            <span class="time">${formatDateTime(s.firstReportedAt)}</span>
            ${badge(s.eventType)} ${badge(s.sentiment.label + ' ' + s.sentiment.score.toFixed(2), toneCls(s.sentiment.label))}
            ${badge('impact ' + s.impactLabel, s.impactLabel === 'high' ? 'warn' : 'muted')}
            ${s.entities.map((e) => `<span class="sym">${e.symbol}</span>`).join(' ') || '<span class="badge muted">macro</span>'}
            <span class="headline">${esc(s.headline)}</span>
            ${s.articleIds.length > 1 ? `<span class="badge info" title="Duplicate reports grouped into one story">${s.articleIds.length} reports · ${s.sources.length} sources</span>` : ''}
            ${s.contradictoryCoverage ? '<span class="badge warn">contradictory coverage</span>' : ''}
          </div>
          ${
            open
              ? `<div class="story-b">
              <table class="kv">
                <tr><th>Event type</th><td>${s.eventType} (${s.scope}) · classification confidence ${s.classificationConfidence.toFixed(2)} <span class="muted">(heuristic)</span></td></tr>
                <tr><th>Sentiment</th><td>${esc(s.sentiment.explanation)} Uncertainty ${s.sentiment.uncertainty.toFixed(2)}.</td></tr>
                <tr><th>Relevance</th><td>${s.entities.map((e) => `${e.symbol} ${e.relevance.toFixed(2)} via ${e.via} (${e.where})`).join('; ') || 'No company linked — treated as macro.'}</td></tr>
                <tr><th>Impact potential</th><td>${s.impact.toFixed(2)} (${s.impactLabel}) — base rate for ${s.eventType}, scaled by tone strength and coverage breadth.</td></tr>
                <tr><th>Time sensitivity</th><td>${s.timeSensitivity} — half-life ${s.halfLifeDays}d; freshness at as-of ${s.freshness.toFixed(2)}</td></tr>
                <tr><th>Evidence</th><td>${s.evidence.map(esc).join('; ') || '—'}</td></tr>
                <tr><th>Provenance</th><td>${esc(arts[0]?.provenance.source ?? '')}${arts[0]?.provenance.synthetic ? ' <span class="badge warn">SYNTHETIC</span>' : ''}</td></tr>
              </table>
              <ul class="articles">${arts.map((a) => `<li><span class="time">${formatDateTime(a.publishedAt)}</span> <b>${esc(a.source)}</b> — ${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${esc(a.headline)}</a>` : esc(a.headline)}</li>`).join('')}</ul>
            </div>`
              : ''
          }
        </li>`;
      })
      .join('');

    const filters = `<div class="toolbar">
      <select class="input" id="nf-sym"><option value="">All assets</option><option value="__macro"${state.symbol === '__macro' ? ' selected' : ''}>Macro only</option>${syms.map((s) => `<option${s === state.symbol ? ' selected' : ''}>${s}</option>`).join('')}</select>
      <select class="input" id="nf-type"><option value="">All event types</option>${types.map((t) => `<option${t === state.type ? ' selected' : ''}>${t}</option>`).join('')}</select>
      <select class="input" id="nf-tone"><option value="">All tones</option>${['positive', 'negative', 'mixed', 'neutral'].map((t) => `<option${t === state.tone ? ' selected' : ''}>${t}</option>`).join('')}</select>
      <select class="input" id="nf-lb">${[7, 30, 90, 180, 365].map((d) => `<option value="${d}"${d === state.lookback ? ' selected' : ''}>${d} days</option>`).join('')}</select>
    </div>`;

    el.innerHTML = `<div class="grid g-2-1">
      ${panel('Story feed', filters + (stories.length ? `<ul class="story-list">${list}</ul>` : '<p class="muted">No stories match the filters.</p>'), { subtitle: `up to ${formatDate(app.asOf)} · click a story for its analytical profile` })}
      <div class="stack">
        ${panel('Coverage', `<div class="stats">${stat('Articles', String(articles))}${stat('Distinct stories', String(all.length))}${stat('Duplicates merged', String(articles - all.length), 'warn', 'Reports of the same event are counted once')}${stat('Positive', String(toneCounts.positive), 'up')}${stat('Negative', String(toneCounts.negative), 'down')}${stat('Mixed', String(toneCounts.mixed), 'warn')}</div>`, { subtitle: `${state.lookback}d` })}
        ${probePanel()}
      </div>
    </div>`;

    const on = (id: string, fn: (v: string) => void) => el.querySelector<HTMLSelectElement>(id)?.addEventListener('change', (e) => { fn((e.target as HTMLSelectElement).value); refresh(); });
    on('#nf-sym', (v) => (state.symbol = v));
    on('#nf-type', (v) => (state.type = v));
    on('#nf-tone', (v) => (state.tone = v));
    on('#nf-lb', (v) => (state.lookback = Number(v)));
    el.querySelectorAll<HTMLElement>('[data-toggle]').forEach((h) => h.addEventListener('click', () => {
      const id = h.dataset.toggle as string;
      if (state.open.has(id)) state.open.delete(id);
      else state.open.add(id);
      refresh();
    }));
    bindProbe(el, refresh);
    void navigate;
  },
};

function bindProbe(el: HTMLElement, refresh: () => void): void {
  const ta = el.querySelector<HTMLTextAreaElement>('#probe');
  let timer: number | undefined;
  ta?.addEventListener('input', () => {
    state.probe = ta.value;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      refresh();
      const again = document.querySelector<HTMLTextAreaElement>('#probe');
      again?.focus();
      again?.setSelectionRange(state.probe.length, state.probe.length);
    }, 350);
  });
}
