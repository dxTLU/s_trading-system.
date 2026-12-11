import type { EconomicCategory, Frequency } from '../../core/types';

/**
 * Known indicators and how APEX interprets them. Imported series may use any code;
 * codes (or aliases) found here get a category, a unit and a role in the macro
 * composites. Unknown series are stored and charted but not interpreted.
 */
export interface IndicatorSpec {
  id: string;
  aliases: string[];
  name: string;
  category: EconomicCategory;
  unit: string;
  frequency: Frequency;
  /** Contribution sign to the growth composite (higher value = stronger growth). 0 = not used. */
  growth: number;
  /** Contribution sign to the inflation composite. 0 = not used. */
  inflation: number;
  /** Neutral level, if the indicator has one (e.g. PMI 50). */
  neutral?: number;
}

export const CATALOGUE: IndicatorSpec[] = [
  { id: 'CPI_YOY', aliases: ['CPI', 'INFLATION', 'CPI_YY', 'HEADLINE_CPI'], name: 'Consumer prices (y/y)', category: 'inflation', unit: '%', frequency: 'monthly', growth: 0, inflation: 1 },
  { id: 'CORE_CPI_YOY', aliases: ['CORE_CPI', 'CORE_INFLATION'], name: 'Core consumer prices (y/y)', category: 'inflation', unit: '%', frequency: 'monthly', growth: 0, inflation: 1 },
  { id: 'PPI_YOY', aliases: ['PPI'], name: 'Producer prices (y/y)', category: 'inflation', unit: '%', frequency: 'monthly', growth: 0, inflation: 0.5 },
  { id: 'POLICY_RATE', aliases: ['FED_FUNDS', 'BANK_RATE', 'POLICY', 'INTEREST_RATE', 'CENTRAL_BANK_RATE'], name: 'Central bank policy rate', category: 'rates', unit: '%', frequency: 'irregular', growth: 0, inflation: 0 },
  { id: 'YIELD_10Y', aliases: ['10Y', 'GOV_10Y', 'BOND_10Y'], name: '10-year government yield', category: 'rates', unit: '%', frequency: 'daily', growth: 0, inflation: 0 },
  { id: 'YIELD_2Y', aliases: ['2Y', 'GOV_2Y', 'BOND_2Y'], name: '2-year government yield', category: 'rates', unit: '%', frequency: 'daily', growth: 0, inflation: 0 },
  { id: 'GDP_QOQ_SAAR', aliases: ['GDP', 'GDP_QOQ', 'GDP_GROWTH'], name: 'GDP growth (q/q annualised)', category: 'growth', unit: '%', frequency: 'quarterly', growth: 1, inflation: 0 },
  { id: 'GDP_YOY', aliases: ['GDP_YY'], name: 'GDP growth (y/y)', category: 'growth', unit: '%', frequency: 'quarterly', growth: 1, inflation: 0 },
  { id: 'UNEMPLOYMENT', aliases: ['UNEMPLOYMENT_RATE', 'UNRATE', 'JOBLESS_RATE'], name: 'Unemployment rate', category: 'labour', unit: '%', frequency: 'monthly', growth: -1, inflation: 0 },
  { id: 'PAYROLLS', aliases: ['NFP', 'NONFARM_PAYROLLS', 'EMPLOYMENT_CHANGE', 'JOBS'], name: 'Employment change', category: 'labour', unit: 'k', frequency: 'monthly', growth: 1, inflation: 0 },
  { id: 'PMI_MFG', aliases: ['PMI', 'ISM_MFG', 'MANUFACTURING_PMI'], name: 'Manufacturing PMI', category: 'manufacturing', unit: 'index', frequency: 'monthly', growth: 1, inflation: 0, neutral: 50 },
  { id: 'PMI_SERVICES', aliases: ['SERVICES_PMI', 'ISM_SERVICES'], name: 'Services PMI', category: 'growth', unit: 'index', frequency: 'monthly', growth: 1, inflation: 0, neutral: 50 },
  { id: 'CONSUMER_CONFIDENCE', aliases: ['CONSUMER_SENTIMENT', 'CONF'], name: 'Consumer confidence', category: 'sentiment', unit: 'index', frequency: 'monthly', growth: 0.5, inflation: 0 },
  { id: 'RETAIL_SALES_MOM', aliases: ['RETAIL_SALES'], name: 'Retail sales (m/m)', category: 'growth', unit: '%', frequency: 'monthly', growth: 0.5, inflation: 0 },
  { id: 'GOV_DEBT_GDP', aliases: ['DEBT_GDP', 'GOVERNMENT_DEBT'], name: 'Government debt (% GDP)', category: 'fiscal', unit: '% GDP', frequency: 'annual', growth: 0, inflation: 0 },
  { id: 'FX_INDEX', aliases: ['DXY', 'TRADE_WEIGHTED_FX', 'CURRENCY_INDEX'], name: 'Trade-weighted currency index', category: 'fx', unit: 'index', frequency: 'daily', growth: 0, inflation: 0 },
  { id: 'OIL', aliases: ['CRUDE', 'BRENT', 'WTI', 'OIL_PRICE'], name: 'Crude oil price', category: 'commodity', unit: 'USD/bbl', frequency: 'daily', growth: 0, inflation: 0.3 },
];

const BY_KEY = new Map<string, IndicatorSpec>();
for (const s of CATALOGUE) for (const k of [s.id, ...s.aliases]) BY_KEY.set(k.toUpperCase(), s);

export function normaliseIndicatorId(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s\-./]+/g, '_');
}

export function lookupIndicator(id: string): IndicatorSpec | undefined {
  return BY_KEY.get(normaliseIndicatorId(id));
}

/**
 * Typical publication lag used when a release time is missing. These are generic
 * conventions, and the estimate is flagged on every observation that uses it.
 */
export function estimatedReleaseLagDays(f: Frequency): number {
  switch (f) {
    case 'daily':
      return 1;
    case 'weekly':
      return 12;
    case 'monthly':
      return 45; // period start + ~1 month + ~2 weeks
    case 'quarterly':
      return 120; // period start + 3 months + ~1 month
    case 'annual':
      return 425;
    default:
      return 30;
  }
}
