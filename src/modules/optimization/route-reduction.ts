/**
 * Metric A — measured Cribl Stream route processing.
 *
 * This file is the only place in these six modules that turns Stream route
 * metrics into something a screen can render, which is how the Executive
 * Overview, the Optimization Advisor, the ROI model and Governance are
 * guaranteed to agree about the same window.
 *
 * It owns three judgements, all deliberately centralized:
 *
 *  1. WHICH ROUTES. Only routes that actually reported metrics in the window
 *     exist here (`enumerateRouteMetrics`). The app never hardcodes a route
 *     name — the validation org proved that `POV-Original` / `POV-Optimized` do
 *     not exist, and a hardcoded name produces a confidently empty panel.
 *
 *  2. WHETHER A PERCENTAGE MAY BE PUBLISHED. `isReductionPublishable` decides;
 *     nothing here second-guesses it. On live data the Fortinet demo routes
 *     report Bytes Out ABOVE Bytes In and one of them emits 2x the events it
 *     receives, so `(in-out)/in` would headline "-122% reduction". When the
 *     figure is not publishable the caller renders measured bytes plus the
 *     caveat text instead of a percentage.
 *
 *  3. HOW AN AGGREGATE INHERITS CAVEATS. An estate-wide reduction is only
 *     publishable when EVERY contributing route is. One fan-out route poisons
 *     the aggregate, because the numerator and denominator then count different
 *     populations of events.
 */

import { useMemo } from 'react';
import { useFilters, useSettings } from '../../app/providers';
import { useResource, type UseResourceResult } from '../../hooks/useResource';
import { CriblApiError } from '../../services/api';
import { listRoutesForGroups, listWorkerGroups } from '../../services/cribl-stream';
import {
  bucketSecondsForRange,
  compareRoutes,
  computeReduction,
  enumerateRouteMetrics,
  fetchRouteBuckets,
  type RouteComparison,
  type RouteMetricInventory,
} from '../../services/route-metrics';
import { resolveCriblTime } from '../../utils/format';
import type {
  DeliveredPayloadComparison,
  Provenance,
  Resource,
  RouteMetricBucket,
  RouteReduction,
  SeriesPoint,
  StreamRoute,
  TimeRange,
} from '../../types';

/* ------------------------------------------------------------------ *
 * The measurement
 * ------------------------------------------------------------------ */

/** The exact call behind every Metric A figure, shown in the query inspector. */
export const ROUTE_METRICS_QUERY_TEXT = [
  'POST /api/v1/system/metrics/query',
  "  aggregations: sum('route.in_bytes')  as bytesIn",
  "                sum('route.out_bytes') as bytesOut",
  "                sum('route.in_events') as eventsIn",
  "                sum('route.out_events') as eventsOut",
  "                sum('route.dropped_events') as eventsDropped",
  "  splitBys:     ['route', 'name', '__worker_group']",
  '  note:         /system/* is not group-contextual; worker-group scoping is',
  '                done with the __worker_group dimension.',
].join('\n');

export interface RouteMetricsSnapshot {
  /** Routes and worker groups that genuinely reported metrics in the window. */
  inventory: RouteMetricInventory;
  reductions: RouteReduction[];
  buckets: RouteMetricBucket[];
  bucketSeconds: number;
  expectedBuckets: number;
  window: { earliest: number; latest: number };
  /** Route table from Stream config, for disabled state and output ids. */
  routes: StreamRoute[];
  /** Groups whose route table could not be read. Surfaced, never swallowed. */
  routeFailures: Array<{ group: string; message: string }>;
  workerGroupsQueried: string[];
}

export interface UseRouteMetricsOptions {
  /** Restrict the metrics query to these route ids. Empty means all. */
  routes?: string[];
  /** Overrides the worker groups from Settings. */
  workerGroups?: string[];
  enabled?: boolean;
}

/**
 * Fetches and reduces Stream route throughput for the global time range.
 *
 * The range is resolved to epoch ms locally because the metrics API takes
 * absolute bounds, not Cribl relative expressions. An unresolvable range is an
 * error, not a silent fallback to "now" — querying the wrong window and calling
 * it a measurement is exactly the failure this app is built to avoid.
 */
