/**
 * The ROI model — Metric C and everything downstream of it.
 *
 * Pure arithmetic over `RoiAssumptions`. No fetching, no React, no pricing
 * baked in. Keeping it pure is what makes the numbers auditable: every figure
 * on the Business Impact page can be recomputed from the assumptions panel the
 * user is looking at.
 *
 * THE RULES THIS FILE ENFORCES
 * ---------------------------
 *  - A measured route reduction (Metric A) may be APPLIED here, but what comes
 *    out is `projected`, never `measured`. Applying a measured processing
 *    reduction to a licensing scenario is a modelling step, and the model is
 *    only as good as its assumptions.
 *  - Currency figures require TWO things: a unit price the user supplied, and
 *    an explicit assertion that the downstream cost scales linearly with
 *    volume. FortiAnalyzer licensing is commonly tiered by device count or
 *    GB/day band, so linearity is a claim, not a fact. Without both, the model
 *    returns `null` for money and the UI prints "pricing not supplied".
 *  - `requiredReductionPct` is computed, never hardcoded. With the customer's
 *    stated figures (700 GB/day projected, 300 GB/day contracted) it comes out
 *    at 57.14%, under the stated assumption that the contracted capacity and
 *    the projected volume are measured on a directly comparable basis.
 */

import { DEFAULT_ROI_ASSUMPTIONS } from '../../types';
import type { LicensingProjection, MetricKind, RoiAssumptions } from '../../types';

/**
 * Days per month used for every monthly figure.
 *
 * A flat 30 is stated rather than averaged (30.44) so a user can reproduce any
 * monthly number with mental arithmetic. The UI says "30-day month".
 */
export const DAYS_PER_MONTH = 30;
export const DAYS_PER_YEAR = 365;

/**
 * The one comparability assumption behind every capacity statement here.
 * Rendered verbatim next to the required-reduction figure.
 */
export const COMPARABILITY_ASSUMPTION =
  'Contracted capacity and projected volume are assumed to be measured on a directly ' +
  'comparable basis (the same GB/day definition at the same measurement point). Cribl ' +
  'Stream route bytes, Search `strlen(_raw)` bytes and FortiAnalyzer-licensed bytes are ' +
  'three different measurements; if the contract counts one of them and the projection ' +
  'another, the required reduction below is not directly actionable.';

export const LINEARITY_ASSUMPTION =
  'FortiAnalyzer licensing is frequently tiered by device count or by GB/day band rather ' +
  'than priced per GB. This app does not assume a linear relationship between volume and ' +
  'cost unless you assert it below.';

/* ------------------------------------------------------------------ *
 * Reduction requirement
 * ------------------------------------------------------------------ */

/**
 * Reduction needed to bring `fromGbPerDay` within `toGbPerDay`.
 *
 * Returns `null` when the source volume is zero (undefined, not 0%) and `0`
 * when the volume already fits — "no reduction needed" is a real answer and is
 * different from "unknown".
 */
export function requiredReductionPct(
  fromGbPerDay: number,
  toGbPerDay: number,
): number | null {
  if (!Number.isFinite(fromGbPerDay) || fromGbPerDay <= 0) return null;
  if (toGbPerDay >= fromGbPerDay) return 0;
  return ((fromGbPerDay - toGbPerDay) / fromGbPerDay) * 100;
}

const applyReduction = (gbPerDay: number, reductionPct: number | null): number =>
  reductionPct === null ? gbPerDay : gbPerDay * (1 - reductionPct / 100);

/* ------------------------------------------------------------------ *
 * Cost basis
 * ------------------------------------------------------------------ */

/**
 * How a monthly cost is derived from a daily volume.
 *
 * `retained-volume` multiplies by the retention window, which is how storage
 * and most retention-based licensing actually bill. `monthly-ingest` is the
 * fallback when no retention is configured; it is a different question and the
 * UI labels it as such instead of pretending they are interchangeable.
 */
export type CostBasis = 'retained-volume' | 'monthly-ingest' | 'none';

export interface CostInputs {
  costPerGbPerMonth: number | null;
  retentionDays: number | null;
  /** The user has asserted that downstream cost scales linearly with volume. */
  assumeLinearLicensing: boolean;
}

