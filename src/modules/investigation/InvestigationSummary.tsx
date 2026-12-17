/**
 * The flow diagram and the evidence summary.
 *
 * HARD RULE encoded here: the app never states an unverified root cause as
 * fact. The summary has two sections with different epistemic status, and they
 * are labelled as such in the UI, not just in this comment:
 *
 *   Observations          — measured counts from the queries that ran.
 *   Candidate explanations — hypotheses consistent with those observations,
 *                            each with the check that would confirm or kill it.
 *
 * No rule in `candidateExplanations` is allowed to assert causation. They are
 * phrased as "consistent with", and every one carries a verification step.
 */

import type { ReactNode } from 'react';
import {
  DataTable,
  FlowDiagram,
  InsightBanner,
  MetricCard,
  MetricRow,
  PanelState,
  ProvenanceBadge,
} from '../../components';
import type { Predicate } from '../../queries/kql';
import type { CountRow } from '../../types';
import { formatNumber, formatPercent, UNKNOWN } from '../../utils/format';
import { actionBreakdown, investigationFlow } from './queries';
import { DENIED_ACTIONS } from './presets';
import { showIp, type RedactionPolicy } from './event-shapes';
import {
  asNumber,
  countRows,
  measureOf,
  pick,
  useSpecResource,
  type Row,
} from './search-runner';

/* ------------------------------------------------------------------ *
 * Flow diagram
 * ------------------------------------------------------------------ */

interface FlowRow {
  srcip?: string;
  devname?: string;
  policyid?: string;
  dstip?: string;
  count: number;
  bytes?: number;
}

const FLOW_KEYS = ['srcip', 'devname', 'policyid', 'dstip'];

const toFlowRow = (row: Row): FlowRow | null => {
  const count = measureOf(row, 'count', FLOW_KEYS);
  if (count === null) return null;
  return {
    srcip: pick(row, 'srcip'),
    devname: pick(row, 'devname', 'devid'),
    policyid: pick(row, 'policyid', 'policyname'),
    dstip: pick(row, 'dstip', 'hostname'),
    count,
    bytes: asNumber(row.bytes) ?? undefined,
  };
};

/** How many paths the diagram draws before it stops being readable. */
const MAX_PATHS = 6;

export interface FlowPanelProps {
  predicate: Predicate | null;
  policy: RedactionPolicy;
}

export function FlowPanel({ predicate, policy }: FlowPanelProps): ReactNode {
  const panel = useSpecResource<FlowRow[]>(
    (ctx) => investigationFlow(ctx, { predicate: predicate ?? 'true', limit: 200 }),
    (rows) => rows.map(toFlowRow).filter((row): row is FlowRow => row !== null),
    { enabled: predicate !== null, deps: [predicate] },
  );

  return (
    <PanelState
      resource={panel.resource}
      skeletonHeight={320}
      onRetry={panel.reload}
      emptyMessage="No source-to-destination path could be assembled for this scope."
      emptyHint="Event logs (auth, wireless, VPN) carry no policy or destination fields, so only traffic logs produce a flow."
    >
      {(rows, provenance) => {
        const paths = rows.slice(0, MAX_PATHS);
        const nodes: FlowDiagramNodes = new Map();
        const edges = new Map<string, { from: string; to: string; count: number }>();

        const addNode = (
          id: string,
          label: string,
          kind: 'source' | 'device' | 'policy' | 'destination',
          sublabel?: string,
        ) => {
          if (!nodes.has(id)) nodes.set(id, { id, label, kind, sublabel });
        };
        const addEdge = (from: string, to: string, count: number) => {
          const key = `${from}->${to}`;
          const existing = edges.get(key);
          if (existing) existing.count += count;
          else edges.set(key, { from, to, count });
        };

        for (const path of paths) {
          const src = `src:${path.srcip ?? 'unknown'}`;
          const dev = `dev:${path.devname ?? 'unknown'}`;
          const pol = `pol:${path.policyid ?? 'unknown'}`;
          const dst = `dst:${path.dstip ?? 'unknown'}`;
          addNode(src, showIp(path.srcip, policy), 'source', 'source');
          addNode(dev, path.devname ?? UNKNOWN, 'device', 'firewall');
          addNode(pol, path.policyid ? `policy ${path.policyid}` : UNKNOWN, 'policy');
          addNode(dst, path.dstip ?? UNKNOWN, 'destination', 'destination');
          addEdge(src, dev, path.count);
          addEdge(dev, pol, path.count);
          addEdge(pol, dst, path.count);
        }

        return (
          <>
            <FlowDiagram
              ariaLabel="Source to firewall to policy to destination paths for the investigation scope"
              nodes={[...nodes.values()]}
              edges={[...edges.values()].map((edge) => ({
                from: edge.from,
                to: edge.to,
                label: formatNumber(edge.count),
                intent: 'info' as const,
              }))}
            />
            <ProvenanceBadge
              provenance={provenance}
              caveats={[
                `Showing the ${paths.length} highest-volume paths of ${rows.length} returned. Edge labels are event counts, not bytes.`,
                ...panel.unapplied,
              ]}
            />
          </>
        );
      }}
    </PanelState>
  );
}

