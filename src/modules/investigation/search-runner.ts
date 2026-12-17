import { searchRefreshInterval } from '../../services/search-time';
/**
 * Panel-level data access for the operations modules.
 *
 * Eight feature modules run the same three steps for every panel — build a
 * `QuerySpec`, run it through `runSearch`, turn flat NDJSON rows into the
 * shared aggregate shapes — so they are implemented once here instead of eight
 * times. It lives under `investigation/` only because the operations agent owns
 * that folder; it is module-agnostic and should be promoted to `src/hooks/`
 * (the hooks) and `src/queries/` (the row parsers) by the orchestrator.
 *
 * Two deliberate behaviours:
 *
 *   - Row parsing is tolerant about column naming and about whether `_time`
 *     arrives as epoch seconds, epoch milliseconds or an ISO string. Cribl
 *     Search's `timestats` also emits either a long (`_time, <by>, count`) or a
 *     wide (`_time, <series…>`) table depending on the aggregation, and a panel
 *     must not render an empty chart because it guessed the wrong one.
 *   - A row whose measure cannot be read is dropped, never coerced to 0. A
 *     fabricated zero is indistinguishable from a measurement.
 */

import { useMemo } from 'react';
import { useFilters, useSettings } from '../../app/providers';
import { useResource, type UseResourceResult } from '../../hooks/useResource';
import { translateFilters } from '../../queries/kql';
import {
  provenanceFor,
  type QueryContext,
  type QuerySpec,
  type QuerySpecWithDisclosure,
} from '../../queries/types';
import { assertDatasetUsable, runSearch } from '../../services/cribl-search';
import { invalidateCache } from '../../services/api';
import type { CountRow, NamedSeries, Provenance, SeriesPoint, TimeRange } from '../../types';
import { UNKNOWN } from '../../utils/format';

/** A raw search row before it is shaped into a typed aggregate. */
export type Row = Record<string, unknown>;

/* ------------------------------------------------------------------ *
 * Builder invocation seam
 * ------------------------------------------------------------------ */

/**
 * Invokes a shared query builder without binding the caller to its exact
 * parameter object.
 *
 * `src/queries/fortinet.ts` is authored in parallel with these modules, and the
 * builders differ only in whether they accept an options bag (`{ limit }`,
 * `{ span }`, `{ predicate }`) or derive everything from the context. Passing
 * the bag through an intentionally loose call keeps a signature difference out
 * of 40 call sites. TIGHTEN THIS once the query library is final: replace
 * `callSpec` with direct calls and let the compiler check the params.
 */
export function callSpec(
  builder: unknown,
  ctx: QueryContext,
  params?: Record<string, unknown>,
): QuerySpec {
  const fn = builder as ((c: QueryContext, p?: Record<string, unknown>) => QuerySpec) | undefined;
  if (typeof fn !== 'function') {
    throw new Error('Query builder is not available in src/queries/fortinet.ts');
  }
  return fn(ctx, params);
}

/* ------------------------------------------------------------------ *
 * Running a spec
 * ------------------------------------------------------------------ */

export interface SpecResult<R> {
  rows: R[];
  provenance: Provenance;
  truncated: boolean;
}

/** Default row cap. Panels aggregate in KQL, so tens of rows is the norm. */
const DEFAULT_LIMIT = 500;

export async function runSpec<R = Row>(
  spec: QuerySpec,
  timeRange: TimeRange,
  signal: AbortSignal,
): Promise<SpecResult<R>> {
  const result = await runSearch<R>({
    query: spec.query,
    dataset: spec.dataset,
    earliest: timeRange.earliest,
    latest: timeRange.latest,
    timezone: timeRange.timezone,
    limit: spec.limit ?? DEFAULT_LIMIT,
    signal,
  });
  return {
    rows: result.rows,
    provenance: provenanceFor(spec, timeRange, result),
    truncated: result.truncated,
  };
}

/* ------------------------------------------------------------------ *
 * Hooks
 * ------------------------------------------------------------------ */

