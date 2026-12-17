/**
 * The shared component API contract.
 *
 * This file is the integration boundary between the design-system work and the
 * feature modules. It declares the props of every shared component; the
 * implementations live beside it and must match these types exactly.
 *
 * Feature modules import components from `../../components` (the barrel) and
 * types from here. Nobody re-declares a card or a chart locally — one canonical
 * component per job is the rule that keeps 14 modules looking like one product.
 */

import type { ReactNode } from 'react';
import type {
  AppError,
  CandidateRisk,
  CountRow,
  DataQualitySeverity,
  NamedSeries,
  Provenance,
  Resource,
  SeriesPoint,
  TimeRange,
} from '../types';

/* ------------------------------------------------------------------ *
 * Feedback / state wrappers
 * ------------------------------------------------------------------ */

/**
 * The single wrapper every data panel uses.
 *
 * It owns the five states a panel can be in so that no module hand-rolls a
 * loading spinner or, worse, renders `0` while a query is still running.
 * `empty` and `error` are deliberately different renderings.
 */
export interface PanelStateProps<T> {
  resource: Resource<T>;
  /** Rendered only for `status === 'success'`. */
  children: (data: T, provenance?: Provenance) => ReactNode;
  /** Skeleton height while loading, in px or a CSS length. */
  skeletonHeight?: number | string;
  /** Message for the empty state. Should say what was searched and found none. */
  emptyMessage?: string;
  emptyHint?: string;
  onRetry?: () => void;
}

export interface ErrorStateProps {
  error: AppError;
  onRetry?: () => void;
  compact?: boolean;
}

export interface EmptyPanelProps {
  message: string;
  hint?: string;
  icon?: ReactNode;
  action?: ReactNode;
}

/**
 * The honest "this source is not wired up" state, used by the Turnstile module
 * and by any optional integration. It must explain how to connect the source,
 * not just say "no data".
 */
export interface NotConnectedStateProps {
  title: string;
  explanation: string;
  steps: string[];
  /** Deep link to the Settings section that configures it. */
  settingsPath?: string;
  settingsLabel?: string;
}

/* ------------------------------------------------------------------ *
 * Provenance
 * ------------------------------------------------------------------ */

/**
 * The small affordance that makes a number checkable: it shows what kind of
 * figure it is and reveals the exact query on demand.
 *
 * Required on every KPI and chart whose value came from a query.
 */
export interface ProvenanceBadgeProps {
  provenance?: Provenance;
  /** Extra caveats to list under the query, e.g. route fan-out warnings. */
  caveats?: string[];
  placement?: 'inline' | 'card-action';
}

/* ------------------------------------------------------------------ *
 * KPI / metric cards
 * ------------------------------------------------------------------ */

export type Trend = 'up' | 'down' | 'flat';

/** Semantic intent, so colour never encodes an arbitrary choice. */
export type Intent = 'neutral' | 'positive' | 'warning' | 'critical' | 'info';

export interface MetricCardProps {
  label: string;
  /**
   * The formatted value. `null` renders an em dash — the component never
   * substitutes 0 for an unknown value.
   */
  value: string | null;
  unit?: string;
  /** Short supporting line, e.g. "measured over 24h". */
  caption?: string;
  delta?: { value: string; trend: Trend; intent?: Intent };
  sparkline?: SeriesPoint[];
  intent?: Intent;
  provenance?: Provenance;
  caveats?: string[];
  /** Makes the whole card a drill-down affordance. */
  onClick?: () => void;
  /** Route to navigate to on click; use instead of `onClick` for links. */
  to?: string;
  loading?: boolean;
}

export interface MetricRowProps {
  children: ReactNode;
  /** Columns on a wide viewport. Defaults to 4. */
  columns?: 2 | 3 | 4 | 6;
}

/* ------------------------------------------------------------------ *
 * Charts
 *
 * All charts are ECharts, themed through `@capra/theme/visualizations`
 * (`getEchartsTheme`) because canvas renderers cannot read CSS tokens.
 * One `ChartFrame` owns sizing, theme, reduced-motion and the empty state;
 * individual chart components only build an ECharts option object.
 * ------------------------------------------------------------------ */

