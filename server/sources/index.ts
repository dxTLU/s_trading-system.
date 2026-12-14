import type { EconomicResponse, FundamentalsResponse, NewsResponse, ProviderInfo, SourcesResponse } from '../../src/live/protocol.ts';
import type { ServerConfig } from '../config.ts';
import type { FetchLike } from '../providers/types.ts';
import { TtlCache } from './cache.ts';
import { createFredFetcher, FRED_PRESETS } from './fred.ts';
import { createNewsFetcher, NEWS_SOURCES } from './news.ts';
import { createSecFetcher } from './sec.ts';

/** News, economic series and company filings from free sources, with caching. */
export interface ReferenceSources {
  describe(prices: ProviderInfo): SourcesResponse;
  news(symbol: string, signal: AbortSignal): Promise<NewsResponse>;
  economic(ids: string[], years: number, signal: AbortSignal): Promise<EconomicResponse>;
  fundamentals(symbol: string, years: number, signal: AbortSignal): Promise<FundamentalsResponse>;
  readonly secEnabled: boolean;
  readonly presetIds: string[];
}

export function createReferenceSources(config: ServerConfig, deps: { fetch?: FetchLike; now?: () => number; secMinGapMs?: number } = {}): ReferenceSources {
  const base = { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.now ? { now: deps.now } : {}) };
  const news = createNewsFetcher({ ...base, userAgent: config.userAgent, sources: config.newsSources, finnhubKey: config.finnhubKey });
  const fred = createFredFetcher({ ...base, apiKey: config.fredKey, userAgent: config.userAgent });
  const sec = createSecFetcher({ ...base, userAgent: config.secUserAgent, ...(deps.secMinGapMs !== undefined ? { minGapMs: deps.secMinGapMs } : {}) });
  const now = deps.now ?? Date.now;
  const newsCache = new TtlCache<NewsResponse>(5 * 60_000, 500, now);
  const ecoCache = new TtlCache<EconomicResponse>(6 * 3600_000, 100, now);
  const fundCache = new TtlCache<FundamentalsResponse>(6 * 3600_000, 300, now);

  return {
    secEnabled: sec.enabled,
    presetIds: FRED_PRESETS.map((p) => p.id),
    describe(prices) {
      return {
        prices: { provider: prices.id, label: prices.label, history: prices.supportsHistory },
        news: (['yahoo', 'google', 'finnhub'] as const).map((id) => {
          const enabled = config.newsSources.includes(id) && (id !== 'finnhub' || !!config.finnhubKey);
          const off = !config.newsSources.includes(id) ? 'Off (not in APEX_NEWS_SOURCES).' : id === 'finnhub' && !config.finnhubKey ? 'Off: needs FINNHUB_API_KEY (free).' : '';
          return { id, label: NEWS_SOURCES[id].label, enabled, note: off || NEWS_SOURCES[id].note };
        }),
        economic: { provider: fred.vintages ? 'fred-alfred' : 'fred-csv', label: fred.label, vintages: fred.vintages, note: fred.note, presets: FRED_PRESETS.map(({ id, name, sourceId, transformation }) => ({ id, name, sourceId, transformation })) },
        fundamentals: { provider: 'sec-edgar', label: sec.label, enabled: sec.enabled, note: sec.note },
      };
    },
    news: (symbol, signal) =>
      newsCache.get(symbol, async () => {
        const name = await sec.companyName(symbol, signal);
        return news.news(symbol, name, signal);
      }),
    economic: (ids, years, signal) => ecoCache.get(`${[...ids].sort().join(',')}|${years}`, () => fred.series(ids, years, signal)),
    fundamentals: (symbol, years, signal) => fundCache.get(`${symbol}|${years}`, () => sec.fundamentals(symbol, years, signal)),
  };
}
