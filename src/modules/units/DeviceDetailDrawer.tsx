/**
 * Detail panel for one firewall, with the drill-downs that lead out of it.
 *
 * Device-scoped panels override `filters.devid` in the query context rather
 * than mutating the global filter, so opening a drawer does not silently
 * re-scope every other panel on the page behind the user's back. The explicit
 * "investigate" actions DO set the global filter — because there the user asked
 * to carry the context to another module.
 */

import type { ReactNode } from 'react';
import { DataTable, DetailDrawer, ExportButton, InsightBanner } from '../../components';
import type { DataTableColumn } from '../../components/contracts';
import * as fortinet from '../../queries/fortinet';
import { callSpec } from '../investigation/search-runner';
import { RankingPanel } from '../investigation/panels';
import { formatBytes, formatNumber, toCsv, UNKNOWN } from '../../utils/format';
import type { DeviceSummary } from './inventory-view';

export interface DeviceDetailDrawerProps {
  device: DeviceSummary | null;
  onClose: () => void;
  /** Carries the device into the Investigation Center. */
  onInvestigate: (devid: string) => void;
  onOpenWifi: (devid: string) => void;
  onOpenVpn: (devid: string) => void;
}

interface Fact {
  label: string;
  value: string;
}

const factColumns = (): Array<DataTableColumn<Fact>> => [
  { key: 'label', header: 'Field', render: (row) => row.label, width: '40%' },
  { key: 'value', header: 'Value', render: (row) => row.value },
];

export default function DeviceDetailDrawer({
  device,
  onClose,
  onInvestigate,
  onOpenWifi,
  onOpenVpn,
}: DeviceDetailDrawerProps): ReactNode {
  const devid = device?.devid ?? null;

  const facts: Fact[] = device
    ? [
        { label: 'Device id', value: device.devid },
        { label: 'Device name', value: device.devname ?? UNKNOWN },
        {
          label: 'Units served (inventory)',
          value: device.unitIds.length
            ? device.unitNames.map((name, index) => `${name} (${device.unitIds[index]})`).join(', ')
            : 'No inventory row matched this device',
        },
        {
          label: 'Source interfaces observed',
          value: device.interfaces.length ? device.interfaces.join(', ') : UNKNOWN,
        },
        { label: 'Events in window', value: formatNumber(device.events) },
        { label: 'Measured raw bytes', value: formatBytes(device.bytes) },
      ]
    : [];

  return (
    <DetailDrawer
      open={device !== null}
      onClose={onClose}
      title={device ? (device.devname ?? device.devid) : 'Firewall'}
      subtitle={
        device
          ? device.unitIds.length > 1
            ? `Carries traffic for ${device.unitIds.length} units`
            : (device.unitNames[0] ?? 'Unmapped device')
          : undefined
      }
      width={560}
      actions={
        device ? (
          <ExportButton
            label="Export device facts"
            filename={`smartfit-device-${device.devid}.csv`}
            getContent={() => toCsv(['field', 'value'], facts.map((f) => [f.label, f.value]))}
          />
        ) : undefined
      }
    >
      {device && (
        <>
          {device.unmapped && (
            <InsightBanner
              intent="warning"
              title="This device is not in the inventory"
              description="Its events are counted but cannot be attributed to a gym unit, and it is not placed on the map. Add a row for it to the unit inventory in Settings to attribute its traffic."
            />
          )}
          {device.unitIds.length > 1 && (
            <InsightBanner
              intent="info"
              title="Shared concentrator"
              description={`This firewall carries traffic for ${device.unitIds.length} units. Device-level totals below cover all of them; per-unit figures come from the (device, interface) attribution in the unit table.`}
            />
          )}

          <DataTable
            ariaLabel="Firewall details"
            rows={facts}
            columns={factColumns()}
            rowKey={(row) => row.label}
            dense
          />

          <InsightBanner
            intent="neutral"
            title="Investigate this firewall"
            description="Opens the Investigation Center with this device already scoped, so the search starts from what you are looking at."
            action={{ label: 'Open in Investigation Center', onClick: () => onInvestigate(device.devid) }}
          />

          {devid && (
            <>
              <RankingPanel
                keyField="policyid"
                fallbackKeys={['policyname']}
                ariaLabel={`Top firewall policies on ${device.devname ?? device.devid}`}
                height={240}
                maxRows={8}
                emptyMessage="No policy-tagged events for this firewall in the selected window."
                emptyHint="Traffic logs carry a policy id; event logs (auth, wireless, VPN) do not."
                deps={[devid]}
                build={(ctx) =>
                  callSpec(fortinet.topPolicies, { ...ctx, filters: { ...ctx.filters, devid } }, { limit: 10 })
                }
              />
              <RankingPanel
                keyField="dstip"
                fallbackKeys={['hostname', 'dstcountry']}
                ariaLabel={`Top destinations from ${device.devname ?? device.devid}`}
                height={240}
                maxRows={8}
                withBytes
                emptyMessage="No destination-bearing events for this firewall in the selected window."
                deps={[devid]}
                build={(ctx) =>
                  callSpec(
                    fortinet.topDestinations,
                    { ...ctx, filters: { ...ctx.filters, devid } },
                    { limit: 10 },
                  )
                }
              />
            </>
          )}

          <InsightBanner
            intent="neutral"
            title="Related modules"
            description="Wireless and VPN events for this firewall are analysed in their own modules, with this device pre-selected."
            action={{ label: 'Wi-Fi Experience', onClick: () => onOpenWifi(device.devid) }}
          />
          <InsightBanner
            intent="neutral"
            title="VPN & SD-WAN"
            description="Tunnel negotiations, errors and disconnects reported by this firewall."
            action={{ label: 'VPN & SD-WAN Health', onClick: () => onOpenVpn(device.devid) }}
          />
        </>
      )}
    </DetailDrawer>
  );
}
