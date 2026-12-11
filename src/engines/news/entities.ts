import type { AssetInfo, NewsItem } from '../../core/types';

export interface EntityLink {
  symbol: string;
  /** How the link was established. */
  via: 'tag' | 'name' | 'alias' | 'ticker';
  /** Where the mention occurred. */
  where: 'headline' | 'body' | 'tag';
  relevance: number;
}

const CORPORATE_SUFFIX = /\s+(inc|incorporated|corp|corporation|co|company|ltd|plc|group|holdings|sa|ag|nv)\.?$/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Build matchers once per universe. */
export function buildEntityMatchers(assets: Iterable<AssetInfo>): { asset: AssetInfo; patterns: { re: RegExp; via: EntityLink['via'] }[] }[] {
  const out = [];
  for (const a of assets) {
    const patterns: { re: RegExp; via: EntityLink['via'] }[] = [];
    const names = new Set([a.name, a.name.replace(CORPORATE_SUFFIX, '')].filter((n) => n.length >= 3));
    for (const n of names) patterns.push({ re: new RegExp(`\\b${escapeRe(n)}(?:'s)?\\b`, 'i'), via: 'name' });
    for (const al of a.aliases ?? []) if (al.length >= 3) patterns.push({ re: new RegExp(`\\b${escapeRe(al)}(?:'s)?\\b`, 'i'), via: 'alias' });
    // Tickers are matched case-sensitively, and short tickers only with a $ prefix, to limit false positives.
    if (a.symbol.length >= 3) patterns.push({ re: new RegExp(`(?:\\$|\\b)${escapeRe(a.symbol)}\\b`), via: 'ticker' });
    else patterns.push({ re: new RegExp(`\\$${escapeRe(a.symbol)}\\b`), via: 'ticker' });
    out.push({ asset: a, patterns });
  }
  return out;
}

export function linkEntities(item: NewsItem, matchers: ReturnType<typeof buildEntityMatchers>): EntityLink[] {
  const links = new Map<string, EntityLink>();
  const set = (l: EntityLink) => {
    const prev = links.get(l.symbol);
    if (!prev || prev.relevance < l.relevance) links.set(l.symbol, l);
  };
  for (const s of item.symbols ?? []) set({ symbol: s, via: 'tag', where: 'tag', relevance: 0.8 });
  for (const { asset, patterns } of matchers) {
    for (const p of patterns) {
      if (p.re.test(item.headline)) {
        set({ symbol: asset.symbol, via: p.via, where: 'headline', relevance: p.via === 'ticker' ? 0.85 : 1 });
        break;
      }
      if (item.body && p.re.test(item.body)) set({ symbol: asset.symbol, via: p.via, where: 'body', relevance: 0.55 });
    }
  }
  // Several companies in one headline dilute relevance to each.
  const n = links.size;
  if (n > 1) for (const l of links.values()) l.relevance *= n === 2 ? 0.85 : 0.65;
  return [...links.values()];
}
