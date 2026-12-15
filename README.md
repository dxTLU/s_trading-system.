# APEX — Autonomous Market Intelligence & Quantitative Research System

APEX is a browser-only financial research terminal. It analyses market, news, macroeconomic and company-filing data, **imported from files or downloaded from free sources**, combines the output of several independent analytical engines, and produces explainable research reports that show the evidence for a view, the evidence against it, where the engines disagree, and what the analysis cannot tell you.

All analysis runs in the browser, and the app is hosted on GitHub Pages with **no paid services**. An optional backend (`server/`) connects it to free data sources: live quotes refreshed every 20 seconds, daily price history, news, US economic series and US company filings. Without it, APEX makes no network requests.


## Principles

1. No fake market data presented as real. The built-in demo is fictional, tagged `synthetic` on every record, and bannered in the UI.
2. No fabricated accuracy. Nothing unvalidated is shown as a probability or hit rate. Bias labels describe the evidence, not a forecast with known accuracy.
3. No required API dependencies. All computation is local. Downloaded data is optional, comes from free sources through your own backend, and keeps its source, delay and publication, release or filing date.
4. Every conclusion is traceable: each evidence item carries its engine, method, data date and dataset/news references.
5. Point-in-time analysis. Engines only see data available at the selected **as-of** date, so you can replay the past without look-ahead.
6. Engines may disagree. The Decision engine reports conflicts instead of forcing one answer.

## What's in v1.0.0

| # | Module | Status |
|---|---|---|
| 1 | Market Intelligence: trend, volatility regime, unusual moves, relative volume, breadth, sectors, correlations, regime-shift flags, benchmark-relative strength | active |
| 2 | News Intelligence: event classification, entity linking, **duplicate-story clustering**, impact potential, time sensitivity, same-day price reaction | active |
| 3 | Sentiment Intelligence: finance lexicon, negation, intensifiers, contrast clauses ("but", "despite"), forward-looking weighting, uncertainty | active |
| 4 | Economic Intelligence: point-in-time indicators with revisions, surprises vs consensus, growth/inflation regime and its history, policy stance, real rate, yield curve, estimated release calendar, **release-day sensitivity of each asset** (event study), regime-conditional returns | active |
| 5 | Technical Intelligence: SMA/EMA, RSI, MACD, Bollinger, ATR, ADX, VWAP, OBV, stochastics, relative volume, support/resistance, candlesticks, breakouts, multi-timeframe | active |
| 6 | Fundamental Intelligence: trailing-twelve-month growth, margins, cash flow, earnings quality, leverage, ROE/ROIC, valuation at the as-of price, Piotroski F-score, peer percentiles, restatement-aware filings | active |
| 10 | Risk Intelligence: volatility, drawdown, historical and Gaussian VaR, Expected Shortfall, skew/kurtosis, beta, liquidity | active |
| 12 | Decision Intelligence: evidence balance, supporting vs conflicting evidence, engine disagreement, evidence quality, completeness, freshness, horizon framing | active |
| 16 | Research Assistant: a deterministic, rule-based question interpreter that answers from engine output | active |
| — | Live Market (optional backend): free quotes every 20 s over Server-Sent Events with a polling fallback, provider delay shown per quote, daily history import, live price as a provisional bar in the analysis | active |
| — | Data Sources (optional backend): news (Yahoo Finance and Google News RSS, Finnhub), US economic series with real release dates and revisions (FRED/ALFRED), quarterly and annual statements and company profiles from SEC EDGAR filings, all stored point-in-time through the import pipeline | active |
| 7–9, 13–15 | Quantitative, Pattern Discovery, Cross-Market, Backtesting, Paper Trading, Portfolio | not in v1.0. Their pages describe scope and show no placeholder numbers. |
| 11 | Prediction (machine learning) | not pursued. APEX shows no forecast probabilities. |

