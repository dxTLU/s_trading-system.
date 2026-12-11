# Risk methodology

All measures use simple daily close-to-close returns of the data available at the as-of date.

| Measure | Definition |
|---|---|
| Volatility (21d / 63d / 1y) | Sample standard deviation × √252 |
| Volatility percentile | Rank of the current 21-day volatility among rolling 21-day volatilities over the past year |
| Max drawdown | Largest peak-to-trough decline over the full history and the last 253 closes |
| Current drawdown | Decline from the running peak to the last close |
| Historical VaR (95%, 99%) | −(type-7 quantile of 1-year returns at 5% / 1%), one day |
| Expected Shortfall (95%, 97.5%) | −mean of returns at or below the VaR quantile |
| Gaussian VaR (95%) | −(μ + z₀.₀₅·σ). Shown for comparison; it understates fat tails |
| Skew / excess kurtosis | Adjusted Fisher–Pearson / unbiased estimators |
| Sharpe / Sortino (1y) | Annualised, risk-free rate 0. Historical, not predictive |
| Beta | OLS slope of asset returns on benchmark returns (≤ 252 aligned days) |
| Liquidity | Mean close × volume over 21 days. High ≥ 50M, medium ≥ 5M, otherwise low |

## Risk level

| Condition | Points |
|---|---|
| 21d vol ≥ 60% (≥ 35%) | 2 (1) |
| Vol percentile ≥ 90th (≥ 75th) | 1.5 (0.75) |
| Current drawdown ≥ 20% | 1 |
| Excess kurtosis ≥ 3 | 0.5 |
| Low liquidity | 1 |

The total gives the level: ≥ 3 → **high**, ≥ 1.75 → **elevated**, ≥ 0.75 → **moderate**, otherwise **low**.

## Data sufficiency

- Fewer than 60 returns: the engine returns `insufficient-data` and makes no estimates.
- Fewer than 250 returns: 99% tail estimates carry a warning.
- No volume: liquidity is reported as unknown.

Historical VaR and ES assume the recent past represents the future. They understate risk around regime changes. Portfolio-level measures (concentration, correlation exposure, stress tests) arrive with the Portfolio engine.