export const costBasisFor = (inputs: CostInputs): CostBasis => {
  if (inputs.costPerGbPerMonth === null || !inputs.assumeLinearLicensing) return 'none';
  return inputs.retentionDays && inputs.retentionDays > 0 ? 'retained-volume' : 'monthly-ingest';
};

/** Monthly cost of a daily volume, or `null` when the model refuses to guess. */
export function monthlyCostOf(gbPerDay: number, inputs: CostInputs): number | null {
  const basis = costBasisFor(inputs);
  if (basis === 'none' || inputs.costPerGbPerMonth === null) return null;
  const residentGb =
    basis === 'retained-volume' ? gbPerDay * (inputs.retentionDays ?? 0) : gbPerDay * DAYS_PER_MONTH;
  return residentGb * inputs.costPerGbPerMonth;
}

/* ------------------------------------------------------------------ *
 * Scenarios
 * ------------------------------------------------------------------ */

export interface RoiScenario {
  id: string;
  label: string;
  /** Why this scenario exists and where its reduction figure comes from. */
  basis: string;
  kind: MetricKind;
  /** Null when the scenario's reduction is not known. */
  reductionPct: number | null;
  /** Volume the downstream platform receives under this scenario. */
  dailyGb: number;
  monthlyGb: number;
  annualGb: number;
  withinContractedCapacity: boolean;
  /** Positive = spare capacity, negative = overage. */
  headroomGbPerDay: number;
  /** Retained volume at the configured retention, or null when unset. */
  retainedGb: number | null;
  monthlyCost: number | null;
  /** Monthly cost avoided versus the unoptimized projection. */
  avoidedMonthlyCost: number | null;
}

export interface MeasuredReductionInput {
  pct: number | null;
  scope: 'estate' | 'route' | 'none';
  routeLabel?: string;
  publishable: boolean;
}

export interface RoiModel {
  assumptions: RoiAssumptions;
  measured: MeasuredReductionInput;
  costInputs: CostInputs;
  costBasis: CostBasis;
  pricingSupplied: boolean;

  /** The applied reduction actually used, and where it came from. */
  appliedReductionPct: number | null;
  appliedSource: 'measured' | 'user-override' | 'none';

  /* Volume analysis — all `calculated` from user-stated volumes. */
  contractedGbPerDay: number;
  currentGbPerDay: number;
  projectedGbPerDay: number;
  currentOverageGbPerDay: number;
  projectedOverageGbPerDay: number;
  currentVsContractedPct: number | null;
  projectedVsContractedPct: number | null;
  growthPct: number | null;

  /** Reduction needed to fit the projection inside the contract. */
  requiredReductionFromProjected: number | null;
  requiredReductionFromCurrent: number | null;

  /* Downstream estimate after applying the reduction — `projected`. */
  downstreamGbPerDay: number | null;
  downstreamMonthlyGb: number | null;
  downstreamAnnualGb: number | null;
  withinContractedCapacity: boolean | null;
  headroomGbPerDay: number | null;

  /* Money — null unless pricing is supplied AND linearity asserted. */
  baselineMonthlyCost: number | null;
  optimizedMonthlyCost: number | null;
  avoidedMonthlyCost: number | null;
  avoidedAnnualCost: number | null;
  criblCostPerMonth: number | null;
  netMonthly: number | null;
  netAnnual: number | null;
  /** Reduction at which avoided cost covers the additional Cribl cost. */
  breakEvenReductionPct: number | null;

  scenarios: RoiScenario[];
  notes: string[];
}

export interface BuildRoiModelArgs {
  assumptions?: Partial<RoiAssumptions>;
  measured: MeasuredReductionInput;
  assumeLinearLicensing: boolean;
}

