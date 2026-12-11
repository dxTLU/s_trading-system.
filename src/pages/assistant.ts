import type { Page } from './types';
import { answer, EXAMPLE_QUESTIONS, type Answer } from '../assistant/research-assistant';
import { esc, table } from '../components/ui';
import { formatDate } from '../utils/time';

const thread: { q: string; a: Answer; asOf: number }[] = [];

function renderAnswer(q: string, a: Answer, asOf: number): string {
  return `<div class="qa">
    <div class="q">› ${esc(q)}</div>
    <div class="a">
      <div class="a-title">${esc(a.title)}</div>
      ${a.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}
      ${a.bullets.length ? `<ul>${a.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
      ${a.table ? table(a.table.headers, a.table.rows.map((r) => r.map(esc))) : ''}
      <div class="a-meta">intent: ${a.intent} (rule: ${esc(a.matchedRule)}) · sources: ${esc(a.sources.join(', ') || '—')} · as of ${formatDate(asOf)}</div>
      ${a.followUps.length ? `<div class="followups">${a.followUps.map((f) => `<button class="chip" data-q="${esc(f)}">${esc(f)}</button>`).join('')}</div>` : ''}
    </div>
  </div>`;
}

export const assistantPage: Page = {
  id: 'assistant',
  title: 'Research Assistant',
  short: 'Research Assistant',
  modules: [16],
  render(el, { app, refresh }) {
    const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
    const pre = params.get('q');
    if (pre) {
      thread.push({ q: pre, a: answer(app, pre), asOf: app.asOf });
      // Drop the query from the URL without triggering another navigation.
      window.history.replaceState(null, '', '#/assistant');
    }
    thread.splice(0, Math.max(0, thread.length - 30));
    el.innerHTML = `<div class="assistant">
      <div class="notice small">Deterministic, rule-based assistant: questions are matched to intents and answered only from engine output. It does not use a language model and will say when something is not available.</div>
      <form class="ask"><input class="input" name="q" placeholder="Ask a research question… e.g. Why did NWSC move?" autocomplete="off"><button class="btn primary">Ask</button></form>
      <div class="chips">${EXAMPLE_QUESTIONS.map((q) => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      <div class="thread">${[...thread].reverse().map((h) => renderAnswer(h.q, h.a, h.asOf)).join('')}</div>
    </div>`;
    const ask = (q: string) => {
      if (!q.trim()) return;
      thread.push({ q, a: answer(app, q), asOf: app.asOf });
      refresh();
    };
    const form = el.querySelector('form') as HTMLFormElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      ask((new FormData(form).get('q') as string) ?? '');
    });
    el.querySelectorAll<HTMLElement>('[data-q]').forEach((c) => c.addEventListener('click', () => ask(c.dataset.q as string)));
    (el.querySelector('input[name=q]') as HTMLInputElement).focus();
  },
};
