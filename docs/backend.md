# Live and reference data (optional backend)

APEX analyses data in the browser and needs no server. The optional backend in
`server/` connects it to free data sources:

- **live quotes**, polled every 20 seconds and pushed to the browser as soon as
  they arrive (Live page);
- **daily price history**, **news**, **US economic series** and **US company
  filings** (statements and profiles), downloaded on request (Data Sources page).

Every download goes through the Data Center's import pipeline (validation,
point-in-time dating, provenance `backend:<source>`) like a file would. Nothing
is fetched until you press **Connect** or **Download**. The browser talks only to
your backend; the backend talks to the sources. API keys, if any, stay on the
backend.

```
browser ──SSE / JSON──► APEX backend ──HTTPS──► Yahoo · Stooq · Finnhub   (prices)
                                              ├► Yahoo RSS · Google News · Finnhub   (news)
                                              ├► FRED / ALFRED   (economic series)
                                              └► SEC EDGAR   (statements, profiles)
```

## Quick start

Node 22.18 or later runs the TypeScript server directly; it has no npm dependencies.

```bash
npm run server        # Yahoo Finance (free, no key) on http://localhost:8787
```

```bash
npm run server:sim    # simulated prices, works offline
```

In another terminal, `npm run dev` starts the app at http://localhost:5173. Vite
forwards `/api` to the backend, so leave **Backend URL** empty on the Live page,
enter symbols and press **Connect**.

For news, statements and economic series, open **Data Sources**, enter symbols,
choose what to download and press **Download and store**. Company filings need
`APEX_SEC_USER_AGENT` (below); everything else works without configuration.

To serve the built app and the API from one process:

```bash
npm run build && npm start      # app and API on http://localhost:8787
```

## Price sources

| Provider | Key | Quotes | History | Upstream budget | Notes |
|---|---|---|---|---|---|
| `yahoo` (default) | none | near real-time for many US listings, 15–20 min delayed elsewhere | yes, with adjusted close | 30 requests/min, 1 symbol per request | Unofficial endpoint; Yahoo may change or block it. Personal research use. |
| `stooq` | none | delayed (15+ min for US) | yes, unadjusted | 20 requests/min, 20 symbols per request | Daily request cap per IP. US tickers get `.us` appended (`APEX_STOOQ_SUFFIX`). |
| `finnhub` | free key from finnhub.io | real-time US stocks, no volume | no (not on the free tier) | 55 requests/min, 1 symbol per request | The key is sent in a header, never in a URL, and never to the browser. |
| `simulated` | none | synthetic | synthetic | unlimited | Every record is tagged `synthetic`; the UI labels it **SIMULATED — NOT MARKET DATA**. |

Each quote carries the provider's own timestamp. The Live page shows **Age**
(exchange time to receipt, i.e. the provider's delay) and **Received** (time since
the backend got it), so a delayed feed is visible as such.

These integrations, and the news, economic and filing sources below, are written
against each provider's documented or observed response format and are tested
with responses in that format. They have not been run against the live services
from the development sandbox, which cannot reach them. If a provider changes its
format, the backend reports the error rather than storing wrong numbers.

## News, economic and filing sources

| Data | Source | Key | What you get | Point in time |
|---|---|---|---|---|
| News | Yahoo Finance headline RSS | none | Recent headlines for the ticker (typically the last few days) | Publication time |
| News | Google News RSS search | none | Articles matching the ticker and company name, with the publisher | Publication time |
| News | Finnhub company news | `FINNHUB_API_KEY` (free) | Up to a year of company news with publisher, summary and related tickers | Publication time |
| Economic | FRED / ALFRED | `FRED_API_KEY` (free) | 14 US series (below), each value with its **first publication date**, and every **revision** as a later release | Release date (end of day, UTC) |
| Economic | FRED CSV | none | The same series, latest revised values only | Estimated from typical publication lags, and flagged |
| Statements | SEC EDGAR XBRL company facts | none, but `APEX_SEC_USER_AGENT` | Quarterly and annual income statement, cash flow and balance sheet lines from 10-K/10-Q filings | Filing date (end of day, UTC); restatements are later rows |
| Profile | SEC EDGAR submissions | none, but `APEX_SEC_USER_AGENT` | Company name, former names (used as aliases for news linking), industry, and a sector derived from the SIC code | — |

