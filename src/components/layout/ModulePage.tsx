/**
 * The page scaffold every module renders into.
 *
 * WHY THE <h1> IS HERE AND NOT IN THE PAGE HEADER
 * -----------------------------------------------
 * Capra's `PageHeader` turns its last breadcrumb into the page `<h1>`, which
 * would mean the shell owned the heading and a module could never say anything
 * more specific than its nav label. The documented escape is exactly what we
 * do: give the final crumb an `href` so it stays a link, and let the page
 * render its own heading (see `AppShell`). That keeps one `<h1>` per page and
 * puts the title next to the sentence that explains it.
 *
 * `timeScope` is accepted for contract completeness, but the control itself
 * lives in the shell's page header — the Capra Date/Time Selection pattern is
 * explicit that there is one global range control and no per-panel clocks. The
 * shell derives visibility from the module registry; this prop exists so a
 * page can state its own intent without editing the registry.
 */

import { Text,Button } from '@capra/core';
import {Link} from 'react-router-dom';
import {useFilters,useSettings} from '../../app/providers';
import {DEMO_PROFILE} from '../../config/demo-profile';
import type { ModulePageProps } from '../contracts';
import { Grid } from './Grid';
import './layout.css';

export function ModulePage({ title, description, actions, children }: ModulePageProps) {
  const {settings}=useSettings();const {setTimeRange}=useFilters();
  return (
    <div className="sf-page">
      <div className="sf-page__head">
        <div className="sf-page__headings">
          {/* Tracking lives on the wrapper and inherits in; the size, weight
              and leading come from the Capra variant. */}
          <div className="sf-track-title">
            <Text as="h1" variant="heading-lg">
              {title}
            </Text>
          </div>
          {description ? (
            <div className="sf-track-body sf-page__description">
              <Text as="p" variant="body-md-normal" color="subtle">
                {description}
              </Text>
            </div>
          ) : null}
        </div>
        {actions ? <div className="sf-page__actions">{actions}</div> : null}
      </div>
      {settings.demo.enabled&&<div className="sf-notice sf-stack-sm" role="status"><strong>Historical demo · {settings.dataset||'Demo dataset not configured'}</strong><p>Partial historical export, not live operations or complete period totals. Search reads the configured dataset; Stream route metrics use retained monitoring independently.</p><div className="sf-row"><Button size="sm" onPress={()=>setTimeRange(DEMO_PROFILE.timeRange)}>Restore demo time range</Button><Link to="/settings">Configure data mode</Link></div></div>}
      <Grid>{children}</Grid>
    </div>
  );
}
