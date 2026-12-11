# Data dictionary

## Provenance (on every dataset and record)

| Field | Meaning |
|---|---|
| `source` | `file:<name>` for imports, `synthetic:apex-demo-generator` for demo data |
| `datasetId` | Dataset the record belongs to (used for cascading deletes) |
| `importedAt` | When the record entered APEX (UTC ms) |
| `synthetic` | `true` for generated data. Synthetic data is never presented as real |

## PriceSeries / PriceBar

`symbol` (upper-case) and `bars[]` sorted ascending without duplicate timestamps. Each bar holds `t` (UTC ms, start of period), `open`, `high`, `low`, `close` (> 0, consistent with each other) and `volume` (≥ 0).

Import columns (case-insensitive aliases):

| Field | Accepted headers |
|---|---|
| date | date, datetime, timestamp, time, day |
| symbol | symbol, ticker, asset, instrument, code |
| open/high/low/close | open/o, high/h, low/l, close/c/last/price |
| adj_close | adj_close, adjusted_close, adjclose |
| volume | volume, vol, v, qty |

## NewsItem

`id` (a stable hash of time, source and headline), `publishedAt`, `source`, `headline`, and optional `body`, `url` and `symbols[]`.

| Field | Accepted headers |
|---|---|
| publishedAt | published_at, published, date, datetime, timestamp, time |
| headline | headline, title, subject |
| source | source, publisher, outlet, site, provider |
| body | body, summary, description, text, content, snippet |
| symbols | symbols, tickers, symbol, ticker, related (separated by `;`, `,` or `|`) |

## AssetInfo

`symbol`, `name`, `assetClass` (equity, etf, index, commodity, fx, crypto, bond or other; defaults to equity), and optional `sector`, `industry` and `aliases[]` (separated by `;`). The first `index` asset acts as the market benchmark.

## EconomicSeries / EconomicObservation

One series per indicator code (re-importing a code replaces the series). `id` (catalogue id when the code or an alias is known, e.g. `CPI` → `CPI_YOY`), `name`, `category`, `unit`, `frequency` (daily, weekly, monthly, quarterly, annual, irregular; inferred from period spacing if not given), optional `region`, and `observations[]`, each with:

| Field | Meaning |
|---|---|
| `period` | Start of the reference period (e.g. 2024-01-01 for January CPI) |
| `releasedAt` | When the value became public. **The value is invisible to analysis before this time.** |
| `releaseEstimated` | `true` if `releasedAt` was missing and estimated as period + a conservative lag (daily 1 day, weekly 12, monthly 45, quarterly 120, annual 425, irregular 30) |
| `value` | The released value |
| `consensus` | Optional forecast published before the release (used for surprises) |

A revision is a second observation with the same `period` and a later `releasedAt`.

| Field | Accepted headers |
|---|---|
| indicator | indicator, series, series_id, indicator_id, code |
| period | period, reference_period, period_start, ref_date, observation_date, date |
| releasedAt | released_at, release_date, released, release_time, published_at, publication_date |
| value | value, actual, obs_value |
| consensus | consensus, forecast, expected, survey, estimate |
| unit / frequency / category / region / name | unit(s) / frequency, freq / category, group / region, country, area / name, indicator_name, title, description |

Known indicator codes (aliases in `src/engines/economic/catalogue.ts`): CPI_YOY, CORE_CPI_YOY, PPI_YOY, POLICY_RATE, YIELD_10Y, YIELD_2Y, GDP_QOQ_SAAR, GDP_YOY, UNEMPLOYMENT, PAYROLLS, PMI_MFG, PMI_SERVICES, CONSUMER_CONFIDENCE, RETAIL_SALES_MOM, GOV_DEBT_GDP, FX_INDEX, OIL. Other codes are stored and charted but not used in the regime composites.

## FinancialStatement

One row per filing: `symbol`, `periodType` (`quarter` or `annual`; annual if `period_type` says so or the fiscal period starts with FY), `fiscalPeriod`, `periodEnd`, `filedAt` (**invisible to analysis before this time**; estimated as period end + 45 days for quarters or + 75 days for annual reports when missing, and flagged `filingEstimated`), optional `currency`, and any of the line items below. Flows are for the period itself (not year-to-date). `capex`, `dividendsPaid` and `interestExpense` are stored as positive amounts. A restatement is another row for the same period with a later `filedAt`.

| Field | Accepted headers |
|---|---|
| symbol / fiscalPeriod / periodType | symbol, ticker, code / fiscal_period, period, fiscal_quarter, quarter / period_type, periodtype, frequency |
| periodEnd / filedAt | period_end, period_end_date, fiscal_period_end, end_date, date / filed_at, filing_date, filed, report_date, published_at, release_date |
| revenue, grossProfit, operatingIncome | revenue, revenues, total_revenue, sales, net_sales / gross_profit / operating_income, ebit, operating_profit |
| pretaxIncome, incomeTax, netIncome, eps | pretax_income, income_before_tax, ebt / income_tax, tax_expense, income_tax_expense / net_income, net_profit, earnings / eps, eps_diluted, diluted_eps |
| interestExpense, operatingCashFlow, capex, dividendsPaid | interest_expense / operating_cash_flow, cfo, cash_from_operations, net_cash_operating / capex, capital_expenditure(s) / dividends_paid, dividends |
| totalAssets, totalLiabilities, totalEquity | total_assets, assets / total_liabilities, liabilities / total_equity, shareholders_equity, stockholders_equity, equity |
| cash, totalDebt, currentAssets, currentLiabilities, sharesOutstanding | cash, cash_and_equivalents, cash_and_short_term_investments / total_debt, debt / current_assets, total_current_assets / current_liabilities, total_current_liabilities / shares_outstanding, shares, diluted_shares, weighted_shares |

Validation rejects negative revenue and non-positive share counts, and warns when assets differ from liabilities + equity by more than 2%. Use consistent units: statement figures and share counts in the same scale (e.g. both in millions) so that price × shares is comparable with the statements.

## Evidence

`id`, `engine`, `claim`, `direction` (bullish, bearish, neutral or mixed), `strength` (a 0–1 heuristic, **not a probability**), `method`, `observedAt` (≤ as-of), `dataRefs[]` and optional `values`.

## Timestamps

Bare dates are UTC midnight. Date-times without a zone are read as UTC. Numeric values below 1e11 are epoch seconds; larger values are epoch milliseconds.
