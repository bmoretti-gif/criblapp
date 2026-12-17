import { useEffect, useState, type ReactNode } from 'react';
import { Button, TextField, Card } from '@capra/core';
import { Cell, ModulePage, PanelState, FilterBar, ExportButton, DataTable } from '../../components';
import { useSettings, useFilters } from '../../app/providers';
import { useResource } from '../../hooks/useResource';
import { listDatasets } from '../../services/cribl-search';
import { listWorkerGroups, listRoutesForGroups, getSystemInfo } from '../../services/cribl-stream';
import { parseInventoryCsv, toInventoryCsv, INVENTORY_COLUMNS } from '../../adapters/inventory';
import { assertDatasetId, assertIdentifier } from '../../queries/kql';
import { DEFAULT_SETTINGS, type AppSettings, type InventoryMapping } from '../../types';
import SearchDiagnostics from './SearchDiagnostics';
import {DEMO_PROFILE} from '../../config/demo-profile';
import {formatTimestamp} from '../../utils/format';

function Panel({title,actions,children}:{title:string;actions?:ReactNode;children:ReactNode}) { return <Card><div className="sf-stack"><div className="sf-row"><h2>{title}</h2>{actions}</div>{children}</div></Card>; }
function ResourceState<T>({resource}:{resource:import('../../types').Resource<T>}) { return <PanelState resource={resource}>{()=>null}</PanelState>; }

