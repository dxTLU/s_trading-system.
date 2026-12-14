import type { EconomicPreset, EconomicResponse, EconomicRow } from '../../src/live/protocol.ts';
import { getJson, getText, mapLimit } from '../providers/util.ts';
import { UpstreamError, type FetchLike } from '../providers/types.ts';

/**
 * US macroeconomic series from FRED (Federal Reserve Bank of St. Louis).
 *
 * With a free FRED API key, observations come from ALFRED's vintage archive:
 * each value carries the date it was first published, and every revision is a
 * separate row, so the Economic engine sees exactly what was known at the time.
 * Without a key, the public CSV download is used: latest values only, and APEX
 * estimates release dates (and flags them).
 */

interface PresetSpec extends EconomicPreset {
  /** FRED `units` / fredgraph `transformation` code. */
  units: 'lin' | 'chg' | 'pch' | 'pc1';
  unit: string;
  frequency: string;
}

export const FRED_PRESETS: PresetSpec[] = [
  { id: 'CPI_YOY', name: 'Consumer prices (y/y)', sourceId: 'CPIAUCSL', units: 'pc1', transformation: 'percent change from a year ago', unit: '%', frequency: 'monthly' },
  { id: 'CORE_CPI_YOY', name: 'Core consumer prices (y/y)', sourceId: 'CPILFESL', units: 'pc1', transformation: 'percent change from a year ago', unit: '%', frequency: 'monthly' },
  { id: 'PPI_YOY', name: 'Producer prices, final demand (y/y)', sourceId: 'PPIFIS', units: 'pc1', transformation: 'percent change from a year ago', unit: '%', frequency: 'monthly' },
  { id: 'POLICY_RATE', name: 'Federal funds effective rate', sourceId: 'FEDFUNDS', units: 'lin', transformation: 'none', unit: '%', frequency: 'monthly' },
  { id: 'YIELD_10Y', name: '10-year Treasury yield', sourceId: 'DGS10', units: 'lin', transformation: 'none', unit: '%', frequency: 'daily' },
  { id: 'YIELD_2Y', name: '2-year Treasury yield', sourceId: 'DGS2', units: 'lin', transformation: 'none', unit: '%', frequency: 'daily' },
  { id: 'GDP_QOQ_SAAR', name: 'Real GDP growth (q/q annualised)', sourceId: 'A191RL1Q225SBEA', units: 'lin', transformation: 'none (published as a rate)', unit: '%', frequency: 'quarterly' },
  { id: 'UNEMPLOYMENT', name: 'Unemployment rate', sourceId: 'UNRATE', units: 'lin', transformation: 'none', unit: '%', frequency: 'monthly' },
  { id: 'PAYROLLS', name: 'Nonfarm payrolls change', sourceId: 'PAYEMS', units: 'chg', transformation: 'change from the previous month (thousands)', unit: 'k', frequency: 'monthly' },
  { id: 'CONSUMER_CONFIDENCE', name: 'University of Michigan consumer sentiment', sourceId: 'UMCSENT', units: 'lin', transformation: 'none', unit: 'index', frequency: 'monthly' },
  { id: 'RETAIL_SALES_MOM', name: 'Retail sales (m/m)', sourceId: 'RSAFS', units: 'pch', transformation: 'percent change from the previous month', unit: '%', frequency: 'monthly' },
  { id: 'GOV_DEBT_GDP', name: 'Federal debt (% GDP)', sourceId: 'GFDEGDQ188S', units: 'lin', transformation: 'none', unit: '% GDP', frequency: 'quarterly' },
  { id: 'FX_INDEX', name: 'Trade-weighted US dollar index (broad)', sourceId: 'DTWEXBGS', units: 'lin', transformation: 'none', unit: 'index', frequency: 'daily' },
  { id: 'OIL', name: 'WTI crude oil price', sourceId: 'DCOILWTICO', units: 'lin', transformation: 'none', unit: 'USD/bbl', frequency: 'daily' },
];

export const PRESET_BY_ID = new Map(FRED_PRESETS.map((p) => [p.id, p]));

/** FRED dates are days. A release is visible from the end of its release day (UTC), which never shows a value early. */
const releaseTime = (date: string) => `${date}T23:59:00Z`;

const YEAR_MS = 365.25 * 86_400_000;

export interface AlfredObservation {
  realtime_start?: string;
  realtime_end?: string;
  date?: string;
  value?: string;
}

/**
 * Turn ALFRED vintage observations into release rows. Values FRED loaded in bulk
 * when it started keeping vintages carry the load date, not their real release
 * date; for observations more than a year older than that date the release date
 * is left empty so APEX estimates it (and flags the estimate). Exported for tests.
 */