export function buildRoiModel(args: BuildRoiModelArgs): RoiModel {
  const assumptions: RoiAssumptions = { ...DEFAULT_ROI_ASSUMPTIONS, ...args.assumptions };
  const { measured, assumeLinearLicensing } = args;

  const costInputs: CostInputs = {
    costPerGbPerMonth: assumptions.costPerGbPerMonth,
    retentionDays: assumptions.retentionDays,
    assumeLinearLicensing,
  };
  const costBasis = costBasisFor(costInputs);
  const pricingSupplied = assumptions.costPerGbPerMonth !== null;

  const contracted = assumptions.contractedGbPerDay;
  const current = assumptions.currentGbPerDay;
  const projected = assumptions.projectedGbPerDay;

  // `appliedReductionPct` defaults to the measured publishable figure. The UI
  // states which of the two is in force so a user never mistakes their own
  // target for an instrument reading.
  const measuredUsable = measured.publishable && measured.pct !== null;
  const applied = assumptions.appliedReductionPct;
  const appliedReductionPct =
    applied !== null ? applied : measuredUsable ? (measured.pct as number) : null;
  const appliedSource: RoiModel['appliedSource'] =
    applied !== null ? 'user-override' : measuredUsable ? 'measured' : 'none';

  const downstreamGbPerDay =
    appliedReductionPct === null ? null : applyReduction(projected, appliedReductionPct);

  const notes: string[] = [COMPARABILITY_ASSUMPTION];
  if (!assumeLinearLicensing) notes.push(LINEARITY_ASSUMPTION);
  if (!pricingSupplied) {
    notes.push(
      'No unit price is configured, so this page reports volume and capacity only. ' +
        'Enter a cost per GB per month in the assumptions panel to see currency figures.',
    );
  }
  if (appliedSource === 'none') {
    notes.push(
      'No publishable measured reduction is available for the selected window, and no ' +
        'manual reduction target has been entered — downstream volume is therefore shown ' +
        'as unknown rather than as the unreduced projection.',
    );
  }
  if (appliedSource === 'measured') {
    notes.push(
      measured.scope === 'estate'
        ? 'The applied reduction is the measured Stream route reduction across every route that reported metrics in this window.'
        : `The applied reduction is the measured Stream route reduction for "${measured.routeLabel ?? 'the selected route'}".`,
    );
  }
  if (assumptions.notes) notes.push(assumptions.notes);

  const baselineMonthlyCost = monthlyCostOf(projected, costInputs);
  const optimizedMonthlyCost =
    downstreamGbPerDay === null ? null : monthlyCostOf(downstreamGbPerDay, costInputs);
  const avoidedMonthlyCost =
    baselineMonthlyCost === null || optimizedMonthlyCost === null
      ? null
      : baselineMonthlyCost - optimizedMonthlyCost;

  const criblCostPerMonth = assumptions.criblCostPerMonth;
  const netMonthly =
    avoidedMonthlyCost === null || criblCostPerMonth === null
      ? null
      : avoidedMonthlyCost - criblCostPerMonth;

  // Avoided cost is linear in the reduction under this cost basis, so the
  // break-even reduction is simply the Cribl cost as a share of the baseline.
  const breakEvenReductionPct =
    baselineMonthlyCost === null || baselineMonthlyCost <= 0 || criblCostPerMonth === null
      ? null
      : (criblCostPerMonth / baselineMonthlyCost) * 100;

  const scenarioOf = (
    id: string,
    label: string,
    basis: string,
    kind: MetricKind,
    reductionPct: number | null,
    sourceVolume: number,
  ): RoiScenario => {
    const dailyGb = applyReduction(sourceVolume, reductionPct);
    const monthlyCost = monthlyCostOf(dailyGb, costInputs);
    return {
      id,
      label,
      basis,
      kind,
      reductionPct,
      dailyGb,
      monthlyGb: dailyGb * DAYS_PER_MONTH,
      annualGb: dailyGb * DAYS_PER_YEAR,
      withinContractedCapacity: dailyGb <= contracted,
      headroomGbPerDay: contracted - dailyGb,
      retainedGb:
        assumptions.retentionDays && assumptions.retentionDays > 0
          ? dailyGb * assumptions.retentionDays
          : null,
      monthlyCost,
      avoidedMonthlyCost:
        baselineMonthlyCost === null || monthlyCost === null ? null : baselineMonthlyCost - monthlyCost,
    };
  };

  const required = requiredReductionPct(projected, contracted);

  const scenarios: RoiScenario[] = [
    scenarioOf(
      'current',
      'Current volume, no optimization',
      'The volume the customer states is flowing today.',
      'calculated',
      null,
      current,
    ),
    scenarioOf(
      'projected',
      'Projected growth, no optimization',
      'The volume the customer expects after planned growth, with no reduction applied.',
      'projected',
      null,
      projected,
    ),
  ];

  if (appliedReductionPct !== null) {
    scenarios.push(
      scenarioOf(
        'applied',
        appliedSource === 'measured'
          ? 'Projected growth with measured reduction applied'
          : 'Projected growth with your reduction target applied',
        appliedSource === 'measured'
          ? 'Measured Stream route reduction (Metric A) applied to the projected volume. The result is a projection, not a measurement.'
          : 'Your manually entered reduction target applied to the projected volume.',
        'projected',
        appliedReductionPct,
        projected,
      ),
    );
  }

  if (required !== null) {
    scenarios.push(
      scenarioOf(
        'required',
        'Reduction required to fit contracted capacity',
        'The reduction that would bring the projected volume exactly to the contracted capacity.',
        'calculated',
        required,
        projected,
      ),
    );
  }

  return {
    assumptions,
    measured,
    costInputs,
    costBasis,
    pricingSupplied,
    appliedReductionPct,
    appliedSource,
    contractedGbPerDay: contracted,
    currentGbPerDay: current,
    projectedGbPerDay: projected,
    currentOverageGbPerDay: current - contracted,
    projectedOverageGbPerDay: projected - contracted,
    currentVsContractedPct: contracted > 0 ? (current / contracted) * 100 : null,
    projectedVsContractedPct: contracted > 0 ? (projected / contracted) * 100 : null,
    growthPct: current > 0 ? ((projected - current) / current) * 100 : null,
    requiredReductionFromProjected: required,
    requiredReductionFromCurrent: requiredReductionPct(current, contracted),
    downstreamGbPerDay,
    downstreamMonthlyGb: downstreamGbPerDay === null ? null : downstreamGbPerDay * DAYS_PER_MONTH,
    downstreamAnnualGb: downstreamGbPerDay === null ? null : downstreamGbPerDay * DAYS_PER_YEAR,
    withinContractedCapacity: downstreamGbPerDay === null ? null : downstreamGbPerDay <= contracted,
    headroomGbPerDay: downstreamGbPerDay === null ? null : contracted - downstreamGbPerDay,
    baselineMonthlyCost,
    optimizedMonthlyCost,
    avoidedMonthlyCost,
    avoidedAnnualCost: avoidedMonthlyCost === null ? null : avoidedMonthlyCost * 12,
    criblCostPerMonth,
    netMonthly,
    netAnnual: netMonthly === null ? null : netMonthly * 12,
    breakEvenReductionPct,
    scenarios,
    notes,
  };
}

