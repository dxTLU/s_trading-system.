import type { FundamentalRow, FundamentalsResponse, ProfileRow } from '../../src/live/protocol.ts';
import { getJson } from '../providers/util.ts';
import { SymbolError, UpstreamError, type FetchLike } from '../providers/types.ts';

/**
 * US company filings from SEC EDGAR (free, no key). Financial statements come
 * from the XBRL "company facts" API and the profile from the submissions API.
 *
 * Point in time: every fact carries the date of the filing that reported it.
 * A statement row is emitted for each filing that changed what was known about
 * a period, so restatements become later rows and nothing is visible before it
 * was filed.
 *
 * The SEC requires a User-Agent that identifies the requester with a contact
 * address (APEX_SEC_USER_AGENT) and allows at most 10 requests per second.
 */

const DAY = 86_400_000;

/* ------------------------------------------------------------------ */
/* Company facts → statements                                          */
/* ------------------------------------------------------------------ */

export interface XbrlFact {
  start?: string;
  end: string;
  val: number;
  accn?: string;
  fy?: number | null;
  fp?: string | null;
  form?: string;
  filed: string;
  frame?: string;
}

export interface CompanyFacts {
  cik?: number;
  entityName?: string;
  facts?: Record<string, Record<string, { label?: string; units?: Record<string, XbrlFact[]> }>>;
}

type Kind = 'flow' | 'instant' | 'average';

interface FieldSpec {
  tags: string[];
  kind: Kind;
  unit: 'money' | 'perShare' | 'shares';
}

