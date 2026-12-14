# Development roadmap

| Stage | Deliverable | Status |
|---|---|---|
| 1 | Dashboard and core architecture (types, event bus, registry, coordinator, routing) | **done** |
| 2 | Data Center and local database (CSV/JSON import, validation, normalisation, IndexedDB, provenance, synthetic demo) | **done** |
| 3 | Market and technical intelligence | **done** |
| 4 | News and sentiment intelligence (classification, linking, dedupe, contextual tone) | **done** |
| 5 | Economic and fundamental intelligence (point-in-time macro with vintages, regime, policy, release-day event study; TTM fundamentals, Piotroski, peers, restatements) | **done** |
| 6 | Quantitative, pattern discovery, cross-market | next |
| 7 | Risk (portfolio level) | single-asset risk done |
| 8 | Decision intelligence and research assistant | **v1 done** (rule-based) |
| 9 | Backtesting, portfolio analysis, paper trading | planned |
| 10 | Optional backend: live quotes (20 s, SSE), price history, news, US economic series (FRED/ALFRED), SEC filings and profiles; Data Sources page; Docker | **done** |

**v1.0.0** is stages 1–5, 8 and 10, with single-asset risk. Machine learning and the
calibrated prediction engine (module 11) are not pursued: APEX reports evidence, not
forecast probabilities.

## Next steps

1. **Quantitative and cross-market engines** (stage 6): factor exposures (market, size, value, momentum built from the imported universe), rolling correlations and lead-lag relationships between assets, with out-of-sample checks.
2. **Pattern discovery**: nearest-neighbour search over feature vectors (momentum, volatility, volume, news tone, macro regime), reporting forward-return distributions, sample sizes and uncertainty.
3. **Economic engine follow-ups**: separate same-day releases with a multi-regressor event study; intraday release reactions once intraday bars can be imported; an imported official release calendar to replace cadence-based estimates.
4. **Backtesting engine**: walk-forward evaluation of the Decision engine's bias labels, with costs and slippage, out-of-sample splits, and calibration curves. This replaces the "Unvalidated" label with measured figures, or with evidence that the signals have no predictive value.
5. **Self-evaluation**: store each saved report's bias, then score it against subsequent returns as outcomes become known (correct, incorrect or inconclusive).
6. **Web Workers**: move `IntelligenceCoordinator.analyse` and the macro overview into a worker for large universes. Engines are already pure functions.
7. **Live data follow-ups**: run the Yahoo, Stooq, Finnhub, Google News, FRED and SEC integrations against the live services (so far tested only with responses in their published formats); show the reason for a held-back live price in the table, not only in a tooltip.
8. **More data sources**: IFRS statements for foreign filers (SEC `ifrs-full` facts), economic series beyond the US, and consensus forecasts for release surprises (no reliable free source today).
