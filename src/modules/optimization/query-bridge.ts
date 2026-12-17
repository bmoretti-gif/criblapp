import { searchRefreshInterval } from '../../services/search-time';
/**
 * The boundary between this agent's modules and the shared Fortinet query
 * library.
 *
 * WHY A BRIDGE INSTEAD OF DIRECT IMPORTS
 * --------------------------------------
 * `src/queries/fortinet.ts` is authored in parallel with these modules. Its
 * builders follow the documented `(ctx) => QuerySpec` / `(ctx, params) =>
 * QuerySpec` convention, but the exact `params` shape and the exact column
 * names each query returns are not part of the written contract. Binding to
 * guessed signatures would turn every small difference into a compile error in
 * a module that is otherwise correct.
 *
 * So: one narrow, loudly-failing boundary. A missing builder becomes an
 * `unsupported` AppError that the panel renders honestly ("this panel needs a
 * query that is not in this build"), never a silent zero. Column names are
 * resolved by shape, not by assumption, and a row that carries no recognizable
 * measure is reported as unknown rather than coerced to 0.
 *
 * Owned by the optimization module because the Optimization Advisor is the
 * heaviest consumer; the Executive Overview and Data Quality modules import it
 * from here so there is exactly one such boundary in the app.
 */

import { useMemo, useRef } from 'react';
import * as fortinetQueries from '../../queries/fortinet';
import { useFilters, useSettings } from '../../app/providers';
import { useResource, type UseResourceResult } from '../../hooks/useResource';
import {
  provenanceFor,
  type QueryContext,
  type QuerySpec,
  type QuerySpecWithDisclosure,
} from '../../queries/types';
import { CriblApiError, invalidateCache } from '../../services/api';
import { assertDatasetUsable, runSearch } from '../../services/cribl-search';
import type { CountRow, MetricKind, NamedSeries, SeriesPoint } from '../../types';

/* ------------------------------------------------------------------ *
 * Builder access
 * ------------------------------------------------------------------ */

export type SearchRow = Record<string, unknown>;

type TolerantBuilder = (ctx: QueryContext, params?: unknown) => QuerySpec;

const REGISTRY = fortinetQueries as unknown as Record<string, TolerantBuilder | undefined>;

/** Query builders these modules rely on, named once so typos fail in one place. */
export const Q = {
  totalEventCount: 'totalEventCount',
  eventsByCategory: 'eventsByCategory',
  eventsOverTime: 'eventsOverTime',
  distinctDeviceCount: 'distinctDeviceCount',
  topPolicies: 'topPolicies',
  topDevices: 'topDevices',
  topApplications: 'topApplications',
  topSourceCountries: 'topSourceCountries',
  quicActivity: 'quicActivity',
  authEvents: 'authEvents',
  wirelessEvents: 'wirelessEvents',
  vpnEvents: 'vpnEvents',
  blockedTraffic: 'blockedTraffic',
  webFilterCategories: 'webFilterCategories',
  appRiskBreakdown: 'appRiskBreakdown',
  datasetFreshness: 'datasetFreshness',
  parsingCompleteness: 'parsingCompleteness',
  unknownActions: 'unknownActions',
  missingIdentifiers: 'missingIdentifiers',
} as const;

/** Whether a builder exists in this build. Used by the diagnostics panel. */
export const hasBuilder = (name: string): boolean => typeof REGISTRY[name] === 'function';

export function buildSpec(name: string, ctx: QueryContext, params?: unknown): QuerySpec {
  const build = REGISTRY[name];
  if (typeof build !== 'function') {
    throw new CriblApiError({
      kind: 'unsupported',
      message: `The shared query library does not provide "${name}".`,
      detail: 'src/queries/fortinet.ts',
      remedy:
        'This panel measures its number with that query builder. Until it exists the ' +
        'panel has nothing to read — it is blank because the query is missing, not ' +
        'because the network is quiet.',
    });
  }
  return params === undefined ? build(ctx) : build(ctx, params);
}

/* ------------------------------------------------------------------ *
 * Running a spec
 * ------------------------------------------------------------------ */

export interface SpecResult<R extends SearchRow = SearchRow> {
  spec: QuerySpec;
  rows: R[];
  truncated: boolean;
  /** From the results header, when the backend reported it. */
  totalEventCount?: number;
  /**
   * Global filters the builder could not express (e.g. a unit filter with no
   * inventory). Panels MUST disclose these — a scoped heading over unscoped
   * numbers is the quietest way for a dashboard to lie.
   */
  unappliedFilters: string[];
}

/**
 * The query context, including the inventory.
 *
 * The inventory is what lets `translateFilters` turn a unit or region filter
 * into a devid predicate; without it those filters come back as unapplied.
 */
export function useQueryContext(): QueryContext {
  const { settings } = useSettings();
  const { filters } = useFilters();
  return useMemo(
    () => ({ dataset: settings.dataset, filters, inventory: settings.inventory }),
    [settings.dataset, settings.inventory, filters],
  );
}

