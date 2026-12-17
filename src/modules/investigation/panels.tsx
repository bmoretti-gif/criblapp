/**
 * Generic query-backed panels.
 *
 * Six of the operations modules render the same four shapes — a KPI, a top-N
 * ranking, a donut split and a timechart — over different query builders. These
 * are those four, parameterized by builder. Writing them once means every
 * module gets the same loading/empty/error treatment, the same provenance badge
 * and the same unapplied-filter disclosure, which is the only practical way to
 * keep fourteen screens looking like one product.
 *
 * Module-agnostic; belongs in `src/components/` once the orchestrator is ready
 * to own it.
 */

import type { ReactNode } from 'react';
import {
  BarRanking,
  DonutChart,
  MetricCard,
  PanelState,
  ProvenanceBadge,
  QueryInspector,
  TimeSeriesChart,
} from '../../components';
import type { Intent } from '../../components/contracts';
import { useFilters, useSettings } from '../../app/providers';
import { searchDeepLink, spanForRange } from '../../queries/kql';
import type { QueryContext, QuerySpec, QuerySpecWithDisclosure } from '../../queries/types';
import type { CountRow, NamedSeries } from '../../types';
import { formatCompact, formatNumber, rangeDurationMs, redactUser, redactIp } from '../../utils/format';
import {
  countRows,
  scalarOf,
  seriesFrom,
  sparklineOf,
  useSpecResource,
  type Row,
} from './search-runner';

export interface QueryPanelBase {
  /** Builder invoked with the live query context. */
  build: (ctx: QueryContext) => QuerySpec | QuerySpecWithDisclosure;
  enabled?: boolean;
  /** Extra values the builder closes over, so the panel refetches on change. */
  deps?: ReadonlyArray<unknown>;
  /** Panel-specific caveats, merged with the unapplied-filter disclosure. */
  caveats?: string[];
  emptyMessage: string;
  emptyHint?: string;
  height?: number;
  /** Renders the copyable query and a native Cribl Search deep link. */
  showQuery?: boolean;
}

/** The query block, shown on panels that are used as evidence. */
function QueryFooter({ spec, title }: { spec: QuerySpecWithDisclosure | null; title?: string }): ReactNode {
  const { filters } = useFilters();
  if (!spec) return null;
  return (
    <QueryInspector
      title={title ?? spec.description ?? 'Query'}
      query={spec.query}
      timeRange={filters.timeRange}
      deepLink={searchDeepLink(spec.query, filters.timeRange.earliest, filters.timeRange.latest)}
    />
  );
}

/* ------------------------------------------------------------------ *
 * KPI
 * ------------------------------------------------------------------ */

export interface KpiPanelProps extends QueryPanelBase {
  label: string;
  unit?: string;
  caption?: string;
  intent?: Intent;
  /** Measure column, when the builder aliased it away from `count`. */
  measureField?: string;
  format?: (value: number) => string;
  /** Optional second builder producing a sparkline for the same measure. */
  sparklineBuild?: (ctx: QueryContext) => QuerySpec;
  to?: string;
  onClick?: () => void;
}

/**
 * A single measured figure.
 *
 * `null` is rendered as an em dash by `MetricCard`: "we could not read this"
 * and "this is zero" are different claims, and a KPI that prints 0 for an
 * unreadable measure is the quietest way a dashboard lies.
 */
export function KpiPanel({
  label,
  unit,
  caption,
  intent,
  measureField,
  format = formatCompact,
  build,
  sparklineBuild,
  enabled = true,
  deps,
  caveats = [],
  emptyMessage,
  emptyHint,
  to,
  onClick,
  showQuery,
}: KpiPanelProps): ReactNode {
  const main = useSpecResource<number | null>(
    build,
    (rows) => scalarOf(rows, measureField),
    { enabled, deps, isEmpty: (value) => value === null },
  );

  const spark = useSpecResource<NamedSeries[]>(
    (ctx) => (sparklineBuild ? sparklineBuild(ctx) : build(ctx)),
    (rows) => seriesFrom(rows, { valueField: measureField }),
    { enabled: enabled && Boolean(sparklineBuild), deps },
  );

  return (
    <PanelState
      resource={main.resource}
      skeletonHeight={120}
      onRetry={main.reload}
      emptyMessage={emptyMessage}
      emptyHint={emptyHint}
    >
      {(value, provenance) => (
        <>
          <MetricCard
            label={label}
            value={value === null ? null : format(value)}
            unit={unit}
            caption={caption}
            intent={intent}
            provenance={provenance}
            caveats={[...caveats, ...main.unapplied]}
            sparkline={spark.resource.status === 'success' ? sparklineOf(spark.resource.data ?? []) : undefined}
            to={to}
            onClick={onClick}
          />
          {showQuery && <QueryFooter spec={main.spec} title={label} />}
        </>
      )}
    </PanelState>
  );
}

/* ------------------------------------------------------------------ *
 * Ranking
 * ------------------------------------------------------------------ */

export interface RankingPanelProps extends QueryPanelBase {
  /** Grouping column of the `summarize … by` stage. */
  keyField: string;
  fallbackKeys?: string[];
  ariaLabel: string;
  maxRows?: number;
  onRowClick?: (key: string) => void;
  format?: (value: number) => string;
  /** Renders the measured `bytes` column as a secondary label. */
  withBytes?: boolean;
  measureField?: string;
}

