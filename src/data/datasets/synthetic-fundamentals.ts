/**
 * SYNTHETIC quarterly financial statements for the fictional demo companies.
 * Figures are in millions (shares in millions, EPS in currency units). Each
 * company has a deliberately different profile (high growth, margin compression,
 * cyclical and leveraged, bank, cash-burning biotech, steady staples) so the
 * fundamental engine has something to distinguish.
 */
import type { FinancialStatement, Provenance } from '../../core/types';
import { gaussian } from '../../utils/prng';
import { hashString } from '../../utils/ids';
import { DAY_MS } from '../../utils/time';

export interface FundProfile {
  symbol: string;
  rev0: number;
  growth: number;
  /** Growth sensitivity to the macro growth factor. */
  cyc: number;
  noise: number;
  gm: number | null;
  om: number;
  omDrift: number;
  capexPct: number;
  conv: number;
  debt0: number;
  cash0: number;
  /** Operating assets per unit of annual revenue (banks: per unit of annual net revenue). */
  assetsPerRev: number;
  rate: number;
  payout: number;
  dilution: number;
  /** Valuation used once to size the share count: P/E, or P/S for loss-makers. */
  target: { pe?: number; ps?: number };
  bank?: boolean;
  currentLiabPerRev: number;
}

export const PROFILES: FundProfile[] = [
  { symbol: 'NWSC', rev0: 4000, growth: 0.035, cyc: 0.03, noise: 0.02, gm: 0.56, om: 0.3, omDrift: 0.001, capexPct: 0.12, conv: 1.15, debt0: 6000, cash0: 9000, assetsPerRev: 1.6, rate: 0.04, payout: 0.1, dilution: 0, target: { pe: 28 }, currentLiabPerRev: 0.5 },
  { symbol: 'QBIT', rev0: 1500, growth: 0.03, cyc: 0.015, noise: 0.015, gm: 0.78, om: 0.24, omDrift: -0.004, capexPct: 0.03, conv: 1.3, debt0: 2000, cash0: 3000, assetsPerRev: 1.2, rate: 0.045, payout: 0, dilution: 0.004, target: { pe: 34 }, currentLiabPerRev: 0.8 },
  { symbol: 'HLEN', rev0: 12000, growth: 0.004, cyc: 0.04, noise: 0.03, gm: 0.34, om: 0.14, omDrift: 0, capexPct: 0.1, conv: 1.4, debt0: 15000, cash0: 4000, assetsPerRev: 1.1, rate: 0.045, payout: 0.5, dilution: 0, target: { pe: 11 }, currentLiabPerRev: 0.45 },
  { symbol: 'BRPT', rev0: 2500, growth: -0.002, cyc: 0.07, noise: 0.04, gm: 0.4, om: 0.12, omDrift: -0.003, capexPct: 0.25, conv: 1.6, debt0: 9000, cash0: 600, assetsPerRev: 1.2, rate: 0.075, payout: 0, dilution: 0, target: { pe: 9 }, currentLiabPerRev: 0.95 },
  { symbol: 'CVBK', rev0: 900, growth: 0.01, cyc: 0.02, noise: 0.015, gm: null, om: 0.36, omDrift: 0, capexPct: 0.02, conv: 1.05, debt0: 18000, cash0: 4000, assetsPerRev: 25, rate: 0.03, payout: 0.35, dilution: 0, target: { pe: 10 }, bank: true, currentLiabPerRev: 0 },
  { symbol: 'MRDX', rev0: 60, growth: 0.06, cyc: 0, noise: 0.15, gm: 0.85, om: -1.3, omDrift: 0.03, capexPct: 0.1, conv: 0.9, debt0: 300, cash0: 1800, assetsPerRev: 6, rate: 0.06, payout: 0, dilution: 0.02, target: { ps: 22 }, currentLiabPerRev: 1.2 },
  { symbol: 'LTFD', rev0: 3000, growth: 0.008, cyc: 0.005, noise: 0.01, gm: 0.33, om: 0.13, omDrift: 0, capexPct: 0.04, conv: 1.2, debt0: 5000, cash0: 600, assetsPerRev: 1.4, rate: 0.045, payout: 0.6, dilution: -0.002, target: { pe: 20 }, currentLiabPerRev: 0.55 },
];

export interface QuarterFacts {
  statement: FinancialStatement;
  revYoY: number | null;
  omYoY: number | null;
}

const quarterEnds = (fromYear: number, endTime: number) => {
  const out: number[] = [];
  for (let y = fromYear; ; y++) {
    for (const m of [2, 5, 8, 11]) {
      const t = Date.UTC(y, m + 1, 0); // last day of month
      if (t > endTime) return out;
      out.push(t);
    }
  }
};

function weekdayAt(t: number): number {
  let x = t;
  while ([0, 6].includes(new Date(x).getUTCDay())) x += DAY_MS;
  return x;
}

/**
 * Generate statements. `macroGrowthAt(t)` returns the latent growth factor for the
 * quarter; `priceAt(symbol, t)` the price used once to calibrate share counts.
 */
