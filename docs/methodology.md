# Methodology

Every threshold below is a conventional or hand-chosen default. None has been optimised or validated out of sample. Validation is the job of the Backtesting engine (stage 9). Until then, APEX labels its outputs as unvalidated.

## Market Intelligence (module 1)

- **Trend**: the drift t-statistic of the last 50 daily log returns, `t = mean / (sd / √n)`. The engine reports an *uptrend* when t ≥ 1 and the last close is above the window's mean price, and a *downtrend* for the mirror case. Otherwise the asset is *range*-bound. Returns are used instead of a regression on price levels because level regressions find "significant" trends in random walks.
- **Volatility regime**: the 21-day annualised realised volatility, as a percentile of its rolling values over the past year. ≥ 95th percentile is extreme, ≥ 75th elevated, ≤ 20th low.
- **Unusual move**: the latest log return as a z-score against the previous 60 returns. |z| ≥ 2.5 is flagged on the Overview, and |z| ≥ 3 is listed in the engine details.
- **Relative volume**: the latest volume ÷ the mean of the previous 20 bars, so the current bar is excluded from its own baseline.
- **Benchmark**: the first `index` asset. Beta and correlation come from 126 aligned daily returns. Relative strength compares 63-day returns.
- **Regime-shift flag**: 21-day volatility ≥ 1.6× the 126-day volatility, or a change in trend classification within the last 10 sessions.
- **Market overview**: breadth (share of assets above SMA50 and SMA200), equal-weight sector returns, the 63-day pairwise correlation matrix, and a regime label built from benchmark trend, volatility and breadth.

## Technical Intelligence (module 5)

The engine computes standard indicators (`src/analytics/indicators`). EMA and Wilder smoothing are seeded with an SMA. Bollinger Bands use the population standard deviation. VWAP is a 20-day rolling VWAP of the typical price, because intraday VWAP needs intraday data. Evidence rules:

| Rule | Direction | Notes |
|---|---|---|
| Price/SMA20/SMA50/SMA200 fully stacked | ± | |
| SMA50 crossing SMA200 within 10 bars | ± | |
| RSI ≥ 70 / ≤ 30 | ∓ (weak) | Explicitly labelled weak: trends can stay overbought or oversold |
| MACD signal cross / histogram | ± | |
| Close outside the 2σ Bollinger Band | mixed | An extended move is ambiguous |
| Bandwidth in its lowest decile over 6 months | neutral | A "squeeze"; the direction is unknown |
| ADX ≥ 25 with DI direction | ± | |
| Close beyond the prior 55-bar high/low | ± | Stronger with ≥ 1.5× relative volume |
| 20-bar price vs OBV slope divergence | ∓ | |
| Daily vs weekly trend agreement | ± / mixed | |
| Within 1 ATR of a clustered swing level | ∓ (weak) | |
| Candlestick pattern on the latest bar | ± (very weak) | Descriptive only |

## News Intelligence (module 2)

1. **Classification**: regular-expression rules for 14 event types. Every match is recorded as evidence. If no company is linked, a matched macro type takes priority ("GDP beats forecasts" is macro data, not earnings). Classification confidence is a heuristic based on the number of matches and on ambiguity.
2. **Entity linking**: explicit tags, company names (with corporate suffixes stripped), aliases, and case-sensitive tickers (tickers of 1–2 letters need a `$` prefix). Headline mentions weigh more than body mentions. Several linked companies dilute the relevance of each.
3. **Duplicate-story clustering**: headlines become stop-worded, lightly stemmed token sets. Two articles join the same story when they share an entity, appear within 48 hours, and have Jaccard similarity ≥ 0.6, or ≥ 0.1 if they also share an event type. Linking is transitive (union-find). **A story counts once, however many outlets report it.**
4. **Profile per story**: tone (the mean of article tones), contradictory coverage (outlets disagree), impact potential (the event-type base rate × tone strength × coverage breadth), time sensitivity (an event-type half-life) and freshness (`0.5^(age/half-life)`).
5. **Engine evidence**: strength = impact × freshness × relevance × tone factor. Macro stories are shown as **neutral context** and are not counted in the balance: a headline's tone says nothing about direction for a given asset (a rate hike can help a bank and hurt a bond fund). The Economic engine measures that link empirically instead. The same-day close-to-close return is reported as an association, not as causation.

## Economic Intelligence (module 4)

Code: `src/engines/economic/`. Inputs are economic series whose observations carry a reference `period`, a `releasedAt` time and optionally a `consensus`. Everything is point-in-time: the context only contains observations with `releasedAt ≤ asOf`.

