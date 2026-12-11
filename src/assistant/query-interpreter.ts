import type { AssetInfo } from '../core/types';

export type Intent =
  | 'why-move'
  | 'news'
  | 'risks'
  | 'compare'
  | 'market'
  | 'sectors'
  | 'uncertainty'
  | 'technical'
  | 'assessment'
  | 'economic'
  | 'fundamentals'
  | 'analogues'
  | 'help';

export interface ParsedQuery {
  intent: Intent;
  symbols: string[];
  raw: string;
  /** Which rule matched — shown to the user for transparency. */
  matchedRule: string;
}

const RULES: { intent: Intent; re: RegExp; label: string }[] = [
  { intent: 'compare', re: /\b(compare|comparison|versus|vs\.?|against|competitors?|peers?)\b/i, label: 'comparison keywords' },
  { intent: 'why-move', re: /\bwhy\b.*\b(move|moved|fall|fell|drop|dropped|rise|rose|jump|jumped|up|down|rally|rallied|plunge|plunged|surge|surged|decline|declined)\b/i, label: '"why … move"' },
  { intent: 'uncertainty', re: /\b(uncertain|uncertainty|limitations?|confidence|reliable|reliability|trust|caveats?)\b/i, label: 'uncertainty keywords' },
  { intent: 'risks', re: /\b(risks?|risky|drawdown|volatil\w*|var|downside|danger)\b/i, label: 'risk keywords' },
  { intent: 'news', re: /\b(news|headlines?|stories|announcements?|events?)\b/i, label: 'news keywords' },
  { intent: 'economic', re: /\b(econom\w*|macro|inflation|interest rates?|gdp|unemployment|central bank)\b/i, label: 'economic keywords' },
  { intent: 'fundamentals', re: /\b(fundamentals?|earnings quality|valuation|p\/?e|revenue growth|balance sheet|cash flow|margins?)\b/i, label: 'fundamental keywords' },
  { intent: 'analogues', re: /\b(histor\w*|analog\w*|resembl\w*|similar|precedent)\b/i, label: 'historical comparison keywords' },
  { intent: 'sectors', re: /\bsectors?\b/i, label: 'sector keywords' },
  { intent: 'technical', re: /\b(technical|rsi|macd|bollinger|support|resistance|moving average|chart|momentum|trend)\b/i, label: 'technical keywords' },
  { intent: 'market', re: /\b(market|happening|overview|broad|overall|regime|conditions)\b/i, label: 'market keywords' },
  { intent: 'assessment', re: /\b(outlook|assessment|view|bias|buy|sell|bullish|bearish|should i|think|report|scenario|predict\w*)\b/i, label: 'assessment keywords' },
  { intent: 'help', re: /\b(help|what can you|how do i)\b/i, label: 'help keywords' },
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Extract asset symbols mentioned by ticker, name or alias. */
export function extractSymbols(text: string, assets: Iterable<AssetInfo>, knownSymbols: Iterable<string>): string[] {
  const found: { sym: string; pos: number }[] = [];
  const seen = new Set<string>();
  const add = (sym: string, pos: number) => {
    if (!seen.has(sym)) {
      seen.add(sym);
      found.push({ sym, pos });
    }
  };
  for (const sym of knownSymbols) {
    const m = new RegExp(`(?:^|[^A-Za-z0-9])\\$?(${escapeRe(sym)})(?![A-Za-z0-9])`, 'i').exec(text);
    // Require uppercase for 1–2 letter tickers to avoid matching ordinary words.
    if (m && (sym.length >= 3 || m[1] === sym)) add(sym, m.index);
  }
  for (const a of assets) {
    for (const n of [a.name, ...(a.aliases ?? [])]) {
      if (n.length < 3) continue;
      const m = new RegExp(`\\b${escapeRe(n)}\\b`, 'i').exec(text);
      if (m) add(a.symbol, m.index);
    }
  }
  return found.sort((x, y) => x.pos - y.pos).map((f) => f.sym);
}

export function interpret(text: string, assets: Iterable<AssetInfo>, knownSymbols: Iterable<string>): ParsedQuery {
  const symbols = extractSymbols(text, assets, knownSymbols);
  for (const r of RULES) {
    if (r.re.test(text)) {
      // "compare" only makes sense with two assets; fall through otherwise.
      if (r.intent === 'compare' && symbols.length < 2 && !/competitors?|peers?/i.test(text)) continue;
      return { intent: r.intent, symbols, raw: text, matchedRule: r.label };
    }
  }
  if (symbols.length) return { intent: 'assessment', symbols, raw: text, matchedRule: 'asset mentioned, no other keywords' };
  return { intent: 'help', symbols, raw: text, matchedRule: 'no rule matched' };
}