type FlowDiagramNodes = Map<
  string,
  { id: string; label: string; kind: 'source' | 'device' | 'policy' | 'destination'; sublabel?: string }
>;

/* ------------------------------------------------------------------ *
 * Evidence summary
 * ------------------------------------------------------------------ */

interface Explanation {
  title: string;
  description: string;
  verify: string;
}

/**
 * Hypotheses consistent with the measured action mix.
 *
 * Every entry is phrased as a candidate and carries its own verification step.
 * Nothing here may be rendered as a conclusion.
 */
function candidateExplanations(actions: CountRow[], total: number): Explanation[] {
  if (total === 0) return [];
  const denied = actions
    .filter((row) => DENIED_ACTIONS.includes(row.key.toLowerCase()))
    .reduce((sum, row) => sum + row.count, 0);
  const deniedShare = (denied / total) * 100;
  const top = actions[0];
  const out: Explanation[] = [];

  if (deniedShare >= 60) {
    out.push({
      title: 'Consistent with a policy or filter refusing this traffic',
      description: `${formatPercent(deniedShare)} of the matched events were denied, dropped or reset. That is what an enforcement decision looks like in these logs — it is not proof that enforcement is the cause of the reported symptom.`,
      verify:
        'Check which policy id dominates the flow panel, then confirm that policy is the one expected to match this source and destination.',
    });
  }
  if (deniedShare > 0 && deniedShare < 60) {
    out.push({
      title: 'Consistent with an intermittent failure rather than a static block',
      description: `Denials are present but are a minority (${formatPercent(deniedShare)}). A permanent policy block would normally deny every attempt in the window.`,
      verify:
        'Compare the timeline distribution of denied events against the allowed ones — clustering points at a transient condition, uniform spread at a selective rule.',
    });
  }
  if (deniedShare === 0) {
    out.push({
      title: 'Consistent with the firewall not being the failure point',
      description:
        'Every matched event was permitted. If the user still reports a failure, the firewall logs do not show it being refused here — the cause may be beyond this enforcement point, or the relevant events may be outside this scope or window.',
      verify:
        'Widen the time range, remove the action and category restrictions, and confirm the correct source identifier was used.',
    });
  }
  if (top && ['reset', 'timeout'].includes(top.key.toLowerCase())) {
    out.push({
      title: 'Consistent with a session teardown rather than an initial refusal',
      description: `The most common action is "${top.key}", which FortiOS records when an established session ends abnormally rather than when a new one is refused.`,
      verify: 'Inspect session duration and the sent/received byte asymmetry on the matched events.',
    });
  }
  return out;
}

