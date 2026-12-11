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
5. **Engine evidence**: strength = impact × freshness × relevance × tone factor. Macro stories contribute at 35% strength with an explicit caveat, because asset sensitivity to macro events is not modelled yet. The same-day close-to-close return is reported as an association, not as causation.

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

- **Balance** = (Σ w·strength of bullish evidence − Σ w·strength of bearish evidence) / total, with default weights market 1, technical 1, news 1, sentiment 0, risk 0.
- **Bias**: *insufficient* if total weight < 0.6; *positive* if the balance is ≥ 0.3; *negative* if it is ≤ −0.3; *conflicted* if both sides are ≥ 0.6; otherwise *no clear bias*.
- **Disagreements**: any pair of engines with opposite stances, or an engine whose own evidence is mixed.
- **Evidence quality** starts from a score: +2 if ≥ 3 engines contribute (+1 if 2), +1 if |balance| ≥ 0.5. It then loses 1 for disagreements, 1 for minimal coverage, 1 for stale data and 0.5 for high risk. High is ≥ 2.5 and moderate is ≥ 1.
- **Data completeness** is at most *partial* until the fundamental and economic engines exist.
- **Horizons**: short-term weighs technical and news. Medium-term weighs market trend. Intraday and long-term are reported as *not assessed* instead of guessed.
- **Model reliability** is always "Unvalidated" until backtesting exists.

## Research Assistant (module 16)

Ordered keyword rules map a question to an intent. Symbols are extracted from tickers, names and aliases. Each intent has a deterministic answer template filled from engine output. The UI shows the rule that matched. Questions about unbuilt modules get a plain statement that the module is not built yet.
