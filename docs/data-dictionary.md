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

## Evidence

`id`, `engine`, `claim`, `direction` (bullish, bearish, neutral or mixed), `strength` (a 0–1 heuristic, **not a probability**), `method`, `observedAt` (≤ as-of), `dataRefs[]` and optional `values`.

## Timestamps

Bare dates are UTC midnight. Date-times without a zone are read as UTC. Numeric values below 1e11 are epoch seconds; larger values are epoch milliseconds.