The UI also includes the Overview, Markets, Live Market, Data Sources, News Center (with a live sentiment/event probe), Economic Center (regime, indicators, release calendar, sensitivity heatmap), Fundamentals (metrics, statements, Piotroski breakdown, peer table), Technical Lab (synchronised price/RSI/MACD charts), Research Scenarios (full decision report, Markdown/JSON export, research memory), Risk Center, Data Center and Settings pages. A command bar (`/`) accepts input like `NWSC TECH`.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 257 unit, statistical, integration and backend tests
npm run build      # static site in dist/
```

Open the app and either **Load synthetic demo** or import your own files in the **Data Center**.

### Live data (optional)

```bash
npm run server     # backend on :8787, Yahoo Finance (free, no key)
npm run dev        # app on :5173; /api is forwarded to the backend
```

Open **Live**, enter symbols and press **Connect** for quotes. Open **Data Sources** to download price history, news, company statements and profiles, and US economic series. `npm run server:sim` uses simulated prices and works offline.

| Data | Free sources | Configuration |
|---|---|---|
| Quotes and daily history | Yahoo Finance (default), Stooq, Finnhub | `APEX_PROVIDER`, `FINNHUB_API_KEY` |
| News | Yahoo Finance RSS, Google News RSS, Finnhub | `APEX_NEWS_SOURCES`; Finnhub needs `FINNHUB_API_KEY` |
| US economic series (14) | FRED; with a free key, ALFRED vintages (real release dates and revisions) | `FRED_API_KEY` (optional) |
| Statements and company profiles | SEC EDGAR (US filers) | `APEX_SEC_USER_AGENT` (a name and contact e-mail, as the SEC requires) | See [docs/backend.md](docs/backend.md) for providers, limits, configuration and deployment.

### GitHub Codespaces

**Code → Codespaces → Create codespace**. The dev container installs Node 22 and the dependencies. Then, in the terminal:

```bash
npm run build && npm start
```

Codespaces opens port 8787 in the browser: the app and the backend in one. For filings, set `APEX_SEC_USER_AGENT` first (or as a Codespaces secret). See [docs/backend.md](docs/backend.md#github-codespaces).

### Import formats (CSV or JSON)

APEX detects the dataset type from its columns. Templates can be downloaded in the Data Center.

- **Prices**: `date, close` are required; `symbol, open, high, low, adj_close, volume` are optional. If `adj_close` is present, OHLC is back-adjusted.
- **News**: `published_at, headline` are required; `source, body, symbols, url` are optional.
- **Assets**: `symbol, name` are required; `asset_class, sector, industry, aliases` are optional. Aliases improve news linking.
- **Economic**: `indicator, value` and `period` and/or `released_at` are required; `consensus, unit, frequency, region` are optional. One row per release; a revision is a new row with a later `released_at`. Values are used only after `released_at`.
- **Fundamentals**: `symbol, period_end` and at least one of `revenue, net_income, total_assets` are required; `filed_at`, `fiscal_period`, `period_type` and the other statement lines are optional. Statements are used only after `filed_at`; a restatement is a new row with a later `filed_at`.

Every import is validated (dates, missing values, OHLC consistency, duplicates, gaps, extreme moves), normalised to UTC and sorted, stamped with provenance, and stored in IndexedDB in **your browser only**.

## Deployment

`.github/workflows/ci-pages.yml` typechecks the app and the backend, runs the tests and builds on every push. On the default branch it deploys `dist/` to GitHub Pages. Enable it under **Settings → Pages → Source: GitHub Actions**. The build uses a relative base path, so it works under any repository URL.

GitHub Pages hosts static files only. It cannot run the backend or keep API keys secret, and browser storage is per user and per device.

The `Dockerfile` builds one image with the app and the backend:

```bash
docker build -t apex .
docker run --rm -p 8787:8787 apex        # http://localhost:8787
```

To use a deployed backend from the GitHub Pages app, set `APEX_ALLOWED_ORIGINS` to the Pages origin and enter the backend's HTTPS URL on the Live page. Details: [docs/backend.md](docs/backend.md#deployment).

## Documentation

- [docs/architecture.md](docs/architecture.md): layers, data flow, engine contract, look-ahead protection
- [docs/backend.md](docs/backend.md): the optional backend: price, news, economic and filing sources, refresh and limits, API, merge rules, Docker
- [docs/methodology.md](docs/methodology.md): how each engine reaches its conclusions, and the known limitations
- [docs/risk-methodology.md](docs/risk-methodology.md): risk measures and the risk-level rules
- [docs/data-dictionary.md](docs/data-dictionary.md): record types and import columns
- [docs/development-roadmap.md](docs/development-roadmap.md): stages 1–10 and what comes next