export interface UseSpecOptions {
  /** Provenance kind. Defaults to `measured` — these are instrument reads. */
  kind?: MetricKind;
  enabled?: boolean;
  limit?: number;
  params?: unknown;
}

/**
 * Runs one query builder as a panel resource.
 *
 * The dataset preflight runs per panel rather than per page because a page can
 * mix Search panels with Stream-metric panels, and a missing dataset must not
 * blank the Stream measurements, which are still valid.
 */
export function useSpec<R extends SearchRow = SearchRow>(
  name: string,
  options: UseSpecOptions = {},
): UseResourceResult<SpecResult<R>> {
  const ctx = useQueryContext();
  const { filters, refreshNonce } = useFilters();
  const { settings, loading: settingsLoading } = useSettings();
  const { kind = 'measured', enabled = true, limit, params } = options;
  // Params are usually an inline object literal, so compare by value.
  const paramsKey = params === undefined ? '' : JSON.stringify(params);

  return useResource<SpecResult<R>>(
    async (signal) => {
      const spec = buildSpec(name, ctx, params);
      await assertDatasetUsable(spec.dataset, signal);
      const result = await runSearch<R>({
        query: spec.query,
        dataset: spec.dataset,
        earliest: filters.timeRange.earliest,
        latest: filters.timeRange.latest,
        timezone: filters.timeRange.timezone,
        limit: limit ?? spec.limit ?? 200,
        signal,
      });
      const unappliedFilters = (spec as QuerySpecWithDisclosure).unappliedFilters ?? [];
      const provenance = provenanceFor(spec, filters.timeRange, result, settings.demo.enabled ? 'historical' : kind);
      return {
        data: {
          spec,
          rows: result.rows,
          truncated: result.truncated,
          totalEventCount: result.header.totalEventCount,
          unappliedFilters,
        },
        provenance: unappliedFilters.length
          ? {
              ...provenance,
              complete: false,
              note: [provenance.note, ...unappliedFilters].filter(Boolean).join(' '),
            }
          : provenance,
      };
    },
    [name, paramsKey, ctx.dataset, ctx.inventory, filters, refreshNonce, limit],
    {
      enabled: enabled && !settingsLoading,
      onReload: () => invalidateCache('search:'),
      refreshIntervalMs: searchRefreshInterval(filters.timeRange.earliest, filters.timeRange.latest, settings.refreshIntervalMs),
      isEmpty: (data) => (data as SpecResult<R>).rows.length === 0,
    },
  );
}

/**
 * The same runner for a module-local builder (`./queries.ts`).
 *
 * `cacheKey` must change whenever the builder's parameters change, because the
 * builder function itself is declared inline and cannot be a dependency.
 */
export function useSpecFrom<R extends SearchRow = SearchRow>(
  build: (ctx: QueryContext) => QuerySpec,
  cacheKey: string,
  options: Omit<UseSpecOptions, 'params'> = {},
): UseResourceResult<SpecResult<R>> {
  const ctx = useQueryContext();
  const { filters, refreshNonce } = useFilters();
  const { settings, loading: settingsLoading } = useSettings();
  const { kind = 'measured', enabled = true, limit } = options;
  const buildRef = useRef(build);
  buildRef.current = build;

  return useResource<SpecResult<R>>(
    async (signal) => {
      const spec = buildRef.current(ctx);
      await assertDatasetUsable(spec.dataset, signal);
      const result = await runSearch<R>({
        query: spec.query,
        dataset: spec.dataset,
        earliest: filters.timeRange.earliest,
        latest: filters.timeRange.latest,
        timezone: filters.timeRange.timezone,
        limit: limit ?? spec.limit ?? 200,
        signal,
      });
      const unappliedFilters = (spec as QuerySpecWithDisclosure).unappliedFilters ?? [];
      return {
        data: {
          spec,
          rows: result.rows,
          truncated: result.truncated,
          totalEventCount: result.header.totalEventCount,
          unappliedFilters,
        },
        provenance: provenanceFor(spec, filters.timeRange, result, settings.demo.enabled ? 'historical' : kind),
      };
    },
    [cacheKey, ctx.dataset, ctx.inventory, filters, refreshNonce, limit],
    {
      enabled: enabled && !settingsLoading,
      refreshIntervalMs: searchRefreshInterval(filters.timeRange.earliest, filters.timeRange.latest, settings.refreshIntervalMs),
      isEmpty: (data) => (data as SpecResult<R>).rows.length === 0,
    },
  );
}

/* ------------------------------------------------------------------ *
 * Shape-based row readers
 *
 * Aggregated KQL results name their columns after the aggregation, and the
 * shared library may alias them differently from panel to panel. These readers
 * resolve a column by role, and return `null` — never 0 — when no column plays
 * that role, so a renamed alias shows up as "unknown", not as "no events".
 * ------------------------------------------------------------------ */

const COUNT_ALIASES = [
  'count',
  'events',
  'eventCount',
  'event_count',
  'matched',
  'matches',
  'hits',
  'total',
  'n',
  'value',
];

