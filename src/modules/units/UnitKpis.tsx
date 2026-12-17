/**
 * The two KPIs that come from inventory attribution rather than from a count
 * query, so they carry a `calculated` provenance and state what they are
 * derived from.
 */

import type { ReactNode } from 'react';
import { MetricCard, PanelState } from '../../components';
import type { Provenance, Resource } from '../../types';
import { formatNumber, formatPercent } from '../../utils/format';
import type { Attribution } from './inventory-view';

const derived = (base: Provenance | undefined, note: string): Provenance => ({
  kind: 'calculated',
  source: base?.source ?? 'cribl-search',
  query: base?.query,
  timeRange: base?.timeRange,
  complete: base?.complete,
  rowsRead: base?.rowsRead,
  note,
});

export interface AttributionCardProps {
  attribution: Resource<Attribution>;
  onRetry?: () => void;
  /** Called when the card is used as a drill-down. */
  onClick?: () => void;
}

export function AttributedUnitsCard({ attribution, onRetry, onClick }: AttributionCardProps): ReactNode {
  return (
    <PanelState
      resource={attribution}
      skeletonHeight={120}
      onRetry={onRetry}
      emptyMessage="No unit attribution available."
    >
      {(data, provenance) => {
        const total = data.attributedEvents + data.unattributedEvents;
        const share = total > 0 ? (data.attributedEvents / total) * 100 : null;
        return (
          <MetricCard
            label="Units with traffic"
            value={data.units.length === 0 ? null : formatNumber(data.units.length)}
            caption={
              share === null
                ? 'No events in the window'
                : `${formatPercent(share)} of events attributed to a unit`
            }
            intent={data.units.length === 0 ? 'warning' : 'neutral'}
            provenance={derived(
              provenance,
              'Counted by resolving each (device, interface) pair through the imported inventory. A firewall serving several units contributes to each of them.',
            )}
            caveats={
              data.units.length === 0
                ? ['No (device, interface) pair resolved to a unit. Import or extend the unit inventory in Settings.']
                : undefined
            }
            onClick={onClick}
          />
        );
      }}
    </PanelState>
  );
}

export function UnmappedDevicesCard({ attribution, onRetry, onClick }: AttributionCardProps): ReactNode {
  return (
    <PanelState
      resource={attribution}
      skeletonHeight={120}
      onRetry={onRetry}
      emptyMessage="No devices reported in the window."
    >
      {(data, provenance) => (
        <MetricCard
          label="Unmapped firewalls"
          value={formatNumber(data.unmappedDevices.length)}
          caption={`${formatNumber(data.unattributedEvents)} events not attributable to a unit`}
          intent={data.unmappedDevices.length > 0 ? 'warning' : 'positive'}
          provenance={derived(
            provenance,
            'Devices seen in telemetry with no matching inventory row. They are counted here and listed below, never placed on the map.',
          )}
          onClick={onClick}
        />
      )}
    </PanelState>
  );
}
