import { SymbolError, UpstreamError, type FetchLike } from './types.ts';

const DEFAULT_TIMEOUT_MS = 10_000;

/** GET a URL and return its body, mapping HTTP failures to UpstreamError. */
export async function getText(
  fetchImpl: FetchLike,
  url: string,
  signal: AbortSignal,
  headers: Record<string, string> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<string> {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, { headers, signal: combined });
  } catch (e) {
    const err = e as Error;
    if (err.name === 'TimeoutError') throw new UpstreamError(`Upstream timed out after ${timeoutMs / 1000}s`);
    if (err.name === 'AbortError') throw new UpstreamError('Request aborted');
    throw new UpstreamError(`Upstream unreachable: ${err.message}`);
  }
  const body = await res.text();
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    throw new UpstreamError('Upstream rate limit reached (HTTP 429)', 429, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
  }
  if (res.status === 404) throw new SymbolError('Not found at the provider');
  if (res.status === 401 || res.status === 403) throw new UpstreamError(`Upstream refused the request (HTTP ${res.status}) — check the API key or the provider's access rules`, res.status);
  if (!res.ok) throw new UpstreamError(`Upstream HTTP ${res.status}`, res.status);
  return body;
}

export async function getJson<T>(fetchImpl: FetchLike, url: string, signal: AbortSignal, headers: Record<string, string> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const text = await getText(fetchImpl, url, signal, { accept: 'application/json', ...headers }, timeoutMs);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new UpstreamError('Upstream returned invalid JSON');
  }
}

/** Run `fn` over `items` with at most `limit` calls in flight. Results keep input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** YYYY-MM-DD of an instant, at a fixed UTC offset in seconds (e.g. -18000 for EST). */
export function dateAtOffset(ms: number, offsetSeconds: number): string {
  return new Date(ms + offsetSeconds * 1000).toISOString().slice(0, 10);
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(timeZone: string): Intl.DateTimeFormat {
  let f = dtfCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    dtfCache.set(timeZone, f);
  }
  return f;
}

/** YYYY-MM-DD of an instant in an IANA time zone. */
export function dateInZone(ms: number, timeZone: string): string {
  const p = Object.fromEntries(dtf(timeZone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** Convert a wall-clock date and time in an IANA zone to UTC ms. */
export function zonedTimeToUtc(date: string, time: string, timeZone: string): number {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h = 0, mi = 0, s = 0] = time.split(':').map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  // Offset of the zone at (approximately) that instant; one correction step handles DST edges.
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(dtf(timeZone).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - t;
  };
  let t = asUtc - offsetAt(asUtc);
  t = asUtc - offsetAt(t);
  return t;
}

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const numOrNull = (v: unknown): number | null => (isNum(v) ? v : null);
