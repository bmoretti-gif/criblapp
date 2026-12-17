/**
 * Optimization candidates — measured patterns, written risk rationales.
 *
 * WHAT A CANDIDATE IS AND IS NOT
 * ------------------------------
 * A candidate is a telemetry pattern that (a) is isolated by a KQL predicate
 * the user can read, (b) has a MEASURED event count and byte volume in the
 * selected window, and (c) carries a written reason for its risk level. It is
 * not a recommendation the app can act on: this app never writes Stream
 * configuration. `config/policies.yml` declares no PUT/PATCH/DELETE on Stream
 * config, so such a call would 403 by design.
 *
 * REFERENCE PATTERNS, NOT CURRENT STATE AND NOT AUTHORIZATION
 * ----------------------------------------------------------
 * The pattern definitions below are modelled on a previously evaluated LAB
 * pipeline. That evaluation is a reference for WHAT to measure; it is not a
 * statement about what is configured in production today, and it is not an
 * approval to enable anything. Specifically, in that lab:
 *   - selective QUIC sampling at 1:2 was exercised on `logid=1059028704`,
 *     `action=pass`, `apprisk=low`, `app=QUIC`, policies 280 and 46;
 *   - web-filter passthrough sampling was DISABLED pending SOC approval;
 *   - wireless suppression was DISABLED pending equivalence validation;
 *   - the original `_raw` was preserved throughout;
 *   - no unrestricted Drop function was used.
 * Each of those facts appears in the rationale of the relevant candidate so it
 * travels with the number instead of living in a design document.
 */

import {
  CATEGORY_PREDICATES,
  and,
  contains,
  eqAsString,
  eqInsensitive,
  exists,
  or,
  type Predicate,
} from '../../queries/kql';
import type { CandidateAction, CandidateRisk, OptimizationCandidate } from '../../types';

export interface CandidateDefinition {
  id: string;
  label: string;
  action: CandidateAction;
  predicate: Predicate;
  risk: CandidateRisk;
  riskRationale: string;
  /** Sampling denominator, e.g. 2 for 1:2. Undefined for non-sampling actions. */
  sampleRatio?: number;
  requiresApproval: boolean;
  approvalOwner?: string;
  /** What enabling this would mean operationally, shown next to the candidate. */
  operationalNote: string;
}

/**
 * The catalogue.
 *
 * Predicates are built from the shared KQL helpers, so they obey the verified
 * Kusto dialect rules — in particular every `type`/`subtype`/`action` test goes
 * through `tolower(...)`, because live Fortinet data mixes `type="traffic"`
 * with `type="UTM"` and a case-sensitive comparison matches zero events while
 * looking correct.
 */
export const CANDIDATE_DEFINITIONS: CandidateDefinition[] = [
  {
    id: 'quic-pass-low-risk',
    label: 'QUIC pass-through, low application risk',
    action: 'sample',
    sampleRatio: 2,
    predicate: and(
      eqAsString('logid', '1059028704'),
      eqInsensitive('action', 'pass'),
      eqInsensitive('apprisk', 'low'),
      or(eqInsensitive('app', 'quic'), contains('app', 'quic')),
    ),
    risk: 'low',
    riskRationale:
      'These are Application Control records for QUIC sessions that the firewall already ' +
      'allowed and that Fortinet itself rates as low application risk. They describe ' +
      'permitted browser traffic, carry no block decision and no threat verdict, so ' +
      'sampling them halves their volume without removing a security decision from the ' +
      'record. This is the one pattern the reference LAB pipeline actually exercised, at ' +
      '1:2, scoped further to policies 280 and 46. Original _raw was preserved there.',
    requiresApproval: false,
    operationalNote:
      'A 1:2 sample keeps one in two matching events. Session-level analytics on QUIC ' +
      'volume would read half the records and must be scaled accordingly.',
  },
  {
    id: 'webfilter-pass-sample',
    label: 'Web Filter pass-through records',
    action: 'sample',
    sampleRatio: 2,
    predicate: and(CATEGORY_PREDICATES['web-filter'], eqInsensitive('action', 'pass')),
    risk: 'medium',
    riskRationale:
      'Web Filter pass records are allowed-browsing history. They are not threat ' +
      'verdicts, but they are the evidence base for retrospective URL hunting and for ' +
      'user-behaviour investigations, so sampling them degrades a security workflow ' +
      'rather than only a volume metric. In the reference LAB pipeline this sampling was ' +
      'left DISABLED pending SOC approval; that state is a reference, not current state.',
    requiresApproval: true,
    approvalOwner: 'SOC',
    operationalNote:
      'Sampling pass records keeps every block and every warning intact. Retrospective ' +
      'URL searches over the sampled period would return a sample, not the full history.',
  },
  {
    id: 'wireless-event-suppress',
    label: 'Wireless association / probe event noise',
    action: 'suppress',
    predicate: and(CATEGORY_PREDICATES.wireless, exists('ap')),
    risk: 'medium',
    riskRationale:
      'Wireless association, disassociation and probe records are high-volume and largely ' +
      'operational. Suppressing them is attractive for volume but removes the raw signal ' +
      'behind roaming and coverage analysis, and the Wi-Fi Experience module reads exactly ' +
      'these events — so suppression here changes what another module can answer. In the ' +
      'reference LAB pipeline this suppression was DISABLED pending equivalence ' +
      'validation: nobody had yet demonstrated that the aggregate alternative answers the ' +
      'same questions.',
    requiresApproval: true,
    approvalOwner: 'Network operations',
    operationalNote:
      'Suppression removes the matching events from the downstream destination entirely. ' +
      'Validate that an aggregate equivalent answers the same Wi-Fi questions first.',
  },
  {
    id: 'appctrl-pass-low-risk-sample',
    label: 'Application Control pass, low risk (non-QUIC)',
    action: 'sample',
    sampleRatio: 4,
    predicate: and(
      CATEGORY_PREDICATES['app-control'],
      eqInsensitive('action', 'pass'),
      eqInsensitive('apprisk', 'low'),
    ),
    risk: 'medium',
    riskRationale:
      'The same shape as the QUIC pattern but broader: every low-risk application the ' +
      'firewall permitted. It overlaps the QUIC candidate by construction, which is why ' +
      'the simulator measures the union of the selected predicates instead of adding their ' +
      'savings together. Broader scope means a higher chance of catching an application ' +
      'that a future investigation cares about, so it is rated above the QUIC pattern and ' +
      'needs a security owner to accept it.',
    requiresApproval: true,
    approvalOwner: 'SOC',
    operationalNote:
      'A 1:4 sample keeps one in four matching events. This candidate deliberately ' +
      'overlaps the QUIC candidate; selecting both does not add their savings.',
  },
];

