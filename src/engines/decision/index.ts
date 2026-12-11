import type { Engine } from '../../core/engine';
import type { AnalysisContext, Direction, EngineId, EngineResult, Evidence, Limitation } from '../../core/types';
import type { RiskDetails, RiskLevel } from '../risk';
import { DAY_MS } from '../../utils/time';

export type Bias = 'positive' | 'negative' | 'neutral' | 'conflicted' | 'insufficient';
export type Quality = 'low' | 'moderate' | 'high';
export type Completeness = 'full' | 'partial' | 'minimal';

export interface EngineView {
  engine: EngineId;
  name: string;
  status: EngineResult['status'];
  stance: Direction;
  summary: string;
  /** Weight of this engine's directional evidence in the overall balance. */
  weight: number;
}

export interface HorizonAssessment {
  horizon: 'intraday' | 'short-term' | 'medium-term' | 'long-term';
  description: string;
  bias: Bias;
  balance: number;
  basis: string;
}

export interface DecisionReport {
  symbol: string;
  assetName?: string;
  asOf: number;
  generatedAt: number;
  bias: Bias;
  biasLabel: string;
  /** Evidence balance in [-1, 1]: (support - opposition) / total. Descriptive, not a probability. */
  balance: number;
  supporting: Evidence[];
  conflicting: Evidence[];
  contextual: Evidence[];
  engines: EngineView[];
  disagreements: string[];
  evidenceQuality: Quality;
  evidenceQualityReasons: string[];
  risk: { level: RiskLevel | 'unknown'; reasons: string[] };
  dataCompleteness: Completeness;
  /** Engines that should have run but produced no usable output. */
  missing: string[];
  /** Modules that do not exist yet (reported separately from missing data). */
  notBuilt: string[];
  freshness: { lastBar: number | null; lastBarAgeDays: number | null; lastNews: number | null; lastNewsAgeDays: number | null; label: 'fresh' | 'stale' | 'outdated' | 'unknown' };
  horizons: HorizonAssessment[];
  conclusion: string;
  limitations: Limitation[];
  modelReliability: string;
  syntheticData: boolean;
  methods: { engine: EngineId; methods: string[] }[];
}

export interface DecisionConfig {
  weights: Partial<Record<EngineId, number>>;
}

export const DEFAULT_DECISION_CONFIG: DecisionConfig = {
  // Sentiment is derived from the same headlines as News; it is shown but not
  // added to the balance, so the same information is not counted twice.
  // Economic evidence is mostly market-wide context measured through the asset's
  // own release-day history, so it carries a little less weight.
  weights: { market: 1, technical: 1, news: 1, sentiment: 0, risk: 0, fundamental: 1, economic: 0.75 },
};

const NAMES: Partial<Record<EngineId, string>> = {
  market: 'Market Intelligence',
  technical: 'Technical Intelligence',
  news: 'News Intelligence',
  sentiment: 'Sentiment Intelligence',
  risk: 'Risk Intelligence',
  economic: 'Economic Intelligence',
  fundamental: 'Fundamental Intelligence',
};

export const HORIZON_WEIGHTS: Record<'short-term' | 'medium-term' | 'long-term', Partial<Record<EngineId, number>>> = {
  'short-term': { technical: 1, news: 1, market: 0.5, economic: 0.3 },
  'medium-term': { market: 1, technical: 0.6, news: 0.3, fundamental: 0.5, economic: 0.5 },
  'long-term': { fundamental: 1, economic: 0.6, market: 0.4 },
};

/** Engines whose results feed the decision report. */
const INPUTS: EngineId[] = ['market', 'technical', 'news', 'sentiment', 'risk', 'economic', 'fundamental'];
/** Engines that must have usable output for coverage to count as full. */
const CORE: EngineId[] = ['market', 'technical', 'news', 'risk', 'economic', 'fundamental'];
const NOT_BUILT = 'Quantitative, pattern-discovery and cross-market engines are not yet built (planned stages 6–7); their evidence is absent.';

export function balanceOf(evidence: Evidence[], weights: Partial<Record<EngineId, number>>): { pos: number; neg: number; balance: number; bias: Bias } {
  let pos = 0;
  let neg = 0;
  for (const e of evidence) {
    const w = weights[e.engine] ?? 0;
    if (e.direction === 'bullish') pos += w * e.strength;
    else if (e.direction === 'bearish') neg += w * e.strength;
  }
  const total = pos + neg;
  const balance = total > 0 ? (pos - neg) / total : 0;
  let bias: Bias;
  if (total < 0.6) bias = 'insufficient';
  else if (balance >= 0.3) bias = 'positive';
  else if (balance <= -0.3) bias = 'negative';
  else if (pos >= 0.6 && neg >= 0.6) bias = 'conflicted';
  else bias = 'neutral';
  return { pos, neg, balance, bias };
}

const BIAS_LABEL: Record<Bias, string> = {
  positive: 'Positive bias',
  negative: 'Negative bias',
  neutral: 'No clear bias',
  conflicted: 'Conflicting evidence',
  insufficient: 'Insufficient evidence',
};

