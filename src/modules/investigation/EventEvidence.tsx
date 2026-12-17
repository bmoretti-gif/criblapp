/**
 * Event evidence: the timeline, the event table and raw-log inspection.
 *
 * All three read ONE resource, so the timeline, the table and the exported CSV
 * can never disagree about which events the investigation matched. A truncated
 * result is labelled on the table and in the provenance note; the totals it
 * implies are lower bounds, and the UI says so rather than rounding the caveat
 * away.
 */

import { useMemo, type ReactNode } from 'react';
import {
  DataTable,
  DetailDrawer,
  InvestigationTimeline,
  PanelState,
  ProvenanceBadge,
} from '../../components';
import type { DataTableColumn } from '../../components/contracts';
import type { FortinetEvent, Resource } from '../../types';
import { formatBytes, formatNumber, formatTimestamp, UNKNOWN } from '../../utils/format';
import { showIp, showUser, toTimelineEvents, type RedactionPolicy } from './event-shapes';

export interface EventEvidenceProps {
  events: Resource<FortinetEvent[]>;
  policy: RedactionPolicy;
  timezone: 'Local' | 'UTC';
  truncated: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onRetry?: () => void;
}

const EMPTY_HINT =
  'The dataset resolved and the query completed, so this is a real "no matching events" for this scope and window — not a failed query.';

/* ------------------------------------------------------------------ *
 * Timeline
 * ------------------------------------------------------------------ */

export function EvidenceTimelinePanel({
  events,
  policy,
  timezone,
  truncated,
  selectedId,
  onSelect,
  onRetry,
}: EventEvidenceProps): ReactNode {
  return (
    <PanelState
      resource={events}
      skeletonHeight={400}
      onRetry={onRetry}
      emptyMessage="No events matched this investigation scope."
      emptyHint={EMPTY_HINT}
    >
      {(data, provenance) => (
        <>
          <InvestigationTimeline
            events={toTimelineEvents(data, policy)}
            timezone={timezone}
            selectedId={selectedId}
            onEventClick={onSelect}
            truncated={truncated}
          />
          <ProvenanceBadge
            provenance={provenance}
            caveats={
              truncated
                ? ['The event list was capped. Narrow the time range or the scope to see the full sequence.']
                : undefined
            }
          />
        </>
      )}
    </PanelState>
  );
}

/* ------------------------------------------------------------------ *
 * Event table
 * ------------------------------------------------------------------ */

const eventColumns = (
  policy: RedactionPolicy,
  timezone: 'Local' | 'UTC',
): Array<DataTableColumn<FortinetEvent>> => [
  {
    key: 'time',
    header: 'Time',
    render: (row) => formatTimestamp(row._time, timezone),
    sort: (a, b) => a._time - b._time,
    width: '160px',
  },
  { key: 'action', header: 'Action', render: (row) => row.action ?? row.status ?? UNKNOWN },
  { key: 'subtype', header: 'Log', render: (row) => [row.type, row.subtype].filter(Boolean).join('/') || UNKNOWN },
  { key: 'device', header: 'Firewall', render: (row) => row.devname ?? row.devid ?? UNKNOWN },
  { key: 'policy', header: 'Policy', render: (row) => row.policyname ?? row.policyid ?? UNKNOWN },
  { key: 'src', header: 'Source', render: (row) => showIp(row.srcip, policy) },
  {
    key: 'dst',
    header: 'Destination',
    render: (row) => row.dstip ?? row.hostname ?? row.url ?? UNKNOWN,
  },
  { key: 'user', header: 'User', render: (row) => (row.user ? showUser(row.user, policy) : UNKNOWN) },
  { key: 'app', header: 'App / category', render: (row) => row.app ?? row.catdesc ?? UNKNOWN },
  {
    key: 'bytes',
    header: 'Bytes',
    numeric: true,
    align: 'end',
    render: (row) =>
      row.sentbyte === undefined && row.rcvdbyte === undefined
        ? UNKNOWN
        : formatBytes((row.sentbyte ?? 0) + (row.rcvdbyte ?? 0)),
    sort: (a, b) => (a.sentbyte ?? 0) + (a.rcvdbyte ?? 0) - ((b.sentbyte ?? 0) + (b.rcvdbyte ?? 0)),
  },
];

const eventKey = (event: FortinetEvent, index: number): string =>
  event.sessionid ? `${event.sessionid}-${event._time}-${index}` : `${event._time}-${index}`;

