import type { ApexApplication } from '../core/application';
import { esc } from '../components/ui';
import { formatDate } from '../utils/time';

/** Asset selector shown at the top of single-asset pages. */
export function symbolBar(app: ApexApplication, extra = ''): string {
  const sym = app.symbol ?? '';
  const a = app.asset(sym);
  const s = app.data.prices.get(sym);
  return `<div class="symbar">
    <select class="input" data-symsel>${app.symbols.map((x) => `<option${x === sym ? ' selected' : ''}>${x}</option>`).join('')}</select>
    <div class="symbar-name"><b>${esc(sym)}</b> ${esc(a?.name ?? '')} <span class="muted">${esc([a?.assetClass, a?.sector, a?.industry].filter(Boolean).join(' · '))}</span></div>
    <div class="symbar-prov muted">source: ${esc(s?.provenance.source ?? '—')}${s?.provenance.synthetic ? ' <span class="badge warn">SYNTHETIC</span>' : ''} · analysis as of ${formatDate(app.asOf)}</div>
    ${extra}
  </div>`;
}

export function bindSymbolBar(el: HTMLElement, app: ApexApplication): void {
  el.querySelector<HTMLSelectElement>('[data-symsel]')?.addEventListener('change', (e) => app.setSymbol((e.target as HTMLSelectElement).value));
}