export const candidateById = (id: string): CandidateDefinition | undefined =>
  CANDIDATE_DEFINITIONS.find((c) => c.id === id);

/* ------------------------------------------------------------------ *
 * Measurement -> candidate
 * ------------------------------------------------------------------ */

/** One measured candidate: the definition plus what the window actually shows. */
export interface CandidateMeasurement {
  id: string;
  matchedEvents: number | null;
  /** Search-measured `strlen(_raw)` bytes. NOT Stream bytes, NOT licensed bytes. */
  matchedBytes: number | null;
  /** The query that produced the measurement, for the evidence trail. */
  query: string;
  error?: string;
}

/**
 * Builds the shared `OptimizationCandidate` shape from a measurement.
 *
 * `matchedEvents` of `null` (the query failed) becomes a candidate with zero
 * matches ONLY if the caller asked for it; by default an unmeasured candidate
 * is excluded entirely, because listing it with 0 matches would read as "this
 * pattern does not occur here" when the truth is "we could not look".
 */
export function toCandidate(
  definition: CandidateDefinition,
  measurement: CandidateMeasurement,
  totalEvents: number | null,
): OptimizationCandidate | null {
  if (measurement.matchedEvents === null) return null;
  return {
    id: definition.id,
    label: definition.label,
    action: definition.action,
    predicate: definition.predicate,
    matchedEvents: measurement.matchedEvents,
    sharePct:
      totalEvents && totalEvents > 0 ? (measurement.matchedEvents / totalEvents) * 100 : 0,
    estimatedBytes: measurement.matchedBytes,
    risk: definition.risk,
    riskRationale: definition.riskRationale,
    sampleRatio: definition.sampleRatio,
    requiresApproval: definition.requiresApproval,
    approvalOwner: definition.approvalOwner,
  };
}

/**
 * Events and bytes a candidate's action would avoid, under its own action
 * semantics. Returns `null` for actions whose effect cannot be measured without
 * knowing the field layout (`trim-fields`), rather than inventing a figure.
 */
export function avoidedBy(
  definition: CandidateDefinition,
  measurement: { matchedEvents: number | null; matchedBytes: number | null },
): { events: number | null; bytes: number | null } {
  const { matchedEvents, matchedBytes } = measurement;
  switch (definition.action) {
    case 'suppress':
      return { events: matchedEvents, bytes: matchedBytes };
    case 'sample': {
      const ratio = definition.sampleRatio;
      if (!ratio || ratio <= 1) return { events: null, bytes: null };
      const keepFraction = 1 / ratio;
      return {
        events: matchedEvents === null ? null : matchedEvents * (1 - keepFraction),
        bytes: matchedBytes === null ? null : matchedBytes * (1 - keepFraction),
      };
    }
    case 'route-to-lake':
      // Routing elsewhere removes the volume from this destination but not from
      // the estate; the destination-level effect is the matched volume.
      return { events: matchedEvents, bytes: matchedBytes };
    case 'trim-fields':
    default:
      // Field trimming depends on which fields are dropped, which this app does
      // not measure. Unknown, not zero.
      return { events: null, bytes: null };
  }
}

/** Human label for the action, used in tables and the export. */
export const ACTION_LABELS: Record<CandidateAction, string> = {
  sample: 'Sample',
  suppress: 'Suppress',
  'trim-fields': 'Trim fields',
  'route-to-lake': 'Route to Lake',
};
