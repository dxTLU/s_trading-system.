/**
 * APEX backend: live quotes and reference data from free sources.
 *
 *   node server/main.ts            (Node 22.18+ runs TypeScript directly)
 *
 * Polls a free market-data source for the symbols connected browsers ask for,
 * every 20 seconds by default, and pushes the quotes to them over Server-Sent
 * Events. It also fetches news (Yahoo, Google News, Finnhub), US economic series
 * (FRED) and company filings (SEC EDGAR) for the Data Sources page. API keys
 * (if any) stay here and are never sent to the browser.
 * Configuration is by environment variable; see docs/backend.md.
 */
import { loadConfig, SERVER_VERSION } from './config.ts';
import { createProvider } from './providers/index.ts';
import { QuotePoller, type LogFn } from './poller.ts';
import { createApexServer } from './http.ts';
import { createReferenceSources } from './sources/index.ts';

const log: LogFn = (level, message) => {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`;
  if (level === 'error') console.error(line);
  else console.log(line);
};

/** `--provider=simulated --port=8787 --refresh=20 --static=dist` override the matching environment variables. */
const FLAGS: Record<string, string> = { provider: 'APEX_PROVIDER', port: 'PORT', refresh: 'APEX_REFRESH_SECONDS', static: 'APEX_STATIC_DIR', origins: 'APEX_ALLOWED_ORIGINS' };
const env: Record<string, string | undefined> = { ...process.env };
for (const arg of process.argv.slice(2)) {
  const m = /^--([a-z]+)=(.*)$/.exec(arg);
  const name = m ? FLAGS[m[1] as string] : undefined;
  if (m && name) env[name] = m[2];
  else {
    console.error(`Unknown argument ${arg}. Supported: ${Object.keys(FLAGS).map((k) => `--${k}=…`).join(' ')}`);
    process.exit(2);
  }
}

const { config, warnings } = loadConfig(env);
for (const w of warnings) log('warn', w);

let provider: ReturnType<typeof createProvider>;
try {
  provider = createProvider(config);
} catch (e) {
  log('error', (e as Error).message);
  process.exit(1);
}

const poller = new QuotePoller({
  provider,
  refreshMs: config.refreshSeconds * 1000,
  maxSymbols: config.maxSymbols,
  budgetPerMinute: config.budgetPerMinute,
  version: SERVER_VERSION,
  log,
});
const sources = createReferenceSources(config);
const app = createApexServer({ config, poller, sources, log });

app.server.listen(config.port, config.host, () => {
  poller.start();
  const info = provider.info;
  log('info', `APEX live backend v${SERVER_VERSION} listening on http://${config.host}:${config.port}`);
  log('info', `provider: ${info.label}${info.synthetic ? ' — SYNTHETIC prices' : ''}; ${info.delayNote}`);
  const fullSpeed = Math.floor((poller.budgetPerMinute * config.refreshSeconds) / 60) * info.symbolsPerRequest;
  log(
    'info',
    fullSpeed >= config.maxSymbols
      ? `refresh: every ${config.refreshSeconds}s for up to ${config.maxSymbols} symbols (budget ${poller.budgetPerMinute} upstream requests/min)`
      : `refresh: every ${config.refreshSeconds}s for up to ${fullSpeed} symbols; with more, the interval stretches to stay within ${poller.budgetPerMinute} upstream requests/min`,
  );
  const desc = sources.describe(info);
  log('info', `news: ${desc.news.filter((n) => n.enabled).map((n) => n.id).join(', ') || 'off'}`);
  log('info', `economic: ${desc.economic.label}`);
  log('info', `company filings: ${desc.fundamentals.enabled ? desc.fundamentals.label : 'off (set APEX_SEC_USER_AGENT)'}`);
  log('info', `allowed browser origins: ${config.allowedOrigins.join(', ')}`);
  if (config.staticDir) log('info', `serving the APEX web app from ${config.staticDir}`);
});

const shutdown = (signal: string) => {
  log('info', `${signal} received, shutting down`);
  poller.stop();
  void app.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
