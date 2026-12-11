# Architecture

APEX is organised in five layers. Each analytical engine is an independent, pure, testable module that communicates only through shared data structures (`src/core/types.ts`).

| Layer | Responsibility | Code |
|---|---|---|
| Presentation | Terminal UI, routing, charts | `src/main.ts`, `src/pages/`, `src/components/`, `src/charts/`, `src/styles/` |
| Intelligence | Analytical engines | `src/engines/*`, `src/analytics/*`, `src/assistant/*` |
| Coordination | Engine registry, dependency ordering, point-in-time context, caching, event bus | `src/core/` |
| Data | Import, validation, normalisation, storage, synthetic demo | `src/data/` |
| Validation | Tests, look-ahead checks, audit log | `tests/`, `IntelligenceCoordinator`, `src/core/logging.ts` |

## Data flow

```
File (CSV/JSON) ─► import-manager ─► validation ─► normalisation ─► IndexedDB (ApexStore)
                                                                       │
                                     ApexApplication.reload() ◄────────┘
                                                │  DataSnapshot (prices, news, assets, version)
                                                ▼
            IntelligenceCoordinator.analyse(symbol, asOf)
              1. buildContext(): filter every series and news item to ≤ asOf
              2. run engines in dependency order:
                   market, technical, news, risk ─► sentiment (needs news) ─► decision (needs all)
              3. drop any evidence with observedAt > asOf (and record a critical limitation)
              4. cache by (data version, symbol, asOf)
                                                ▼
                                   AnalysisRun ─► pages / assistant / saved reports
```

## The engine contract

```ts
interface Engine<T> {
  id: EngineId; name: string; version: string;
  dependsOn: EngineId[];
  run(ctx: AnalysisContext, upstream: Map<EngineId, EngineResult>): EngineResult<T>;
}
```

Every `EngineResult` contains:

- `status`: `ok`, `insufficient-data`, `not-applicable` or `error`. Engines say when they cannot answer.
- `stance`: the engine's own direction. It may disagree with other engines.
- `evidence[]`: claim, direction, heuristic strength (0–1, **not** a probability), method, `observedAt`, `dataRefs`.
- `limitations[]`: info, warning or critical.
- `methods[]`: the audit trail.
- `details`: engine-specific structured output.

Engine errors are isolated. A failing engine produces an `error` result, and the remaining engines still run.

## Look-ahead protection

- `buildContext` is the single place where data is filtered by time. Engines never see the raw dataset.
- A daily bar stamped at 00:00 UTC on day D counts as known at the **end** of D. The as-of control therefore uses the end of the selected UTC day.
- Indicators are causal: values at index *i* use data ≤ *i* only. A swing high or low needs `lookback` later bars to confirm it, so the most recent bars can never be swing points. Tests check prefix invariance.
- News is filtered by `publishedAt ≤ asOf`, and story freshness is measured relative to `asOf`.
- The coordinator verifies `evidence.observedAt ≤ asOf` and strips any violation.

## Storage

`ApexStore` has two implementations: `IndexedDbStore` (the browser) and `MemoryStore` (tests, and a fallback when IndexedDB is unavailable). Records keep their `provenance.datasetId`, so deleting a dataset cascades to its prices, news and assets.

## Extending APEX with a new engine

1. Implement `Engine<T>` in `src/engines/<name>/index.ts`, using `ResultBuilder` for consistent evidence ids.
2. Register it in `ApexApplication.registerEngines()` and declare `dependsOn`.
3. If it should influence the overall balance, add its weight to `DEFAULT_DECISION_CONFIG` and its name to the decision engine.
4. Mark the module `active` in `src/core/module-registry.ts`, and add tests under `tests/`.
