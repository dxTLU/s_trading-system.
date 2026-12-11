import type { ApexApplication } from '../core/application';
import type { EngineResult, PriceBar } from '../core/types';
import type { MarketDetails } from '../engines/market';
import type { NewsDetails } from '../engines/news';
import type { RiskDetails } from '../engines/risk';
import type { TechnicalDetails } from '../engines/technical';
import { MODULES } from '../core/module-registry';
import { interpret, type Intent } from './query-interpreter';
import { fmtPct } from '../utils/format';
import { formatDate, DAY_MS } from '../utils/time';

export interface Answer {
  intent: Intent;
  matchedRule: string;
  title: string;
  paragraphs: string[];
  bullets: string[];
  table?: { headers: string[]; rows: string[][] };
  /** Engines whose output the answer is built from. */
  sources: string[];
  followUps: string[];
}

export const EXAMPLE_QUESTIONS = [
  'What is happening across the broader market?',
  'Why did NWSC move?',
  'What recent news might affect Quillon?',
  'What are the biggest risks facing MRDX?',
  'Compare HLEN and BRPT',
  'Which sectors are showing unusual activity?',
  'Which parts of the NWSC analysis are uncertain?',
];

const planned = (id: string) => {
  const m = MODULES.find((x) => x.id === id);
  return m ? `${m.name} (module ${m.number}) is planned for stage ${m.stage} and is not built yet.` : '';
};

/**
 * Module 16 — Research Assistant. Deterministic: every answer is assembled from
 * engine output for the current as-of date; nothing is generated free-form.
 */
