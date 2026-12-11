/**
 * Rule-based event classification for financial news. Each rule lists regular
 * expressions; matches are recorded as evidence so the classification is auditable.
 */
export type EventType =
  | 'earnings'
  | 'guidance'
  | 'merger-acquisition'
  | 'legal'
  | 'regulatory'
  | 'management'
  | 'product'
  | 'analyst-rating'
  | 'capital-return'
  | 'credit'
  | 'monetary-policy'
  | 'macro-data'
  | 'geopolitical'
  | 'commodity'
  | 'other';

interface Rule {
  type: EventType;
  patterns: RegExp[];
  /** Base importance of this event type, 0..1 (heuristic). */
  impact: number;
  /** Information half-life in days (heuristic). */
  halfLifeDays: number;
  scope: 'company' | 'macro';
}

export const RULES: Rule[] = [
  { type: 'earnings', impact: 0.8, halfLifeDays: 5, scope: 'company', patterns: [/\bearnings\b/i, /\bquarterly (results|profit|revenue)\b/i, /\b(eps|revenue|profit|sales)\b.*\b(rise|rises|fell|falls|up|down|beats?|miss(es)?|climbs?|grow|grows)\b/i, /\b(beats?|miss(es)?|tops?) (analyst )?(estimates|expectations|forecasts)\b/i, /\bquarter\b/i, /\bresults\b/i] },
  { type: 'guidance', impact: 0.85, halfLifeDays: 10, scope: 'company', patterns: [/\b(guidance|outlook|forecast)\b/i, /\bwarns? of\b/i, /\bprofit warning\b/i] },
  { type: 'merger-acquisition', impact: 0.8, halfLifeDays: 20, scope: 'company', patterns: [/\b(acquire|acquires|acquisition|merger|merge|takeover|buyout)\b/i, /\bto buy\b/i, /\bdeal valued\b/i, /\ball-cash deal\b/i] },
  { type: 'legal', impact: 0.55, halfLifeDays: 30, scope: 'company', patterns: [/\b(lawsuit|litigation|sues?|sued|class-action|settlement|court|verdict)\b/i] },
  { type: 'regulatory', impact: 0.6, halfLifeDays: 30, scope: 'company', patterns: [/\b(regulators?|regulatory|investigation|probe|antitrust|compliance|fined|penalty|approval|approved)\b/i] },
  { type: 'management', impact: 0.5, halfLifeDays: 15, scope: 'company', patterns: [/\b(ceo|cfo|chief executive|chief financial|chairman|board)\b/i, /\bsteps? down\b/i, /\b(resigns?|appoints?|named|successor|departure)\b/i] },
  { type: 'product', impact: 0.4, halfLifeDays: 10, scope: 'company', patterns: [/\b(unveils?|launch(es)?|introduces?|new product|platform|next-generation|rollout|recall)\b/i] },
  { type: 'analyst-rating', impact: 0.35, halfLifeDays: 3, scope: 'company', patterns: [/\b(upgrades?|downgrades?|price target|outperform|underperform|initiates coverage)\b/i] },
  { type: 'capital-return', impact: 0.4, halfLifeDays: 7, scope: 'company', patterns: [/\b(dividend|buyback|share repurchase)\b/i] },
  { type: 'credit', impact: 0.7, halfLifeDays: 20, scope: 'company', patterns: [/\b(default|bankruptcy|credit rating|debt restructuring|insolvency)\b/i] },
  { type: 'monetary-policy', impact: 0.7, halfLifeDays: 7, scope: 'macro', patterns: [/\b(central bank|federal reserve|interest rates?|rate (hike|cut)s?|basis points|monetary policy|policymakers)\b/i] },
  { type: 'macro-data', impact: 0.6, halfLifeDays: 5, scope: 'macro', patterns: [/\b(inflation|cpi|gdp|unemployment|jobs report|payrolls|hiring|manufacturing activity|pmi|consumer (spending|confidence)|retail sales)\b/i] },
  { type: 'geopolitical', impact: 0.6, halfLifeDays: 10, scope: 'macro', patterns: [/\b(war|sanctions?|tariffs?|election|conflict|embargo|geopolitical)\b/i] },
  { type: 'commodity', impact: 0.5, halfLifeDays: 5, scope: 'macro', patterns: [/\b(oil prices?|crude|natural gas|gold prices?|opec|supply disruption)\b/i] },
];

export interface Classification {
  primary: EventType;
  types: EventType[];
  scope: 'company' | 'macro';
  /** Matched rule fragments (evidence). */
  matches: { type: EventType; text: string }[];
  impact: number;
  halfLifeDays: number;
  /** Heuristic confidence in the classification (0..1); not a probability. */
  confidence: number;
}

/** Priority order when multiple types match — more specific types first. */
const PRIORITY: EventType[] = ['credit', 'merger-acquisition', 'guidance', 'earnings', 'legal', 'regulatory', 'management', 'analyst-rating', 'capital-return', 'product', 'monetary-policy', 'macro-data', 'geopolitical', 'commodity'];

export function classifyEvent(text: string): Classification {
  const matches: { type: EventType; text: string }[] = [];
  const counts = new Map<EventType, number>();
  for (const rule of RULES) {
    for (const p of rule.patterns) {
      const m = p.exec(text);
      if (m) {
        matches.push({ type: rule.type, text: m[0] });
        counts.set(rule.type, (counts.get(rule.type) ?? 0) + 1);
      }
    }
  }
  if (counts.size === 0)
    return { primary: 'other', types: [], scope: 'company', matches, impact: 0.2, halfLifeDays: 5, confidence: 0.2 };
  const types = [...counts.keys()].sort((a, b) => (counts.get(b) as number) - (counts.get(a) as number) || PRIORITY.indexOf(a) - PRIORITY.indexOf(b));
  // Guidance and earnings co-occur often; guidance changes are the more specific signal.
  const primary = types.includes('guidance') && types.includes('earnings') ? 'guidance' : (types[0] as EventType);
  const rule = RULES.find((r) => r.type === primary) as Rule;
  const topCount = counts.get(primary) as number;
  const ambiguity = types.length > 2 ? 0.75 : types.length === 2 ? 0.9 : 1;
  const confidence = Math.min(0.95, (0.45 + 0.2 * Math.min(3, topCount)) * ambiguity);
  return { primary, types, scope: rule.scope, matches, impact: rule.impact, halfLifeDays: rule.halfLifeDays, confidence };
}

const MACRO_TYPES: EventType[] = ['monetary-policy', 'macro-data', 'geopolitical', 'commodity'];

/**
 * When an item is not linked to any company, prefer a matched macro event type
 * (e.g. "GDP growth beats forecasts" is macro data, not an earnings report).
 */
export function preferMacro(c: Classification): Classification {
  const macro = c.types.find((t) => MACRO_TYPES.includes(t));
  if (!macro || c.scope === 'macro') return c;
  const rule = RULES.find((r) => r.type === macro) as (typeof RULES)[number];
  return { ...c, primary: macro, scope: 'macro', impact: rule.impact, halfLifeDays: rule.halfLifeDays };
}