const opposite = (a: Direction, b: Direction) => (a === 'bullish' && b === 'bearish') || (a === 'bearish' && b === 'bullish');

export function createDecisionEngine(config: DecisionConfig = DEFAULT_DECISION_CONFIG): Engine<DecisionReport> {
  return {
    id: 'decision',
    name: 'Decision Intelligence',
    version: '0.2.0',
    dependsOn: INPUTS,
    run(ctx, upstream) {
      const report = buildReport(ctx, upstream, config);
      const stance: Direction = report.bias === 'positive' ? 'bullish' : report.bias === 'negative' ? 'bearish' : report.bias === 'conflicted' ? 'mixed' : 'neutral';
      return {
        engine: 'decision',
        symbol: ctx.symbol,
        asOf: ctx.asOf,
        status: report.bias === 'insufficient' && report.dataCompleteness === 'minimal' ? 'insufficient-data' : 'ok',
        stance,
        summary: `${report.biasLabel}; evidence quality ${report.evidenceQuality}; risk ${report.risk.level}; data ${report.dataCompleteness}.`,
        evidence: [...report.supporting, ...report.conflicting],
        limitations: report.limitations,
        methods: ['Weighted evidence balance', 'Engine agreement analysis'],
        details: report,
      };
    },
  };
}

function buildReport(ctx: AnalysisContext, upstream: ReadonlyMap<EngineId, EngineResult>, config: DecisionConfig): DecisionReport {
  const results = INPUTS.map((id) => upstream.get(id)).filter((r): r is EngineResult => !!r);
  const usable = results.filter((r) => r.status === 'ok');
  const evidence = usable.flatMap((r) => r.evidence);
  const { balance, bias } = balanceOf(evidence, config.weights);

  const directional = evidence.filter((e) => (config.weights[e.engine] ?? 0) > 0 && (e.direction === 'bullish' || e.direction === 'bearish'));
  const sortByW = (a: Evidence, b: Evidence) => b.strength * (config.weights[b.engine] ?? 0) - a.strength * (config.weights[a.engine] ?? 0);
  const leaning: Direction = balance >= 0 ? 'bullish' : 'bearish';
  const supporting = directional.filter((e) => e.direction === leaning).sort(sortByW);
  const conflicting = directional.filter((e) => e.direction !== leaning).sort(sortByW);
  const contextual = evidence.filter((e) => !directional.includes(e)).sort((a, b) => b.strength - a.strength);

  const engines: EngineView[] = results.map((r) => ({ engine: r.engine, name: NAMES[r.engine] ?? r.engine, status: r.status, stance: r.stance, summary: r.summary, weight: config.weights[r.engine] ?? 0 }));

  // Disagreements between engines (including non-weighted ones: they are still reported).
  const disagreements: string[] = [];
  const dirEngines = engines.filter((e) => e.status === 'ok' && e.engine !== 'risk');
  for (let i = 0; i < dirEngines.length; i++)
    for (let j = i + 1; j < dirEngines.length; j++) {
      const a = dirEngines[i] as EngineView;
      const c = dirEngines[j] as EngineView;
      if (opposite(a.stance, c.stance)) disagreements.push(`${a.name} is ${a.stance} while ${c.name} is ${c.stance}.`);
    }
  for (const e of dirEngines) if (e.stance === 'mixed') disagreements.push(`${e.name} is internally mixed — its own evidence points in both directions.`);

  // Risk
  const riskRes = upstream.get('risk') as EngineResult<RiskDetails> | undefined;
  const risk = riskRes && riskRes.status === 'ok' ? { level: riskRes.details.level, reasons: riskRes.details.levelReasons } : { level: 'unknown' as const, reasons: ['Risk could not be estimated.'] };

  // Completeness. "not-applicable" (e.g. fundamentals for an index) counts as covered.
  const missing: string[] = [];
  let covered = 0;
  for (const id of CORE) {
    const r = upstream.get(id);
    if (r && (r.status === 'ok' || r.status === 'not-applicable')) covered++;
    else missing.push(`${NAMES[id]}: ${r ? r.status : 'not run'}`);
  }
  const dataCompleteness: Completeness = covered === CORE.length ? 'full' : covered >= 3 ? 'partial' : 'minimal';
  const notBuilt = [NOT_BUILT];

  // Freshness
  const lastBar = ctx.bars[ctx.bars.length - 1]?.t ?? null;
  const linked = ctx.news.filter((n) => n.publishedAt <= ctx.asOf);
  const lastNews = linked.length ? Math.max(...linked.map((n) => n.publishedAt)) : null;
  const lastBarAgeDays = lastBar !== null ? (ctx.asOf - lastBar) / DAY_MS : null;
  const lastNewsAgeDays = lastNews !== null ? (ctx.asOf - lastNews) / DAY_MS : null;
  const freshLabel = lastBarAgeDays === null ? 'unknown' : lastBarAgeDays <= 4 ? 'fresh' : lastBarAgeDays <= 14 ? 'stale' : 'outdated';

  // Evidence quality
  const reasons: string[] = [];
  let q = 0;
  const contributing = new Set(directional.map((e) => e.engine)).size;
  if (contributing >= 3) { q += 2; reasons.push(`${contributing} independent engines contribute directional evidence`); }
  else if (contributing === 2) { q += 1; reasons.push('only 2 engines contribute directional evidence'); }
  else reasons.push(`${contributing} engine${contributing === 1 ? '' : 's'} contribute${contributing === 1 ? 's' : ''} directional evidence`);
  if (Math.abs(balance) >= 0.5) { q += 1; reasons.push('evidence is largely one-sided'); }
  if (disagreements.length) { q -= 1; reasons.push(`${disagreements.length} engine disagreement${disagreements.length > 1 ? 's' : ''}`); }
  if (dataCompleteness === 'minimal') { q -= 1; reasons.push('minimal data coverage'); }
  if (freshLabel !== 'fresh' && freshLabel !== 'unknown') { q -= 1; reasons.push(`price data is ${freshLabel}`); }
  if (risk.level === 'high') { q -= 0.5; reasons.push('high risk widens the range of outcomes'); }
  const evidenceQuality: Quality = q >= 2.5 ? 'high' : q >= 1 ? 'moderate' : 'low';

  // Horizons
  const horizons: HorizonAssessment[] = [
    { horizon: 'intraday', description: 'Short-term market conditions', bias: 'insufficient', balance: 0, basis: 'Not assessed: only daily bars are available.' },
    ...(['short-term', 'medium-term', 'long-term'] as const).map((h) => {
      const w = HORIZON_WEIGHTS[h];
      const r = balanceOf(evidence, w);
      const desc = h === 'short-term' ? 'Several trading sessions' : h === 'medium-term' ? 'Weeks to months' : 'Months to years';
      const fundamentalUsable = upstream.get('fundamental')?.status === 'ok';
      const note = h === 'long-term' && !fundamentalUsable ? ' Fundamental evidence is unavailable for this asset, so this horizon rests on macro and price trend only.' : '';
      return {
        horizon: h,
        description: desc,
        bias: r.bias,
        balance: r.balance,
        basis: `Weights: ${Object.entries(w).map(([k, v]) => `${k} ${v}`).join(', ')}.${note}`,
      };
    }),
  ];

  const syntheticData = !!ctx.provenance?.synthetic || ctx.news.some((n) => n.provenance.synthetic);
  const limitations: Limitation[] = results.flatMap((r) => r.limitations);
  if (syntheticData) limitations.unshift({ engine: 'decision', severity: 'critical', message: 'This analysis uses SYNTHETIC demo data generated by APEX. It describes no real market.' });
  limitations.push({ engine: 'decision', severity: 'warning', message: 'The evidence weighting has not been validated out of sample. Bias labels describe the current evidence, not a forecast with known accuracy.' });

  const report: DecisionReport = {
    symbol: ctx.symbol,
    ...(ctx.asset ? { assetName: ctx.asset.name } : {}),
    asOf: ctx.asOf,
    generatedAt: Date.now(),
    bias,
    biasLabel: BIAS_LABEL[bias],
    balance,
    supporting,
    conflicting,
    contextual,
    engines,
    disagreements,
    evidenceQuality,
    evidenceQualityReasons: reasons,
    risk,
    dataCompleteness,
    missing,
    notBuilt,
    freshness: { lastBar, lastBarAgeDays, lastNews, lastNewsAgeDays, label: freshLabel },
    horizons,
    conclusion: '',
    limitations,
    modelReliability: 'Unvalidated. The evidence-weighting method has not yet been backtested (Backtesting engine is planned for stage 9). No accuracy figure exists, and none is implied.',
    syntheticData,
    methods: results.map((r) => ({ engine: r.engine, methods: r.methods })),
  };
  report.conclusion = writeConclusion(report);
  return report;
}

