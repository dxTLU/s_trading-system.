/** Inline SVG sparkline (no dependencies). */
export function sparkline(values: number[], width = 90, height = 24): string {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return '';
  const min = Math.min(...v);
  const max = Math.max(...v);
  const span = max - min || 1;
  const step = width / (v.length - 1);
  const pts = v.map((x, i) => `${(i * step).toFixed(1)},${(height - 2 - ((x - min) / span) * (height - 4)).toFixed(1)}`).join(' ');
  const up = (v[v.length - 1] as number) >= (v[0] as number);
  return `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><polyline fill="none" stroke="${up ? 'var(--up)' : 'var(--down)'}" stroke-width="1.3" points="${pts}"/></svg>`;
}

/** Diverging colour for a correlation value in [-1, 1]. */
export function corrColor(v: number): string {
  if (!Number.isFinite(v)) return 'transparent';
  const a = Math.min(1, Math.abs(v));
  return v >= 0 ? `rgba(255,171,46,${(a * 0.75).toFixed(2)})` : `rgba(78,163,255,${(a * 0.75).toFixed(2)})`;
}