News from all enabled sources is combined and de-duplicated (same URL, or the same
headline within a day). If one source fails, the others are still stored and the
failure is reported. An article fetched for several symbols is tagged with all of them.

**Economic series.** Each maps to an indicator the Economic engine interprets:

| APEX indicator | FRED series | Transformation |
|---|---|---|
| `CPI_YOY` | CPIAUCSL | % change from a year ago |
| `CORE_CPI_YOY` | CPILFESL | % change from a year ago |
| `PPI_YOY` | PPIFIS | % change from a year ago |
| `POLICY_RATE` | FEDFUNDS | — |
| `YIELD_10Y`, `YIELD_2Y` | DGS10, DGS2 | — |
| `GDP_QOQ_SAAR` | A191RL1Q225SBEA | — (published as a rate) |
| `UNEMPLOYMENT` | UNRATE | — |
| `PAYROLLS` | PAYEMS | change from the previous month (thousands) |
| `CONSUMER_CONFIDENCE` | UMCSENT | — |
| `RETAIL_SALES_MOM` | RSAFS | % change from the previous month |
| `GOV_DEBT_GDP` | GFDEGDQ188S | — |
| `FX_INDEX` | DTWEXBGS | — |
| `OIL` | DCOILWTICO | — |

FRED started keeping vintages at different dates for different series. Values it
loaded in bulk at that point carry the load date, not their real release date;
for observations more than a year older than that date the release date is left
for APEX to estimate (and flag), which is closer to the truth. Free sources have
no consensus forecasts, so release surprises need imported consensus figures.

**Company statements.** Figures are as filed in XBRL under US-GAAP; foreign filers
reporting under IFRS, ETFs, funds and indices have no statements here. Quarters
that are not reported for three months (fourth quarters, year-to-date cash flows)
are computed as differences of cumulative figures; per-share figures and share
counts are never derived this way. Total debt is long-term debt (including its
current portion) plus short-term borrowings and commercial paper; total
liabilities are derived from liabilities-and-equity minus equity when a company
does not report them. A download covers the last 10 years by default.

The SEC requires automated clients to identify themselves with a contact address
and to stay under 10 requests per second. Set `APEX_SEC_USER_AGENT`, e.g.
`APEX research you@example.com`; the backend spaces its SEC requests 125 ms apart.

Cache: news 5 minutes, economic series and filings 6 hours, the SEC ticker list 24 hours.

## Refresh interval and request budget

The backend polls the union of the symbols every connected browser asks for, at
`APEX_REFRESH_SECONDS` (20 s by default), within the provider's request budget
over any sliding 60-second window.

A poll is all or nothing, so only whole polls fit in a window. With Yahoo (30
requests/min, one symbol per request):

| Symbols | Requests per poll | Polls per minute | Refresh |
|---|---|---|---|
| 1–10 | 1–10 | 3 | 20 s |
| 11–15 | 11–15 | 2 | 30 s |
| 16–30 | 16–30 | 1 | 60 s |

When the budget forces a longer interval, the Live page says so and why. It also
shows when the backend is backing off: after a failed poll the interval doubles
(up to 5 minutes), and an HTTP 429 `Retry-After` from the provider is honoured.

## Configuration

All settings are environment variables. `npm run server -- --provider=stooq`
style flags override `provider`, `port`, `refresh`, `static` and `origins`.

