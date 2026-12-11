import { DEFAULT_DECISION_CONFIG, type DecisionConfig } from '../engines/decision';

export interface ApexConfig {
  decision: DecisionConfig;
  /** News lookback for the dashboard (days). */
  newsLookbackDays: number;
  /** Default symbol shown on research pages. */
  defaultSymbol: string | null;
  watchlist: string[];
}

export const DEFAULT_CONFIG: ApexConfig = {
  decision: DEFAULT_DECISION_CONFIG,
  newsLookbackDays: 30,
  defaultSymbol: null,
  watchlist: [],
};

export function mergeConfig(stored: Partial<ApexConfig> | undefined): ApexConfig {
  return {
    ...DEFAULT_CONFIG,
    ...(stored ?? {}),
    decision: { weights: { ...DEFAULT_CONFIG.decision.weights, ...(stored?.decision?.weights ?? {}) } },
  };
}