/**
 * The dataset, global filters and inventory every builder needs.
 *
 * The inventory is part of the context because a unit- or region-scoped filter
 * cannot be expressed as a predicate without it — see `translateFilters`.
 */
export function useQueryContext(): QueryContext {
  const { settings } = useSettings();
  const { filters } = useFilters();
  return useMemo(
    () => ({ dataset: settings.dataset, filters, inventory: settings.inventory }),
    [settings.dataset, filters, settings.inventory],
  );
}

/**
 * Global filters that could not be turned into a predicate.
 *
 * Pages render this as a banner and panels pass it through as `caveats`, so a
 * unit-scoped heading above whole-estate numbers is impossible to produce
 * silently.
 */
export function useFilterDisclosure(): string[] {
  const { filters } = useFilters();
  const { settings } = useSettings();
  return useMemo(
    () => translateFilters(filters, settings.inventory).unapplied,
    [filters, settings.inventory],
  );
}

/**
 * One dataset-existence preflight per page.
 *
 * A query against a dataset that does not exist completes with zero events and
 * no error, so without this every panel on the page would quietly claim "no
 * activity". Running it once turns N misleading empty panels into one
 * `dataset-missing` error carrying the configuration remedy.
 */
export function useDatasetPreflight(): UseResourceResult<string> {
  const { settings } = useSettings();
  const { refreshNonce } = useFilters();
  return useResource<string>(
    async (signal) => {
      await assertDatasetUsable(settings.dataset, signal);
      return { data: settings.dataset };
    },
    [settings.dataset, refreshNonce],
    { isEmpty: () => false },
  );
}

export interface SpecResourceOptions<T> {
  enabled?: boolean;
  /** Extra values the builder closes over, beyond dataset/filters/refresh. */
  deps?: ReadonlyArray<unknown>;
  isEmpty?: (data: T) => boolean;
}

export interface SpecResourceResult<T> extends UseResourceResult<T> {
  /** The spec that was (or will be) run, for `QueryInspector` and deep links. */
  spec: QuerySpecWithDisclosure | null;
  /** Global filters this query could not express. Render as caveats. */
  unapplied: string[];
}

/**
 * The one hook a panel needs: build a spec from the live context, run it, shape
 * the rows.
 *
 * The spec is built during render, not inside the fetcher, for two reasons:
 * the query text is the honest identity of the request (a better dependency
 * than the filter object), and `unappliedFilters` has to be readable
 * synchronously so the panel can disclose a dropped filter next to the number
 * rather than one render later.
 */