export function answer(app: ApexApplication, question: string): Answer {
  const q = interpret(question, app.data.assets.values(), app.symbols);
  const symbol = q.symbols[0] ?? app.symbol ?? undefined;
  const base = { intent: q.intent, matchedRule: q.matchedRule, bullets: [] as string[], sources: [] as string[], followUps: [] as string[] };
  if (!app.hasData) return { ...base, title: 'No data loaded', paragraphs: ['Import price and news data in the Data Center (or load the synthetic demo) before asking questions.'] };
  const usedDefault = q.symbols.length === 0 && symbol;
  const note = usedDefault && !['market', 'sectors', 'help'].includes(q.intent) ? [`No asset named in the question — answering for the selected asset ${symbol}.`] : [];

  switch (q.intent) {
    case 'market':
    case 'sectors': {
      const ov = app.overview();
      const sectors = ov.sectors.map((s) => [s.sector, fmtPct(s.d5), fmtPct(s.d21), String(s.members)]);
      return {
        ...base,
        title: q.intent === 'market' ? `Market conditions as of ${formatDate(app.asOf)}` : 'Sector activity',
        paragraphs: [`Regime: ${ov.regime.label}. ${ov.regime.explanation}`],
        bullets: ov.unusual.length
          ? ov.unusual.slice(0, 8).map((u) => `${u.symbol}: ${fmtPct(u.returns.d1)} last session (${Number.isFinite(u.moveZ) ? u.moveZ.toFixed(1) + 'σ' : '—'}), relative volume ${Number.isFinite(u.relVolume) ? u.relVolume.toFixed(1) + '×' : '—'}, ${u.volRegime} volatility`)
          : ['No assets show unusual moves or volume in the latest session.'],
        table: { headers: ['Sector', '5d', '21d', 'Assets'], rows: sectors },
        sources: ['Market Intelligence'],
        followUps: ov.unusual[0] ? [`Why did ${ov.unusual[0].symbol} move?`] : [],
      };
    }
    case 'compare': {
      const syms = q.symbols.length >= 2 ? q.symbols : peersOf(app, symbol);
      const ov = app.overview();
      const rows = syms.map((s) => {
        const sn = ov.snapshots.find((x) => x.symbol === s);
        const run = app.analyse(s);
        const risk = run?.results.get('risk') as EngineResult<RiskDetails> | undefined;
        return [
          s,
          sn ? fmtPct(sn.returns.d21) : '—',
          sn ? fmtPct(sn.returns.d63) : '—',
          sn?.trend ?? '—',
          sn ? fmtPct(sn.vol21, 0, false) : '—',
          risk?.status === 'ok' ? fmtPct(risk.details.maxDrawdown1y, 0, false) : '—',
          run?.report?.biasLabel ?? '—',
        ];
      });
      return {
        ...base,
        title: `Comparison: ${syms.join(' vs ')}`,
        paragraphs: [
          ...note,
          q.symbols.length < 2 ? `Peers are taken from the same sector as ${symbol}.` : '',
          'Fundamental comparison is unavailable: ' + planned('fundamental'),
        ].filter(Boolean),
        table: { headers: ['Asset', '21d', '63d', 'Trend', 'Vol (21d ann.)', 'Max DD 1y', 'Assessment'], rows },
        sources: ['Market Intelligence', 'Risk Intelligence', 'Decision Intelligence'],
      };
    }
    default:
      break;
  }

  if (!symbol) return { ...base, title: 'Which asset?', paragraphs: ['Name an asset by ticker or company name.'] };
  const run = app.analyse(symbol);
  if (!run) return { ...base, title: `No data for ${symbol}`, paragraphs: [`${symbol} has no price history up to ${formatDate(app.asOf)}.`] };
  const r = run.report;
  const market = run.results.get('market') as EngineResult<MarketDetails>;
  const news = run.results.get('news') as EngineResult<NewsDetails>;
  const risk = run.results.get('risk') as EngineResult<RiskDetails>;
  const tech = run.results.get('technical') as EngineResult<TechnicalDetails>;
  const name = app.asset(symbol)?.name ?? symbol;

  switch (q.intent) {
    case 'why-move': {
      const bars = app.data.prices.get(symbol)?.bars.filter((b) => b.t <= app.asOf) ?? [];
      const last = bars[bars.length - 1] as PriceBar | undefined;
      const prev = bars[bars.length - 2] as PriceBar | undefined;
      const paragraphs = [...note];
      if (last && prev) {
        const ret = last.close / prev.close - 1;
        const z = market.details.snapshot?.moveZ;
        paragraphs.push(`${name} moved ${fmtPct(ret)} on ${formatDate(last.t)}${Number.isFinite(z) ? ` (${(z as number).toFixed(1)}σ relative to the previous 60 sessions${Math.abs(z as number) < 2 ? ' — not statistically unusual' : ''})` : ''}.`);
        const benchSym = market.details.benchmark;
        const bench = benchSym ? app.data.prices.get(benchSym)?.bars.filter((b) => b.t <= app.asOf) : undefined;
        if (bench && bench.length > 1 && bench[bench.length - 1]?.t === last.t) {
          const br = (bench[bench.length - 1] as PriceBar).close / (bench[bench.length - 2] as PriceBar).close - 1;
          const beta = market.details.beta;
          const expected = Number.isFinite(beta) ? beta * br : br;
          paragraphs.push(`The benchmark ${benchSym} moved ${fmtPct(br)}; with beta ${Number.isFinite(beta) ? beta.toFixed(2) : '≈1'}, the market alone would explain about ${fmtPct(expected)}. The residual ${fmtPct(ret - expected)} is asset-specific.`);
        }
        const recent = news.details.stories.filter((s) => s.firstReportedAt >= last.t - 3 * DAY_MS);
        if (recent.length) paragraphs.push('Linked news around this date (association, not proven causation):');
        else paragraphs.push('No company-specific news was found in the 3 days before this move. The move may reflect market/sector factors, information not in the dataset, or noise.');
        base.bullets = recent.map((s) => {
          const re = news.details.reactions.find((x) => x.storyId === s.id);
          return `${formatDate(s.firstReportedAt)} · ${s.eventType} · ${s.sentiment.label}: "${s.headline}" (${s.articleIds.length} report${s.articleIds.length > 1 ? 's' : ''}${re ? `; same-day reaction ${fmtPct(re.ret)}` : ''})`;
        });
      }
      return { ...base, title: `Why did ${symbol} move?`, paragraphs, sources: ['Market Intelligence', 'News Intelligence'], followUps: [`What recent news might affect ${symbol}?`] };
    }
    case 'news': {
      const stories = news.details.stories;
      return {
        ...base,
        title: `Recent news: ${name}`,
        paragraphs: [...note, news.summary, ...news.limitations.filter((l) => l.severity !== 'info').map((l) => l.message)],
        bullets: [
          ...stories.slice(0, 10).map((s) => `${formatDate(s.firstReportedAt)} · ${s.eventType} · ${s.sentiment.label} (${s.sentiment.score.toFixed(2)}) · ${s.impactLabel} impact · ${s.timeSensitivity} time-sensitivity: "${s.headline}"${s.articleIds.length > 1 ? ` — ${s.articleIds.length} reports, ${s.sources.length} sources` : ''}`),
          ...news.details.macroStories.slice(0, 3).map((s) => `Macro ${formatDate(s.firstReportedAt)} · ${s.eventType}: "${s.headline}"`),
        ],
        sources: ['News Intelligence', 'Sentiment Intelligence'],
      };
    }
    case 'risks': {
      const d = risk.details;
      const bullets = risk.status === 'ok'
        ? [
            `Risk level: ${d.level} — ${d.levelReasons.join('; ')}.`,
            `Volatility (annualised): 21d ${fmtPct(d.vol21, 1, false)}, 63d ${fmtPct(d.vol63, 1, false)}, 1y ${fmtPct(d.vol252, 1, false)}.`,
            `Drawdown: max ${fmtPct(d.maxDrawdown, 1, false)} (1y ${fmtPct(d.maxDrawdown1y, 1, false)}); currently ${fmtPct(d.currentDrawdown, 1, false)} below peak.`,
            `1-day VaR 95% ${fmtPct(d.var95, 2, false)} / 99% ${fmtPct(d.var99, 2, false)}; Expected Shortfall 95% ${fmtPct(d.es95, 2, false)}.`,
            `Liquidity: ${d.liquidity}.`,
            ...(r?.supporting ?? []).concat(r?.conflicting ?? []).filter((e) => e.direction === 'bearish').slice(0, 4).map((e) => `Negative evidence: ${e.claim}`),
          ]
        : risk.limitations.map((l) => l.message);
      return { ...base, title: `Risks: ${name}`, paragraphs: [...note, 'Company-specific balance-sheet risks are not assessed: ' + planned('fundamental')], bullets, sources: ['Risk Intelligence', 'Decision Intelligence'] };
    }
    case 'uncertainty': {
      return {
        ...base,
        title: `Uncertainty in the ${symbol} analysis`,
        paragraphs: [...note, r ? `Evidence quality: ${r.evidenceQuality} (${r.evidenceQualityReasons.join('; ')}). Data coverage: ${r.dataCompleteness}. Freshness: ${r.freshness.label}.` : '', r?.modelReliability ?? ''].filter(Boolean),
        bullets: [...(r?.disagreements ?? []), ...(r?.limitations ?? []).filter((l) => l.severity !== 'info').map((l) => `[${l.engine}] ${l.message}`), ...(r?.missing ?? [])],
        sources: ['Decision Intelligence'],
      };
    }
    case 'technical': {
      return { ...base, title: `Technical view: ${name}`, paragraphs: [...note, tech.summary], bullets: tech.evidence.map((e) => `${e.direction.toUpperCase()} · ${e.claim}`), sources: ['Technical Intelligence'] };
    }
    case 'economic':
      return { ...base, title: 'Economic context', paragraphs: [planned('economic'), 'Meanwhile, macro headlines in the news dataset are classified and shown below.'], bullets: news.details.macroStories.slice(0, 8).map((s) => `${formatDate(s.firstReportedAt)} · ${s.eventType} · ${s.sentiment.label}: "${s.headline}"`), sources: ['News Intelligence'] };
    case 'fundamentals':
      return { ...base, title: 'Fundamentals', paragraphs: [planned('fundamental'), 'APEX will not estimate fundamentals it does not have data for.'] };
    case 'analogues':
      return { ...base, title: 'Historical analogues', paragraphs: [planned('pattern'), 'Until then, the Market engine reports the current volatility percentile and regime flags relative to the asset’s own history.'] };
    case 'help':
      return { ...base, title: 'What I can answer', paragraphs: ['Answers are assembled deterministically from the analytical engines for the current as-of date. Try:'], bullets: [...EXAMPLE_QUESTIONS] };
    case 'assessment':
    default: {
      return {
        ...base,
        title: `Assessment: ${name}`,
        paragraphs: [...note, r ? `${r.biasLabel}. ${r.conclusion}` : 'No assessment available.', 'This is a research assessment of the available evidence — not a forecast with known accuracy, and not investment advice.'],
        bullets: [...(r?.supporting.slice(0, 4).map((e) => `For: ${e.claim}`) ?? []), ...(r?.conflicting.slice(0, 4).map((e) => `Against: ${e.claim}`) ?? [])],
        sources: ['Decision Intelligence'],
        followUps: [`Which parts of the ${symbol} analysis are uncertain?`, `What are the biggest risks facing ${symbol}?`],
      };
    }
  }
}

function peersOf(app: ApexApplication, symbol: string | undefined): string[] {
  if (!symbol) return [];
  const sector = app.asset(symbol)?.sector;
  const peers = [...app.data.assets.values()].filter((a) => a.sector === sector && app.data.prices.has(a.symbol)).map((a) => a.symbol);
  return peers.length ? [symbol, ...peers.filter((p) => p !== symbol)] : [symbol];
}