1. **Vintages.** A revised value is a second observation for the same period with a later release time. Levels and trends use the *latest vintage known at the as-of date*. Surprises use the *first release*, because that is what the market reacted to on the day.
2. **Indicator state** (per series): latest value, change versus the previous period and versus a year earlier, a level z-score against the series' own released history (≥ 12 points), and **momentum** = change over a horizon (3 months; 6 months for quarterly and irregular series) divided by the standard deviation of all past changes over that horizon (≥ 8). Trend is *rising* above +0.5σ, *falling* below −0.5σ, else *flat*. **Surprise** = first release − consensus, standardised by the standard deviation of *earlier* surprises (≥ 6, so the latest surprise is not part of its own yardstick). A series is **stale** when its last release is older than about twice its usual interval (monthly: 75 days).
3. **Next release** is the last release plus the median of the last six release intervals, rounded to whole days. It is labelled an estimate; if it already lies in the past it is rolled forward and flagged *overdue*. APEX does not ship an official calendar.
4. **Macro regime.** Two composites from the indicator catalogue (`catalogue.ts`): growth (GDP, PMIs, payrolls, unemployment with a negative sign, consumer confidence at half weight, …) and inflation (CPI, core CPI, PPI at half weight, oil at 0.3). Each composite is the weight-averaged momentum of the fresh contributors, clipped at ±3σ. It needs at least two contributors. An axis is *up* or *down* when |composite| ≥ 0.25, else *flat*. The quadrants are Goldilocks (growth up, inflation down), Reflation (up, up), Stagflationary (down, up) and Disinflationary slowdown (down, down); a flat axis gives *Mixed*, a missing axis *Unknown*. **The regime describes direction of change, not level.** Confidence (low, moderate, high) is a heuristic from the share of contributors that agree with each composite and the composites' size. It is not a probability.
5. **Regime history.** For every month the regime is re-computed using only data released *before the month began*, so the history can be used without look-ahead. A test checks that truncating the data does not change earlier labels.
6. **Policy.** Policy rate and its 6-month change (≥ +0.25 pp tightening, ≤ −0.25 pp easing, else on hold), the last decision versus the expected move, the real rate (policy − latest headline CPI) and the 10Y − 2Y curve (inverted if < 0).
7. **Release-day event study** (per asset × indicator). For each first release in the asset's price window, the reaction is the log return of the first daily bar whose assumed close (21:00 UTC) is at or after the release time. The regressor is the surprise versus consensus when ≥ 70% of releases have one, otherwise the change versus the previous release as known at that time; it is standardised by its own standard deviation. OLS of reaction on standardised surprise gives **beta (return per 1σ), t-statistic and n**. Results with n < 8 are not reported; n < 20 is flagged as a small sample. Releases that share a day (headline and core CPI) are not separated.
8. **Regime-conditional returns.** Monthly log returns grouped by the regime label known at the start of each month, with a Welch t-statistic for the current regime versus all other months.
9. **Evidence.** Context (regime, policy, curve) is neutral. Directional evidence needs a measured relationship: (a) a release in the last 10 days with |surprise| ≥ 0.5σ in an indicator where the asset's sensitivity has |t| ≥ 2 and n ≥ 12 — direction = sign(beta × surprise), strength decays with a 7-day half-life and is capped at 0.55; (b) policy tightening or easing combined with a significant policy-surprise sensitivity (strength 0.3); (c) regime-conditional performance with ≥ 6 months in the current regime and |t| ≥ 1.5 (strength ≤ 0.35).
10. **Limitations stated in every result:** sensitivities are in-sample estimates on data up to the as-of date; the 21:00 UTC close is an assumption; estimated release times reduce point-in-time accuracy; small samples are flagged.

## Fundamental Intelligence (module 6)

Code: `src/engines/fundamental/`. Inputs are financial statements with `periodEnd` and `filedAt`. The context contains only statements with `filedAt ≤ asOf`. When a period has several filings (a restatement), the latest one known at the as-of date is used, so an analysis dated before the restatement sees the original numbers, as investors did.

