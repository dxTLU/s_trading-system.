import { DEFAULT_DECISION_CONFIG, type DecisionConfig } from '../engines/decision';

export interface LiveSettings {
  /** Connect to the live-data backend when APEX starts. */
  enabled: boolean;
  /** Backend base URL, e.g. https://apex-live.example.com. Empty = same origin as the app. */
  url: string;
  /** Symbols to stream. */
  symbols: string[];
  /** Apply live prices to the analysis as a provisional bar for the current session. */
  merge: boolean;
}

export interface ApexConfig {
  decision: DecisionConfig;
  /** News lookback for the dashboard (days). */
  newsLookbackDays: number;
  /** Default symbol shown on research pages. */
  defaultSymbol: string | null;
  watchlist: string[];
  live: LiveSettings;
}

/** A backend URL baked in at build time (VITE_APEX_LIVE_URL), if any. */
const BUILD_LIVE_URL: string = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_APEX_LIVE_URL ?? '';

export const DEFAULT_LIVE: LiveSettings = {
  enabled: false,
  url: BUILD_LIVE_URL,
  symbols: ['SPY', 'AAPL', 'MSFT', 'NVDA'],
  merge: true,
};

export const DEFAULT_CONFIG: ApexConfig = {
  decision: DEFAULT_DECISION_CONFIG,
  newsLookbackDays: 30,
  defaultSymbol: null,
  watchlist: [],
  live: DEFAULT_LIVE,
};

export function mergeConfig(stored: Partial<ApexConfig> | undefined): ApexConfig {
  return {
    ...DEFAULT_CONFIG,
    ...(stored ?? {}),
    decision: { weights: { ...DEFAULT_CONFIG.decision.weights, ...(stored?.decision?.weights ?? {}) } },
    live: { ...DEFAULT_LIVE, ...(stored?.live ?? {}) },
  };
}