export interface HypothesisSummaryProps {
  predicate: Predicate | null;
  /** Human-readable clauses from `translateScope`, shown as the scope audit. */
  clauses: string[];
  /** Checks from the selected guided investigation, if any. */
  checks: string[];
}

export function HypothesisSummary({ predicate, clauses, checks }: HypothesisSummaryProps): ReactNode {
  const panel = useSpecResource<CountRow[]>(
    (ctx) => actionBreakdown(ctx, { predicate: predicate ?? 'true' }),
    (rows) => countRows(rows, 'action'),
    { enabled: predicate !== null, deps: [predicate] },
  );

  return (
    <PanelState
      resource={panel.resource}
      skeletonHeight={300}
      onRetry={panel.reload}
      emptyMessage="No actions recorded for this scope."
      emptyHint="Only traffic logs carry an action field. Event logs are summarised in the timeline instead."
    >
      {(actions, provenance) => {
        const total = actions.reduce((sum, row) => sum + row.count, 0);
        const denied = actions
          .filter((row) => DENIED_ACTIONS.includes(row.key.toLowerCase()))
          .reduce((sum, row) => sum + row.count, 0);
        const explanations = candidateExplanations(actions, total);

        return (
          <>
            <MetricRow columns={4}>
              <MetricCard
                label="Matched events"
                value={formatNumber(total)}
                caption="in the selected window"
                provenance={provenance}
              />
              <MetricCard
                label="Denied / reset"
                value={formatNumber(denied)}
                caption={total ? `${formatPercent((denied / total) * 100)} of matched` : undefined}
                intent={denied > 0 ? 'warning' : 'positive'}
                provenance={provenance}
              />
              <MetricCard
                label="Most common action"
                value={actions[0]?.key ?? null}
                caption={actions[0] ? `${formatNumber(actions[0].count)} events` : undefined}
                provenance={provenance}
              />
              <MetricCard
                label="Distinct actions"
                value={formatNumber(actions.length)}
                caption="reported by FortiOS"
                provenance={provenance}
              />
            </MetricRow>

            <DataTable
              ariaLabel="Observations: what the queries measured"
              rows={[
                ...clauses.map((text, index) => ({ id: `scope-${index}`, kind: 'Scope', text })),
                ...actions.slice(0, 8).map((row) => ({
                  id: `action-${row.key}`,
                  kind: 'Observation',
                  text: `${formatNumber(row.count)} events with action "${row.key}"${
                    total ? ` (${formatPercent((row.count / total) * 100)})` : ''
                  }`,
                })),
              ]}
              columns={[
                { key: 'kind', header: 'Kind', render: (row) => row.kind, width: '130px' },
                { key: 'text', header: 'Measured', render: (row) => row.text },
              ]}
              rowKey={(row) => row.id}
              dense
            />

            {explanations.length === 0 ? (
              <InsightBanner
                intent="info"
                title="No candidate explanation can be offered"
                description="The matched events do not show a pattern this app is able to characterise. That is reported rather than guessed at."
              />
            ) : (
              explanations.map((explanation) => (
                <InsightBanner
                  key={explanation.title}
                  intent="neutral"
                  title={`Candidate explanation (not verified) — ${explanation.title}`}
                  description={`${explanation.description} How to verify: ${explanation.verify}`}
                />
              ))
            )}

            {checks.length > 0 && (
              <DataTable
                ariaLabel="Checks for this class of investigation"
                rows={checks.map((text, index) => ({ id: `check-${index}`, text }))}
                columns={[{ key: 'text', header: 'Still worth checking', render: (row) => row.text }]}
                rowKey={(row) => row.id}
                dense
              />
            )}

            <ProvenanceBadge
              provenance={provenance}
              caveats={[
                'Observations are measured. Candidate explanations are hypotheses consistent with those measurements — this app does not confirm a root cause.',
                ...panel.unapplied,
              ]}
            />
          </>
        );
      }}
    </PanelState>
  );
}