export function useRouteMetrics(
  options: UseRouteMetricsOptions = {},
): UseResourceResult<RouteMetricsSnapshot> {
  const { settings } = useSettings();
  const { filters, refreshNonce } = useFilters();
  const { routes = [], workerGroups, enabled = true } = options;

  const groupScope = workerGroups ?? settings.workerGroups;
  const routesKey = routes.join(',');
  const groupsKey = groupScope.join(',');

  return useResource<RouteMetricsSnapshot>(
    async (signal) => {
      const { earliest, latest } = resolveWindow(filters.timeRange);

      const inventory = await enumerateRouteMetrics(earliest, latest, signal);

      // Reading the route table tells us which routes are disabled and where
      // they deliver. It is a separate, group-contextual API, so a group we
      // cannot read must degrade to "unknown", not to "enabled".
      const groupsForConfig = groupScope.length
        ? groupScope
        : inventory.workerGroups.length
          ? inventory.workerGroups
          : (await listWorkerGroups(signal)).map((g) => g.id);
      const { routes: routeTable, failures } = await listRoutesForGroups(groupsForConfig, signal);

      const bucketSeconds = bucketSecondsForRange(latest - earliest);
      const buckets = await fetchRouteBuckets({
        earliest,
        latest,
        routes,
        workerGroups: groupScope,
        bucketSeconds,
        signal,
      });

      const expectedBuckets = Math.max(
        1,
        Math.ceil((latest - earliest) / 1000 / Math.max(1, bucketSeconds)),
      );
      const disabledRoutes = new Set(routeTable.filter((r) => r.disabled).map((r) => r.id));
      const reductions = computeReduction(buckets, { expectedBuckets, disabledRoutes });

      return {
        data: {
          inventory,
          reductions,
          buckets,
          bucketSeconds,
          expectedBuckets,
          window: { earliest, latest },
          routes: routeTable,
          routeFailures: failures,
          workerGroupsQueried: groupsForConfig,
        },
        provenance: routeMetricsProvenance(filters.timeRange, reductions),
      };
    },
    [routesKey, groupsKey, filters.timeRange, refreshNonce],
    {
      enabled,
      refreshIntervalMs: settings.refreshIntervalMs,
      isEmpty: (data) => (data as RouteMetricsSnapshot).reductions.length === 0,
    },
  );
}

function resolveWindow(timeRange: TimeRange): { earliest: number; latest: number } {
  const now = Date.now();
  const earliest = resolveCriblTime(timeRange.earliest, now);
  const latest = resolveCriblTime(timeRange.latest, now);
  if (earliest === null || latest === null || latest <= earliest) {
    throw new CriblApiError({
      kind: 'unsupported',
      message: 'The selected time range could not be resolved to absolute bounds.',
      detail: `earliest=${String(timeRange.earliest)} latest=${String(timeRange.latest)}`,
      remedy:
        'Stream route metrics need absolute start and end times. Pick one of the quick ranges.',
    });
  }
  return { earliest, latest };
}

export function routeMetricsProvenance(
  timeRange: TimeRange,
  reductions: RouteReduction[],
): Provenance {
  const sparse = reductions.some((r) => r.caveats.includes('sparse-coverage'));
  return {
    kind: 'measured',
    source: 'stream-route-metrics',
    query: ROUTE_METRICS_QUERY_TEXT,
    timeRange,
    complete: !sparse,
    rowsRead: reductions.length,
    note: sparse
      ? 'Stream retained metrics for fewer than half of the buckets in this window.'
      : undefined,
  };
}

/* ------------------------------------------------------------------ *
 * Aggregation
 * ------------------------------------------------------------------ */

export { aggregateReduction, publishableReduction, caveatTexts, isSafeRouteReduction } from './route-calculation';
export type { AggregateReduction, PublishableReduction } from './route-calculation';

