/**
 * Raw search rows -> normalized events -> the shapes the shared components take.
 *
 * Also module-agnostic (Wi-Fi, Identity, VPN and the Assistant all render event
 * evidence), so it should move next to `src/adapters/fortinet.ts` eventually.
 *
 * Redaction is applied HERE, at the boundary where an event becomes something
 * a component renders, rather than in each panel. A username that is masked in
 * the table but readable in the timeline is a privacy bug, and the only way to
 * prevent it structurally is to have one place that formats identities.
 */

import type { Intent, TimelineEvent } from '../../components/contracts';
import { normalizeEvents } from '../../adapters/fortinet';
import type { FortinetEvent } from '../../types';
import { formatTimestamp, redactIp, redactUser, toCsv, UNKNOWN } from '../../utils/format';
import { rowTime, type Row } from './search-runner';

/**
 * Normalizes raw rows.
 *
 * The cast keeps this file compiling against the adapter while it is authored
 * in parallel; `normalizeEvents` is contracted as rows -> events.
 */
export function toEvents(rows: Row[]): FortinetEvent[] {
  const events = normalizeEvents(rows).events;
  // Defensive: a row with no usable timestamp cannot be placed on a timeline,
  // and inventing "now" for it would put a fake point on every chart.
  return events.filter((event) => Number.isFinite(event._time));
}

/** Identity formatting policy for one render pass. */
export interface RedactionPolicy {
  enabled: boolean;
}

export const showUser = (user: string | undefined, policy: RedactionPolicy): string =>
  user ? redactUser(user, policy.enabled) : UNKNOWN;

export const showIp = (ip: string | undefined, policy: RedactionPolicy): string =>
  ip ? redactIp(ip, policy.enabled) : UNKNOWN;

/* ------------------------------------------------------------------ *
 * Action semantics
 * ------------------------------------------------------------------ */

const DENY_ACTIONS = new Set([
  'deny',
  'blocked',
  'block',
  'drop',
  'reset',
  'dropped',
  'failed',
  'failure',
  'login-fail',
  'ssl-anomaly',
]);

const ALLOW_ACTIONS = new Set([
  'accept',
  'allow',
  'passthrough',
  'pass',
  'permit',
  'close',
  'login',
  'auth-logon',
  'success',
]);

/**
 * Maps a Fortinet `action`/`status` to a semantic intent.
 *
 * `src/adapters/fortinet.ts` exports `actionIntent` for the same job; this
 * local copy exists only because its parameter shape (action string vs whole
 * event) was not settled when these modules were written. Replace the body with
 * a call to the adapter once it is.
 */
export function intentForAction(action: string | undefined): Intent {
  if (!action) return 'neutral';
  const key = action.toLowerCase();
  if (DENY_ACTIONS.has(key)) return 'critical';
  if (ALLOW_ACTIONS.has(key)) return 'positive';
  if (key.includes('fail') || key.includes('error') || key.includes('down')) return 'critical';
  if (key.includes('timeout') || key.includes('warn')) return 'warning';
  return 'info';
}

/** True when the action denied or tore down the flow, for allowed/blocked splits. */
export const isDenial = (action: string | undefined): boolean =>
  Boolean(action) && DENY_ACTIONS.has(String(action).toLowerCase());

/* ------------------------------------------------------------------ *
 * Timeline
 * ------------------------------------------------------------------ */

const flowLabel = (event: FortinetEvent, policy: RedactionPolicy): string | undefined => {
  const from = event.srcip ? showIp(event.srcip, policy) : undefined;
  const to = event.dstip ? showIp(event.dstip, policy) : (event.hostname ?? event.url);
  if (!from && !to) return undefined;
  return `${from ?? UNKNOWN} -> ${to ?? UNKNOWN}`;
};

export function toTimelineEvents(
  events: FortinetEvent[],
  policy: RedactionPolicy,
): TimelineEvent[] {
  return events.map((event, index) => {
    const parts = [
      flowLabel(event, policy),
      event.policyname ? `policy ${event.policyname}` : event.policyid ? `policy ${event.policyid}` : undefined,
      event.app,
      event.catdesc,
      event.user ? `user ${showUser(event.user, policy)}` : undefined,
      event.ssid ? `SSID ${event.ssid}` : undefined,
      event.apname ?? event.ap,
    ].filter(Boolean);

    return {
      id: event.sessionid ? `${event.sessionid}-${event._time}-${index}` : `${event._time}-${index}`,
      t: event._time,
      title: [event.action ?? event.subtype ?? event.category, event.devname ?? event.devid]
        .filter(Boolean)
        .join(' · '),
      detail: parts.length ? parts.join(' · ') : event.logdesc,
      intent: intentForAction(event.action ?? event.status),
      tag: event.subtype ?? event.type,
      raw: policy.enabled ? undefined : event.raw,
    } satisfies TimelineEvent;
  });
}

/* ------------------------------------------------------------------ *
 * Export
 * ------------------------------------------------------------------ */

export const EVENT_CSV_COLUMNS = [
  'time',
  'category',
  'type',
  'subtype',
  'action',
  'device',
  'unit',
  'policy',
  'user',
  'src_ip',
  'src_port',
  'dst_ip',
  'dst_port',
  'service',
  'app',
  'hostname',
  'ssid',
  'ap',
  'session_id',
  'sent_bytes',
  'rcvd_bytes',
];

/**
 * Evidence export.
 *
 * Redaction is honoured in the export too: a CSV that unmasks what the screen
 * masked would defeat the setting the moment anyone shared the file.
 */
export function eventsToCsv(
  events: FortinetEvent[],
  policy: RedactionPolicy,
  timezone: 'Local' | 'UTC' = 'Local',
): string {
  return toCsv(
    EVENT_CSV_COLUMNS,
    events.map((event) => [
      formatTimestamp(event._time, timezone),
      event.category,
      event.type ?? '',
      event.subtype ?? '',
      event.action ?? event.status ?? '',
      event.devname ?? event.devid ?? '',
      event.unit?.unitName ?? event.unit?.unitId ?? '',
      event.policyname ?? event.policyid ?? '',
      event.user ? showUser(event.user, policy) : '',
      event.srcip ? showIp(event.srcip, policy) : '',
      event.srcport ?? '',
      event.dstip ? showIp(event.dstip, policy) : '',
      event.dstport ?? '',
      event.service ?? '',
      event.app ?? '',
      policy.enabled ? '' : event.hostname ?? '',
      event.ssid ?? '',
      event.apname ?? event.ap ?? '',
      event.sessionid ?? '',
      event.sentbyte ?? '',
      event.rcvdbyte ?? '',
    ]),
  );
}

/**
 * A raw row's own timestamp, for tables that render un-normalized rows (the
 * turnstile adapter reads a customer-configured schema we cannot normalize).
 */
export const rawRowTime = rowTime;
