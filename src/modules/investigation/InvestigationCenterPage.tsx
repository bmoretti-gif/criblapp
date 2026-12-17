import { useState } from 'react';
import { Button } from '@capra/core';
import { useSearchParams } from 'react-router-dom';
import { Cell, Grid, ModulePage, EmptyPanel, ExportButton } from '../../components';
import { useFilters, useSettings } from '../../app/providers';
import { buildQuery, translateFilters } from '../../queries/kql';
import { useDatasetPreflight, useSpecResource } from './search-runner';
import { EMPTY_SCOPE, translateScope, withTerm, inheritGlobalScope } from './scope';
import QueryBuilderPanel from './QueryBuilderPanel';
import DatasetGate from './DatasetGate';
import { toEvents } from './event-shapes';
import RawEventDrawer, { EvidenceTimelinePanel, EventTablePanel } from './EventEvidence';
import { FlowPanel, HypothesisSummary } from './InvestigationSummary';
import { presetById } from './presets';
import { RankingPanel, TimeSeriesPanel } from './panels';
import { operationalSpec } from './operational-workspace';
import { timechart } from '../../queries/kql';

export default function InvestigationCenterPage(){
  const [params]=useSearchParams(); const {filters}=useFilters(); const {settings}=useSettings();
  const [scope,setScope]=useState(()=>withTerm({...EMPTY_SCOPE,presetId:params.get('preset')},params.get('term')??''));
  const [selected,setSelected]=useState<string|null>(null);
  const translated=translateScope(inheritGlobalScope(scope,filters)); const preflight=useDatasetPreflight();
  const evidence=useSpecResource(ctx=>{const global=translateFilters(ctx.filters,ctx.inventory);return {dataset:ctx.dataset,query:buildQuery({dataset:ctx.dataset,where:[translated.predicate,...global.predicates],stages:['sort by _time asc','limit 500']}),limit:500,description:'Chronological investigation evidence, capped at 500 events',unappliedFilters:global.unapplied};},toEvents,{enabled:!!translated.predicate&&preflight.resource.status==='success',deps:[translated.predicate]});
  const policy={enabled:settings.redactIdentities}; const data=evidence.resource.data??[];
  const shared={events:evidence.resource,policy,timezone:filters.timeRange.timezone,truncated:evidence.resource.provenance?.complete===false,selectedId:selected,onSelect:setSelected,onRetry:evidence.reload};
  return <ModulePage title="Investigation Center" description="Build an evidence-backed investigation across IP, identity, firewall, policy and session."><Grid>
    <Cell span={12}><QueryBuilderPanel scope={scope} onChange={setScope} spec={evidence.spec} actions={<><Button type="button" onClick={evidence.cancel} disabled={evidence.resource.status!=='loading'}>Cancel search</Button><ExportButton filename="investigation-evidence.json" disabled={evidence.resource.status!=='success'||policy.enabled} getContent={()=>JSON.stringify({events:data,provenance:evidence.resource.provenance,scope:translated.clauses},null,2)} label={policy.enabled?'Evidence export disabled by redaction':'Export evidence'} /></>} /></Cell>
    <DatasetGate preflight={preflight.resource} onRetry={preflight.reload}>
    {!translated.predicate?<Cell span={12}><EmptyPanel message="Start with an IP, username, firewall or guided investigation." hint="No estate-wide event download is run until the investigation has a scope." /></Cell>:<>
      <Cell span={8}><h2>Chronological evidence</h2><EvidenceTimelinePanel {...shared} /></Cell>
      <Cell span={4}><h2>Hypotheses and checks</h2><HypothesisSummary predicate={translated.predicate} clauses={translated.clauses} checks={presetById(scope.presetId)?.checks??['Confirm the recorded action and policy.','Compare related sessions and adjacent events.','Treat correlation as evidence, not confirmed causality.']} /></Cell>
      <Cell span={12}><h2>Source → Firewall → Policy → Destination</h2><FlowPanel predicate={translated.predicate} policy={policy} /></Cell>
      <Cell span={6}><h2>Related sessions</h2><RankingPanel build={ctx=>operationalSpec(ctx,translated.predicate??'false',['summarize count=count() by sessionid','sort by count desc','limit 50'],'Related sessions',50)} deps={[translated.predicate]} keyField="sessionid" ariaLabel="Sessions matching the investigation" emptyMessage="No session identifiers reported." onRowClick={session=>setScope({...scope,term:session,kind:'session',kindOverridden:true})} /></Cell>
      <Cell span={6}><h2>Event correlation trend</h2><TimeSeriesPanel build={(ctx,span)=>operationalSpec(ctx,translated.predicate??'false',timechart(span,'count()','action'),'Investigation action trend',2000)} deps={[translated.predicate]} byField="action" variant="stacked-area" ariaLabel="Investigation recorded actions over time" emptyMessage="No activity in this window." /></Cell>
      <Cell span={12}><h2>Event results</h2><EventTablePanel {...shared} /></Cell>
    </>}
    </DatasetGate>
    <RawEventDrawer events={data} selectedId={selected} onClose={()=>setSelected(null)} policy={policy} timezone={filters.timeRange.timezone} />
  </Grid></ModulePage>;
}