/** XBRL tags for each statement line, in order of preference. Companies switch tags over time; all are merged. */
const FIELDS: Record<string, FieldSpec> = {
  revenue: { tags: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueGoodsNet', 'RevenuesNetOfInterestExpense'], kind: 'flow', unit: 'money' },
  gross_profit: { tags: ['GrossProfit'], kind: 'flow', unit: 'money' },
  operating_income: { tags: ['OperatingIncomeLoss'], kind: 'flow', unit: 'money' },
  pretax_income: { tags: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'], kind: 'flow', unit: 'money' },
  income_tax: { tags: ['IncomeTaxExpenseBenefit'], kind: 'flow', unit: 'money' },
  net_income: { tags: ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic'], kind: 'flow', unit: 'money' },
  eps: { tags: ['EarningsPerShareDiluted', 'EarningsPerShareBasicAndDiluted', 'EarningsPerShareBasic'], kind: 'average', unit: 'perShare' },
  interest_expense: { tags: ['InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt'], kind: 'flow', unit: 'money' },
  operating_cash_flow: { tags: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'], kind: 'flow', unit: 'money' },
  capex: { tags: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'], kind: 'flow', unit: 'money' },
  dividends_paid: { tags: ['PaymentsOfDividends', 'PaymentsOfDividendsCommonStock'], kind: 'flow', unit: 'money' },
  total_assets: { tags: ['Assets'], kind: 'instant', unit: 'money' },
  liabilities: { tags: ['Liabilities'], kind: 'instant', unit: 'money' },
  liabilities_and_equity: { tags: ['LiabilitiesAndStockholdersEquity'], kind: 'instant', unit: 'money' },
  total_equity: { tags: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'], kind: 'instant', unit: 'money' },
  cash: { tags: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', 'Cash'], kind: 'instant', unit: 'money' },
  ltd: { tags: ['LongTermDebt'], kind: 'instant', unit: 'money' },
  ltd_noncurrent: { tags: ['LongTermDebtNoncurrent'], kind: 'instant', unit: 'money' },
  ltd_current: { tags: ['LongTermDebtCurrent'], kind: 'instant', unit: 'money' },
  short_term_debt: { tags: ['ShortTermBorrowings', 'CommercialPaper'], kind: 'instant', unit: 'money' },
  current_assets: { tags: ['AssetsCurrent'], kind: 'instant', unit: 'money' },
  current_liabilities: { tags: ['LiabilitiesCurrent'], kind: 'instant', unit: 'money' },
  shares_outstanding: { tags: ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfSharesOutstandingBasicAndDiluted', 'WeightedAverageNumberOfSharesOutstandingBasic'], kind: 'average', unit: 'shares' },
};

const REPORT_FORMS = /^(10-K|10-Q|20-F|40-F)/;

interface Fact {
  start: string | null;
  end: string;
  val: number;
  filed: string;
  form: string;
  fy: number | null;
  fp: string | null;
}

const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const days = (start: string, end: string) => Math.round((ms(end) - ms(start)) / DAY) + 1;
const isQuarter = (n: number) => n >= 80 && n <= 100;
const isYear = (n: number) => n >= 350 && n <= 380;
const isYtd = (n: number) => n >= 150 && n <= 380;

/** Facts for one field, indexed by `${start}|${end}` and sorted by filing date. */
class FieldFacts {
  readonly byKey = new Map<string, Fact[]>();
  add(f: Fact): void {
    const k = `${f.start ?? ''}|${f.end}`;
    const list = this.byKey.get(k) ?? [];
    list.push(f);
    this.byKey.set(k, list);
  }
  finish(): void {
    for (const l of this.byKey.values()) l.sort((a, b) => a.filed.localeCompare(b.filed));
  }
  /** Latest value for exactly (start, end) reported in a filing on or before `asOf`. */
  at(start: string | null, end: string, asOf: string): Fact | null {
    const l = this.byKey.get(`${start ?? ''}|${end}`);
    if (!l) return null;
    let hit: Fact | null = null;
    for (const f of l) if (f.filed <= asOf) hit = f;
    return hit;
  }
  durationsEnding(end: string): { start: string; n: number }[] {
    const out: { start: string; n: number }[] = [];
    for (const k of this.byKey.keys()) {
      const [s, e] = k.split('|') as [string, string];
      if (s && e === end) out.push({ start: s, n: days(s, end) });
    }
    return out;
  }
}

/** Collect facts per field from us-gaap, merging alternative tags (preferred tag wins per period and filing). */
export function collectFacts(cf: CompanyFacts): { fields: Map<string, FieldFacts>; currency: string } {
  const gaap = cf.facts?.['us-gaap'];
  if (!gaap) throw new SymbolError('No US-GAAP financial data at the SEC for this company (foreign filers reporting under IFRS are not supported).');
  // Reporting currency: the money unit most used by the revenue / net income tags.
  const counts = new Map<string, number>();
  for (const t of [...FIELDS.revenue!.tags, ...FIELDS.net_income!.tags, 'Assets'])
    for (const [u, list] of Object.entries(gaap[t]?.units ?? {})) if (/^[A-Z]{3}$/.test(u)) counts.set(u, (counts.get(u) ?? 0) + list.length);
  const currency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'USD';
  const fields = new Map<string, FieldFacts>();
  for (const [name, spec] of Object.entries(FIELDS)) {
    const ff = new FieldFacts();
    const seen = new Set<string>();
    for (const tag of spec.tags) {
      const units = gaap[tag]?.units ?? {};
      const unitKey = spec.unit === 'money' ? currency : spec.unit === 'shares' ? 'shares' : `${currency}/shares`;
      for (const x of units[unitKey] ?? []) {
        if (!REPORT_FORMS.test(x.form ?? '') || typeof x.val !== 'number' || !Number.isFinite(x.val) || !x.end || !x.filed) continue;
        if (spec.kind !== 'instant' && !x.start) continue;
        const k = `${spec.kind === 'instant' ? '' : x.start}|${x.end}|${x.filed}`;
        if (seen.has(k)) continue;
        seen.add(k);
        ff.add({ start: spec.kind === 'instant' ? null : (x.start as string), end: x.end, val: x.val, filed: x.filed, form: x.form ?? '', fy: x.fy ?? null, fp: x.fp ?? null });
      }
    }
    ff.finish();
    fields.set(name, ff);
  }
  return { fields, currency };
}

/**
 * Value of a flow over the quarter ending `end`, as known at `asOf`. Uses a
 * reported three-month figure when there is one; otherwise the difference of two
 * year-to-date figures with the same start (six months minus three, nine minus
 * six, full year minus nine), which is how cash flows and fourth quarters are
 * reported.
 */
function quarterFlow(ff: FieldFacts, end: string, asOf: string): { val: number; derived: boolean } | null {
  const durs = ff.durationsEnding(end);
  for (const d of durs.filter((x) => isQuarter(x.n))) {
    const f = ff.at(d.start, end, asOf);
    if (f) return { val: f.val, derived: false };
  }
  for (const d of durs.filter((x) => isYtd(x.n)).sort((a, b) => a.n - b.n)) {
    const whole = ff.at(d.start, end, asOf);
    if (!whole) continue;
    // Prior cumulative figure: same start, ending about three months earlier.
    let best: Fact | null = null;
    for (const [k] of ff.byKey) {
      const [s, e] = k.split('|') as [string, string];
      if (s !== d.start || e >= end || !isQuarter(days(e, end) - 1)) continue;
      const f = ff.at(s, e, asOf);
      if (f && (!best || f.end > best.end)) best = f;
    }
    if (best) return { val: whole.val - best.val, derived: true };
  }
  return null;
}

function annualFlow(ff: FieldFacts, end: string, asOf: string): number | null {
  for (const d of ff.durationsEnding(end).filter((x) => isYear(x.n))) {
    const f = ff.at(d.start, end, asOf);
    if (f) return f.val;
  }
  return null;
}

/** Per-share and share-count averages are not additive: only reported values for the exact period are used. */
function averageFor(ff: FieldFacts, end: string, asOf: string, quarter: boolean): number | null {
  for (const d of ff.durationsEnding(end).filter((x) => (quarter ? isQuarter(x.n) : isYear(x.n)))) {
    const f = ff.at(d.start, end, asOf);
    if (f) return f.val;
  }
  return null;
}

const num = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '' : String(Math.round(v * 1e6) / 1e6));

const CORE = ['revenue', 'net_income', 'total_assets'] as const;

/**
 * Build statement rows from company facts. One row per period and per filing
 * that changed it; `years` limits how far back periods go. Exported for tests.
 */
export function buildStatements(symbol: string, cf: CompanyFacts, years: number, nowMs: number): { rows: FundamentalRow[]; currency: string; notes: string[] } {
  const { fields, currency } = collectFacts(cf);
  const F = (n: string) => fields.get(n) as FieldFacts;
  const fromDate = new Date(nowMs - years * 365.25 * DAY).toISOString().slice(0, 10);
  let derivedQuarters = 0;

  const filingsByEnd = new Map<string, Set<string>>();
  const quarterEnds = new Set<string>();
  const annualEnds = new Set<string>();
  const firstFact = new Map<string, Fact>();
  for (const ff of fields.values())
    for (const list of ff.byKey.values())
      for (const f of list) {
        if (f.end < fromDate) continue;
        const set = filingsByEnd.get(f.end) ?? new Set<string>();
        set.add(f.filed);
        filingsByEnd.set(f.end, set);
        const first = firstFact.get(f.end);
        if (!first || f.filed < first.filed) firstFact.set(f.end, f);
        if (f.start) {
          const n = days(f.start, f.end);
          if (isQuarter(n) || isYtd(n)) quarterEnds.add(f.end);
          if (isYear(n)) annualEnds.add(f.end);
        }
      }

  const label = (end: string, quarter: boolean): string => {
    const f = firstFact.get(end);
    const fy = f?.fy ? String(f.fy) : end.slice(0, 4);
    if (!quarter) return `FY${fy}`;
    const fp = f?.fp && /^Q[1-4]$/.test(f.fp) ? f.fp : f?.fp === 'FY' ? 'Q4' : null;
    return fp ? `${fy}-${fp}` : `Q ${end}`;
  };

  const snapshot = (end: string, asOf: string, quarter: boolean): Record<string, string> | null => {
    const v: Record<string, number | null> = {};
    for (const [name, spec] of Object.entries(FIELDS)) {
      if (spec.kind === 'instant') v[name] = F(name).at(null, end, asOf)?.val ?? null;
      else if (spec.kind === 'average') v[name] = averageFor(F(name), end, asOf, quarter);
      else if (quarter) {
        const q = quarterFlow(F(name), end, asOf);
        v[name] = q?.val ?? null;
      } else v[name] = annualFlow(F(name), end, asOf);
    }
    if (CORE.every((c) => v[c] === null)) return null;
    if (quarter && v.revenue === null && v.net_income === null) return null;
    const liabilities = v.liabilities ?? (v.liabilities_and_equity !== null && v.total_equity !== null ? (v.liabilities_and_equity as number) - (v.total_equity as number) : null);
    const longTerm = v.ltd ?? (v.ltd_noncurrent !== null || v.ltd_current !== null ? (v.ltd_noncurrent ?? 0) + (v.ltd_current ?? 0) : null);
    const debt = longTerm !== null || v.short_term_debt !== null ? (longTerm ?? 0) + (v.short_term_debt ?? 0) : null;
    return {
      revenue: num(v.revenue),
      gross_profit: num(v.gross_profit),
      operating_income: num(v.operating_income),
      pretax_income: num(v.pretax_income),
      income_tax: num(v.income_tax),
      net_income: num(v.net_income),
      eps: num(v.eps),
      interest_expense: num(v.interest_expense),
      operating_cash_flow: num(v.operating_cash_flow),
      capex: num(v.capex),
      dividends_paid: num(v.dividends_paid),
      total_assets: num(v.total_assets),
      total_liabilities: num(liabilities),
      total_equity: num(v.total_equity),
      cash: num(v.cash),
      total_debt: num(debt),
      current_assets: num(v.current_assets),
      current_liabilities: num(v.current_liabilities),
      shares_outstanding: num(v.shares_outstanding),
    };
  };

  const rows: FundamentalRow[] = [];
  const emit = (end: string, quarter: boolean) => {
    let prev = '';
    for (const filed of [...(filingsByEnd.get(end) ?? [])].sort()) {
      const s = snapshot(end, filed, quarter);
      if (!s) continue;
      const key = JSON.stringify(s);
      if (key === prev) continue;
      if (quarter && !prev && F('net_income').durationsEnding(end).every((d) => !isQuarter(d.n)) && F('revenue').durationsEnding(end).every((d) => !isQuarter(d.n))) derivedQuarters++;
      prev = key;
      rows.push({
        symbol,
        fiscal_period: label(end, quarter),
        period_type: quarter ? 'quarter' : 'annual',
        period_end: end,
        // Filings carry a date only; the statement is visible from the end of that day (UTC).
        filed_at: `${filed}T23:59:00Z`,
        currency,
        ...(s as Omit<FundamentalRow, 'symbol' | 'fiscal_period' | 'period_type' | 'period_end' | 'filed_at' | 'currency'>),
      });
    }
  };
  for (const end of [...quarterEnds].sort()) emit(end, true);
  for (const end of [...annualEnds].sort()) emit(end, false);
  rows.sort((a, b) => a.period_end.localeCompare(b.period_end) || a.filed_at.localeCompare(b.filed_at) || a.period_type.localeCompare(b.period_type));

  const notes = [
    'Figures are as reported in 10-K/10-Q XBRL filings (us-gaap). Each row is dated by its filing; a later row for the same period is a restatement or a later revision.',
    'Quarterly figures not reported for three months (fourth quarters, year-to-date cash flows) are computed as differences of cumulative figures.',
    'Total debt is long-term debt (including its current portion) plus short-term borrowings and commercial paper, where reported. Total liabilities are derived from liabilities-and-equity minus equity when not reported.',
  ];
  if (derivedQuarters) notes.push(`${derivedQuarters} quarter(s) were derived entirely from cumulative figures.`);
  return { rows, currency, notes };
}

/* ------------------------------------------------------------------ */
/* Profile                                                             */
/* ------------------------------------------------------------------ */

export interface Submissions {
  cik?: string;
  name?: string;
  sic?: string;
  sicDescription?: string;
  tickers?: string[];
  exchanges?: string[];
  formerNames?: { name?: string }[];
  fiscalYearEnd?: string;
  entityType?: string;
}

/** Broad sector from the SIC code, so peers group sensibly. Exported for tests. */
export function sectorFromSic(sicRaw: string | undefined): string {
  const sic = Number(sicRaw);
  if (!Number.isFinite(sic) || sic <= 0) return '';
  const r = (lo: number, hi: number) => sic >= lo && sic <= hi;
  if (r(3570, 3579) || r(3600, 3699) || r(3810, 3829) || r(7370, 7379)) return 'Technology';
  if (r(2830, 2836) || r(3841, 3851) || r(8000, 8099) || r(8731, 8734)) return 'Health Care';
  if (r(6000, 6799)) return 'Financials';
  if (r(4900, 4949) || r(4950, 4991)) return 'Utilities';
  if (r(4800, 4899) || r(2710, 2789) || r(7810, 7819)) return 'Communication Services';
  if (r(1300, 1399) || r(2900, 2999) || r(4610, 4619)) return 'Energy';
  if (r(1000, 1299) || r(1400, 1499) || r(2600, 2699) || r(2800, 2829) || r(2840, 2899) || r(3300, 3399)) return 'Materials';
  if (r(2000, 2199) || r(5400, 5499) || r(5140, 5149)) return 'Consumer Staples';
  if (r(5200, 5999) || r(7000, 7099) || r(2300, 2399) || r(3710, 3716) || r(3940, 3949) || r(7800, 7999)) return 'Consumer Discretionary';
  if (r(6500, 6599) || r(6798, 6798)) return 'Real Estate';
  if (r(1500, 1799) || r(3400, 3569) || r(3580, 3599) || r(3720, 3799) || r(4000, 4799) || r(8700, 8748)) return 'Industrials';
  return 'Other';
}

const SUFFIX = /[,.]?\s+(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|lp|l\.p|holdings?|group|n\.v|s\.a|ag|se)\.?$/i;

/** Short names for news linking: "Apple Inc." → "Apple". Exported for tests. */
export function nameAliases(name: string, former: string[] = []): string[] {
  const out = new Set<string>();
  for (const raw of [name, ...former]) {
    let s = raw.replace(/\s+/g, ' ').trim().replace(/\/[A-Z]{2}\/?$/, '').trim();
    if (!s) continue;
    if (raw !== name) out.add(s);
    for (let i = 0; i < 3 && SUFFIX.test(s); i++) s = s.replace(SUFFIX, '').trim();
    s = s.replace(/^the\s+/i, '');
    if (s.length >= 3) out.add(s);
  }
  out.delete(name.trim());
  return [...out];
}

/** Title-case an all-caps EDGAR name ("APPLE INC." → "Apple Inc."); mixed case is kept. */
function displayName(name: string): string {
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\b(Inc|Corp|Co|Ltd|Plc|Llc)\b/g, (w) => w);
}

export function buildProfile(symbol: string, sub: Submissions): ProfileRow {
  const name = displayName((sub.name ?? symbol).trim());
  const former = (sub.formerNames ?? []).map((f) => f.name ?? '').filter(Boolean).map(displayName);
  return {
    symbol,
    name,
    asset_class: 'equity',
    sector: sectorFromSic(sub.sic),
    industry: sub.sicDescription ?? '',
    aliases: nameAliases(name, former).join(';'),
  };
}

/* ------------------------------------------------------------------ */
/* Fetcher                                                             */
/* ------------------------------------------------------------------ */

export interface SecOptions {
  fetch?: FetchLike;
  /** Must identify you with a contact address, e.g. "APEX research you@example.com". */
  userAgent: string | null;
  now?: () => number;
  /** Minimum gap between SEC requests (the SEC allows 10 per second). */
  minGapMs?: number;
}

/** EDGAR's ticker map writes class shares with a dash (BRK-B); dots and slashes are mapped to that form. */
export const secTicker = (symbol: string) => symbol.toUpperCase().replace(/[./]/g, '-');

export function createSecFetcher(opts: SecOptions) {
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = opts.now ?? Date.now;
  const gap = opts.minGapMs ?? 125;
  let nextSlot = 0;
  let tickers: { at: number; map: Map<string, { cik: number; title: string }> } | null = null;
  let tickerLoad: Promise<Map<string, { cik: number; title: string }>> | null = null;

  const get = async <T>(url: string, signal: AbortSignal): Promise<T> => {
    if (!opts.userAgent) throw new UpstreamError('SEC EDGAR needs APEX_SEC_USER_AGENT (a name and contact e-mail, as the SEC requires).');
    const t = Date.now();
    const wait = Math.max(0, nextSlot - t);
    nextSlot = Math.max(t, nextSlot) + gap;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    return getJson<T>(f, url, signal, { 'user-agent': opts.userAgent }, 45_000);
  };

  const tickerMap = async (signal: AbortSignal) => {
    if (tickers && now() - tickers.at < 24 * 3600_000) return tickers.map;
    if (!tickerLoad) {
      tickerLoad = get<Record<string, { cik_str?: number; ticker?: string; title?: string }>>('https://www.sec.gov/files/company_tickers.json', signal)
        .then((json) => {
          const map = new Map<string, { cik: number; title: string }>();
          for (const v of Object.values(json)) if (v.ticker && v.cik_str) map.set(v.ticker.toUpperCase(), { cik: v.cik_str, title: v.title ?? '' });
          if (!map.size) throw new UpstreamError('SEC ticker list was empty');
          tickers = { at: now(), map };
          return map;
        })
        .finally(() => {
          tickerLoad = null;
        });
    }
    return tickerLoad;
  };

  const cikFor = async (symbol: string, signal: AbortSignal): Promise<string> => {
    const hit = (await tickerMap(signal)).get(secTicker(symbol));
    if (!hit) throw new SymbolError(`${symbol} is not in the SEC's list of US-listed companies (ETFs, indices, funds and foreign listings have no filings here).`);
    return String(hit.cik).padStart(10, '0');
  };

  return {
    /** Company name from the SEC ticker list, for news searches; null when unknown or SEC is off. */
    async companyName(symbol: string, signal: AbortSignal): Promise<string | null> {
      if (!opts.userAgent) return null;
      try {
        return (await tickerMap(signal)).get(secTicker(symbol))?.title || null;
      } catch {
        return null;
      }
    },
    enabled: !!opts.userAgent,
    label: 'SEC EDGAR (free, no key)',
    note: opts.userAgent
      ? 'US-listed companies: profile (name, industry) and quarterly and annual statements from 10-K/10-Q filings, dated by filing.'
      : 'Disabled: set APEX_SEC_USER_AGENT to a name and contact e-mail (the SEC requires it), e.g. "APEX research you@example.com".',
    async fundamentals(symbol: string, years: number, signal: AbortSignal): Promise<FundamentalsResponse> {
      const cik = await cikFor(symbol, signal);
      const [facts, sub] = await Promise.all([
        get<CompanyFacts>(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, signal),
        get<Submissions>(`https://data.sec.gov/submissions/CIK${cik}.json`, signal),
      ]);
      const built = buildStatements(symbol, facts, years, now());
      if (!built.rows.length) throw new SymbolError(`${symbol}: no 10-K/10-Q statements in the last ${years} years.`);
      return { symbol, cik, profile: buildProfile(symbol, sub), rows: built.rows, notes: built.notes, provider: 'sec-edgar', fetchedAt: now() };
    },
  };
}