export function generateFundamentals(
  rand: () => number,
  fromYear: number,
  endTime: number,
  calibrateAt: number,
  macroGrowthAt: (t: number) => number,
  priceAt: (symbol: string) => number,
  provenance: Provenance,
): Map<string, QuarterFacts[]> {
  const n = () => gaussian(rand);
  const out = new Map<string, QuarterFacts[]>();
  const ends = quarterEnds(fromYear, endTime);
  for (const p of PROFILES) {
    const rows: { end: number; rev: number; gp?: number; ebit: number; interest: number; pretax: number; tax: number; ni: number; ocf: number; capex: number; div: number; cash: number; debt: number; assets: number; liab: number; ca?: number; cl?: number; sharesMult: number; bank: boolean }[] = [];
    let rev = p.rev0;
    let cash = p.cash0;
    let debt = p.debt0;
    let sharesMult = 1;
    ends.forEach((end, q) => {
      rev = Math.max(1, rev * (1 + p.growth * Math.exp(-q / 40) + p.cyc * macroGrowthAt(end) + p.noise * n()));
      const omNow = p.om + p.omDrift * q + 0.012 * n() + (p.cyc > 0.03 ? 0.03 * macroGrowthAt(end) : 0);
      const ebit = rev * omNow;
      // A bank's revenue is already net of interest expense.
      const interest = p.bank ? 0 : (debt * p.rate) / 4;
      const pretax = ebit - interest + (cash * 0.01) / 4;
      const tax = Math.max(0, pretax * 0.21);
      const ni = pretax - tax;
      const capex = rev * p.capexPct * (1 + 0.1 * n());
      const ocf = ni * (ni > 0 ? p.conv : 1) + rev * p.capexPct * 0.7 + 0.03 * rev * n();
      const div = Math.max(0, ni * p.payout);
      cash += ocf - capex - div;
      if (p.dilution > 0 && cash < p.cash0 * 0.5) {
        const raise = p.cash0 * 0.4;
        cash += raise;
        sharesMult *= 1 + p.dilution * 4;
      } else sharesMult *= 1 + p.dilution;
      if (cash < 0) {
        debt += -cash + 200;
        cash = 200;
      }
      const assets = rev * 4 * p.assetsPerRev + cash;
      // Banks: ~10% equity funding, deposits and other liabilities make up the rest.
      const liab = p.bank ? assets * 0.9 : debt + rev * 0.9;
      const row: (typeof rows)[number] = { end, rev, ebit, interest, pretax, tax, ni, ocf, capex, div, cash, debt, assets: Math.max(assets, liab * 1.05), liab, sharesMult, bank: !!p.bank };
      if (p.gm !== null) row.gp = rev * p.gm * (1 + 0.01 * n());
      if (!p.bank) {
        row.ca = cash + rev * 0.7;
        row.cl = rev * p.currentLiabPerRev + debt * 0.05;
      }
      rows.push(row);
    });

    // Size the share count once so the valuation is plausible at `calibrateAt`.
    const before = rows.filter((r) => r.end + 40 * DAY_MS <= calibrateAt).slice(-4);
    const ttmNi = before.reduce((a, r) => a + r.ni, 0);
    const ttmRev = before.reduce((a, r) => a + r.rev, 0);
    const lastMult = before[before.length - 1]?.sharesMult ?? 1;
    const price = priceAt(p.symbol);
    const mcap = p.target.pe && ttmNi > 0 ? p.target.pe * ttmNi : (p.target.ps ?? 3) * Math.max(ttmRev, 1);
    const shares0 = mcap / price / lastMult;

    const facts: QuarterFacts[] = [];
    rows.forEach((r, i) => {
      const filedAt = weekdayAt(r.end + (26 + Math.floor(rand() * 14)) * DAY_MS) + 11.5 * 3_600_000;
      if (filedAt > endTime) return;
      const shares = shares0 * r.sharesMult;
      const d = new Date(r.end);
      const fq = `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
      const st: FinancialStatement = {
        id: '',
        symbol: p.symbol,
        periodType: 'quarter',
        fiscalPeriod: fq,
        periodEnd: r.end,
        filedAt,
        currency: 'DEMO',
        revenue: round(r.rev),
        operatingIncome: round(r.ebit),
        pretaxIncome: round(r.pretax),
        incomeTax: round(r.tax),
        netIncome: round(r.ni),
        eps: Math.round((r.ni / shares) * 1000) / 1000,
        operatingCashFlow: round(r.ocf),
        capex: round(r.capex),
        dividendsPaid: round(r.div),
        totalAssets: round(r.assets),
        totalLiabilities: round(r.liab),
        totalEquity: round(r.assets - r.liab),
        cash: round(r.cash),
        totalDebt: round(r.debt),
        sharesOutstanding: round(shares),
        provenance,
      };
      if (r.gp !== undefined) st.grossProfit = round(r.gp);
      if (!r.bank) st.interestExpense = round(r.interest);
      if (r.ca !== undefined && r.cl !== undefined) {
        st.currentAssets = round(r.ca);
        st.currentLiabilities = round(r.cl);
      }
      st.id = `fs_${hashString(`${st.symbol}|quarter|${st.periodEnd}|${st.filedAt}`)}`;
      const ya = rows[i - 4];
      facts.push({
        statement: st,
        revYoY: ya ? r.rev / ya.rev - 1 : null,
        omYoY: ya ? r.ebit / r.rev - ya.ebit / ya.rev : null,
      });
    });
    out.set(p.symbol, facts);
  }
  return out;
}

/** A restatement: a later filing of an earlier period with revised figures. */
export function restate(st: FinancialStatement, filedAt: number, factor: number): FinancialStatement {
  const r: FinancialStatement = {
    ...st,
    filedAt,
    revenue: round((st.revenue ?? 0) * factor),
    netIncome: round((st.netIncome ?? 0) * factor),
    operatingIncome: round((st.operatingIncome ?? 0) * factor),
  };
  r.id = `fs_${hashString(`${r.symbol}|quarter|${r.periodEnd}|${r.filedAt}`)}`;
  return r;
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}