export function useSpecResource<T>(
  build: (ctx: QueryContext) => QuerySpec | QuerySpecWithDisclosure,
  map: (rows: Row[], info: { truncated: boolean }) => T,
  options: SpecResourceOptions<T> = {},
): SpecResourceResult<T> {
  const ctx = useQueryContext();
  const { filters, refreshNonce } = useFilters();
  const { settings,loading:settingsLoading } = useSettings();
  const enabled = (options.enabled ?? true) && !settingsLoading;
  const { earliest, latest } = filters.timeRange;

  // A builder throws on an unsafe identifier. Surfacing that as a panel error
  // beats crashing the module boundary.
  const built = useMemo<{ spec: QuerySpecWithDisclosure | null; error: unknown }>(() => {
    if (!enabled) return { spec: null, error: null };
    try {
      return { spec: build(ctx) as QuerySpecWithDisclosure, error: null };
    } catch (error) {
      return { spec: null, error };
    }
    // `build` is declared inline by every caller, so it cannot be a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, enabled, ...(options.deps ?? [])]);

  const result = useResource<T>(
    async (signal) => {
      if (built.error) throw built.error;
      if (!built.spec) throw new Error('No query to run');
      const { rows, provenance, truncated } = await runSpec<Row>(
        built.spec,
        filters.timeRange,
        signal,
      );
      return { data: map(rows, { truncated }), provenance:settings.demo.enabled?{...provenance,kind:'historical' as const,note:'Historical demo: partial exported sample; not complete period totals. '+(provenance.note??'')}:provenance };
    },
    [built.spec?.query, built.error, earliest, latest, filters.timeRange.timezone, refreshNonce, enabled,settings.demo.enabled],
    {
      enabled,
      refreshIntervalMs: searchRefreshInterval(filters.timeRange.earliest, filters.timeRange.latest, settings.refreshIntervalMs),
      onReload: () => invalidateCache('search:'),
      isEmpty: options.isEmpty as ((data: unknown) => boolean) | undefined,
    },
  );

  return useMemo(
    () => ({ ...result, spec: built.spec, unapplied: built.spec?.unappliedFilters ?? [] }),
    [result, built.spec],
  );
}

/* ------------------------------------------------------------------ *
 * Scalar readers
 * ------------------------------------------------------------------ */

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/** First readable string among several candidate column names. */
export function pick(row: Row, ...fields: string[]): string | undefined {
  for (const field of fields) {
    const value = asString(row[field]);
    if (value !== undefined) return value;
  }
  return undefined;
}

const MEASURE_ALIASES = ['count', 'events', 'total', 'c', 'value', '_count', 'count_'];

/** The measure column of an aggregate row, tolerant of the builder's alias. */
export function measureOf(row: Row, preferred?: string, exclude: string[] = []): number | null {
  if (preferred) {
    return asNumber(row[preferred]);
  }
  for (const alias of MEASURE_ALIASES) {
    const value = asNumber(row[alias]);
    if (value !== null) return value;
  }
  // Last resort: the only numeric column that is not a grouping key.
  const candidates: number[] = [];
  for (const [key, raw] of Object.entries(row)) {
    if (exclude.includes(key) || key.startsWith('_') || ['limit','offset','persistedEventCount','totalEventCount'].includes(key)) continue;
    const value = asNumber(raw);
    if (value !== null) candidates.push(value);
  }
  return candidates.length === 1 ? candidates[0] : null;
}

/**
 * A single aggregate value, e.g. `summarize count=count()` returning one row.
 * Returns null — not 0 — when the measure is unreadable or absent.
 */
export function scalarOf(rows: Row[], preferred?: string): number | null {
  if (rows.length === 0) return null;
  return measureOf(rows[0], preferred);
}

/** Sum of a measure across aggregate rows, or null when nothing was readable. */
export function sumOf(rows: Row[], preferred?: string): number | null {
  let total = 0;
  let seen = false;
  for (const row of rows) {
    const value = measureOf(row, preferred);
    if (value === null) continue;
    total += value;
    seen = true;
  }
  return seen ? total : null;
}

/* ------------------------------------------------------------------ *
 * Time
 * ------------------------------------------------------------------ */

const TIME_FIELDS = ['_time', 'time', '_bin', 'bin', 'timestamp'];

/**
 * Normalizes a Cribl timestamp to epoch milliseconds.
 *
 * Search returns `_time` as epoch SECONDS (often fractional) for event data but
 * milliseconds in some aggregations, so the magnitude decides: anything below
 * ~Sep 2001 in ms is far more plausibly a seconds value.
 */
export function toEpochMs(value: unknown): number | null {
  const numeric = asNumber(value);
  if (numeric !== null) {
    if (numeric <= 0) return null;
    return numeric < 1e11 ? Math.round(numeric * 1000) : Math.round(numeric);
  }
  const text = asString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : parsed;
}

export function rowTime(row: Row): number | null {
  for (const field of TIME_FIELDS) {
    if (field in row) {
      const t = toEpochMs(row[field]);
      if (t !== null) return t;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Aggregate shaping
 * ------------------------------------------------------------------ */

export interface CountRowOptions {
  /** Explicit measure column, when the builder aliased it. */
  countField?: string;
  /** Secondary measure column, usually `bytes`. */
  bytesField?: string;
  /** Additional key columns tried in order when the first is absent. */
  fallbackKeys?: string[];
  /** Cap the returned rows after sorting. */
  limit?: number;
  /** Sort descending by count. Off when the builder already sorted. */
  sort?: boolean;
}

/**
 * Shapes `summarize count() by <field>` rows into `CountRow[]`.
 *
 * A row whose grouping key is absent becomes an explicit unknown bucket rather
 * than being dropped: "12% of blocks have no policy id" is itself a finding,
 * and silently discarding those rows would make the chart add up to less than
 * the total without saying so.
 */
export function countRows(rows: Row[], keyField: string, options: CountRowOptions = {}): CountRow[] {
  const keys = [keyField, ...(options.fallbackKeys ?? [])];
  const out: CountRow[] = [];
  for (const row of rows) {
    const count = measureOf(row, options.countField, keys);
    if (count === null) continue;
    const bytes = options.bytesField ? asNumber(row[options.bytesField]) : asNumber(row.bytes);
    out.push({
      key: pick(row, ...keys) ?? UNKNOWN,
      count,
      bytes: bytes ?? undefined,
    });
  }
  if (options.sort !== false) out.sort((a, b) => b.count - a.count);
  return options.limit ? out.slice(0, options.limit) : out;
}

export interface SeriesOptions {
  /** Grouping column for a long-format `timestats … by <field>` result. */
  byField?: string;
  /** Measure column, when the builder aliased it. */
  valueField?: string;
  /** Name for the single series produced by an ungrouped timechart. */
  seriesName?: string;
}

/**
 * Shapes a timechart result into `NamedSeries[]`, handling both layouts
 * `timestats` can produce.
 *
 * Long:  `_time, <byField>, count`  -> one series per distinct byField value
 * Wide:  `_time, seriesA, seriesB`  -> one series per numeric column
 */
export function seriesFrom(rows: Row[], options: SeriesOptions = {}): NamedSeries[] {
  if (rows.length === 0) return [];

  const sample = rows.find((row) => rowTime(row) !== null) ?? rows[0];
  const timeField = TIME_FIELDS.find((field) => field in sample);
  const byField =
    options.byField && asString(sample[options.byField]) !== undefined ? options.byField : undefined;

  const buckets = new Map<string, SeriesPoint[]>();
  const push = (name: string, point: SeriesPoint) => {
    const list = buckets.get(name);
    if (list) list.push(point);
    else buckets.set(name, [point]);
  };

  if (byField) {
    for (const row of rows) {
      const t = rowTime(row);
      const value = measureOf(row, options.valueField, [byField, ...(timeField ? [timeField] : [])]);
      if (t === null || value === null) continue;
      push(asString(row[byField]) ?? UNKNOWN, { t, value });
    }
  } else {
    // Wide layout: every numeric column other than the time column is a series.
    const valueColumns = options.valueField
      ? [options.valueField]
      : Object.keys(sample).filter(
          (key) => key !== timeField && !TIME_FIELDS.includes(key) && asNumber(sample[key]) !== null,
        );
    const single = valueColumns.length === 1;
    for (const row of rows) {
      const t = rowTime(row);
      if (t === null) continue;
      for (const column of valueColumns) {
        const value = asNumber(row[column]);
        if (value === null) continue;
        push(single ? (options.seriesName ?? column) : column, { t, value });
      }
    }
  }

  return [...buckets.entries()]
    .map(([name, points]) => ({ name, points: points.sort((a, b) => a.t - b.t) }))
    .filter((series) => series.points.length > 0);
}

/** Total of every point across every series — used for "events in window" KPIs. */
export function seriesTotal(series: NamedSeries[]): number | null {
  if (series.length === 0) return null;
  return series.reduce(
    (total, s) => total + s.points.reduce((sum, point) => sum + point.value, 0),
    0,
  );
}

/** Flattens one series for a `MetricCard` sparkline. */
export function sparklineOf(series: NamedSeries[]): SeriesPoint[] | undefined {
  if (series.length === 0) return undefined;
  if (series.length === 1) return series[0].points;
  const merged = new Map<number, number>();
  for (const s of series) {
    for (const point of s.points) merged.set(point.t, (merged.get(point.t) ?? 0) + point.value);
  }
  return [...merged.entries()].map(([t, value]) => ({ t, value })).sort((a, b) => a.t - b.t);
}
