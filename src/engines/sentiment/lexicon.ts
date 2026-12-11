/**
 * Finance-oriented sentiment lexicon written for APEX. Scores are in [-1, 1].
 * Multi-word phrases are matched before single words. This is a transparent,
 * rule-based baseline — its limitations are documented in docs/methodology.md.
 */
export const PHRASES: Record<string, number> = {
  'beats expectations': 0.8,
  'beats estimates': 0.8,
  'beat estimates': 0.8,
  'tops estimates': 0.8,
  'tops analyst estimates': 0.8,
  'exceed forecasts': 0.8,
  'exceeds forecasts': 0.8,
  'stronger-than-expected': 0.7,
  'better-than-expected': 0.7,
  'record revenue': 0.7,
  'record profit': 0.7,
  'raises guidance': 0.8,
  'raises outlook': 0.8,
  'raises forecast': 0.7,
  'lifts guidance': 0.8,
  'misses estimates': -0.8,
  'misses expectations': -0.8,
  'miss expectations': -0.8,
  'earnings miss': -0.8,
  'falls short': -0.7,
  'short of forecasts': -0.7,
  'weaker-than-expected': -0.7,
  'worse-than-expected': -0.7,
  'lowers guidance': -0.9,
  'lowers outlook': -0.9,
  'lowers full-year outlook': -0.9,
  'cuts guidance': -0.9,
  'cuts outlook': -0.9,
  'cuts forecast': -0.8,
  'warns of': -0.6,
  'profit warning': -0.9,
  'slower growth': -0.5,
  'class-action lawsuit': -0.7,
  'misleading statements': -0.6,
  'step down': -0.3,
  'steps down': -0.3,
  'under investigation': -0.6,
  'open investigation': -0.6,
  'opens investigation': -0.6,
  'regulatory scrutiny': -0.5,
  'compliance concerns': -0.5,
  'holds rates steady': 0.1,
  'rate cut': 0.4,
  'rate cuts': 0.4,
  'possible cuts': 0.3,
  'raises interest rates': -0.4,
  'rate hike': -0.4,
  'inflation slows': 0.5,
  'inflation cools': 0.5,
  'inflation eases': 0.5,
  'inflation rises': -0.5,
  'inflation accelerates': -0.5,
  'hotter-than-expected': -0.5,
  'cooler-than-expected': 0.4,
  'signalling contraction': -0.5,
  'signaling contraction': -0.5,
  'beating expectations': 0.6,
  'missing expectations': -0.6,
  'restates prior': -0.5,
  'revises earlier quarterly results lower': -0.6,
  'easing pressure': 0.4,
  'persistent inflation': -0.4,
  'supply disruption': -0.4,
  'all-cash deal': 0.3,
  'to outperform': 0.6,
  'upgrades': 0.6,
  'downgrades': -0.6,
  'strong demand': 0.6,
  'robust demand': 0.6,
  'weak demand': -0.6,
  'margins shrink': -0.6,
  'margin expansion': 0.6,
};

export const WORDS: Record<string, number> = {
  beat: 0.6, beats: 0.6, tops: 0.4, surge: 0.6, surges: 0.6, soar: 0.7, soars: 0.7, jump: 0.5, jumps: 0.5,
  rise: 0.4, rises: 0.4, rising: 0.3, climbs: 0.4, gain: 0.4, gains: 0.4, grow: 0.4, grows: 0.4, growth: 0.4,
  increase: 0.3, increases: 0.3, increased: 0.3, improve: 0.4, improves: 0.4, improved: 0.4, strong: 0.5,
  stronger: 0.5, robust: 0.5, record: 0.4, profit: 0.3, profitable: 0.5, expands: 0.4, expand: 0.4,
  upgrade: 0.6, upgraded: 0.6, outperform: 0.6, optimistic: 0.6, confident: 0.5, rebound: 0.5, recovery: 0.4,
  unveils: 0.3, launches: 0.3, approval: 0.6, approved: 0.6, win: 0.5, wins: 0.5, success: 0.5, successful: 0.5,
  accelerate: 0.4, accelerates: 0.4, exceed: 0.6, exceeds: 0.6, rally: 0.5, rallies: 0.5, upbeat: 0.5,
  miss: -0.6, misses: -0.6, missed: -0.6, fall: -0.4, falls: -0.4, fell: -0.4, drop: -0.5, drops: -0.5,
  decline: -0.4, declines: -0.4, plunge: -0.8, plunges: -0.8, slump: -0.7, slumps: -0.7, tumble: -0.7,
  tumbles: -0.7, weak: -0.5, weaker: -0.5, disappointing: -0.7, disappoint: -0.6, loss: -0.5, losses: -0.5,
  lawsuit: -0.5, sue: -0.5, sues: -0.5, fraud: -0.9, investigation: -0.5, probe: -0.5, recall: -0.6,
  downgrade: -0.6, downgraded: -0.6, underperform: -0.6, cut: -0.4, cuts: -0.4, lowers: -0.4, warns: -0.5,
  warning: -0.5, bankruptcy: -1.0, default: -0.8, layoffs: -0.5, contracts: -0.3, contraction: -0.4,
  shrink: -0.4, shrinks: -0.4, slows: -0.3, slowdown: -0.5, recession: -0.7, crisis: -0.8, departure: -0.3,
  resigns: -0.4, delay: -0.4, delays: -0.4, halt: -0.6, halts: -0.6, fine: -0.4, fined: -0.5, penalty: -0.5,
  lowered: -0.4, lowering: -0.4, reduced: -0.3, weakened: -0.4, weakening: -0.4, slashed: -0.6, declined: -0.4,
  dropped: -0.5, plunged: -0.8, surged: 0.6, jumped: 0.5, soared: 0.7, climbed: 0.4, improving: 0.4,
  unexpectedly: 0, concerns: -0.3, fears: -0.4, worries: -0.4, turmoil: -0.6, selloff: -0.6, volatile: -0.2,
};