export interface ThroughputSeries {
  bytesIn: SeriesPoint[];
  bytesOut: SeriesPoint[];
  eventsIn: SeriesPoint[];
  eventsOut: SeriesPoint[];
  eventsDropped: SeriesPoint[];
  /** Per-bucket reduction percentage; a bucket with no input is omitted. */
  reductionPct: SeriesPoint[];
  /** True when any bucket measured more bytes out than in. */
  expanded: boolean;
}

/**
 * Collapses buckets from several routes into one set of series.
 *
 * Buckets are keyed by start time because routes in different worker groups
 * report separately for the same instant and must be added, not interleaved.
 */
export function throughputSeries(buckets: RouteMetricBucket[]): ThroughputSeries {
  const byTime = new Map<number, RouteMetricBucket>();
  for (const bucket of buckets) {
    // epoch SECONDS on the wire; charts work in milliseconds.
    const t = bucket.startTime * 1000;
    const existing = byTime.get(t);
    if (existing) {
      existing.bytesIn += bucket.bytesIn;
      existing.bytesOut += bucket.bytesOut;
      existing.eventsIn += bucket.eventsIn;
      existing.eventsOut += bucket.eventsOut;
      existing.eventsDropped += bucket.eventsDropped;
    } else {
      byTime.set(t, { ...bucket });
    }
  }

  const ordered = [...byTime.entries()].sort((a, b) => a[0] - b[0]);
  const series: ThroughputSeries = {
    bytesIn: [],
    bytesOut: [],
    eventsIn: [],
    eventsOut: [],
    eventsDropped: [],
    reductionPct: [],
    expanded: false,
  };

  for (const [t, bucket] of ordered) {
    series.bytesIn.push({ t, value: bucket.bytesIn });
    series.bytesOut.push({ t, value: bucket.bytesOut });
    series.eventsIn.push({ t, value: bucket.eventsIn });
    series.eventsOut.push({ t, value: bucket.eventsOut });
    series.eventsDropped.push({ t, value: bucket.eventsDropped });
    if (bucket.bytesIn > 0) {
      series.reductionPct.push({
        t,
        value: ((bucket.bytesIn - bucket.bytesOut) / bucket.bytesIn) * 100,
      });
    }
    if (bucket.bytesOut > bucket.bytesIn) series.expanded = true;
  }

  return series;
}

/* ------------------------------------------------------------------ *
 * Metric B — delivered payload at comparable destinations
 * ------------------------------------------------------------------ */

/**
 * Cribl Stream's Bytes Out is an ESTIMATE of processed event size. It is not
 * the serialized syslog payload FortiAnalyzer receives, and it is not what a
 * FortiAnalyzer licence counts. Every Metric B and Metric C surface repeats
 * this, because the distinction is the whole reason the two metrics are
 * separate.
 */
export const BYTES_OUT_CAVEAT =
  'Cribl Stream Bytes Out is an estimate of processed event size, not the serialized ' +
  'syslog bytes delivered to FortiAnalyzer. Treat it as a comparison between two ' +
  'routes measured the same way, not as a delivered-payload invoice.';

export interface DeliveredPayloadResult {
  data: DeliveredPayloadComparison;
  provenance: Provenance;
  /** False when there is no comparable destination pair to measure. */
  measurable: boolean;
}

/**
 * Builds Metric B, or an honest `unavailable` when it cannot be measured.
 *
 * Rather than hiding the panel, this always returns a comparison object whose
 * `reductionPct` is `null` and whose `caveats` explain precisely which
 * precondition failed. A missing measurement that explains itself is useful;
 * a hidden panel teaches the user nothing.
 */
