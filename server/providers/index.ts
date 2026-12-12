import type { ServerConfig } from '../config.ts';
import type { FetchLike, MarketDataProvider } from './types.ts';
import { createYahooProvider } from './yahoo.ts';
import { createStooqProvider } from './stooq.ts';
import { createFinnhubProvider } from './finnhub.ts';
import { createSimulatedProvider } from './simulated.ts';

export type { MarketDataProvider, QuoteBatch, FetchLike } from './types.ts';
export { UpstreamError, SymbolError } from './types.ts';

export function createProvider(config: ServerConfig, fetchImpl?: FetchLike): MarketDataProvider {
  const base = fetchImpl ? { fetch: fetchImpl } : {};
  switch (config.provider) {
    case 'yahoo':
      return createYahooProvider({ ...base, userAgent: config.userAgent });
    case 'stooq':
      return createStooqProvider({ ...base, userAgent: config.userAgent, defaultSuffix: config.stooqSuffix });
    case 'finnhub':
      if (!config.finnhubKey) throw new Error('APEX_PROVIDER=finnhub needs FINNHUB_API_KEY (a free key from finnhub.io).');
      return createFinnhubProvider({ ...base, apiKey: config.finnhubKey, userAgent: config.userAgent, timeZone: config.finnhubTimeZone });
    case 'simulated':
      return createSimulatedProvider();
  }
}
