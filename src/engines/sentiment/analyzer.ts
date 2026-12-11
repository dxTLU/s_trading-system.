import {
  ANXIETY,
  CONTRAST_CONCESSIVE,
  CONTRAST_DOMINANT_AFTER,
  FORWARD_LOOKING,
  GUIDANCE_PATTERNS,
  INTENSIFIERS,
  NEGATORS,
  PHRASES,
  UNCERTAINTY,
  WORDS,
} from './lexicon';

export type ClauseRole = 'normal' | 'dominant' | 'conceded';

export interface MatchedTerm {
  term: string;
  score: number;
  negated: boolean;
  intensity: number;
}

export interface ClauseSentiment {
  text: string;
  role: ClauseRole;
  score: number;
  forwardLooking: boolean;
  weight: number;
  terms: MatchedTerm[];
}

export type ToneLabel = 'positive' | 'negative' | 'neutral' | 'mixed';

export interface SentimentResult {
  /** Weighted tone in [-1, 1]. A descriptive score, not a probability. */
  score: number;
  label: ToneLabel;
  /** True when the text contains materially opposing signals. */
  mixed: boolean;
  positive: number;
  negative: number;
  /** Share of tokens expressing uncertainty or speculation, 0..1. */
  uncertainty: number;
  anxiety: number;
  forwardLooking: boolean;
  clauses: ClauseSentiment[];
  explanation: string;
}

