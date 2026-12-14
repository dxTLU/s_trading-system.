import type { ProviderInfo } from '../src/live/protocol.ts';

export const SERVER_VERSION = '1.0.0';

export interface ServerConfig {
  port: number;
  host: string;
  provider: ProviderInfo['id'];
  /** Target refresh interval. The poller stretches it when the provider's request budget requires. */
  refreshSeconds: number;
  /** Most symbols polled at once (union of all clients). */
  maxSymbols: number;
  /** Override of the provider's default upstream requests per minute. */
  budgetPerMinute: number | null;
  /** Browser origins allowed to call the API. Exact origins, or `https://*.example.com` patterns, or `*`. */
  allowedOrigins: string[];
  finnhubKey: string | null;
  finnhubTimeZone: string;
  stooqSuffix: string;
  userAgent: string;
  /** Serve the built frontend (dist/) from this directory, if set. */
  staticDir: string | null;
  /** Trust X-Forwarded-For (only behind a reverse proxy you control). */
  trustProxy: boolean;
  maxStreamClients: number;
  /** FRED API key: real release dates and revisions for economic series. Optional. */
  fredKey: string | null;
  /** User-Agent for SEC EDGAR, which requires a name and contact address. SEC data is off without it. */
  secUserAgent: string | null;
  /** News sources to combine, in order. */
  newsSources: ('yahoo' | 'google' | 'finnhub')[];
}

const PROVIDERS: ProviderInfo['id'][] = ['yahoo', 'stooq', 'finnhub', 'simulated'];

const NEWS_SOURCE_IDS = ['yahoo', 'google', 'finnhub'] as const;

const DEFAULT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173'];

function int(raw: string | undefined, def: number, min: number, max: number, name: string, warnings: string[]): number {
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    warnings.push(`${name}="${raw}" is not a number; using ${def}.`);
    return def;
  }
  const c = Math.round(Math.min(max, Math.max(min, n)));
  if (c !== n) warnings.push(`${name}=${raw} clamped to ${c} (allowed ${min}–${max}).`);
  return c;
}

/** Read configuration from environment variables. Never logs secret values. */
export function loadConfig(env: Record<string, string | undefined>): { config: ServerConfig; warnings: string[] } {
  const warnings: string[] = [];
  const finnhubKey = env.FINNHUB_API_KEY?.trim() || null;
  let provider = (env.APEX_PROVIDER?.trim().toLowerCase() || (finnhubKey ? 'finnhub' : 'yahoo')) as ProviderInfo['id'];
  if (!PROVIDERS.includes(provider)) {
    warnings.push(`APEX_PROVIDER="${env.APEX_PROVIDER}" is unknown (use ${PROVIDERS.join(', ')}); using yahoo.`);
    provider = 'yahoo';
  }
  const budget = env.APEX_UPSTREAM_BUDGET_PER_MIN;
  const origins = (env.APEX_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const config: ServerConfig = {
    port: int(env.PORT, 8787, 1, 65535, 'PORT', warnings),
    host: env.HOST?.trim() || '0.0.0.0',
    provider,
    refreshSeconds: int(env.APEX_REFRESH_SECONDS, 20, 5, 3600, 'APEX_REFRESH_SECONDS', warnings),
    maxSymbols: int(env.APEX_MAX_SYMBOLS, 30, 1, 200, 'APEX_MAX_SYMBOLS', warnings),
    budgetPerMinute: budget ? int(budget, 30, 1, 6000, 'APEX_UPSTREAM_BUDGET_PER_MIN', warnings) : null,
    allowedOrigins: origins.length ? origins : DEFAULT_ORIGINS,
    finnhubKey,
    finnhubTimeZone: env.APEX_FINNHUB_TZ?.trim() || 'America/New_York',
    stooqSuffix: env.APEX_STOOQ_SUFFIX?.trim() ?? '.us',
    userAgent: env.APEX_USER_AGENT?.trim() || 'Mozilla/5.0 (compatible; apex-live/1.0)',
    staticDir: env.APEX_STATIC_DIR?.trim() || null,
    trustProxy: /^(1|true|yes)$/i.test(env.APEX_TRUST_PROXY ?? ''),
    maxStreamClients: int(env.APEX_MAX_STREAM_CLIENTS, 100, 1, 10_000, 'APEX_MAX_STREAM_CLIENTS', warnings),
    fredKey: env.FRED_API_KEY?.trim() || null,
    secUserAgent: env.APEX_SEC_USER_AGENT?.trim() || null,
    newsSources: [],
  };
  const rawNews = (env.APEX_NEWS_SOURCES ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const n of rawNews.length ? rawNews : ['yahoo', 'google', 'finnhub']) {
    if ((NEWS_SOURCE_IDS as readonly string[]).includes(n)) {
      if (!config.newsSources.includes(n as (typeof NEWS_SOURCE_IDS)[number])) config.newsSources.push(n as (typeof NEWS_SOURCE_IDS)[number]);
    } else warnings.push(`APEX_NEWS_SOURCES: unknown source "${n}" ignored (use ${NEWS_SOURCE_IDS.join(', ')}).`);
  }
  if (rawNews.includes('finnhub') && !finnhubKey) warnings.push('APEX_NEWS_SOURCES includes finnhub but FINNHUB_API_KEY is not set; Finnhub news is off.');
  if (config.secUserAgent && !/@/.test(config.secUserAgent)) warnings.push('APEX_SEC_USER_AGENT should include a contact e-mail address; the SEC may refuse requests without one.');
  if (provider === 'finnhub' && !finnhubKey) warnings.push('APEX_PROVIDER=finnhub but FINNHUB_API_KEY is not set.');
  if (config.allowedOrigins.includes('*')) warnings.push('APEX_ALLOWED_ORIGINS=* lets any website use this backend\'s upstream request budget.');
  return { config, warnings };
}

/** True when a browser Origin may call the API. Patterns: exact, `*`, or `scheme://*.domain`. */
export function originAllowed(origin: string, allowed: readonly string[]): boolean {
  for (const pattern of allowed) {
    if (pattern === '*' || pattern === origin) return true;
    const m = /^(https?):\/\/\*\.(.+)$/.exec(pattern);
    if (m) {
      try {
        const u = new URL(origin);
        if (u.protocol === `${m[1]}:` && u.hostname.endsWith(`.${m[2]}`) && !u.port) return true;
      } catch {
        /* malformed origin */
      }
    }
  }
  return false;
}
