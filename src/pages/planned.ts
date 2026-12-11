import type { Page } from './types';
import { MODULES } from '../core/module-registry';
import { esc, panel } from '../components/ui';

/** Page for a module that is not built yet. Shows its scope — never placeholder numbers. */
export function plannedPage(id: string, short: string, title: string, moduleNumbers: number[], extra = ''): Page {
  return {
    id,
    title,
    short,
    modules: moduleNumbers,
    render(el) {
      const mods = MODULES.filter((m) => moduleNumbers.includes(m.number));
      el.innerHTML = `<div class="planned">
        <div class="planned-head"><span class="badge muted">PLANNED</span> <h2>${esc(title)}</h2></div>
        <p>This part of APEX is not built yet. Rather than show placeholder figures, the page describes what the module will do and what it needs.</p>
        <div class="grid g-2">${mods
          .map((m) =>
            panel(
              `Module ${m.number} — ${m.name}`,
              `<p>${esc(m.purpose)}</p><p class="small muted">Planned for stage ${m.stage}.</p><ul class="plain">${m.capabilities.map((c) => `<li>• ${esc(c)}</li>`).join('')}</ul>`,
            ),
          )
          .join('')}${extra}</div>
      </div>`;
    },
  };
}