| Variable | Default | Meaning |
|---|---|---|
| `APEX_PROVIDER` | `finnhub` if a key is set, else `yahoo` | `yahoo`, `stooq`, `finnhub` or `simulated` |
| `FINNHUB_API_KEY` | | Finnhub key (free tier) |
| `APEX_REFRESH_SECONDS` | `20` | Target refresh interval (5–3600) |
| `APEX_MAX_SYMBOLS` | `30` | Most symbols polled at once, across all browsers (1–200) |
| `APEX_UPSTREAM_BUDGET_PER_MIN` | provider's figure | Override the upstream requests per minute |
| `APEX_ALLOWED_ORIGINS` | local Vite dev and preview origins | Comma-separated browser origins allowed to call the API: exact (`https://me.github.io`), wildcard subdomain (`https://*.example.com`) or `*` |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Listen address |
| `APEX_STATIC_DIR` | | Serve the built app (`dist/`) from this directory |
| `APEX_TRUST_PROXY` | `false` | Use `X-Forwarded-For` for per-client limits. Only behind a reverse proxy you control. |
| `APEX_MAX_STREAM_CLIENTS` | `100` | Most open live streams |
| `APEX_FINNHUB_TZ` | `America/New_York` | Time zone used to date Finnhub quotes by trading day |
| `APEX_STOOQ_SUFFIX` | `.us` | Market suffix added to plain Stooq tickers |
| `APEX_USER_AGENT` | generic | User-Agent sent to price and news sources |
| `APEX_SEC_USER_AGENT` | | Name and contact e-mail for SEC EDGAR, e.g. `APEX research you@example.com`. Company filings are off without it. |
| `FRED_API_KEY` | | Free FRED key: real release dates and revisions for economic series. Without it, the keyless CSV is used. |
| `APEX_NEWS_SOURCES` | `yahoo,google,finnhub` | News sources to combine. Finnhub is used only with `FINNHUB_API_KEY`. |

Calls from the backend's own origin (when it serves the app) are always allowed.

## API

All routes are `GET` and return JSON unless noted.

| Route | Returns |
|---|---|
| `/api/health` | `{ ok, service: "apex-live", version, status }`. `status` holds the provider, requested and actual interval, the reason they differ, polled symbols, last error. |
| `/api/quotes?symbols=AAPL,MSFT` | Latest quotes, per-symbol errors and status. Keeps the symbols polled for 2 minutes. Limited to 60 requests/min per client. |
| `/api/stream?symbols=AAPL,MSFT` | Server-Sent Events: `hello` (current quotes), then `quotes` after every poll, and `status` every 15 s. |
| `/api/history?symbol=AAPL&range=5y` | Daily bars (`1y`, `2y`, `5y`, `10y`) by exchange trading day. Cached 15 minutes; 20 requests/min per client. `lastBarPartial` marks a session still trading. |
| `/api/sources` | Which sources are configured, why any are off, and the economic series available. |
| `/api/news?symbol=AAPL` | Combined, de-duplicated articles in news-import columns, and the outcome of each source. |
| `/api/economic?series=CPI_YOY,UNEMPLOYMENT&years=15` | Releases in economic-import columns (all series when `series` is omitted; `years` 1–40). |
| `/api/fundamentals?symbol=AAPL&years=10` | Statement rows in fundamentals-import columns, one per period and filing, plus the company profile (`years` 1–20). |

The four data routes share a limit of 30 requests/min per client; cached answers count too.

Symbols: letters, digits, `.`, `-`, `=` and a leading `^`, e.g. `AAPL`, `BRK-B`,
`^GSPC`, `EURUSD=X`, `7203.T`. Up to 50 per request.

The browser prefers the stream. If the stream fails, or goes quiet for 45 s (some
proxies buffer event streams), it switches to polling `/api/quotes` at the
backend's own interval.

## How live prices reach the analysis

With **apply live prices to the analysis** on, each watched symbol's current
session becomes a **provisional** daily bar: open from the provider (or the first
price), high and low widened by each price, close = latest price, volume = volume
so far. Earlier bars are never changed, and provisional bars are never stored.

A quote is not merged when any of the following holds. The Live page marks it **NOT MERGED** (or **NO HISTORY**), with the reason in the badge's tooltip.

