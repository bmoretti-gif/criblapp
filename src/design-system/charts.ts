/**
 * The one place charts get their colours, chrome and animation from.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * A canvas renderer cannot read CSS custom properties, so `token()` is useless
 * inside an ECharts option. That means every chart either hardcodes colours —
 * and twelve modules drift into twelve palettes — or they all call one builder.
 * This is that builder. No chart component sets a colour of its own.
 *
 * Structure follows the Capra rule for visualizations: the PALETTE is
 * theme-independent (it is the Smart Fit identity), while the CHROME — axes,
 * labels, grid lines, tooltip surface — comes from `getEchartsTheme()` and
 * therefore flips with the Cribl shell theme. The only values we override on
 * the Capra theme are the series colours.
 *
 * Accessibility: colour is never the sole carrier of meaning here either.
 * Series carry names in the legend and tooltip, intent-coloured marks are
 * always labelled, and `ChartFrame` ships a table fallback for every chart.
 */

import * as echarts from 'echarts';
import { getEchartsTheme } from '@capra/theme/visualizations';
import type { HostTheme } from '../app/providers';
import { formatAxisTime } from '../utils/format';

/* ------------------------------------------------------------------ *
 * Palette
 * ------------------------------------------------------------------ */

/**
 * Categorical series colours, in assignment order.
 *
 * Ordered for perceptual separation of ADJACENT entries, not by hue family: a
 * stacked area with four categories must be readable, and cyan next to blue is
 * not. Critical red sits last on purpose — a red series in a neutral breakdown
 * reads as an error even when it is just "the seventh category".
 *
 * These are the brand accents from `tokens.css`, duplicated as literals here
 * because canvas cannot resolve the variables. If you change one, change both.
 */
export const SERIES_COLORS = [
  '#10bceb', // sf-cyan
  '#8b5cf6', // sf-purple
  '#16d6c5', // sf-teal
  '#fb923c', // sf-warning
  '#278dff', // sf-blue
  '#10cfa0', // sf-success
  '#8aa0b6', // muted slate — for "Other"/residual buckets
  '#f05252', // sf-critical
] as const;

/** Semantic colours, keyed by the shared `Intent` union. */
export const INTENT_COLORS = {
  neutral: '#8aa0b6',
  info: '#278dff',
  positive: '#10cfa0',
  warning: '#fb923c',
  critical: '#f05252',
} as const;

/** The product accent, for single-series charts and emphasis marks. */
export const BRAND_COLOR = '#10bceb';

/**
 * Bytes In / Bytes Out get fixed colours across the whole app, because the
 * Optimization Advisor's claim depends on the reader knowing instantly which
 * line is which. In is neutral blue (what arrived), Out is teal (what left).
 * Expansion — Out above In — is called out in warning orange by the chart, not
 * by recolouring a series.
 */
export const FLOW_COLORS = {
  in: '#278dff',
  out: '#16d6c5',
  expansion: '#fb923c',
} as const;

/** Risk ramp for the candidate scatter. Low risk is not "good", it is low. */
export const RISK_COLORS = {
  low: '#10cfa0',
  medium: '#fb923c',
  high: '#f05252',
} as const;

/**
 * Choropleth ramp for the map, per theme. Single-hue sequential so a reader
 * can order two countries by shade without a legend lookup; the low end is a
 * near-surface tint in each theme so "no traffic" never reads as "dark = lots".
 */
const CHOROPLETH: Record<HostTheme, [string, string]> = {
  light: ['#dceffa', '#0b7ea4'],
  dark: ['#102a3d', '#4fd3f5'],
};

export const choroplethRange = (mode: HostTheme): [string, string] => CHOROPLETH[mode];

/* ------------------------------------------------------------------ *
 * Theme registration
 * ------------------------------------------------------------------ */

const THEME_NAMES: Record<HostTheme, string> = {
  light: 'smartfit-light',
  dark: 'smartfit-dark',
};

