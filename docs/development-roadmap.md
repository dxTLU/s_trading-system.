# Development roadmap

| Stage | Deliverable | Status |
|---|---|---|
| 1 | Dashboard and core architecture (types, event bus, registry, coordinator, routing) | **done** |
| 2 | Data Center and local database (CSV/JSON import, validation, normalisation, IndexedDB, provenance, synthetic demo) | **done** |
| 3 | Market and technical intelligence | **done** |
| 4 | News and sentiment intelligence (classification, linking, dedupe, contextual tone) | **done** |
| 5 | Economic and fundamental intelligence (point-in-time macro with vintages, regime, policy, release-day event study; TTM fundamentals, Piotroski, peers, restatements) | **done** |
| 6 | Quantitative, pattern discovery, cross-market | next |
| 7 | Risk (portfolio level) and calibrated prediction engine | single-asset risk done |
| 8 | Decision intelligence and research assistant | **v1 done** (rule-based) |
| 9 | Backtesting, portfolio analysis, paper trading | planned |
| 10 | Optional live data and backend (free sources, 20 s refresh, SSE, Docker) | **done** |
| 10b | Machine learning: point-in-time features, walk-forward validation, calibration, a base-rate gate before any probability is shown | in progress (evaluation metrics only) |

## Next steps

1. **Machine learning (stage 10b)**: features built only from data available on each date; models trained on earlier data and tested on later data; probability calibration; a gate that shows a probability only when the model beats a base-rate forecast out of sample, and otherwise reports "no validated edge". Only then does the Prediction module feed the Decision report. Evaluation metrics are in `src/ml/metrics.ts`.
2. **Quantitative and cross-market engines** (stage 6): factor exposures (market, size, value, momentum built from the imported universe), rolling correlations and lead-lag relationships between assets, with out-of-sample checks.
3. **Pattern discovery**: nearest-neighbour search over feature vectors (momentum, volatility, volume, news tone, macro regime), reporting forward-return distributions, sample sizes and uncertainty.
4. **Economic engine follow-ups**: separate same-day releases with a multi-regressor event study; intraday release reactions once intraday bars can be imported; an imported official release calendar to replace cadence-based estimates.
5. **Backtesting engine**: walk-forward evaluation of the Decision engine's bias labels, with costs and slippage, out-of-sample splits, and calibration curves. This replaces the "Unvalidated" label with measured figures, or with evidence that the signals have no predictive value.
6. **Self-evaluation**: store each saved report's bias, then score it against subsequent returns as outcomes become known (correct, incorrect or inconclusive).
7. **Web Workers**: move `IntelligenceCoordinator.analyse` and the macro overview into a worker for large universes. Engines are already pure functions.
8. **Live data follow-ups**: run the Yahoo, Stooq and Finnhub integrations against the live services (so far tested only with recorded responses); show the reason for a held-back live price in the table, not only in a tooltip.