export interface ChartFrameProps {
  height?: number;
  /** ECharts option object. */
  option: Record<string, unknown>;
  /** Fires when the user clicks a data point, for drill-down. */
  onDataPointClick?: (payload: { name: string; seriesName?: string; value: unknown }) => void;
  /** Accessible description of what the chart shows. */
  ariaLabel: string;
  /** Tabular fallback announced to screen readers and shown on request. */
  dataTable?: { columns: string[]; rows: Array<Array<string | number>> };
  loading?: boolean;
}

export interface TimeSeriesChartProps {
  series: NamedSeries[];
  height?: number;
  /** Stacked area is the house style for category-over-time. */
  variant?: 'line' | 'area' | 'stacked-area' | 'bar';
  timezone?: 'Local' | 'UTC';
  ariaLabel: string;
  yAxisLabel?: string;
  /** Formats a y value for the axis and tooltip. */
  valueFormatter?: (value: number) => string;
  onPointClick?: (seriesName: string, t: number, value: number) => void;
}

export interface DonutChartProps {
  rows: CountRow[];
  height?: number;
  ariaLabel: string;
  centerLabel?: string;
  centerValue?: string;
  onSliceClick?: (key: string) => void;
  valueFormatter?: (value: number) => string;
}

export interface BarRankingProps {
  rows: CountRow[];
  /** Horizontal ranking is the house style for "top N by volume". */
  height?: number;
  ariaLabel: string;
  valueFormatter?: (value: number) => string;
  onRowClick?: (key: string) => void;
  /** Secondary measure rendered as a muted label, e.g. bytes next to count. */
  secondaryFormatter?: (row: CountRow) => string | undefined;
  maxRows?: number;
}

/**
 * Bytes In vs Bytes Out over time — the Optimization Advisor's core chart.
 * Separate from `TimeSeriesChart` because it has fixed semantics: two series
 * whose relationship is the measurement.
 */
export interface BytesInOutChartProps {
  bytesIn: SeriesPoint[];
  bytesOut: SeriesPoint[];
  height?: number;
  timezone?: 'Local' | 'UTC';
  /** Rendered as a band when the route expanded rather than reduced. */
  highlightExpansion?: boolean;
  ariaLabel: string;
}

export interface RiskImpactScatterProps {
  points: Array<{
    id: string;
    label: string;
    /** Measured impact, e.g. events or bytes avoided. */
    impact: number;
    risk: CandidateRisk;
    selected?: boolean;
  }>;
  height?: number;
  ariaLabel: string;
  onPointClick?: (id: string) => void;
  impactFormatter?: (value: number) => string;
}

/* ------------------------------------------------------------------ *
 * Tables
 * ------------------------------------------------------------------ */

export interface DataTableColumn<R> {
  key: string;
  header: string;
  /** Cell renderer. Return a string for the default text treatment. */
  render: (row: R) => ReactNode;
  /** Sort comparator; omit to make the column unsortable. */
  sort?: (a: R, b: R) => number;
  align?: 'start' | 'end';
  width?: string;
  /** Numeric columns get tabular figures and end alignment. */
  numeric?: boolean;
}

export interface DataTableProps<R> {
  rows: R[];
  columns: Array<DataTableColumn<R>>;
  rowKey: (row: R) => string;
  /** Client-side page size. Omit to render every row. */
  pageSize?: number;
  onRowClick?: (row: R) => void;
  selectedRowKey?: string | null;
  emptyMessage?: string;
  /** Free-text filter placeholder, e.g. "Filter devices". */
  filterPlaceholder?: string;
  /** Fields the free-text filter matches against. */
  filterFields?: Array<(row: R) => string | undefined>;
  ariaLabel: string;
  /** Renders a "results truncated" notice above the table. */
  truncated?: boolean;
  dense?: boolean;
}

/* ------------------------------------------------------------------ *
 * Map
 * ------------------------------------------------------------------ */

/**
 * A point on the map. Coordinates are REQUIRED — a unit without them is not
 * passed to the map at all, it is listed in the unmapped panel instead. This
 * is what prevents invented gym markers.
 */
export interface MapMarker {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  /** Drives marker size. */
  value: number;
  intent?: Intent;
  sublabel?: string;
}

/** Country-level aggregation, used when coordinates are unavailable. */
export interface MapRegion {
  /** ISO country name matching the bundled GeoJSON feature names. */
  name: string;
  value: number;
}