const registered = new Set<string>();

/**
 * Registers (once per mode) the Capra ECharts theme with the Smart Fit series
 * colours substituted in, and returns the theme name to pass to
 * `echarts.init`.
 *
 * `categorical.observable10` is the palette we ask Capra for even though we
 * replace `color`: it still decides the chrome contrast ratios, and asking for
 * a categorical palette rather than a sequential one keeps the axis/tooltip
 * treatment appropriate for the charts we actually draw.
 */
export function chartThemeName(mode: HostTheme): string {
  const name = THEME_NAMES[mode];
  if (registered.has(name)) return name;

  const base = getEchartsTheme({ palette: 'categorical.observable10', mode });
  echarts.registerTheme(name, {
    ...base,
    color: [...SERIES_COLORS],
    graph: { color: [...SERIES_COLORS] },
    // The host paints the page background; a chart that paints its own creates
    // a visible rectangle inside a translucent card.
    backgroundColor: 'transparent',
  });
  registered.add(name);
  return name;
}

/** The resolved Capra chrome values, for the few places we need them in JS. */
export const chartChrome = (mode: HostTheme) =>
  getEchartsTheme({ palette: 'categorical.observable10', mode });

/* ------------------------------------------------------------------ *
 * Option defaults
 *
 * Charts call these instead of writing axis/grid/tooltip blocks, so a tooltip
 * looks the same on the Overview and in the Investigation Center.
 * ------------------------------------------------------------------ */

/**
 * Grid insets.
 *
 * `containLabel` is on so a long y-axis label cannot clip, and the insets are
 * tight because these charts live inside cards on a 12-column grid — generous
 * padding here is padding we already paid for on the card.
 */
export function gridDefaults(options: { legend?: boolean; yAxisLabel?: boolean } = {}) {
  return {
    left: 4,
    right: 10,
    top: options.legend ? 30 : 10,
    bottom: 4,
    containLabel: true,
  };
}

/** Time axis shared by every time-series chart. */
export function timeAxis(spanMs: number, timezone: 'Local' | 'UTC', mode: HostTheme) {
  const chrome = chartChrome(mode);
  return {
    type: 'time' as const,
    axisLine: { show: true, lineStyle: { color: chrome.categoryAxis.axisLine.lineStyle.color } },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: {
      ...chrome.categoryAxis.axisLabel,
      hideOverlap: true,
      formatter: (value: number) => formatAxisTime(value, spanMs, timezone),
    },
  };
}

/**
 * Value axis. Horizontal split lines only — vertical ones add ink without
 * adding readings, and the time axis already anchors the x direction.
 */
export function valueAxis(
  mode: HostTheme,
  options: { name?: string; formatter?: (value: number) => string } = {},
) {
  const chrome = chartChrome(mode);
  return {
    type: 'value' as const,
    name: options.name,
    nameLocation: 'end' as const,
    nameGap: 8,
    nameTextStyle: { ...chrome.textStyle, align: 'left' as const },
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { show: true, lineStyle: { color: chrome.valueAxis.splitLine.lineStyle.color } },
    axisLabel: {
      ...chrome.valueAxis.axisLabel,
      formatter: options.formatter,
    },
  };
}

/** Category axis for ranking bars. */
export function categoryAxis(mode: HostTheme, categories: string[]) {
  const chrome = chartChrome(mode);
  return {
    type: 'category' as const,
    data: categories,
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: { ...chrome.categoryAxis.axisLabel, width: 140, overflow: 'truncate' as const },
  };
}

/** Legend, when a chart has more than one series worth naming. */
export function legendDefaults(mode: HostTheme) {
  const chrome = chartChrome(mode);
  return {
    show: true,
    top: 0,
    left: 0,
    itemWidth: 8,
    itemHeight: 8,
    itemGap: 14,
    icon: 'roundRect',
    textStyle: chrome.legend.textStyle,
  };
}