export default function SettingsPage() {
  const { configuredSettings:settings, update, error, saving } = useSettings();
  const { refreshNonce } = useFilters();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [notice, setNotice] = useState('');
  const [imported, setImported] = useState<InventoryMapping | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  useEffect(() => { setDraft(settings); }, [settings]);
  const discovery = useResource(async signal => {
    const [datasets, groups, info] = await Promise.all([listDatasets(signal), listWorkerGroups(signal), getSystemInfo(signal)]);
    return { data: { datasets, groups, info } };
  }, [refreshNonce]);
  const routes = useResource(async signal => {
    const groups = draft.workerGroups.length ? draft.workerGroups : discovery.resource.data?.groups.map(g => g.id) ?? [];
    return { data: await listRoutesForGroups(groups, signal) };
  }, [draft.workerGroups.join(','), discovery.resource.data, refreshNonce], { enabled: Boolean(discovery.resource.data) });
  function field<K extends keyof AppSettings>(key: K, value: AppSettings[K]) { setDraft(d => ({ ...d, [key]: value })); setNotice('Unsaved changes'); }
  async function save() {
    try {
      assertDatasetId(draft.dataset);
      if(draft.demo.enabled)assertDatasetId(draft.demo.dataset??'');
      if (draft.turnstile.enabled) {
        assertDatasetId(draft.turnstile.dataset ?? '');
        for (const key of ['unitField', 'eventTypeField', 'timestampField'] as const) assertIdentifier(draft.turnstile[key] ?? '');
      }
      if (draft.refreshIntervalMs !== null && draft.refreshIntervalMs < 15000) throw new Error('Refresh interval must be at least 15 seconds.');
      if (!window.confirm('Save the displayed app settings and inventory to this app’s KV store? Existing preferences will be replaced. Stream configuration is unaffected.')) return;
      await update({ ...draft, inventory: imported ?? draft.inventory });
      setImported(null); setNotice('Save completed. Check persistence diagnostics below.');
    } catch (e) { setNotice(String(e)); }
  }
  const groups = discovery.resource.data?.groups ?? [];
  const routeOptions = (routes.resource.data?.routes ?? []).filter(r => draft.workerGroups.length === 1 ? r.group === draft.workerGroups[0] : true).map(r => ({ value: r.id, label: `${r.group} · ${r.name ?? r.id}` }));
  return <ModulePage title="Settings & Integrations" description="Configure data access, route comparisons, inventory and evidence privacy. Changes are stored only in this App's KV store." actions={<><Button onPress={() => { setDraft(settings); setImported(null); setNotice('Changes cancelled.'); }}>Cancel</Button><Button variant="primary" disabled={saving} onPress={() => void save()}>Save settings</Button></>}>
    <Cell span={12}><Panel title="Historical Lakehouse demo">
      <FilterBar pills={[{label:'Data mode',value:draft.demo.enabled?'demo':'live',options:[{value:'live',label:'Operational dataset'},{value:'demo',label:'Historical demo'}],onChange:v=>field('demo',{...draft.demo,enabled:v==='demo'})}]} />
      <TextField label="Demo Lakehouse dataset" value={draft.demo.dataset??''} onChange={v=>field('demo',{...draft.demo,dataset:v.trim()||null})}/>
      <p>Sample: {DEMO_PROFILE.sourceFile}. Partial export, 50,000 events. UTC window: {formatTimestamp(DEMO_PROFILE.timeRange.earliest,'UTC')} → {formatTimestamp(DEMO_PROFILE.timeRange.latest,'UTC')}.</p>
      <p>Load the normalized file into a dedicated Lake Dataset linked to a Lakehouse before enabling this mode. Save settings to activate. Search queries then use this dataset and the historical window; periodic refresh is disabled. Stream metrics remain actual retained monitoring, and may be unavailable for this historical period.</p>
    </Panel></Cell>
    <Cell span={12}><Panel title="Search validation">{settings.demo.enabled&&!settings.demo.dataset?<p>Configure the demo dataset before validating Search.</p>:<SearchDiagnostics />}</Panel></Cell>
    <Cell span={12}>{notice && <p role="status">{notice}</p>}{error && <p role="alert">{error.message} {error.remedy}</p>}<ResourceState resource={discovery.resource} /> </Cell>
    <Cell span={6}><Panel title="Search connection"><div className="sf-settings-fields">
      <TextField label="Fortinet dataset" value={draft.dataset} onChange={v => field('dataset', v)} />
      <p>The customer dataset is <code>smart_fortigate</code>. Existing telemetry is queried in place.</p>
      {discovery.resource.data && <p role="status">{discovery.resource.data.datasets.some(d => d.id === draft.dataset) ? 'Dataset listed for this App.' : 'Dataset not listed for this App. This is not proof that it is absent. Use Search validation above to test actual query access.'}</p>}
      <FilterBar pills={[{ label: 'Default range', value: String(draft.defaultTimeRange.earliest), options: ['-1h','-6h','-24h','-7d'].map(value => ({ value, label: value })), onChange: v => field('defaultTimeRange', { ...draft.defaultTimeRange, earliest: v ?? '-24h', latest: 'now', label: v ?? '24h' }) }, { label: 'Refresh', value: String(draft.refreshIntervalMs ?? 'manual'), options: [{value:'manual',label:'Manual'}, {value:'60000',label:'Every minute'}, {value:'300000',label:'Every 5 minutes'}], onChange: v => field('refreshIntervalMs', v === 'manual' || !v ? null : Number(v)) }]} />
      <p>Search group: <code>default_search</code>. Authentication is supplied by the Cribl host.</p>
    </div></Panel></Cell>
    <Cell span={6}><Panel title="Stream route comparison"><FilterBar pills={[{label:'Worker group',value:draft.workerGroups[0] ?? null,options:groups.map(g=>({value:g.id,label:g.name??g.id})),onChange:v=>{field('workerGroups',v?[v]:[]);field('originalRoute',null);field('optimizedRoute',null);}}, {label:'Original route',value:draft.originalRoute,options:routeOptions,onChange:v=>field('originalRoute',v)}, {label:'Optimized route',value:draft.optimizedRoute,options:routeOptions,onChange:v=>field('optimizedRoute',v)}]} />
      <ResourceState resource={routes.resource} /><p>Use one Worker Group for comparable route selections. Measured Bytes Out is processed event size, not verified serialized FortiAnalyzer payload.</p>
      {routes.resource.data?.failures.map(f => <p role="alert" key={f.group}>{f.group}: {f.message}</p>)}
    </Panel></Cell>
    <Cell span={12}><Panel title="Unit inventory mapping" actions={<ExportButton filename="smartfit-inventory-template.csv" getContent={() => `${INVENTORY_COLUMNS.join(',')}\n`} label="CSV template" />}>
      <p>Import your verified CMDB inventory. Concentrators may serve several units; absent coordinates remain unmapped. CSV columns: {INVENTORY_COLUMNS.join(', ')}.</p>
      <label>Import inventory CSV <input type="file" accept=".csv,text/csv" onChange={e => { const file=e.target.files?.[0]; if(!file)return; if(file.size>5_000_000){setNotice('CSV exceeds 5 MB.');return;} void file.text().then(text=>{const result=parseInventoryCsv(text);setImported(result.mapping);setImportErrors(result.errors);setNotice('Inventory parsed. Review before saving.');}); }} /></label>
      {importErrors.map((e,i)=><p role="alert" key={i}>{e}</p>)}
      <p>{(imported??draft.inventory)?.units.length??0} mapped units · {(imported??draft.inventory)?.devices.length??0} devices</p>
      <DataTable ariaLabel="Imported unit inventory" rows={(imported??draft.inventory)?.units??[]} rowKey={r=>r.unitId} columns={[{key:'unitId',header:'Unit',render:r=>r.unitName??r.unitId},{key:'country',header:'Country',render:r=>r.country??'Unmapped'},{key:'city',header:'City',render:r=>r.city??'Not supplied'},{key:'latitude',header:'Coordinates',render:r=>r.latitude!==undefined&&r.longitude!==undefined?`${r.latitude}, ${r.longitude}`:'Not supplied'}]} />
      {draft.inventory && <ExportButton filename="smartfit-inventory.csv" getContent={()=>toInventoryCsv(draft.inventory!)} />}
    </Panel></Cell>
    <Cell span={6}><Panel title="Privacy & guided investigations"><FilterBar pills={[{label:'Identity display',value:draft.redactIdentities?'masked':'visible',options:[{value:'masked',label:'Mask identities/IPs'},{value:'visible',label:'Display identities/IPs'}],onChange:v=>field('redactIdentities',v==='masked')},{label:'Number format locale',value:draft.locale,options:[{value:'en',label:'English'},{value:'pt-BR',label:'Português'},{value:'es',label:'Español'}],onChange:v=>field('locale',(v??'en') as AppSettings['locale'])}]} /><p>Guided intent templates run entirely within Cribl. No external AI provider or outbound telemetry is configured. Locale controls number and currency formatting; analytics labels are English.</p></Panel></Cell>
    <Cell span={6}><Panel title="Turnstile source adapter"><FilterBar pills={[{label:'Source state',value:draft.turnstile.enabled?'enabled':'off',options:[{value:'off',label:'Not connected'},{value:'enabled',label:'Use configured dataset'}],onChange:v=>field('turnstile',{...draft.turnstile,enabled:v==='enabled'})}]} />{(['dataset','unitField','eventTypeField','timestampField'] as const).map(k=><TextField key={k} label={k} value={draft.turnstile[k]??''} onChange={v=>field('turnstile',{...draft.turnstile,[k]:v||null})} />)}<p>This adapter reads an existing access dataset. It does not configure or activate ingestion.</p></Panel></Cell>
    <Cell span={12}><Panel title="Connection & permission diagnostics"><p>Build {__APP_VERSION__} · {discovery.resource.data?.info?'Leader information readable':'Leader information unavailable'} · Authorization is determined by the installed manifest and Cribl host. KV save errors are displayed above.</p><p>Product access: Search jobs/datasets, Stream routes/pipelines/outputs and system metrics. No production configuration writes or external domains.</p><Button onPress={()=>{setDraft(DEFAULT_SETTINGS);setNotice('Defaults loaded into form. Save to apply.');}}>Load defaults into form</Button></Panel></Cell>
  </ModulePage>;
}

