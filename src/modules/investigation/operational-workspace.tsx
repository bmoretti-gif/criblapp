import { useState, type ReactNode } from 'react';
import { TextField } from '@capra/core';
import { useNavigate } from 'react-router-dom';
import { Cell, Grid, ModulePage, InsightBanner, ExportButton, DataTable, PanelState, ProvenanceBadge } from '../../components';
import { useFilters, useSettings } from '../../app/providers';
import { buildQuery, translateFilters, timechart } from '../../queries/kql';
import type { QueryContext, QuerySpecWithDisclosure } from '../../queries/types';
import { TimeSeriesPanel, RankingPanel, DonutPanel } from './panels';
import { useSpecResource, useDatasetPreflight, type Row } from './search-runner';
import DatasetGate from './DatasetGate';
import { redactUser, redactIp } from '../../utils/format';

export function operationalSpec(ctx: QueryContext, predicate: string, stages: string[], description: string, limit = 100): QuerySpecWithDisclosure {
  const translated = translateFilters(ctx.filters, ctx.inventory);
  return { dataset: ctx.dataset, query: buildQuery({dataset:ctx.dataset, where:[...translated.predicates,predicate],stages}), limit, description, unappliedFilters: translated.unapplied };
}

export interface OperationalWorkspaceProps {
  title: string; description: string; predicate: string; caution: string;
  rankings: Array<{title:string; field:string; predicate?:string}>;
}
/** Shared event analytics, preserving one query/client and one component system. */
export function OperationalWorkspace({title,description,predicate,caution,rankings}:OperationalWorkspaceProps):ReactNode {
  const navigate=useNavigate(); const {setFilter}=useFilters(); const {settings}=useSettings();
  const preflight=useDatasetPreflight(); const ready=preflight.resource.status==='success';
  const [threshold,setThreshold]=useState(5);
  const repeated=useSpecResource<Row[]>(ctx=>operationalSpec(ctx,predicate,[`summarize count=count() by devid, action`,`where count>=${threshold}`,'sort by count desc','limit 100'],'Repeated device/action patterns'),rows=>rows,{enabled:ready,deps:[threshold]});
  const displayRows: Row[]=(repeated.resource.data??[]).map(row=>({...row,user:redactUser(String(row.user??''),settings.redactIdentities),srcip:redactIp(String(row.srcip??''),settings.redactIdentities)}));
  return <ModulePage title={title} description={description}><Grid>
    <Cell span={12}><InsightBanner title="Evidence boundaries" description={caution} intent="info" /></Cell>
    <DatasetGate preflight={preflight.resource} onRetry={preflight.reload}>
      <Cell span={8}><h2>Event activity</h2><TimeSeriesPanel enabled={ready} build={(ctx,span)=>operationalSpec(ctx,predicate,timechart(span,'count()','action'),'Events by action over time',2000)} byField="action" variant="stacked-area" ariaLabel={`${title} event activity`} emptyMessage="No events in this window." showQuery /></Cell>
      <Cell span={4}><h2>Recorded actions</h2><DonutPanel enabled={ready} build={ctx=>operationalSpec(ctx,predicate,['summarize count=count() by action','sort by count desc','limit 30'],'Recorded action distribution',30)} keyField="action" ariaLabel="Recorded actions" emptyMessage="No action values reported." /></Cell>
      {rankings.map(item=><Cell span={6} key={item.title}><h2>{item.title}</h2><RankingPanel enabled={ready} build={ctx=>operationalSpec(ctx,item.predicate??predicate,[`summarize count=count() by ${item.field}`,'sort by count desc','limit 30'],item.title,30)} keyField={item.field} ariaLabel={item.title} emptyMessage={`No ${item.field} values reported.`} showQuery onRowClick={key=>{setFilter(item.field==='devid'?'devid':'search',key);navigate('/investigate');}} /></Cell>)}
      <Cell span={12}><h2>Repeated recorded patterns</h2><label>Minimum repetitions <TextField aria-label="Minimum repetitions" value={String(threshold)} onChange={value=>setThreshold(Math.max(2,Math.min(100000,Number(value)||2)))} /></label>
        <ExportButton filename="operational-evidence.json" disabled={repeated.resource.status!=='success'} getContent={()=>JSON.stringify({rows:displayRows,provenance:repeated.resource.provenance},null,2)} />
        <PanelState resource={repeated.resource} onRetry={repeated.reload} emptyMessage="No patterns meet the threshold.">{()=> <><DataTable rows={displayRows} rowKey={row=>`${row.devid}:${row.action}`} columns={[{key:'device',header:'Firewall',render:row=>String(row.devid??'Not reported')},{key:'action',header:'Action',render:row=>String(row.action??'Not reported')},{key:'count',header:'Events',render:row=>Number(row.count),numeric:true,sort:(a,b)=>Number(a.count)-Number(b.count)}]} pageSize={10} ariaLabel="Repeated device action patterns" onRowClick={row=>{setFilter('devid',String(row.devid));navigate('/investigate');}} /><ProvenanceBadge provenance={repeated.resource.provenance} caveats={repeated.unapplied} /></>}</PanelState>
      </Cell>
    </DatasetGate>
  </Grid></ModulePage>;
}
