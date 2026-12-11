import type { NewsItem } from '../../core/types';

const STOP = new Set(
  'a an the of to in on for and or as at by with from its it is are was were be been has have had this that these those after amid over into than then their his her our your new says said report reports reported shares share stock stocks company inc corp'.split(
    ' ',
  ),
);

/** Very light stemming so "beats/beat", "rises/rise" and "expectations/expectation" compare equal. */
function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('es') && !w.endsWith('ses')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  return w;
}

export function contentTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !STOP.has(w))
      .map(stem),
  );
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface DedupeInput {
  item: NewsItem;
  /** Entities linked to the item (symbols). */
  entities: string[];
  eventType: string;
}

export interface Story {
  id: string;
  articleIds: string[];
  sources: string[];
  firstReportedAt: number;
  lastReportedAt: number;
  representative: NewsItem;
}

/**
 * Group articles that report the same underlying event. Two articles are linked when
 * they share an entity (or are both entity-less), fall within `windowMs` of each other,
 * and either have very similar wording, or have moderately similar wording and the
 * same event type. Linking is transitive (union–find).
 */
export function clusterStories(
  inputs: DedupeInput[],
  opts: { windowMs?: number; strongSimilarity?: number; weakSimilarity?: number } = {},
): Story[] {
  const windowMs = opts.windowMs ?? 48 * 3_600_000;
  const strong = opts.strongSimilarity ?? 0.6;
  const weak = opts.weakSimilarity ?? 0.1;
  const sorted = [...inputs].sort((a, b) => a.item.publishedAt - b.item.publishedAt);
  const tokens = sorted.map((x) => contentTokens(`${x.item.headline}`));
  const parent = sorted.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i] as number] as number;
      i = parent[i] as number;
    }
    return i;
  };
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i] as DedupeInput;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j] as DedupeInput;
      if (b.item.publishedAt - a.item.publishedAt > windowMs) break;
      const sharedEntity =
        (a.entities.length === 0 && b.entities.length === 0) || a.entities.some((e) => b.entities.includes(e));
      if (!sharedEntity) continue;
      const sim = jaccard(tokens[i] as Set<string>, tokens[j] as Set<string>);
      if (sim >= strong || (sim >= weak && a.eventType === b.eventType && a.eventType !== 'other')) {
        parent[find(j)] = find(i);
      }
    }
  }
  const groups = new Map<number, DedupeInput[]>();
  sorted.forEach((x, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    (groups.get(r) as DedupeInput[]).push(x);
  });
  return [...groups.values()].map((g) => {
    const first = g[0] as DedupeInput;
    return {
      id: `story_${first.item.id}`,
      articleIds: g.map((x) => x.item.id),
      sources: [...new Set(g.map((x) => x.item.source))],
      firstReportedAt: first.item.publishedAt,
      lastReportedAt: (g[g.length - 1] as DedupeInput).item.publishedAt,
      representative: first.item,
    };
  });
}