1. **Trailing year.** TTM = sum of the last four quarters, only if they are contiguous (consecutive period ends 80–100 days apart). An annual report is used instead when it is more recent. The prior year is the four quarters before that (or the previous annual report). Any missing line item makes the sum null — APEX never fills gaps.
2. **Metrics** (formulas in `analysis.ts`): revenue and net-income growth (null if the prior year was ≤ 0); gross, operating and net margin and the operating-margin change versus the prior year; FCF = operating cash flow − capex, FCF margin; cash conversion = CFO / net income (profitable companies only); accruals = (net income − CFO) / average assets; debt/equity, net debt/EBIT (EBIT > 0), interest cover = EBIT / interest (EBIT > 0), current ratio, cash runway = cash / −FCF; ROE and ROA on average equity and assets; ROIC = EBIT × (1 − tax rate) / (equity + debt − cash), using the effective tax rate or an assumed 21% that is flagged.
3. **Valuation at the as-of price**: market cap = last close at or before as-of × latest shares outstanding; P/E (n/m for losses), P/S, P/B, EV/EBIT, FCF yield and dividend yield. A units check compares reported EPS with net income / shares and warns when they disagree.
4. **Piotroski F-score**: the nine binary tests of Piotroski (2000) comparing the trailing year with the year before. Tests with missing inputs are reported as n/a and excluded from the denominator (a score is shown as e.g. 6/7).
5. **Peers.** Every equity with filings is a candidate. The group is the asset's industry if it has ≥ 4 members, else its sector, else all equities. Percentiles are mid-rank and oriented so higher is better (lower leverage, cheaper valuation). Growth, quality, value and strength composites are means of the relevant percentiles. Groups under 5 members are flagged as coarse.
6. **Financials.** Banks and insurers (sector or industry matching *financ/bank/insur*) skip leverage, liquidity, FCF and EV metrics, which are not meaningful for them, and the limitation says so.
7. **Evidence thresholds** (conventional screening levels, not fitted parameters — every claim states its threshold): revenue growth > 10% (bullish 0.35) or < −5% (bearish 0.35); operating margin change ≥ 2 pp (±0.3); a loss (bearish 0.3) or ROE > 15% (bullish 0.25); cash runway < 2 years (bearish 0.35); cash conversion < 0.7 (bearish 0.2); net debt/EBIT > 4 or interest cover < 2 (bearish 0.35), net cash (bullish 0.15); current ratio < 1 (bearish 0.2); F-score ≥ 7/9 (bullish 0.3) or ≤ 2/9 (bearish 0.3); dilution > 5% a year (bearish 0.2); a restatement in the last 12 months (bearish 0.25); value percentile ≥ 80 or ≤ 20 (±0.2, weak, because cheap can stay cheap).
8. **Status.** Non-equities are *not applicable*; equities without a trailing year are *insufficient data*. A period end more than 135 days before the as-of date is flagged as stale.

## Sentiment Intelligence (module 3)

A rule-based analyser (`src/engines/sentiment/analyzer.ts`):

- The text is split into clauses on sentence punctuation and contrast markers. A clause after *but / however / yet* is **dominant** (weight ×1.5). A clause after *despite / although / while* is **conceded** (×0.6).
- Guidance-change patterns are scored as a unit, e.g. "lowered its full-year outlook" scores −0.9. Next come finance phrases, then single words. Negators within 3 tokens flip and dampen a term (×−0.8). Intensifiers scale it.
- Forward-looking clauses (outlook, guidance, forecast, …) weigh ×1.4, because markets price expectations.
- Text with clauses ≥ +0.2 and ≤ −0.2 is **mixed**. The explanation names both clauses and says why one dominates.

Example: *"Company revenue increased, but management lowered its future outlook."* has a positive first clause and a dominant, forward-looking negative clause, so the result is mixed with a net negative tone.

The engine aggregates story-level tone, its dispersion, uncertainty and the 7-day tone shift. By default its weight in the Decision engine is 0, because it reads the same headlines as the News engine.

Limitations: there is no understanding of sarcasm, numbers in context ("loss narrowed"), or domain-specific meaning beyond the lexicon.

## Decision Intelligence (module 12)

- **Balance** = (Σ w·strength of bullish evidence − Σ w·strength of bearish evidence) / total, with default weights market 1, technical 1, news 1, fundamental 1, economic 0.75, sentiment 0, risk 0. Economic evidence is weighted a little lower because it is largely market-wide context measured through the asset's own release-day history.
- **Bias**: *insufficient* if total weight < 0.6; *positive* if the balance is ≥ 0.3; *negative* if it is ≤ −0.3; *conflicted* if both sides are ≥ 0.6; otherwise *no clear bias*.
- **Disagreements**: any pair of engines with opposite stances, or an engine whose own evidence is mixed.
- **Evidence quality** starts from a score: +2 if ≥ 3 engines contribute (+1 if 2), +1 if |balance| ≥ 0.5. It then loses 1 for disagreements, 1 for minimal coverage, 1 for stale data and 0.5 for high risk. High is ≥ 2.5 and moderate is ≥ 1.
- **Data completeness**: *full* when market, technical, news, risk, economic and fundamental all produced usable output (*not applicable*, e.g. fundamentals for an index, counts as covered); *partial* with ≥ 3; else *minimal*. Missing engines are listed, and modules that are not built yet are listed separately so they are not confused with missing data.
- **Horizons**: short-term weighs technical 1, news 1, market 0.5, economic 0.3. Medium-term weighs market 1, technical 0.6, fundamental 0.5, economic 0.5, news 0.3. Long-term weighs fundamental 1, economic 0.6, market 0.4, and says so when fundamentals are unavailable. Intraday is reported as *not assessed* (daily bars only).
- **Model reliability** is always "Unvalidated" until backtesting exists.

## Research Assistant (module 16)

Ordered keyword rules map a question to an intent. Symbols are extracted from tickers, names and aliases. Each intent has a deterministic answer template filled from engine output. The UI shows the rule that matched. Economic questions are answered from the regime, policy state and the asset's release-day sensitivities; fundamental questions from the trailing-year metrics and evidence; comparisons include growth, margin, P/E and F-score. When an engine has no data (or does not apply, e.g. fundamentals of a bond fund) the answer says so. Questions about unbuilt modules get a plain statement that the module is not built yet.
