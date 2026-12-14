import type { NewsResponse, NewsRow, SourceOutcome } from '../../src/live/protocol.ts';
import { getJson, getText, isNum } from '../providers/util.ts';
import type { FetchLike } from '../providers/types.ts';
import { parseRss, type RssItem } from './rss.ts';

/**
 * Company news from free sources. Each source is optional; the response says
 * which ones answered. Articles are tagged with the requested symbol, and the
 * News engine links further entities itself.
 */
export type NewsSourceId = 'yahoo' | 'google' | 'finnhub';

export interface NewsSourceInfo {
  id: NewsSourceId;
  label: string;
  note: string;
}

export const NEWS_SOURCES: Record<NewsSourceId, NewsSourceInfo> = {
  yahoo: { id: 'yahoo', label: 'Yahoo Finance headlines (RSS, no key)', note: 'Recent headlines for the ticker, usually the last few days. Publisher names are not included.' },
  google: { id: 'google', label: 'Google News (RSS search, no key)', note: 'Search for the ticker and company name; names the publisher of each article. Matches can be loose.' },
  finnhub: { id: 'finnhub', label: 'Finnhub company news (free key)', note: 'Up to a year of company news with publisher and summary. Needs FINNHUB_API_KEY.' },
};

const MAX_BODY = 2000;

const iso = (t: number) => new Date(t).toISOString();

function row(t: number, headline: string, source: string, body: string, url: string, symbol: string): NewsRow {
  return { published_at: iso(t), headline, source, body: body.slice(0, MAX_BODY), url, symbols: symbol };
}

/** Yahoo Finance headline feed. Exported for tests. */
export function yahooRows(items: RssItem[], symbol: string): NewsRow[] {
  return items.filter((i) => i.pubDate !== null).map((i) => row(i.pubDate as number, i.title, 'Yahoo Finance', i.description, i.link, symbol));
}

/**
 * Google News search feed. Titles end with " - Publisher"; that suffix is removed
 * and the publisher becomes the source. Exported for tests.
 */
export function googleRows(items: RssItem[], symbol: string): NewsRow[] {
  return items
    .filter((i) => i.pubDate !== null)
    .map((i) => {
      const source = i.source ?? (/ - ([^-]+)$/.exec(i.title)?.[1]?.trim() || 'Google News');
      const suffix = ` - ${source}`;
      const headline = i.title.endsWith(suffix) ? i.title.slice(0, -suffix.length).trim() : i.title;
      // Google's description repeats the headline and publisher as a link; it adds nothing.
      return row(i.pubDate as number, headline, source, '', i.link, symbol);
    });
}

export interface FinnhubNews {
  datetime?: number;
  headline?: string;
  source?: string;
  summary?: string;
  url?: string;
  related?: string;
}

/** Finnhub /company-news. `datetime` is in seconds. Exported for tests. */
export function finnhubRows(items: FinnhubNews[], symbol: string): NewsRow[] {
  const out: NewsRow[] = [];
  for (const n of items) {
    if (!isNum(n.datetime) || n.datetime <= 0 || !n.headline?.trim()) continue;
    const related = (n.related ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    const symbols = [...new Set([symbol, ...related])].join(';');
    out.push({ ...row(n.datetime * 1000, n.headline.trim(), n.source?.trim() || 'Finnhub', n.summary?.trim() ?? '', n.url ?? '', symbol), symbols });
  }
  return out;
}

/** Drop repeats of the same article (same URL, or same headline within a day). Keeps the earliest. */
export function dedupeNews(rows: NewsRow[]): NewsRow[] {
  const sorted = [...rows].sort((a, b) => a.published_at.localeCompare(b.published_at));
  const urls = new Set<string>();
  const heads = new Map<string, number>();
  const out: NewsRow[] = [];
  for (const r of sorted) {
    const url = r.url.replace(/[?#].*$/, '');
    const head = r.headline.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const t = Date.parse(r.published_at);
    const prev = heads.get(head);
    if ((url && urls.has(url)) || (prev !== undefined && t - prev < 86_400_000)) continue;
    if (url) urls.add(url);
    heads.set(head, t);
    out.push(r);
  }
  return out;
}

export interface NewsFetcherOptions {
  fetch?: FetchLike;
  userAgent: string;
  sources: NewsSourceId[];
  finnhubKey: string | null;
  now?: () => number;
}

export function createNewsFetcher(opts: NewsFetcherOptions) {
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = opts.now ?? Date.now;
  const headers = { 'user-agent': opts.userAgent };
  const sources = opts.sources.filter((s) => s !== 'finnhub' || opts.finnhubKey);

  const fetchOne = async (id: NewsSourceId, symbol: string, companyName: string | null, signal: AbortSignal): Promise<NewsRow[]> => {
    switch (id) {
      case 'yahoo': {
        const xml = await getText(f, `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`, signal, headers);
        return yahooRows(parseRss(xml), symbol);
      }
      case 'google': {
        const q = companyName ? `"${companyName}" OR ${symbol} stock` : `${symbol} stock`;
        const xml = await getText(f, `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, signal, headers);
        return googleRows(parseRss(xml), symbol);
      }
      case 'finnhub': {
        const to = new Date(now()).toISOString().slice(0, 10);
        const from = new Date(now() - 365 * 86_400_000).toISOString().slice(0, 10);
        const json = await getJson<FinnhubNews[] | { error?: string }>(f, `https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}`, signal, { ...headers, 'x-finnhub-token': opts.finnhubKey as string });
        if (!Array.isArray(json)) throw new Error(json.error ?? 'Unexpected Finnhub response');
        return finnhubRows(json, symbol);
      }
    }
  };

  return {
    sources: sources.map((s) => NEWS_SOURCES[s]),
    async news(symbol: string, companyName: string | null, signal: AbortSignal): Promise<NewsResponse> {
      const outcomes: SourceOutcome[] = [];
      const all: NewsRow[] = [];
      await Promise.all(
        sources.map(async (id) => {
          try {
            const rows = await fetchOne(id, symbol, companyName, signal);
            all.push(...rows);
            outcomes.push({ id, label: NEWS_SOURCES[id].label, count: rows.length, error: null });
          } catch (e) {
            outcomes.push({ id, label: NEWS_SOURCES[id].label, count: 0, error: (e as Error).message });
          }
        }),
      );
      outcomes.sort((a, b) => sources.indexOf(a.id as NewsSourceId) - sources.indexOf(b.id as NewsSourceId));
      if (sources.length && outcomes.every((o) => o.error)) throw new Error(`Every news source failed: ${outcomes.map((o) => `${o.id}: ${o.error}`).join('; ')}`);
      return { symbol, rows: dedupeNews(all), sources: outcomes, fetchedAt: now() };
    },
  };
}