- there is no stored history for the symbol (import it first);
- one side is synthetic and the other real (real and simulated data never mix);
- the quote is older than the stored history, or the history ends more than 10 days before the quote;
- the price is more than 40% away from the last completed close (usually a wrong symbol or an unadjusted split).

History downloaded from the backend drops a session that is still trading, so
the stored series contains only completed days.

## Deployment

GitHub Pages serves the app but cannot run the backend or keep a key secret.
Run the backend somewhere else and point the Live page's **Backend URL** at it.

### Docker

```bash
docker build -t apex .
```

```bash
docker run --rm -p 8787:8787 apex
```

The image serves the app and the API on port 8787, runs as a non-root user and
has a health check on `/api/health`. Pass settings with `-e`, e.g.
`-e APEX_PROVIDER=stooq` or `-e FINNHUB_API_KEY=…`.

To use it from the GitHub Pages app, allow that origin:

```bash
docker run --rm -p 8787:8787 -e APEX_ALLOWED_ORIGINS=https://<user>.github.io apex
```

A page served over HTTPS can only call an HTTPS backend, so put a TLS-terminating
reverse proxy (Caddy, nginx, a platform load balancer) in front of a public
deployment. Behind nginx, event streams already send `X-Accel-Buffering: no`; if
another proxy buffers them, the browser falls back to polling by itself.

### GitHub Codespaces

The repository has a dev container (`.devcontainer/`), so a codespace starts with
Node 22 and the dependencies installed.

1. On GitHub: **Code → Codespaces → Create codespace on** the branch you want.
2. Optional keys: **Settings → Codespaces → Secrets** (your account settings), add
   `APEX_SEC_USER_AGENT` (e.g. `APEX research you@example.com`), `FRED_API_KEY` and
   `FINNHUB_API_KEY`, and give them access to this repository. They become
   environment variables in new codespaces. In a running one, `export` them in the
   terminal instead.
3. In the terminal: `npm run build && npm start`. Port 8787 opens in the browser
   with the app and the backend; leave **Backend URL** empty on the Live page.

For development, run `npm run server` in one terminal and `npm run dev` in another,
and open port 5173; Vite forwards `/api` to the backend.

Forwarded ports are private (only you, signed in to GitHub) unless you make them
public. The dev container sets `APEX_ALLOWED_ORIGINS=https://*.app.github.dev` so
the app on one forwarded port may call the backend on another. A codespace stops
after 30 idle minutes by default; data stored in the browser stays in your browser.

### Limits and abuse

The backend spends one shared upstream budget for everyone who can reach it. On a
public deployment, keep `APEX_ALLOWED_ORIGINS` to your own sites and `APEX_MAX_SYMBOLS`
modest. Per-client limits (60 quote requests/min, 20 history requests/min, 10
streams per address) apply to the connecting address, or to `X-Forwarded-For`
with `APEX_TRUST_PROXY=true`.

## Code

| Path | Role |
|---|---|
| `src/live/protocol.ts` | Wire types shared by server and browser (no imports, so Node can load it directly) |
| `server/providers/*` | One module per price source; each parses responses into `LiveQuote` / `HistoryResponse` |
| `server/sources/*` | News (RSS, Finnhub), FRED, SEC EDGAR; caching (`cache.ts`) and the combined `ReferenceSources` |
| `server/poller.ts` | Shared polling loop: symbol union, request budget, backoff, cache |
| `server/http.ts` | REST, SSE and static file server; origin checks and per-client limits |
| `src/live/live-feed.ts` | Browser client: stream with polling fallback, reconnects |
| `src/live/live-bars.ts` | Merge rules for provisional bars; history-to-import conversion |
| `ApexApplication.importBackendData` | Downloads and stores news, statements, profiles and economic series through the import pipeline |
| `src/pages/sources.ts` | Data Sources page |
| `tests/server/*`, `tests/unit/live.test.ts`, `tests/integration/backend-data.test.ts` | Tests for all of the above |