export function EventTablePanel({
  events,
  policy,
  timezone,
  truncated,
  selectedId,
  onSelect,
  onRetry,
}: EventEvidenceProps): ReactNode {
  return (
    <PanelState
      resource={events}
      skeletonHeight={400}
      onRetry={onRetry}
      emptyMessage="No events matched this investigation scope."
      emptyHint={EMPTY_HINT}
    >
      {(data, provenance) => {
        const keyed = data.map((event, index) => ({ event, key: eventKey(event, index) }));
        return (
          <>
            <DataTable
              ariaLabel="Events matching the investigation scope"
              rows={data}
              columns={eventColumns(policy, timezone)}
              rowKey={(row) => keyed.find((entry) => entry.event === row)?.key ?? String(row._time)}
              pageSize={25}
              dense
              truncated={truncated}
              selectedRowKey={selectedId}
              onRowClick={(row) =>
                onSelect(keyed.find((entry) => entry.event === row)?.key ?? null)
              }
              filterPlaceholder="Filter matched events"
              filterFields={[
                (row) => row.action,
                (row) => row.devname,
                (row) => row.srcip,
                (row) => row.dstip,
                (row) => row.hostname,
                (row) => row.app,
              ]}
              emptyMessage="No matched events passed the table filter."
            />
            <ProvenanceBadge
              provenance={provenance}
              caveats={[
                `${formatNumber(data.length)} events read.`,
                ...(truncated ? ['Capped result — counts derived from this table are lower bounds.'] : []),
                ...(policy.enabled
                  ? ['Identity redaction is ON: usernames and client IPs are masked here and in the export.']
                  : []),
              ]}
            />
          </>
        );
      }}
    </PanelState>
  );
}

/* ------------------------------------------------------------------ *
 * Raw log inspection
 * ------------------------------------------------------------------ */

export interface RawEventDrawerProps {
  events: FortinetEvent[];
  selectedId: string | null;
  onClose: () => void;
  policy: RedactionPolicy;
  timezone: 'Local' | 'UTC';
}

interface FieldRow {
  field: string;
  value: string;
}

/**
 * Raw-log view.
 *
 * Shows the mapped fields, then the fields the adapter did NOT map, then the
 * original `_raw`. The unmapped block is deliberately visible: it is how an
 * analyst discovers that FortiOS is sending something the app does not yet
 * understand, instead of concluding the field does not exist.
 */
export default function RawEventDrawer({
  events,
  selectedId,
  onClose,
  policy,
  timezone,
}: RawEventDrawerProps): ReactNode {
  const event = useMemo(() => {
    if (!selectedId) return null;
    const index = events.findIndex((candidate, position) => eventKey(candidate, position) === selectedId);
    return index === -1 ? null : events[index];
  }, [events, selectedId]);

  const rows = useMemo<FieldRow[]>(() => {
    if (!event) return [];
    const mapped: FieldRow[] = Object.entries(event)
      .filter(([field]) => field !== 'raw' && field !== 'unmapped' && (!policy.enabled || !['srcmac','stamac','hostname','url','unit'].includes(field)))
      .map(([field, value]) => ({
        field,
        value:
          field === '_time'
            ? formatTimestamp(event._time, timezone)
            : field === 'user'
              ? showUser(event.user, policy)
              : field === 'srcip'
                ? showIp(event.srcip, policy)
                : field === 'dstip'
                  ? showIp(event.dstip, policy)
                : field === 'unit'
                  ? (event.unit?.unitName ?? event.unit?.unitId ?? UNKNOWN)
                  : value === undefined || value === null
                    ? UNKNOWN
                    : String(value),
      }));
    const unmapped: FieldRow[] = Object.entries(policy.enabled ? {} : event.unmapped ?? {}).map(([field, value]) => ({
      field: `unmapped.${field}`,
      value: value === undefined || value === null ? UNKNOWN : String(value),
    }));
    return [...mapped, ...unmapped];
  }, [event, policy, timezone]);

  return (
    <DetailDrawer
      open={event !== null}
      onClose={onClose}
      title="Raw event"
      subtitle={event ? `${formatTimestamp(event._time, timezone)} · ${event.devname ?? event.devid ?? ''}` : undefined}
      width={620}
    >
      {event && (
        <>
          <DataTable
            ariaLabel="Event fields"
            rows={rows}
            columns={[
              { key: 'field', header: 'Field', render: (row) => row.field, width: '40%' },
              { key: 'value', header: 'Value', render: (row) => row.value },
            ]}
            rowKey={(row) => row.field}
            dense
            filterPlaceholder="Filter fields"
            filterFields={[(row) => row.field, (row) => row.value]}
          />
          {event.raw && !policy.enabled && (
            <DataTable
              ariaLabel="Original raw log line"
              rows={[{ field: '_raw', value: event.raw }]}
              columns={[{ key: 'value', header: 'Original log line', render: (row) => row.value }]}
              rowKey={(row) => row.field}
              dense
            />
          )}
        </>
      )}
    </DetailDrawer>
  );
}
