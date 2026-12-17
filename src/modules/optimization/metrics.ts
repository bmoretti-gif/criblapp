/**
 * The three-metric model, assembled in one place.
 *
 *   A  Route Processing Reduction      measured   Stream route Bytes In/Out
 *   B  Delivered Payload Reduction     measured   comparable destination pair
 *   C  Projected Licensing Impact      projected  user-editable assumptions
 *
 * They are returned as the shared `OptimizationMetrics` object — three separate
 * `Resource` fields, each carrying its own provenance and its own `MetricKind`.
 * That shape is the structural enforcement: a component that wants to render a
 * licence saving has to reach into `licensingProjection`, which is typed as a
 * projection and whose notes say so. There is no code path by which a measured
 * route reduction can arrive at a licensing figure without going through the
 * ROI model and being re-labelled `projected`.
 */

import { useMemo } from 'react';
import { useFilters, useSettings } from '../../app/providers';
import type {
  DeliveredPayloadComparison,
  LicensingProjection,
  OptimizationMetrics,
  Provenance,
  Resource,
  RouteReduction,
} from '../../types';
import { buildLicensingProjection, buildRoiModel, type RoiModel } from '../roi/roi-model';
import { useLinearLicensingAssumption } from '../roi/assumption-store';
import {
  aggregateReduction,
  publishableReduction,
  useRouteComparison,
  useRouteMetrics,
  type AggregateReduction,
  type PublishableReduction,
  type RouteMetricsSnapshot,
} from './route-reduction';
import type { RouteComparison } from '../../services/route-metrics';

export interface OptimizationMetricsBundle extends OptimizationMetrics {
  /** The underlying measurement, for charts and tables. */
  snapshot: Resource<RouteMetricsSnapshot>;
  comparison: RouteComparison | null;
  aggregate: AggregateReduction | null;
  /** The one measured figure the rest of the app may reuse. */
  publishable: PublishableReduction | null;
  roiModel: RoiModel;
  /** True while the linearity assumption is still being read from the KV store. */
  assumptionsLoading: boolean;
  reload: () => void;
}

export interface UseOptimizationMetricsOptions {
  routes?: string[];
  workerGroups?: string[];
}

export function useOptimizationMetrics(
  options: UseOptimizationMetricsOptions = {},
): OptimizationMetricsBundle {
  const { settings } = useSettings();
  const { filters } = useFilters();
  const { resource: snapshot, reload } = useRouteMetrics(options);
  const { comparison, delivered } = useRouteComparison(snapshot);
  const linear = useLinearLicensingAssumption();

  const aggregate = useMemo(
    () => (snapshot.data ? aggregateReduction(snapshot.data.reductions) : null),
    [snapshot.data],
  );
  const publishable = useMemo(
    () => (snapshot.data ? publishableReduction(snapshot.data.reductions) : null),
    [snapshot.data],
  );

  const roiModel = useMemo(
    () =>
      buildRoiModel({
        assumptions: settings.roi,
        measured: {
          pct: publishable?.pct ?? null,
          scope: publishable?.scope ?? 'none',
          routeLabel: publishable?.routeLabel,
          // A route processing percentage is not automatically comparable to
          // FortiAnalyzer licensed input. Only an explicit scenario applies.
          publishable: false,
        },
        assumeLinearLicensing: linear.value,
      }),
    [settings.roi, publishable, linear.value],
  );

  return useMemo(() => {
    /* ---- A: measured route processing ---- */
    const routeProcessing: Resource<RouteReduction[]> = {
      status: snapshot.status,
      data: snapshot.data?.reductions,
      error: snapshot.error,
      provenance: snapshot.provenance,
    };

    /* ---- B: measured delivered payload, or an explained `unavailable` ---- */
    const deliveredPayload: Resource<DeliveredPayloadComparison> = delivered
      ? { status: 'success', data: delivered.data, provenance: delivered.provenance }
      : snapshot.status === 'error'
        ? { status: 'error', error: snapshot.error }
        : { status: snapshot.status === 'loading' ? 'loading' : 'idle' };

    /* ---- C: projected licensing impact ---- */
    const projectionProvenance: Provenance = {
      kind: 'projected',
      source: 'user-input',
      timeRange: filters.timeRange,
      complete: true,
      note:
        roiModel.appliedSource === 'measured'
          ? 'Projection built on the measured Stream route reduction and the assumptions on the Business Impact page.'
          : 'Projection built entirely on user-entered assumptions.',
    };
    const licensingProjection: Resource<LicensingProjection> = {
      status: linear.loading ? 'loading' : 'success',
      data: buildLicensingProjection(roiModel),
      provenance: projectionProvenance,
    };

    return {
      routeProcessing,
      deliveredPayload,
      licensingProjection,
      snapshot,
      comparison,
      aggregate,
      publishable,
      roiModel,
      assumptionsLoading: linear.loading,
      reload,
    };
  }, [snapshot, delivered, comparison, aggregate, publishable, roiModel, linear.loading, filters.timeRange, reload]);
}
