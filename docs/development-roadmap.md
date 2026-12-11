# Development roadmap

| Stage | Deliverable | Status |
|---|---|---|
| 1 | Dashboard and core architecture (types, event bus, registry, coordinator, routing) | **done** |
| 2 | Data Center and local database (CSV/JSON import, validation, normalisation, IndexedDB, provenance, synthetic demo) | **done** |
| 3 | Market and technical intelligence | **done** |
| 4 | News and sentiment intelligence (classification, linking, dedupe, contextual tone) | **done** |
| 5 | Economic and fundamental intelligence | next |
| 6 | Quantitative, pattern discovery, cross-market | planned |
| 7 | Risk (portfolio level) and calibrated prediction engine | single-asset risk done |
| 8 | Decision intelligence and research assistant | **v1 done** (rule-based) |
| 9 | Backtesting, portfolio analysis, paper trading | planned |
| 10 | Machine learning, optional live data, backend | planned |

## Next steps

1. **Economic engine**: import macro series (CPI, rates, GDP, unemployment) with release dates, so the point-in-time rule uses *release* timestamps rather than reference periods. Build an event calendar and estimate asset-class sensitivities.
2. **Fundamental engine**: import statements (income, balance sheet, cash flow) with filing dates. Compute growth, margins, FCF, leverage, ROE/ROIC and multiples, with peer ranking inside the industry.
3. **Backtesting engine**: walk-forward evaluation of the Decision engine's bias labels, with costs and slippage, out-of-sample splits, and calibration curves. This replaces the "Unvalidated" label with measured figures, or with evidence that the signals have no predictive value.
4. **Self-evaluation**: store each saved report's bias, then score it against subsequent returns as outcomes become known (correct, incorrect or inconclusive).
5. **Web Workers**: move `IntelligenceCoordinator.analyse` into a worker for large universes. Engines are already pure functions.
6. **Pattern discovery**: nearest-neighbour search over feature vectors (momentum, volatility, volume, news tone), reporting forward-return distributions, sample sizes and uncertainty.