/* ------------------------------------------------------------------ *
 * Metric C — the projected licensing impact
 * ------------------------------------------------------------------ */

/**
 * Builds Metric C from the model.
 *
 * `projectedDailyGb` is the volume reaching the downstream platform AFTER the
 * applied reduction, because that is the figure a capacity conversation turns
 * on. When no reduction is available it falls back to the unreduced projection
 * and the note says so.
 */
export function buildLicensingProjection(model: RoiModel): LicensingProjection {
  const projectedDailyGb = model.downstreamGbPerDay ?? model.projectedGbPerDay;
  const notes = [
    'This is a PROJECTION under the assumptions on this page, not a measurement, and not ' +
      'a quoted licence saving.',
    ...model.notes,
  ];
  if (model.downstreamGbPerDay === null) {
    notes.push('No reduction is applied, so the figure below is the unreduced projected volume.');
  }
  return {
    assumptions: model.assumptions,
    measuredReductionPct: model.measured.publishable ? model.measured.pct : null,
    projectedDailyGb,
    projectedMonthlyGb: projectedDailyGb * DAYS_PER_MONTH,
    withinContractedCapacity: projectedDailyGb <= model.contractedGbPerDay,
    requiredReductionPct: model.requiredReductionFromProjected,
    notes,
  };
}