export function alfredRows(obs: AlfredObservation[], p: PresetSpec): EconomicRow[] {
  const valid = obs.filter((o) => /^\d{4}-\d{2}-\d{2}$/.test(o.date ?? '') && /^\d{4}-\d{2}-\d{2}$/.test(o.realtime_start ?? '') && o.value !== undefined && o.value !== '.' && Number.isFinite(Number(o.value)));
  if (!valid.length) return [];
  const firstVintage = valid.reduce((m, o) => ((o.realtime_start as string) < m ? (o.realtime_start as string) : m), '9999-12-31');
  const firstVintageMs = Date.parse(firstVintage);
  return valid.map((o) => {
    const bulk = o.realtime_start === firstVintage && firstVintageMs - Date.parse(o.date as string) > YEAR_MS;
    return {
      indicator: p.id,
      name: p.name,
      period: o.date as string,
      released_at: bulk ? '' : releaseTime(o.realtime_start as string),
      value: String(Number(o.value)),
      unit: p.unit,
      frequency: p.frequency,
      region: 'United States',
    };
  });
}

/** Parse fredgraph.csv (header `observation_date,<ID>` or the older `DATE,<ID>`). Exported for tests. */
export function fredCsvRows(text: string, p: PresetSpec, fromDate: string): EconomicRow[] {
  const lines = text.trim().split(/\r?\n/);
  const header = (lines[0] ?? '').toLowerCase();
  if (!/^(observation_date|date),/.test(header)) throw new UpstreamError('FRED returned an unexpected response');
  const rows: EconomicRow[] = [];
  for (const line of lines.slice(1)) {
    const [date = '', raw = ''] = line.split(',').map((s) => s.trim());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < fromDate || raw === '' || raw === '.' || !Number.isFinite(Number(raw))) continue;
    rows.push({ indicator: p.id, name: p.name, period: date, released_at: '', value: String(Number(raw)), unit: p.unit, frequency: p.frequency, region: 'United States' });
  }
  return rows;
}

export interface FredOptions {
  fetch?: FetchLike;
  apiKey: string | null;
  userAgent: string;
  now?: () => number;
}

export function createFredFetcher(opts: FredOptions) {
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = opts.now ?? Date.now;
  const headers = { 'user-agent': opts.userAgent };
  const vintages = !!opts.apiKey;

  const one = async (p: PresetSpec, from: string, signal: AbortSignal): Promise<EconomicRow[]> => {
    if (opts.apiKey) {
      // FRED only accepts the key as a query parameter. This URL is never logged.
      const url =
        `https://api.stlouisfed.org/fred/series/observations?series_id=${p.sourceId}&units=${p.units}&observation_start=${from}` +
        `&realtime_start=1776-07-04&realtime_end=9999-12-31&file_type=json&api_key=${encodeURIComponent(opts.apiKey)}`;
      const json = await getJson<{ observations?: AlfredObservation[]; error_message?: string }>(f, url, signal, headers);
      if (!Array.isArray(json.observations)) throw new UpstreamError(json.error_message ?? 'FRED returned no observations');
      return alfredRows(json.observations, p);
    }
    const text = await getText(f, `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${p.sourceId}&cosd=${from}&transformation=${p.units}`, signal, headers);
    return fredCsvRows(text, p, from);
  };

  return {
    vintages,
    label: vintages ? 'FRED / ALFRED (free key, real release dates and revisions)' : 'FRED CSV (no key, latest values, estimated release dates)',
    note: vintages
      ? 'Each value carries its first publication date, and revisions are kept as later releases. Release times are taken as the end of the release day (UTC).'
      : 'Without FRED_API_KEY only the latest revised values are available, so release dates are estimated from typical publication lags and flagged. A free key gives real release dates and revisions.',
    async series(ids: string[], years: number, signal: AbortSignal): Promise<EconomicResponse> {
      const from = new Date(now() - years * YEAR_MS).toISOString().slice(0, 10);
      const presets = ids.map((id) => PRESET_BY_ID.get(id)).filter((p): p is PresetSpec => !!p);
      const results = await mapLimit(presets, 3, async (p) => {
        try {
          const rows = await one(p, from, signal);
          return { p, rows, error: rows.length ? null : 'No observations in range' };
        } catch (e) {
          return { p, rows: [] as EconomicRow[], error: (e as Error).message };
        }
      });
      if (results.length && results.every((r) => r.error && !r.rows.length)) throw new UpstreamError(`FRED: ${results[0]?.error}`);
      return {
        rows: results.flatMap((r) => r.rows),
        series: results.map((r) => ({ id: r.p.id, sourceId: r.p.sourceId, observations: r.rows.length, vintages, error: r.error })),
        vintages,
        provider: vintages ? 'fred-alfred' : 'fred-csv',
        fetchedAt: now(),
      };
    },
  };
}