export function RankingPanel({
  keyField,
  fallbackKeys,
  ariaLabel,
  maxRows = 10,
  onRowClick,
  format = formatNumber,
  withBytes,
  measureField,
  build,
  enabled = true,
  deps,
  caveats = [],
  emptyMessage,
  emptyHint,
  height = 300,
  showQuery,
}: RankingPanelProps): ReactNode {
  const {settings}=useSettings();
  const panel = useSpecResource<CountRow[]>(
    build,
    (rows) => countRows(rows, keyField, { fallbackKeys, countField: measureField }),
    { enabled, deps },
  );

  return (
    <PanelState
      resource={panel.resource}
      skeletonHeight={height}
      onRetry={panel.reload}
      emptyMessage={emptyMessage}
      emptyHint={emptyHint}
    >
      {(rows, provenance) => (
        <>
          <BarRanking
            rows={settings.redactIdentities && ['user','srcip','dstip'].includes(keyField) ? rows.map(row=>({...row,key:keyField==='user'?redactUser(row.key,true):redactIp(row.key,true)})) : rows}
            ariaLabel={ariaLabel}
            height={height}
            maxRows={maxRows}
            valueFormatter={format}
            onRowClick={settings.redactIdentities && ['user','srcip','dstip'].includes(keyField) ? undefined : onRowClick}
            secondaryFormatter={
              withBytes
                ? (row) => (row.bytes === undefined ? undefined : `${formatCompact(row.bytes)} B raw`)
                : undefined
            }
          />
          <ProvenanceBadge provenance={provenance} caveats={[...caveats, ...panel.unapplied]} />
          {showQuery && <QueryFooter spec={panel.spec} title={ariaLabel} />}
        </>
      )}
    </PanelState>
  );
}

/* ------------------------------------------------------------------ *
 * Donut
 * ------------------------------------------------------------------ */

export interface DonutPanelProps extends QueryPanelBase {
  keyField: string;
  fallbackKeys?: string[];
  ariaLabel: string;
  centerLabel?: string;
  onSliceClick?: (key: string) => void;
  measureField?: string;
}

export function DonutPanel({
  keyField,
  fallbackKeys,
  ariaLabel,
  centerLabel,
  onSliceClick,
  measureField,
  build,
  enabled = true,
  deps,
  caveats = [],
  emptyMessage,
  emptyHint,
  height = 300,
  showQuery,
}: DonutPanelProps): ReactNode {
  const panel = useSpecResource<CountRow[]>(
    build,
    (rows) => countRows(rows, keyField, { fallbackKeys, countField: measureField }),
    { enabled, deps },
  );

  return (
    <PanelState
      resource={panel.resource}
      skeletonHeight={height}
      onRetry={panel.reload}
      emptyMessage={emptyMessage}
      emptyHint={emptyHint}
    >
      {(rows, provenance) => {
        const total = rows.reduce((sum, row) => sum + row.count, 0);
        return (
          <>
            <DonutChart
              rows={rows}
              ariaLabel={ariaLabel}
              height={height}
              centerLabel={centerLabel}
              centerValue={formatCompact(total)}
              onSliceClick={onSliceClick}
              valueFormatter={formatNumber}
            />
            <ProvenanceBadge provenance={provenance} caveats={[...caveats, ...panel.unapplied]} />
            {showQuery && <QueryFooter spec={panel.spec} title={ariaLabel} />}
          </>
        );
      }}
    </PanelState>
  );
}

/* ------------------------------------------------------------------ *
 * Time series
 * ------------------------------------------------------------------ */

export interface TimeSeriesPanelProps extends Omit<QueryPanelBase, 'build'> {
  /** Builder receives the bucket width chosen for the selected range. */
  build: (ctx: QueryContext, span: string) => QuerySpec | QuerySpecWithDisclosure;
  ariaLabel: string;
  variant?: 'line' | 'area' | 'stacked-area' | 'bar';
  /** Grouping column for a `timestats … by` result. */
  byField?: string;
  seriesName?: string;
  yAxisLabel?: string;
  valueFormatter?: (value: number) => string;
  onPointClick?: (seriesName: string, t: number, value: number) => void;
}

/**
 * Picks the bucket width from the selected range so a 1-hour view and a 7-day
 * view are both readable, and neither over-fetches.
 */
export function useSpan(targetBuckets = 60): string {
  const { filters } = useFilters();
  const duration = rangeDurationMs(filters.timeRange.earliest, filters.timeRange.latest);
  // An unresolvable range (a custom absolute window the parser does not know)
  // falls back to hourly rather than guessing a window width.
  return duration === null ? '1h' : spanForRange(duration, targetBuckets);
}

export function TimeSeriesPanel({
  build,
  ariaLabel,
  variant = 'area',
  byField,
  seriesName,
  yAxisLabel,
  valueFormatter = formatCompact,
  onPointClick,
  enabled = true,
  deps,
  caveats = [],
  emptyMessage,
  emptyHint,
  height = 280,
  showQuery,
}: TimeSeriesPanelProps): ReactNode {
  const span = useSpan();
  const { filters } = useFilters();
  const panel = useSpecResource<NamedSeries[]>(
    (ctx) => build(ctx, span),
    (rows: Row[]) => seriesFrom(rows, { byField, seriesName }),
    { enabled, deps: [span, ...(deps ?? [])] },
  );

  return (
    <PanelState
      resource={panel.resource}
      skeletonHeight={height}
      onRetry={panel.reload}
      emptyMessage={emptyMessage}
      emptyHint={emptyHint}
    >
      {(series, provenance) => (
        <>
          <TimeSeriesChart
            series={series}
            ariaLabel={ariaLabel}
            height={height}
            variant={variant}
            timezone={filters.timeRange.timezone}
            yAxisLabel={yAxisLabel}
            valueFormatter={valueFormatter}
            onPointClick={onPointClick}
          />
          <ProvenanceBadge
            provenance={provenance}
            caveats={[`Bucket width ${span}.`, ...caveats, ...panel.unapplied]}
          />
          {showQuery && <QueryFooter spec={panel.spec} title={ariaLabel} />}
        </>
      )}
    </PanelState>
  );
}
