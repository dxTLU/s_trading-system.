import type { ApexApplication } from '../core/application';
import type { EngineResult, PriceBar } from '../core/types';
import type { MarketDetails } from '../engines/market';
import type { NewsDetails } from '../engines/news';
import type { RiskDetails } from '../engines/risk';
import type { TechnicalDetails } from '../engines/technical';
import type { EconomicDetails } from '../engines/economic';
import type { FundamentalDetails } from '../engines/fundamental';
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
  'How does inflation affect DBND?',
  'What do the fundamentals of BRPT look like?',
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
      const noFund: string[] = [];
      const rows = syms.map((s) => {
        const sn = ov.snapshots.find((x) => x.symbol === s);
        const run = app.analyse(s);
        const risk = run?.results.get('risk') as EngineResult<RiskDetails> | undefined;
        const fund = run?.results.get('fundamental') as EngineResult<FundamentalDetails> | undefined;
        const fm = fund?.status === 'ok' ? fund.details.metrics : null;
        if (!fm) noFund.push(`${s} (${fund?.status ?? 'not run'})`);
        return [
          s,
          sn ? fmtPct(sn.returns.d21) : '—',
          sn ? fmtPct(sn.returns.d63) : '—',
          sn?.trend ?? '—',
          sn ? fmtPct(sn.vol21, 0, false) : '—',
          risk?.status === 'ok' ? fmtPct(risk.details.maxDrawdown1y, 0, false) : '—',
          fm?.revenueGrowth != null ? fmtPct(fm.revenueGrowth, 1) : '—',
          fm?.operatingMargin != null ? fmtPct(fm.operatingMargin, 1, false) : '—',
          fm ? (fm.pe !== null ? fm.pe.toFixed(1) : 'n/m') : '—',
          fund?.status === 'ok' && fund.details.piotroski ? `${fund.details.piotroski.score}/${fund.details.piotroski.tested}` : '—',
          run?.report?.biasLabel ?? '—',
        ];
      });
      return {
        ...base,
        title: `Comparison: ${syms.join(' vs ')}`,
        paragraphs: [
          ...note,
          q.symbols.length < 2 ? `Peers are taken from the same sector as ${symbol}.` : '',
          noFund.length ? `No fundamentals for ${noFund.join(', ')}.` : 'Fundamentals use trailing-twelve-month figures filed by the as-of date and the as-of price.',
        ].filter(Boolean),
        table: { headers: ['Asset', '21d', '63d', 'Trend', 'Vol (21d ann.)', 'Max DD 1y', 'Rev. growth', 'Op. margin', 'P/E', 'F-score', 'Assessment'], rows },
        sources: ['Market Intelligence', 'Risk Intelligence', 'Fundamental Intelligence', 'Decision Intelligence'],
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
  const eco = run.results.get('economic') as EngineResult<EconomicDetails> | undefined;
  const fund = run.results.get('fundamental') as EngineResult<FundamentalDetails> | undefined;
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
      const fundRisks = fund?.status === 'ok' ? fund.evidence.filter((e) => e.direction === 'bearish').map((e) => `Fundamental: ${e.claim}`) : [];
      const fundNote = fund?.status === 'ok' ? (fundRisks.length ? [] : ['No fundamental red flags were found by the screening thresholds.']) : [`Balance-sheet risks are not assessed: ${fund?.summary ?? 'no fundamental data.'}`];
      const macroRisks = eco?.status === 'ok' ? eco.evidence.filter((e) => e.direction === 'bearish').map((e) => `Macro: ${e.claim}`) : [];
      return { ...base, title: `Risks: ${name}`, paragraphs: [...note, ...fundNote], bullets: [...bullets, ...fundRisks, ...macroRisks], sources: ['Risk Intelligence', 'Fundamental Intelligence', 'Economic Intelligence', 'Decision Intelligence'] };
    }
    case 'uncertainty': {
      return {
        ...base,
        title: `Uncertainty in the ${symbol} analysis`,
        paragraphs: [...note, r ? `Evidence quality: ${r.evidenceQuality} (${r.evidenceQualityReasons.join('; ')}). Data coverage: ${r.dataCompleteness}. Freshness: ${r.freshness.label}.` : '', r?.modelReliability ?? ''].filter(Boolean),
        bullets: [...(r?.disagreements ?? []), ...(r?.limitations ?? []).filter((l) => l.severity !== 'info').map((l) => `[${l.engine}] ${l.message}`), ...(r?.missing ?? []), ...(r?.notBuilt ?? [])],
        sources: ['Decision Intelligence'],
      };
    }
    case 'technical': {
      return { ...base, title: `Technical view: ${name}`, paragraphs: [...note, tech.summary], bullets: tech.evidence.map((e) => `${e.direction.toUpperCase()} · ${e.claim}`), sources: ['Technical Intelligence'] };
    }
    case 'economic': {
      if (!eco || eco.status !== 'ok')
        return { ...base, title: 'Economic context', paragraphs: [...note, eco?.summary ?? 'Economic Intelligence did not run.', 'Import macro series in the Data Center to enable this answer. Macro headlines from the news dataset are listed below.'], bullets: news.details.macroStories.slice(0, 8).map((s) => `${formatDate(s.firstReportedAt)} · ${s.eventType} · ${s.sentiment.label}: "${s.headline}"`), sources: ['News Intelligence'] };
      const d = eco.details;
      const sens = d.sensitivities.filter((x) => x.reportable).slice(0, 6);
      return {
        ...base,
        title: `Economic context for ${name}`,
        paragraphs: [
          ...note,
          `Regime: ${d.regime.label} (${d.regime.confidence} confidence). ${d.regime.explanation}`,
          d.policy.rate !== null ? `Policy rate ${d.policy.rate.toFixed(2)}%, stance ${d.policy.stance}${d.policy.realRate !== null ? `, real rate ${d.policy.realRate.toFixed(2)} pp` : ''}${d.policy.curve !== null ? `, 10Y−2Y ${d.policy.curve.toFixed(2)} pp` : ''}.` : 'No policy-rate series available.',
          `How ${symbol} has moved on release days (log return per 1σ surprise; in-sample, not a forecast):`,
        ],
        bullets: [...sens.map((x) => `${x.name}: ${fmtPct(x.beta, 2)} per 1σ (t=${x.tStat.toFixed(1)}, n=${x.n}${x.smallSample ? ', small sample' : ''})${Math.abs(x.tStat) >= 2 ? '' : ' — not statistically clear'}`), ...eco.evidence.filter((e) => e.direction !== 'neutral').map((e) => `${e.direction.toUpperCase()} · ${e.claim}`)],
        table: {
          headers: ['Indicator', 'Latest', 'Released', 'Trend', 'Surprise'],
          rows: d.indicators.map((i) => [i.id, `${i.latest.value} ${i.unit}`, formatDate(i.latest.releasedAt), i.trend ?? '—', i.surpriseZ === null ? '—' : `${i.surpriseZ.toFixed(1)}σ`]),
        },
        sources: ['Economic Intelligence'],
        followUps: [`What are the biggest risks facing ${symbol}?`],
      };
    }
    case 'fundamentals': {
      if (!fund || fund.status !== 'ok' || !fund.details.metrics)
        return { ...base, title: `Fundamentals: ${name}`, paragraphs: [...note, fund?.summary ?? 'Fundamental Intelligence did not run.', ...(fund?.limitations ?? []).map((l) => l.message), 'APEX does not estimate fundamentals it has no filings for.'] };
      const m = fund.details.metrics;
      const pct = (v: number | null, signed = true) => (v === null ? '—' : fmtPct(v, 1, signed));
      return {
        ...base,
        title: `Fundamentals: ${name}`,
        paragraphs: [...note, fund.summary, `Figures filed by ${formatDate(m.filedAt)}; valuation at the ${m.priceAt ? formatDate(m.priceAt) : 'as-of'} close.`],
        bullets: fund.evidence.map((e) => `${e.direction.toUpperCase()} · ${e.claim}`),
        table: {
          headers: ['Metric', 'Value'],
          rows: [
            ['Revenue growth', pct(m.revenueGrowth)],
            ['Operating margin (Δ y/y)', `${pct(m.operatingMargin, false)} (${m.operatingMarginChange === null ? '—' : `${(m.operatingMarginChange * 100).toFixed(1)} pp`})`],
            ['ROE', pct(m.roe, false)],
            ['FCF margin', pct(m.fcfMargin)],
            ['Net debt / EBIT', m.netDebtToEbit === null ? '—' : `${m.netDebtToEbit.toFixed(1)}×`],
            ['P/E · P/S', `${m.pe === null ? 'n/m' : m.pe.toFixed(1)} · ${m.ps === null ? '—' : m.ps.toFixed(2)}`],
            ['Piotroski', fund.details.piotroski ? `${fund.details.piotroski.score}/${fund.details.piotroski.tested}` : '—'],
          ],
        },
        sources: ['Fundamental Intelligence'],
        followUps: [`Compare ${symbol} with its peers`],
      };
    }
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