const ROLE_WEIGHT: Record<ClauseRole, number> = { normal: 1, dominant: 1.5, conceded: 0.6 };
const FORWARD_WEIGHT = 1.4;
const MAX_PHRASE = 5;

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/n't\b/g, ' not')
    .replace(/[“”"()[\]{}]/g, ' ')
    .split(/[^a-z0-9%$'\-.]+/)
    .map((t) => t.replace(/^[-'.]+|[-'.]+$/g, ''))
    .filter(Boolean);
}

/** Split into clauses on sentence punctuation and contrast markers, recording each clause's role. */
export function splitClauses(text: string): { text: string; role: ClauseRole }[] {
  const out: { text: string; role: ClauseRole }[] = [];
  const sentences = text.split(/(?<=[.!?;:])\s+|;\s*/);
  const dominant = CONTRAST_DOMINANT_AFTER.join('|');
  const concessive = CONTRAST_CONCESSIVE.map((c) => c.replace(' ', '\\s+')).join('|');
  const re = new RegExp(`(?:^|,\\s*|\\s+)(${dominant})\\b,?\\s*|(?:^|,\\s*|\\s+)(${concessive})\\b\\s*`, 'gi');
  for (const s of sentences) {
    if (!s.trim()) continue;
    let last = 0;
    let role: ClauseRole = 'normal';
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    const parts: { text: string; role: ClauseRole }[] = [];
    while ((m = re.exec(s))) {
      const before = s.slice(last, m.index).trim();
      if (before) parts.push({ text: before, role });
      role = m[1] ? 'dominant' : 'conceded';
      last = m.index + m[0].length;
    }
    const rest = s.slice(last).trim();
    if (rest) parts.push({ text: rest, role });
    // "Despite X, Y": the clause after the concessive clause's comma is the main point.
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i] as { text: string; role: ClauseRole };
      if (p.role === 'conceded' && p.text.includes(',') && i === parts.length - 1) {
        const idx = p.text.indexOf(',');
        out.push({ text: p.text.slice(0, idx).trim(), role: 'conceded' });
        out.push({ text: p.text.slice(idx + 1).trim(), role: 'dominant' });
      } else out.push(p);
    }
  }
  return out.filter((c) => c.text.length > 0);
}

function scoreClause(text: string, role: ClauseRole): ClauseSentiment {
  const terms: MatchedTerm[] = [];
  let raw = 0;
  // Guidance changes are scored as a whole; their words are then removed so they are not double-counted.
  let rest = text;
  for (const g of GUIDANCE_PATTERNS) {
    const m = g.re.exec(rest);
    if (!m) continue;
    const negated = /\b(not|no|never|fails? to|didn't|did not|won't)\s+(\w+\s+){0,2}$/i.test(rest.slice(0, m.index));
    const v = g.score * (negated ? -0.8 : 1);
    raw += v;
    terms.push({ term: `${g.label}: "${m[0]}"`, score: v, negated, intensity: 1 });
    rest = rest.slice(0, m.index) + ' outlook ' + rest.slice(m.index + m[0].length);
  }
  const tokens = tokenize(rest);
  let i = 0;
  while (i < tokens.length) {
    let matched = false;
    for (let len = Math.min(MAX_PHRASE, tokens.length - i); len >= 1; len--) {
      const phrase = tokens.slice(i, i + len).join(' ');
      const s = len > 1 ? PHRASES[phrase] : (PHRASES[phrase] ?? WORDS[phrase]);
      if (s === undefined || s === 0) continue;
      const window = tokens.slice(Math.max(0, i - 3), i);
      const negated = window.some((w) => NEGATORS.has(w));
      let intensity = 1;
      for (const w of tokens.slice(Math.max(0, i - 2), i)) intensity *= INTENSIFIERS[w] ?? 1;
      for (const w of tokens.slice(i + len, i + len + 1)) intensity *= INTENSIFIERS[w] ?? 1;
      const v = s * intensity * (negated ? -0.8 : 1);
      raw += v;
      terms.push({ term: phrase, score: v, negated, intensity });
      i += len;
      matched = true;
      break;
    }
    if (!matched) i++;
  }
  const forwardLooking = tokens.some((t) => FORWARD_LOOKING.has(t));
  const score = Math.tanh(raw);
  const weight = terms.length === 0 ? 0 : ROLE_WEIGHT[role] * (forwardLooking ? FORWARD_WEIGHT : 1);
  return { text, role, score, forwardLooking, weight, terms };
}

/** Rule-based contextual sentiment with negation, intensity, contrast and forward-looking weighting. */
export function analyseSentiment(text: string): SentimentResult {
  const clauses = splitClauses(text).map((c) => scoreClause(c.text, c.role));
  const tokens = tokenize(text);
  let wSum = 0;
  let acc = 0;
  let positive = 0;
  let negative = 0;
  for (const c of clauses) {
    acc += c.score * c.weight;
    wSum += c.weight;
    for (const t of c.terms) {
      if (t.score > 0) positive += t.score;
      else negative += -t.score;
    }
  }
  const score = wSum > 0 ? Math.max(-1, Math.min(1, acc / wSum)) : 0;
  const pos = clauses.filter((c) => c.weight > 0 && c.score >= 0.2);
  const neg = clauses.filter((c) => c.weight > 0 && c.score <= -0.2);
  const mixed = pos.length > 0 && neg.length > 0;
  const uncertainty = tokens.length ? Math.min(1, (tokens.filter((t) => UNCERTAINTY.has(t)).length / tokens.length) * 4) : 0;
  const anxiety = tokens.filter((t) => ANXIETY.has(t)).length;
  const forwardLooking = clauses.some((c) => c.forwardLooking);

  let label: ToneLabel;
  if (mixed && Math.abs(score) < 0.35) label = 'mixed';
  else if (score >= 0.15) label = 'positive';
  else if (score <= -0.15) label = 'negative';
  else label = mixed ? 'mixed' : 'neutral';

  return { score, label, mixed, positive, negative, uncertainty, anxiety, forwardLooking, clauses, explanation: explain(label, score, mixed, pos, neg) };
}

function explain(label: ToneLabel, score: number, mixed: boolean, pos: ClauseSentiment[], neg: ClauseSentiment[]): string {
  if (!mixed) {
    if (label === 'neutral') return 'No material positive or negative language detected.';
    const c = (label === 'positive' ? pos : neg)[0];
    return `${label === 'positive' ? 'Positive' : 'Negative'} tone (${score.toFixed(2)})${c ? `, driven by "${c.terms.map((t) => t.term).join('", "')}"` : ''}.`;
  }
  const p = pos[0] as ClauseSentiment;
  const n = neg[0] as ClauseSentiment;
  const dominant = [...pos, ...neg].sort((a, b) => b.weight * Math.abs(b.score) - a.weight * Math.abs(a.score))[0] as ClauseSentiment;
  const why: string[] = [];
  if (dominant.role === 'dominant') why.push('it follows a contrast marker');
  if (dominant.forwardLooking) why.push('it concerns future expectations');
  return (
    `Contains opposing signals: positive ("${p.text}") and negative ("${n.text}"). ` +
    `The ${dominant.score > 0 ? 'positive' : 'negative'} clause carries more weight${why.length ? ` because ${why.join(' and ')}` : ''}; net tone ${score.toFixed(2)}.`
  );
}
