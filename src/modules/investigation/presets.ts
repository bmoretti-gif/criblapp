/**
 * Guided investigations.
 *
 * A preset prefills the query builder — it does not hide it. The analyst always
 * sees the resulting predicate and can edit any part of it, because a preset
 * that silently narrows the search is how an investigation reaches a confident
 * wrong conclusion.
 *
 * `checks` is the scaffolding for the evidence summary: the observations worth
 * looking at for this class of problem. They are questions, never answers. The
 * app never promotes a check to a root cause.
 */

import { CATEGORY_PREDICATES, eq, isIn, or, type Predicate } from '../../queries/kql';
import type { InvestigationTermKind } from '../../queries/kql';

/** Actions FortiOS uses when it refused or tore down a flow. */
export const DENIED_ACTIONS = ['deny', 'blocked', 'block', 'drop', 'reset', 'timeout'];

/** Actions FortiOS uses when the flow was permitted. */
export const ALLOWED_ACTIONS = ['accept', 'close', 'allow', 'passthrough', 'pass', 'permit'];

export type ActionScope = 'all' | 'denied' | 'allowed';

export const actionScopePredicate = (scope: ActionScope): Predicate | null => {
  if (scope === 'denied') return isIn('action', DENIED_ACTIONS);
  if (scope === 'allowed') return isIn('action', ALLOWED_ACTIONS);
  return null;
};

export interface GuidedInvestigation {
  id: string;
  label: string;
  /** The analyst's question, in their words. */
  question: string;
  /** Plain-language statement of what the preset scopes to. Always shown. */
  scope: string;
  /** Placeholder for the search term. */
  termHint: string;
  /** Forces the inferred field when the preset implies it. */
  termKind?: InvestigationTermKind;
  actionScope: ActionScope;
  /** Extra predicate, assembled from kql primitives only. */
  extra?: Predicate;
  /** Observations to gather. Not conclusions. */
  checks: string[];
}

