import type { RouteReduction, RouteReductionCaveat } from '../../types';
import { CAVEAT_EXPLANATIONS, isReductionPublishable } from '../../services/route-metrics';

export interface AggregateReduction {
  bytesIn: number;
  bytesOut: number;
  eventsIn: number;
  eventsOut: number;
  eventsDropped: number;
  reductionBytes: number;
  /** Null when no input bytes were measured. Render UNKNOWN, never 0%. */
  reductionPct: number | null;
  fanOutRatio: number | null;
  /** True only when every contributing route's figure is publishable. */
  publishable: boolean;
  /** Union of the caveats on the contributing routes. */
  caveats: RouteReductionCaveat[];
  explanations: string[];
  routeCount: number;
  /** Routes whose own figure is publishable, biggest saving first. */
  publishableRoutes: RouteReduction[];
}

export function aggregateReduction(reductions: RouteReduction[]): AggregateReduction {
  const sum = (pick: (r: RouteReduction) => number): number =>
    reductions.reduce((acc, r) => acc + pick(r), 0);

  const bytesIn = sum((r) => r.bytesIn);
  const bytesOut = sum((r) => r.bytesOut);
  const eventsIn = sum((r) => r.eventsIn);
  const eventsOut = sum((r) => r.eventsOut);
  const reductionBytes = bytesIn - bytesOut;

  const caveats = [...new Set(reductions.flatMap((r) => r.caveats))];
  const publishableRoutes = reductions.filter(isSafeRouteReduction);
  // An aggregate is only as trustworthy as its worst contributor: one route
  // that clones its output makes the estate-wide ratio meaningless.
  const publishable =
    reductions.length === 1 && bytesIn > 0 && publishableRoutes.length === reductions.length;

  return {
    bytesIn,
    bytesOut,
    eventsIn,
    eventsOut,
    eventsDropped: sum((r) => r.eventsDropped),
    reductionBytes,
    reductionPct: bytesIn > 0 ? (reductionBytes / bytesIn) * 100 : null,
    fanOutRatio: eventsIn > 0 ? eventsOut / eventsIn : null,
    publishable,
    caveats,
    explanations: [...caveats.map((caveat) => CAVEAT_EXPLANATIONS[caveat]), ...(reductions.some(r => r.coverage.bucketsWithData !== r.coverage.bucketsExpected) ? ['The full selected interval is not established by retained metric buckets; no complete-window reduction headline is published.'] : []), ...(reductions.length > 1 ? ['Multiple routes may contain cloned or sequential copies of the same events. Select one route and Worker Group for a processing reduction headline; summed route throughput is not estate ingestion.'] : [])],
    routeCount: reductions.length,
    publishableRoutes,
  };
}

/** Caveat text for one route, ready to hand to `ProvenanceBadge caveats`. */
export const caveatTexts = (reduction: RouteReduction): string[] =>
  reduction.caveats.map((caveat) => `${reduction.routeName ?? reduction.route}: ${CAVEAT_EXPLANATIONS[caveat]}`);

/** Reject incomplete/ambiguous route measurements even if service arithmetic
 * produced a percentage. A full selected interval is required for headlines. */
export function isSafeRouteReduction(reduction: RouteReduction): boolean {
  return isReductionPublishable(reduction) && reduction.caveats.length === 0 &&
    [reduction.bytesIn,reduction.bytesOut,reduction.eventsIn,reduction.eventsOut,reduction.eventsDropped].every(n=>Number.isFinite(n) && n>=0) &&
    reduction.coverage.bucketsExpected > 0 && reduction.coverage.bucketsWithData === reduction.coverage.bucketsExpected;
}

/**
 * The single measured reduction the rest of the app is allowed to reuse —
 * notably as the ROI model's default `appliedReductionPct`.
 *
 * Preference order: the estate aggregate when it is publishable, otherwise the
 * best individual publishable route. `null` when nothing is publishable, which
 * the ROI module renders as "no measured reduction available" rather than 0%.
 */
export interface PublishableReduction {
  pct: number;
  scope: 'estate' | 'route';
  routeLabel?: string;
  bytesIn: number;
  bytesOut: number;
}

export function publishableReduction(
  reductions: RouteReduction[],
): PublishableReduction | null {
  // Do not choose the highest-reduction route automatically: that cherry-picks
  // an unrelated demo route when the selected estate contains mixed sources.
  if (reductions.length !== 1) return null;
  const aggregate = aggregateReduction(reductions);
  if (aggregate.publishable && aggregate.reductionPct !== null) {
    return {
      pct: aggregate.reductionPct,
      scope: 'route',
      routeLabel: reductions[0].routeName ?? reductions[0].route,
      bytesIn: aggregate.bytesIn,
      bytesOut: aggregate.bytesOut,
    };
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Series for the charts
 * ------------------------------------------------------------------ */