export interface GeoMapProps {
  markers: MapMarker[];
  regions: MapRegion[];
  height?: number;
  selectedId?: string | null;
  onMarkerClick?: (id: string) => void;
  onRegionClick?: (name: string) => void;
  /** Count of devices with no coordinates, surfaced as an overlay notice. */
  unmappedCount?: number;
  onUnmappedClick?: () => void;
  valueFormatter?: (value: number) => string;
  ariaLabel: string;
}

/* ------------------------------------------------------------------ *
 * Drawer / detail panel
 * ------------------------------------------------------------------ */

export interface DetailDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  /** Rendered in the header, right-aligned. */
  actions?: ReactNode;
  children: ReactNode;
  width?: number | string;
}

/* ------------------------------------------------------------------ *
 * Timeline
 * ------------------------------------------------------------------ */

export interface TimelineEvent {
  id: string;
  t: number;
  title: string;
  detail?: string;
  intent?: Intent;
  /** Short tag, e.g. the action or subtype. */
  tag?: string;
  /** Raw event, revealed on expand for evidence. */
  raw?: string;
}

export interface InvestigationTimelineProps {
  events: TimelineEvent[];
  timezone?: 'Local' | 'UTC';
  onEventClick?: (id: string) => void;
  selectedId?: string | null;
  /** True when the event list was capped. */
  truncated?: boolean;
}

/**
 * Source -> Firewall -> Policy -> Destination flow, for one investigation.
 * A relationship diagram, not a chart — rendered as SVG.
 */
export interface FlowDiagramProps {
  nodes: Array<{ id: string; label: string; kind: 'source' | 'device' | 'policy' | 'destination'; sublabel?: string }>;
  edges: Array<{ from: string; to: string; label?: string; intent?: Intent }>;
  ariaLabel: string;
  onNodeClick?: (id: string) => void;
}

/* ------------------------------------------------------------------ *
 * Filters
 * ------------------------------------------------------------------ */

export interface FilterBarProps {
  /** Free-text value and setter. */
  search?: { value: string; onChange: (value: string) => void; placeholder: string };
  /** Pill-style dropdown filters. */
  pills?: Array<{
    label: string;
    value: string | null;
    options: Array<{ label: string; value: string; count?: number }>;
    onChange: (value: string | null) => void;
    /** Rendered when the option list is still loading. */
    loading?: boolean;
  }>;
  /** Count of items currently shown, rendered in the "All" pill. */
  totalCount?: number;
  onReset?: () => void;
  /** Right-aligned actions, e.g. Export. */
  actions?: ReactNode;
}

export interface TimeScopeProps {
  value: TimeRange;
  onChange: (range: TimeRange) => void;
}

/* ------------------------------------------------------------------ *
 * Page scaffolding
 * ------------------------------------------------------------------ */

export interface ModulePageProps {
  title: string;
  /** One line stating what the page answers. */
  description?: string;
  /** Header actions, right of the title. The time control is added by the shell. */
  actions?: ReactNode;
  /** Set false on pages with no time-bound data (e.g. Settings). */
  timeScope?: boolean;
  children: ReactNode;
}

/** 12-column grid cell, per the Capra Overview template. */
export interface GridProps {
  children: ReactNode;
}

export interface CellProps {
  /** `grid-column: span N` on a 12-column grid. */
  span?: 3 | 4 | 6 | 8 | 9 | 12;
  children: ReactNode;
}

/* ------------------------------------------------------------------ *
 * Misc shared pieces
 * ------------------------------------------------------------------ */

export interface RiskBadgeProps {
  risk: CandidateRisk;
  /** Explanation shown on hover/focus. Required: a label alone is not evidence. */
  rationale?: string;
}

export interface SeverityBadgeProps {
  severity: DataQualitySeverity;
  label?: string;
}

export interface InsightBannerProps {
  title: string;
  /** Plain-language finding. No anthropomorphized "I noticed...". */
  description: string;
  action?: { label: string; onClick: () => void } | { label: string; to: string };
  intent?: Intent;
}

/** A labelled, copyable query block used by "inspect query" affordances. */
export interface QueryInspectorProps {
  query: string;
  timeRange?: TimeRange;
  /** Deep link into native Cribl Search with the same query. */
  deepLink?: string;
  title?: string;
}

export interface ExportButtonProps {
  /** Produces the file contents when the user clicks. */
  getContent: () => string;
  filename: string;
  mimeType?: string;
  label?: string;
  disabled?: boolean;
}