function engineList(evs: Evidence[]): string {
  const names = [...new Set(evs.map((e) => NAMES[e.engine] ?? e.engine))];
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function writeConclusion(r: DecisionReport): string {
  const parts: string[] = [];
  switch (r.bias) {
    case 'positive':
    case 'negative':
      parts.push(`The available evidence leans ${r.bias}, supported mainly by ${engineList(r.supporting.slice(0, 6))}.`);
      if (r.conflicting.length) parts.push(`Some evidence from ${engineList(r.conflicting.slice(0, 4))} points the other way.`);
      break;
    case 'conflicted':
      parts.push(`The evidence is conflicted: ${engineList(r.supporting)} on one side and ${engineList(r.conflicting)} on the other, with neither clearly dominating.`);
      break;
    case 'neutral':
      parts.push('The evidence does not support a directional view; signals are weak or offsetting.');
      break;
    case 'insufficient':
      parts.push('There is not enough directional evidence to form an assessment.');
      break;
  }
  if (r.risk.level === 'elevated' || r.risk.level === 'high') parts.push(`Risk is ${r.risk.level} (${r.risk.reasons[0]}), which warrants caution.`);
  if (r.disagreements.length && r.bias !== 'conflicted') parts.push('Engines disagree — see the agreement panel.');
  parts.push(`Evidence quality is ${r.evidenceQuality}; data coverage is ${r.dataCompleteness}.`);
  return parts.join(' ');
}
