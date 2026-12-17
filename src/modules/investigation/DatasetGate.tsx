/**
 * The single-message dataset gate every operations page opens with.
 *
 * Belongs in `src/components/feedback/` — it lives here because the operations
 * agent owns this folder. Promote it when convenient.
 *
 * Why it exists: the mandated default dataset (`smart_fortigate`) does not exist on
 * every org, and a query against a missing dataset completes with zero events
 * and no error. Fanning out twelve panels in that state produces twelve panels
 * that each say "no activity" — twelve wrong statements. The gate replaces them
 * with one `dataset-missing` error that carries the remedy.
 */

import type { ReactNode } from 'react';
import { Cell, PanelState } from '../../components';
import type { Resource } from '../../types';

export interface DatasetGateProps {
  /** Result of `useDatasetPreflight()`. */
  preflight: Resource<string>;
  onRetry?: () => void;
  /** Panels, as `<Cell>` children of the page's `<Grid>`. */
  children: ReactNode;
}

export default function DatasetGate({ preflight, onRetry, children }: DatasetGateProps): ReactNode {
  if (preflight.status === 'success') return <>{children}</>;

  return (
    <Cell span={12}>
      <PanelState
        resource={preflight}
        skeletonHeight={220}
        onRetry={onRetry}
        emptyMessage="No Fortinet dataset is configured for this app."
        emptyHint="Open Settings and choose the dataset that carries your Fortinet telemetry."
      >
        {() => null}
      </PanelState>
    </Cell>
  );
}