export function deliveredPayload(args: {
  comparison: RouteComparison;
  routes: StreamRoute[];
  originalRoute: string | null;
  optimizedRoute: string | null;
  timeRange: TimeRange;
}): DeliveredPayloadResult {
  const { comparison, routes, originalRoute, optimizedRoute, timeRange } = args;
  const caveats = [...comparison.caveats];
  const blockers: string[] = [];

  const originalConfig = routes.find((r) => r.id === originalRoute);
  const optimizedConfig = routes.find((r) => r.id === optimizedRoute);

  if (!originalRoute || !optimizedRoute) {
    blockers.push(
      'No original/optimized route pair is selected. Delivered payload can only be ' +
        'measured by comparing two routes that deliver the same telemetry to ' +
        'comparable destinations — choose the pair in Settings.',
    );
  } else if (!comparison.original || !comparison.optimized) {
    blockers.push(
      'One of the selected routes reported no metrics in this window, so there is ' +
        'nothing to compare at the destination.',
    );
  } else {
    if (!comparison.comparableWindow) {
      blockers.push(
        'The two routes do not cover the same window. Comparing a full window against ' +
          'a partial one would invent a saving.',
      );
    }
    if (comparison.original.caveats.includes('fan-out') || comparison.optimized.caveats.includes('fan-out')) {
      blockers.push(
        'At least one route clones its output to several destinations, so its Bytes Out ' +
          'cannot be attributed to a single destination.',
      );
    }
    if (
      originalConfig?.output &&
      optimizedConfig?.output &&
      originalConfig.output === optimizedConfig.output
    ) {
      blockers.push(
        `Both routes deliver to the same destination ("${originalConfig.output}"), so this ` +
          'is not a comparable destination pair — the difference measures routing, not payload.',
      );
    }
    if (!originalConfig || !optimizedConfig) {
      blockers.push(
        'The destination of at least one selected route could not be read from Stream ' +
          'configuration, so the pair cannot be confirmed as comparable.',
      );
    }
  }

  // Route metrics never establish independently serialized destination bytes.
  // Even a comparable route pair remains Metric A, not delivered payload.
  blockers.push('Independent destination serialized-payload byte measurements are not connected. Route Bytes Out cannot establish delivered payload reduction.');
  const measurable = false;
  const originalBytes = comparison.original?.bytesOut ?? 0;
  const optimizedBytes = comparison.optimized?.bytesOut ?? 0;

  const data: DeliveredPayloadComparison = {
    originalRoute: originalConfig?.name ?? originalRoute ?? '—',
    optimizedRoute: optimizedConfig?.name ?? optimizedRoute ?? '—',
    originalBytes,
    optimizedBytes,
    reductionBytes: measurable ? originalBytes - optimizedBytes : 0,
    reductionPct:
      measurable && originalBytes > 0 ? ((originalBytes - optimizedBytes) / originalBytes) * 100 : null,
    comparableWindow: comparison.comparableWindow,
    caveats: [...blockers, ...caveats, BYTES_OUT_CAVEAT],
  };

  return {
    data,
    measurable,
    provenance: {
      kind: measurable ? 'measured' : 'unavailable',
      source: measurable ? 'stream-route-metrics' : 'none',
      query: measurable ? ROUTE_METRICS_QUERY_TEXT : undefined,
      timeRange,
      complete: measurable,
      note: measurable ? BYTES_OUT_CAVEAT : blockers[0],
    },
  };
}

/* ------------------------------------------------------------------ *
 * Convenience selectors
 * ------------------------------------------------------------------ */

/** Original vs Optimized comparison for the configured pair. */
export function useRouteComparison(snapshot: Resource<RouteMetricsSnapshot>): {
  comparison: RouteComparison | null;
  delivered: DeliveredPayloadResult | null;
} {
  const { settings } = useSettings();
  const { filters } = useFilters();
  return useMemo(() => {
    const data = snapshot.data;
    if (!data) return { comparison: null, delivered: null };
    const comparison = compareRoutes(
      data.reductions,
      settings.originalRoute,
      settings.optimizedRoute,
    );
    return {
      comparison,
      delivered: deliveredPayload({
        comparison,
        routes: data.routes,
        originalRoute: settings.originalRoute,
        optimizedRoute: settings.optimizedRoute,
        timeRange: filters.timeRange,
      }),
    };
  }, [snapshot.data, settings.originalRoute, settings.optimizedRoute, filters.timeRange]);
}

