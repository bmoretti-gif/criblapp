/**
 * The geographic view of the estate.
 *
 * Two modes, and the difference is visible to the user rather than implied:
 *
 *   - An inventory IS loaded -> unit markers, placed only at coordinates the
 *     inventory supplied. Units the inventory knows but has no coordinates for
 *     are counted in a notice, not nudged onto the map.
 *   - No inventory -> country-level shading from the `srccountry`/`dstcountry`
 *     fields, plus a banner that says unit-level mapping needs an import. The
 *     country view is a different question ("traffic involving this country"),
 *     so it is labelled as such.
 *
 * Fortinet reports `Reserved` for RFC1918 space, which is most gym client
 * traffic. That is not a country, so it is excluded from the shading and
 * disclosed as a separate count.
 */

import type { ReactNode } from 'react';
import { GeoMap, PanelState, ProvenanceBadge } from '../../components';
import { combineResources } from '../../hooks/useResource';
import type { Provenance, Resource } from '../../types';
import { formatCompact, formatNumber } from '../../utils/format';
import type { Attribution, RegionBreakdown } from './inventory-view';

export interface UnitMapPanelProps {
  attribution: Resource<Attribution>;
  regions: Resource<RegionBreakdown>;
  hasInventory: boolean;
  selectedUnitId: string | null;
  onSelectUnit: (unitId: string) => void;
  onSelectCountry: (country: string) => void;
  onShowUnmapped: () => void;
  onRetry?: () => void;
}

interface MapData {
  attribution: Attribution;
  regions: RegionBreakdown;
}

export default function UnitMapPanel({
  attribution,
  regions,
  hasInventory,
  selectedUnitId,
  onSelectUnit,
  onSelectCountry,
  onShowUnmapped,
  onRetry,
}: UnitMapPanelProps): ReactNode {
  const combined: Resource<MapData> = combineResources(attribution, regions, (a, r) => ({
    attribution: a,
    regions: r,
  }));

  return (
    <PanelState
      resource={combined}
      skeletonHeight={420}
      onRetry={onRetry}
      emptyMessage="No device activity in the selected window."
      emptyHint="Widen the time range, or clear the country and device filters."
    >
      {(data, provenance) => (
        <MapBody
          data={data}
          provenance={provenance}
          hasInventory={hasInventory}
          selectedUnitId={selectedUnitId}
          onSelectUnit={onSelectUnit}
          onSelectCountry={onSelectCountry}
          onShowUnmapped={onShowUnmapped}
        />
      )}
    </PanelState>
  );
}

interface MapBodyProps extends Omit<UnitMapPanelProps, 'attribution' | 'regions' | 'onRetry'> {
  data: MapData;
  provenance?: Provenance;
}

function MapBody({
  data,
  provenance,
  hasInventory,
  selectedUnitId,
  onSelectUnit,
  onSelectCountry,
  onShowUnmapped,
}: MapBodyProps): ReactNode {
  const { attribution, regions } = data;
  const unmappedDeviceCount = attribution.unmappedDevices.length;

  const caveats: string[] = [];
  if (regions.nonGeographic.length) {
    const total = regions.nonGeographic.reduce((sum, row) => sum + row.count, 0);
    caveats.push(
      `${formatNumber(total)} events carry a non-geographic country value (Fortinet reports "Reserved" for RFC1918 addresses). They are excluded from the shading.`,
    );
  }
  if (attribution.unitsWithoutCoordinates > 0) {
    caveats.push(
      `${attribution.unitsWithoutCoordinates} unit(s) matched the inventory but have no latitude/longitude, so they are not plotted. No coordinate is ever guessed.`,
    );
  }
  if (unmappedDeviceCount > 0) {
    caveats.push(
      `${unmappedDeviceCount} device(s) have no inventory row. Their events are counted but not placed.`,
    );
  }

  return (
    <div className="sf-stack-sm">
      <GeoMap
        ariaLabel={
          hasInventory
            ? 'Gym units plotted from the imported inventory, sized by event volume attributed through firewall interface.'
            : 'Countries shaded by the volume of Fortinet traffic events involving them.'
        }
        markers={hasInventory ? attribution.markers : []}
        regions={regions.regions}
        height={420}
        selectedId={selectedUnitId}
        onMarkerClick={onSelectUnit}
        onRegionClick={onSelectCountry}
        unmappedCount={unmappedDeviceCount || undefined}
        onUnmappedClick={onShowUnmapped}
        valueFormatter={formatCompact}
      />
      <ProvenanceBadge provenance={provenance} caveats={caveats} />
    </div>
  );
}