const BYTES_ALIASES = ['bytes', 'rawBytes', 'raw_bytes', 'totalBytes', 'total_bytes', 'sumBytes', 'size'];

const TIME_ALIASES = ['_time', 'time', '_bucket', 'bucket', 'starttime', 'startTime', 'ts'];

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

/** Reads a numeric column by role; `null` when no candidate column exists. */
export function readNumber(row: SearchRow, aliases: string[]): number | null {
  for (const alias of aliases) {
    if (alias in row) {
      const parsed = toFiniteNumber(row[alias]);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

export const readCount = (row: SearchRow): number | null => readNumber(row, COUNT_ALIASES);
export const readBytes = (row: SearchRow): number | null => readNumber(row, BYTES_ALIASES);

/** Any other numeric column, used when the alias list does not match. */
/** The first non-numeric, non-internal column — the `by` field of a summarize. */
export function readKey(row: SearchRow, preferred?: string): string | null {
  if (preferred && typeof row[preferred] !== 'undefined' && row[preferred] !== null) {
    return String(row[preferred]);
  }
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith('_')) continue;
    if (COUNT_ALIASES.includes(key) || BYTES_ALIASES.includes(key)) continue;
    if (value === null || value === undefined || value === '') continue;
    if (typeof value === 'object') continue;
    if (toFiniteNumber(value) !== null && !preferred) {
      // A numeric `by` field (policyid, appid) is legitimate, but only accept
      // it when no textual column is available; keep scanning first.
      continue;
    }
    return String(value);
  }
  // Second pass: accept a numeric grouping key such as `policyid`.
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith('_')) continue;
    if (COUNT_ALIASES.includes(key) || BYTES_ALIASES.includes(key)) continue;
    if (value === null || value === undefined || value === '') continue;
    return String(value);
  }
  return null;
}

/** Maps `summarize ... by X` rows onto the shared `CountRow` shape. */
export function toCountRows(rows: SearchRow[], keyField?: string): CountRow[] {
  const out: CountRow[] = [];
  for (const row of rows) {
    const key = readKey(row, keyField);
    if (key === null) continue;
    const bytes = readBytes(row);
    const count = readCount(row);
    // A numeric policy identifier or raw byte column is not an event count.
    if (count === null) continue;
    out.push({ key, count, bytes: bytes ?? undefined });
  }
  return out;
}

/**
 * Reads a single scalar out of a one-row aggregate, e.g. `count()` or `dcount`.
 * Returns `null` when the query produced no row — the caller renders UNKNOWN.
 */
export function readScalar(rows: SearchRow[], aliases: string[] = COUNT_ALIASES): number | null {
  const row = rows[0];
  if (!row) return null;
  const known = readNumber(row, aliases);
  if (known !== null) return known;
  const candidates = Object.entries(row).filter(([key,value]) =>
    !BYTES_ALIASES.includes(key) && !TIME_ALIASES.includes(key) &&
    !/^(?:policyid|appid|devid|srcport|dstport|id)$/.test(key) && toFiniteNumber(value)!==null);
  return candidates.length === 1 ? toFiniteNumber(candidates[0][1]) : null;
}

/**
 * Converts `timestats` output into named series.
 *
 * Epochs arrive either in milliseconds (`_time` from Search) or seconds
 * (metrics-style `starttime`); both are normalized to ms so charts share one
 * axis convention.
 */
export function toSeries(rows: SearchRow[], fallbackName = 'events'): NamedSeries[] {
  const timeField = TIME_ALIASES.find((alias) => rows.some((row) => alias in row));
  if (!timeField) return [];

  const groupField = Object.keys(rows[0] ?? {}).find(
    (key) =>
      key !== timeField &&
      !key.startsWith('_') &&
      !COUNT_ALIASES.includes(key) &&
      !BYTES_ALIASES.includes(key) &&
      typeof rows[0]?.[key] === 'string',
  );

  const byName = new Map<string, SeriesPoint[]>();
  for (const row of rows) {
    const t = normalizeEpochMs(row[timeField]);
    if (t === null) continue;
    const value = readCount(row) ?? readBytes(row);
    if (value === null) continue;
    const name = groupField ? String(row[groupField] ?? 'unknown') : fallbackName;
    const points = byName.get(name);
    if (points) points.push({ t, value });
    else byName.set(name, [{ t, value }]);
  }

  return [...byName.entries()]
    .map(([name, points]) => ({ name, points: points.sort((a, b) => a.t - b.t) }))
    .sort((a, b) => total(b.points) - total(a.points));
}

const total = (points: SeriesPoint[]): number => points.reduce((sum, p) => sum + p.value, 0);

/** Epoch seconds, milliseconds and ISO strings all normalize to epoch ms. */
export function normalizeEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Anything below ~1e11 is seconds; 1e11 ms is 1973, 1e11 s is year 5138.
    return value < 1e11 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && value.trim()) return numeric < 1e11 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}
