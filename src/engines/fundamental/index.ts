/**
 * Fundamental Intelligence engine (module 6). Uses only statements filed by the
 * as-of time (with any restatement known by then) and the as-of price.
 * Thresholds below are conventional screening levels, stated in every claim;
 * they are judgement calls, not fitted parameters.
 */
import type { Engine } from '../../core/engine';
import { ResultBuilder } from '../../core/engine';
import type { AnalysisContext, AssetInfo, FinancialStatement } from '../../core/types';
import { DAY_MS, formatDate } from '../../utils/time';
import {
  comparePeers,
  computeMetrics,
  peerValues,
  piotroski,
  symbolStatements,
  type FundamentalMetrics,
  type PeerComparison,
  type PeerRow,
  type PiotroskiResult,
} from './analysis';

export * from './analysis';

export interface FundamentalDetails {
  metrics: FundamentalMetrics | null;
  piotroski: PiotroskiResult | null;
  peers: PeerComparison | null;
  /** Latest known version of each of this symbol's statements, oldest first. */
  statements: FinancialStatement[];
  financials: boolean;
}

/** Filings older than this (period end to as-of) are flagged as stale. */
export const STALE_DAYS = 135;

const pct = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`;
const groupPhrase = (p: PeerComparison) => (p.group === 'all equities' ? 'all equities with filings' : `${p.groupName} ${p.group} peers`);
const isFinancials = (a?: AssetInfo) => /financ|bank|insur/i.test(`${a?.sector ?? ''} ${a?.industry ?? ''}`);

/** Metrics and peer rows for every symbol with filings known at `asOf`. */
export function fundamentalUniverse(ctx: Pick<AnalysisContext, 'fundamentals' | 'universe' | 'assets' | 'asOf'>): Map<string, { metrics: FundamentalMetrics; piotroski: PiotroskiResult; row: PeerRow }> {
  const out = new Map<string, { metrics: FundamentalMetrics; piotroski: PiotroskiResult; row: PeerRow }>();
  const symbols = [...new Set(ctx.fundamentals.map((s) => s.symbol))];
  for (const sym of symbols) {
    const asset = ctx.assets.get(sym);
    if (asset && asset.assetClass !== 'equity') continue;
    const m = computeMetrics(sym, ctx.fundamentals, ctx.universe.get(sym), ctx.asOf);
    if (!m) continue;
    const f = piotroski(m);
    const fin = isFinancials(asset);
    const row: PeerRow = { symbol: sym, financials: fin, values: peerValues(m, f, fin) };
    if (asset?.name) row.name = asset.name;
    out.set(sym, { metrics: m, piotroski: f, row });
  }
  return out;
}

export const fundamentalEngine: Engine<FundamentalDetails> = {
  id: 'fundamental',
  name: 'Fundamental Intelligence',
  version: '1.0.0',
  dependsOn: [],
  run(ctx: AnalysisContext) {
    const b = new ResultBuilder<FundamentalDetails>('fundamental', ctx);
    const sym = ctx.symbol;
    const fin = isFinancials(ctx.asset);
    const { quarters, annuals } = symbolStatements(ctx.fundamentals, sym);
    const statements = [...quarters, ...annuals].sort((a, c) => a.periodEnd - c.periodEnd);
    const empty: FundamentalDetails = { metrics: null, piotroski: null, peers: null, statements, financials: fin };

    if (ctx.asset && ctx.asset.assetClass !== 'equity') {
      b.limit('info', `${sym} is classified as ${ctx.asset.assetClass}; company fundamentals do not apply.`);
      return b.build('not-applicable', `Not applicable to ${ctx.asset.assetClass} assets.`, empty);
    }
    if (!statements.length) {
      b.limit('warning', `No financial statements for ${sym} filed by the as-of date. Import fundamentals (Data Center) to enable this module.`);
      return b.build('insufficient-data', 'No financial statements available as of this date.', empty);
    }
    const universe = fundamentalUniverse(ctx);
    const own = universe.get(sym);
    if (!own) {
      b.limit('warning', `${statements.length} statement(s) found, but neither four contiguous quarters nor an annual report are available to form a trailing year.`);
      return b.build('insufficient-data', 'Not enough filings to form a trailing twelve months.', empty);
    }
    const m = own.metrics;
    const f = own.piotroski;
    const peers = comparePeers(
      sym,
      [...universe.values()].map((u) => u.row),
      { ...(ctx.asset?.industry ? { industry: ctx.asset.industry } : {}), ...(ctx.asset?.sector ? { sector: ctx.asset.sector } : {}) },
      (r) => {
        const a = ctx.assets.get(r.symbol);
        return { ...(a?.industry ? { industry: a.industry } : {}), ...(a?.sector ? { sector: a.sector } : {}) };
      },
    );
    const at = m.filedAt;
    const basis = m.basis === 'ttm' ? `TTM to ${m.periods[m.periods.length - 1]}` : `FY ${m.periods[0]}`;
    const fl = m.current.flows;

    // Growth
    if (m.revenueGrowth !== null) {
      if (m.revenueGrowth > 0.1) b.add({ claim: `Revenue grew ${pct(m.revenueGrowth)} year on year (${basis}), above the 10% threshold.`, direction: 'bullish', strength: 0.35, method: 'Trailing revenue growth', observedAt: at, values: { growth: m.revenueGrowth } });
      else if (m.revenueGrowth < -0.05) b.add({ claim: `Revenue fell ${pct(-m.revenueGrowth)} year on year (${basis}).`, direction: 'bearish', strength: 0.35, method: 'Trailing revenue growth', observedAt: at, values: { growth: m.revenueGrowth } });
      else b.add({ claim: `Revenue growth of ${pct(m.revenueGrowth)} year on year (${basis}) is unremarkable.`, direction: 'neutral', strength: 0.1, method: 'Trailing revenue growth', observedAt: at });
    }
    // Margins
    if (m.operatingMarginChange !== null && m.operatingMargin !== null) {
      const ch = m.operatingMarginChange;
      if (Math.abs(ch) >= 0.02)
        b.add({
          claim: `Operating margin ${ch > 0 ? 'expanded' : 'contracted'} ${(Math.abs(ch) * 100).toFixed(1)} pp to ${pct(m.operatingMargin)} versus the prior year.`,
          direction: ch > 0 ? 'bullish' : 'bearish',
          strength: 0.3,
          method: 'Operating margin change (trailing year vs prior year)',
          observedAt: at,
          values: { margin: m.operatingMargin, change: ch },
        });
    }
    // Profitability
    if (fl.netIncome !== null && fl.netIncome < 0) b.add({ claim: `Loss-making: trailing net income ${fl.netIncome.toFixed(0)} (${basis}).`, direction: 'bearish', strength: 0.3, method: 'Trailing net income', observedAt: at });
    else if (m.roe !== null && m.roe > 0.15) b.add({ claim: `Return on equity ${pct(m.roe)} exceeds 15%.`, direction: 'bullish', strength: 0.25, method: 'ROE (net income / average equity)', observedAt: at, values: { roe: m.roe } });
    // Cash
    if (m.cashRunwayYears !== null && m.cashRunwayYears < 2 && !fin) b.add({ claim: `Free cash flow is negative; cash covers about ${m.cashRunwayYears.toFixed(1)} years at the trailing burn rate (funding may be needed).`, direction: 'bearish', strength: 0.35, method: 'Cash runway (cash / −FCF)', observedAt: at, values: { years: m.cashRunwayYears } });
    if (m.cashConversion !== null && m.cashConversion < 0.7 && !fin) b.add({ claim: `Operating cash flow is only ${pct(m.cashConversion, 0)} of net income — earnings are not fully backed by cash.`, direction: 'bearish', strength: 0.2, method: 'Cash conversion (CFO / net income)', observedAt: at, values: { conversion: m.cashConversion } });
    // Balance sheet (not meaningful for banks and insurers)
    if (!fin) {
      const stretched = (m.netDebtToEbit !== null && m.netDebtToEbit > 4) || (m.interestCoverage !== null && m.interestCoverage < 2);
      if (stretched)
        b.add({
          claim: `Leverage is high: ${m.netDebtToEbit !== null ? `net debt ${m.netDebtToEbit.toFixed(1)}× EBIT` : ''}${m.netDebtToEbit !== null && m.interestCoverage !== null ? ', ' : ''}${m.interestCoverage !== null ? `interest cover ${m.interestCoverage.toFixed(1)}×` : ''} (thresholds: >4× net debt/EBIT or <2× cover).`,
          direction: 'bearish',
          strength: 0.35,
          method: 'Leverage (net debt / EBIT, EBIT / interest)',
          observedAt: at,
          values: { netDebtToEbit: m.netDebtToEbit ?? NaN, interestCoverage: m.interestCoverage ?? NaN },
        });
      else if (m.netDebt !== null && m.netDebt < 0) b.add({ claim: `Net cash balance sheet (cash exceeds debt by ${(-m.netDebt).toFixed(0)}).`, direction: 'bullish', strength: 0.15, method: 'Net debt', observedAt: at });
      if (m.currentRatio !== null && m.currentRatio < 1) b.add({ claim: `Current ratio ${m.currentRatio.toFixed(2)} is below 1 (short-term liabilities exceed short-term assets).`, direction: 'bearish', strength: 0.2, method: 'Current ratio', observedAt: at });
    }
    // Piotroski
    if (f.tested >= 7) {
      if (f.score / f.tested >= 7 / 9) b.add({ claim: `Piotroski F-score ${f.score}/${f.tested}: broad improvement in profitability, funding and efficiency.`, direction: 'bullish', strength: 0.3, method: 'Piotroski F-score', observedAt: at, values: { score: f.score, tested: f.tested } });
      else if (f.score / f.tested <= 2 / 9) b.add({ claim: `Piotroski F-score ${f.score}/${f.tested}: broad deterioration.`, direction: 'bearish', strength: 0.3, method: 'Piotroski F-score', observedAt: at, values: { score: f.score, tested: f.tested } });
      else b.add({ claim: `Piotroski F-score ${f.score}/${f.tested} (middle of the range).`, direction: 'neutral', strength: 0.1, method: 'Piotroski F-score', observedAt: at });
    }
    // Dilution
    if (m.shareChange !== null && m.shareChange > 0.05) b.add({ claim: `Share count rose ${pct(m.shareChange)} in a year (dilution).`, direction: 'bearish', strength: 0.2, method: 'Share count change', observedAt: at });
    // Restatements
    if (m.recentRestatements > 0) {
      b.add({ claim: `${m.recentRestatements} earlier period(s) restated in the last 12 months — reported figures were revised.`, direction: 'bearish', strength: 0.25, method: 'Restatement detection (multiple filings per period)', observedAt: at });
      b.limit('warning', 'Restated figures are used from their filing date onward; analyses before that date used the original numbers, as investors would have.');
    }
    // Valuation relative to peers (weak on its own: cheap can stay cheap)
    if (peers && peers.composites.value !== null) {
      const v = peers.composites.value;
      const describe = `P/E ${m.pe !== null ? m.pe.toFixed(1) : 'n/m'}, P/S ${m.ps !== null ? m.ps.toFixed(2) : 'n/a'}${!fin && m.fcfYield !== null ? `, FCF yield ${pct(m.fcfYield)}` : ''}`;
      if (v >= 80) b.add({ claim: `Valuation is in the cheapest fifth versus ${groupPhrase(peers)} (${describe}; value percentile ${v.toFixed(0)}).`, direction: 'bullish', strength: 0.2, method: 'Peer valuation percentile', values: { percentile: v } });
      else if (v <= 20) b.add({ claim: `Valuation is in the most expensive fifth versus ${groupPhrase(peers)} (${describe}; value percentile ${v.toFixed(0)}).`, direction: 'bearish', strength: 0.2, method: 'Peer valuation percentile', values: { percentile: v } });
      else b.add({ claim: `Valuation is mid-range versus ${groupPhrase(peers)} (${describe}; value percentile ${v.toFixed(0)}).`, direction: 'neutral', strength: 0.1, method: 'Peer valuation percentile' });
    }

    // Limitations
    if (m.daysSincePeriodEnd > STALE_DAYS) b.limit('warning', `Latest period ended ${formatDate(m.periodEnd)} (${Math.round(m.daysSincePeriodEnd)} days before the as-of date); a newer filing may be missing.`);
    if (m.estimatedFilings) b.limit('warning', `${m.estimatedFilings} statement(s) had no filing date; it was estimated at import, so point-in-time timing is approximate.`);
    if (fin) b.limit('info', 'Financials: leverage, liquidity, free-cash-flow and EV metrics are not meaningful for banks and insurers and are excluded.');
    if (peers?.smallGroup) b.limit('info', `Peer group "${peers.groupName}" has only ${peers.peers.length} members; percentiles are coarse.`);
    if (peers && peers.group === 'all equities') b.limit('info', 'Fewer than four peers share this industry or sector, so percentiles compare against all equities with filings.');
    for (const note of m.notes) b.limit('info', note);
    if (m.priceAt !== null && ctx.asOf - m.priceAt > 7 * DAY_MS) b.limit('warning', `Valuation uses a price from ${formatDate(m.priceAt)}, more than a week before the as-of date.`);
    b.limit('info', 'Thresholds (10% growth, 2 pp margin change, 15% ROE, 4× net debt/EBIT, ...) are conventional screening levels, not fitted or validated parameters.');

    const parts = [
      m.revenueGrowth !== null ? `revenue ${m.revenueGrowth >= 0 ? '+' : ''}${pct(m.revenueGrowth)}` : null,
      m.operatingMargin !== null ? `op. margin ${pct(m.operatingMargin)}` : null,
      m.pe !== null ? `P/E ${m.pe.toFixed(1)}` : fl.netIncome !== null && fl.netIncome < 0 ? 'loss-making' : null,
      f.tested ? `F-score ${f.score}/${f.tested}` : null,
    ].filter(Boolean);
    return b.build('ok', `${basis}: ${parts.join(', ')}.`, { metrics: m, piotroski: f, peers, statements, financials: fin });
  },
};