export const GUIDED_INVESTIGATIONS: GuidedInvestigation[] = [
  {
    id: 'blocked-website',
    label: 'Blocked website',
    question: 'A member or staff device cannot reach a site. Was it filtered?',
    scope: 'Web Filtering and Application Control events only, restricted to denial actions.',
    termHint: 'Hostname, URL or client IP — e.g. example.com',
    actionScope: 'denied',
    extra: or(CATEGORY_PREDICATES['web-filter'], CATEGORY_PREDICATES['app-control']),
    checks: [
      'Is there a web-filter or app-control event for this host at the time of the report?',
      'Which filtering category (`catdesc`) matched?',
      'Which profile and policy were in force?',
      'Were other clients on the same unit affected in the same window?',
    ],
  },
  {
    id: 'failed-connection',
    label: 'Failed connection',
    question: 'A connection does not establish. What did the firewall do with it?',
    scope: 'Forward and local traffic events, restricted to denial actions.',
    termHint: 'Source IP, destination IP or CIDR',
    actionScope: 'denied',
    extra: or(CATEGORY_PREDICATES['traffic-forward'], CATEGORY_PREDICATES['traffic-local']),
    checks: [
      'Which action was recorded — deny, drop, reset or timeout?',
      'Which policy id matched, and is it the policy you expected?',
      'Does the destination port and service match the application?',
      'Is the pattern constant or bursty across the window?',
    ],
  },
  {
    id: 'reset-timeout',
    label: 'Reset or timeout',
    question: 'Sessions drop mid-flow. Who is resetting them?',
    scope: 'Traffic events whose action is a reset or a timeout.',
    termHint: 'IP, session id or policy id',
    actionScope: 'all',
    extra: isIn('action', ['reset', 'timeout', 'client-rst', 'server-rst']),
    checks: [
      'Do resets cluster on one policy, one interface or one destination?',
      'What session duration do the affected events report?',
      'Are sent and received byte counts asymmetric?',
    ],
  },
  {
    id: 'user-activity',
    label: 'User activity',
    question: 'What has this user been doing across the estate?',
    scope: 'Every event carrying this username, across all categories.',
    termHint: 'Username as FortiOS reports it',
    termKind: 'user',
    actionScope: 'all',
    checks: [
      'Which units and firewalls has the user appeared on?',
      'Were there authentication failures before or after the activity?',
      'Which applications and destinations dominate the volume?',
    ],
  },
  {
    id: 'policy-impact',
    label: 'Policy impact',
    question: 'What does this firewall policy actually do?',
    scope: 'All events tagged with the policy id you enter.',
    termHint: 'Policy id — e.g. 42',
    termKind: 'policy',
    actionScope: 'all',
    checks: [
      'What is the allowed-to-denied ratio under this policy?',
      'Which sources and destinations does it touch?',
      'How much of the window volume does it account for?',
    ],
  },
  {
    id: 'wireless-disconnect',
    label: 'Wireless disconnection',
    question: 'Clients drop off Wi-Fi at this unit. What do the APs report?',
    scope: 'Wireless event logs only.',
    termHint: 'AP name, SSID, client MAC or client IP',
    actionScope: 'all',
    extra: CATEGORY_PREDICATES.wireless,
    checks: [
      'Which wireless log subtypes appear — association, deauth, low-RSSI probe?',
      'Do the events concentrate on one AP or one SSID?',
      'Is the same client MAC repeating, or many distinct clients?',
      'Event logs record what the AP reported; they are not a signal-strength measurement.',
    ],
  },
  {
    id: 'vpn-problem',
    label: 'VPN problem',
    question: 'A site-to-site or dial-up tunnel is unstable. What is logged?',
    scope: 'VPN event logs only.',
    termHint: 'Firewall name, tunnel peer IP or user',
    actionScope: 'all',
    extra: CATEGORY_PREDICATES.vpn,
    checks: [
      'Are negotiations repeating rather than completing?',
      'Which error or status strings does the firewall report?',
      'Do tunnel-down events line up with a change on one peer?',
    ],
  },
  {
    id: 'auth-anomaly',
    label: 'Authentication anomaly',
    question: 'Repeated or unusual logon activity — what is the pattern?',
    scope: 'Authentication event logs only.',
    termHint: 'Username, client IP or firewall',
    actionScope: 'all',
    extra: CATEGORY_PREDICATES.auth,
    checks: [
      'How many distinct users and source IPs are involved?',
      'Is the interval between attempts regular (automation) or irregular (human)?',
      'Do failures resolve into a success, and from which source?',
      'Repetition is a pattern, not an intrusion. Treat it as something to explain.',
    ],
  },
];

export const presetById = (id: string | null): GuidedInvestigation | undefined =>
  GUIDED_INVESTIGATIONS.find((preset) => preset.id === id);

/** Category scope offered independently of the presets. */
export const CATEGORY_SCOPES: Array<{ label: string; value: string; predicate: Predicate | null }> = [
  { label: 'All categories', value: 'all', predicate: null },
  ...Object.entries(CATEGORY_PREDICATES).map(([key, predicate]) => ({
    label: key,
    value: key,
    predicate,
  })),
];

/** Field-override options, mirroring `InvestigationTermKind`. */
export const TERM_KINDS: Array<{ label: string; value: InvestigationTermKind; field: string }> = [
  { label: 'IP address', value: 'ip', field: 'srcip or dstip' },
  { label: 'Subnet (CIDR)', value: 'cidr', field: 'srcip or dstip prefix' },
  { label: 'Username', value: 'user', field: 'user' },
  { label: 'Firewall / device', value: 'device', field: 'devname or devid' },
  { label: 'Policy id', value: 'policy', field: 'policyid' },
  { label: 'Session id', value: 'session', field: 'sessionid' },
  { label: 'Hostname', value: 'hostname', field: 'hostname or url' },
  { label: 'URL', value: 'url', field: 'url' },
  { label: 'MAC address', value: 'mac', field: 'srcmac or stamac' },
  { label: 'Free text', value: 'free-text', field: '_raw' },
];

export const fieldForKind = (kind: InvestigationTermKind): string =>
  TERM_KINDS.find((entry) => entry.value === kind)?.field ?? '_raw';

/** A device-scoped predicate, used when the page is opened from another module. */
export const devicePredicate = (devid: string): Predicate => eq('devid', devid);