export const NEGATORS = new Set(['not', 'no', 'never', "n't", 'without', 'neither', 'nor', 'fails', 'failed', 'unable']);

export const INTENSIFIERS: Record<string, number> = {
  sharply: 1.5, significantly: 1.4, strongly: 1.3, substantially: 1.4, dramatically: 1.6, very: 1.2,
  slightly: 0.6, modestly: 0.7, somewhat: 0.7, marginally: 0.6, unexpectedly: 1.3, sharp: 1.4, steep: 1.4,
};

export const UNCERTAINTY = new Set([
  'may', 'might', 'could', 'possible', 'possibly', 'uncertain', 'uncertainty', 'unclear', 'risk', 'risks',
  'potential', 'potentially', 'expects', 'expected', 'likely', 'unlikely', 'reportedly', 'rumor', 'rumour',
  'speculation', 'considering', 'weighs', 'mulls', 'if', 'volatility', 'search', 'interim', 'signals',
]);

export const ANXIETY = new Set(['fears', 'fear', 'worries', 'worry', 'concerns', 'concern', 'panic', 'turmoil', 'anxiety', 'jitters', 'selloff', 'crisis', 'warns', 'warning']);

/** Words that make a clause forward-looking. Markets usually weight expectations above reported history. */
export const FORWARD_LOOKING = new Set(['outlook', 'guidance', 'forecast', 'forecasts', 'expects', 'ahead', 'full-year', 'next', 'future', 'projected', 'plans', 'will', 'signals']);

/** Conjunctions where the following clause tends to dominate ("X, but Y"). */
export const CONTRAST_DOMINANT_AFTER = ['but', 'however', 'yet', 'though', 'nevertheless', 'nonetheless', 'still'];
/** Concessive conjunctions where the following clause is the conceded point ("despite X, Y"). */
export const CONTRAST_CONCESSIVE = ['despite', 'although', 'even though', 'while', 'whereas'];

/**
 * Guidance-change patterns: a direction verb followed (within four words) by an
 * expectations noun. Matched on the clause text so every inflection is covered
 * ("lowered its full-year outlook", "cuts 2025 forecast", "raising guidance").
 */
export const GUIDANCE_PATTERNS: { re: RegExp; score: number; label: string }[] = [
  {
    re: /\b(lower(?:s|ed|ing)?|cut(?:s|ting)?|reduc(?:e|es|ed|ing)|trim(?:s|med|ming)?|slash(?:es|ed|ing)?|withdr(?:aw|aws|ew|awn))\b(?:\s+[\w'-]+){0,4}?\s+(outlook|guidance|forecasts?|targets?|expectations|projections?)\b/i,
    score: -0.9,
    label: 'guidance cut',
  },
  {
    re: /\b(rais(?:e|es|ed|ing)|lift(?:s|ed|ing)?|boost(?:s|ed|ing)?|increas(?:e|es|ed|ing)|hik(?:e|es|ed|ing)|upgrad(?:e|es|ed|ing))\b(?:\s+[\w'-]+){0,4}?\s+(outlook|guidance|forecasts?|targets?|projections?)\b/i,
    score: 0.8,
    label: 'guidance raise',
  },
];