/* ------------------------------------------------------------------ *
 * Tooltip
 * ------------------------------------------------------------------ */

/** One tooltip row, as ECharts hands it to a formatter callback. */
interface TooltipParam {
  seriesName?: string;
  name?: string;
  marker?: string;
  value?: unknown;
  axisValueLabel?: string;
  axisValue?: unknown;
  percent?: number;
  data?: unknown;
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });

/** Pulls the numeric measure out of the several shapes ECharts uses. */
function numericValue(param: TooltipParam): number | null {
  const raw = param.value;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (Array.isArray(raw)) {
    // [t, value] for time series, [x, y, ...] for scatter.
    // Geographic scatter points contain [longitude, latitude, measure].
    const candidate = raw.length > 2 ? raw[2] : raw[1];
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
  }
  if (raw && typeof raw === 'object' && 'value' in raw) {
    const candidate = (raw as { value?: unknown }).value;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
  }
  return null;
}

/**
 * The shared tooltip renderer.
 *
 * Returns HTML because that is ECharts' contract; every interpolated string is
 * escaped first, since series names and category keys come from customer
 * telemetry (a firewall hostname is untrusted input).
 *
 * `null`/non-finite measures render as an em dash, matching `formatBytes` and
 * friends — a tooltip must not be the one place in the app that shows 0 for
 * "unknown".
 */
export function tooltipFormatter(options: {
  /** Formats the measure. Defaults to a locale integer. */
  valueFormatter?: (value: number) => string;
  /** Overrides the heading. Defaults to the axis label or the slice name. */
  title?: (params: TooltipParam[]) => string;
  /** Appends a share-of-total line, for donuts. */
  showPercent?: boolean;
}) {
  const format = options.valueFormatter ?? ((value: number) => value.toLocaleString());
  return (input: TooltipParam | TooltipParam[]): string => {
    const params = Array.isArray(input) ? input : [input];
    if (params.length === 0) return '';
    const heading = options.title
      ? options.title(params)
      : (params[0].axisValueLabel ?? params[0].name ?? '');
    const rows = params
      .map((param) => {
        const measure = numericValue(param);
        const label = param.seriesName || param.name || '';
        const percent =
          options.showPercent && typeof param.percent === 'number'
            ? ` <span class="sf-chart-tip__pct">${param.percent.toFixed(1)}%</span>`
            : '';
        return [
          '<div class="sf-chart-tip__row">',
          param.marker ?? '',
          `<span class="sf-chart-tip__label">${escapeHtml(label)}</span>`,
          `<span class="sf-chart-tip__value">${escapeHtml(measure === null ? '—' : format(measure))}</span>`,
          percent,
          '</div>',
        ].join('');
      })
      .join('');
    const title = heading
      ? `<div class="sf-chart-tip__title">${escapeHtml(String(heading))}</div>`
      : '';
    return `<div class="sf-chart-tip">${title}${rows}</div>`;
  };
}

/**
 * Tooltip container settings. The surface itself is styled by Capra's theme
 * (background/border/text come from `getEchartsTheme`); we only turn off the
 * default padding so our own markup controls density, and switch the axis
 * pointer to a line because a shadow band on a dense series hides the data.
 */
export function tooltipDefaults(mode: HostTheme, trigger: 'axis' | 'item' = 'axis') {
  const chrome = chartChrome(mode);
  return {
    trigger,
    confine: true,
    appendToBody: true,
    padding: 0,
    borderWidth: 1,
    backgroundColor: chrome.tooltip.backgroundColor,
    borderColor: chrome.tooltip.borderColor,
    textStyle: chrome.tooltip.textStyle,
    axisPointer:
      trigger === 'axis'
        ? {
            type: 'line' as const,
            lineStyle: { color: chrome.axisPointer.lineStyle.color, width: 1 },
          }
        : undefined,
  };
}

export { chartAnimation } from './motion';
