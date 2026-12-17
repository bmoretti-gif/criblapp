import {useState} from 'react';
import {Button} from '@capra/core';
import {PanelState,QueryInspector,DataTable,ExportButton} from '../../components';
import {useFilters,useSettings} from '../../app/providers';
import {useResource} from '../../hooks/useResource';
import {runSearch} from '../../services/cribl-search';
import {searchTime,searchTimezone} from '../../services/search-time';
import {assertDatasetId,quote,searchDeepLink} from '../../queries/kql';

export default function SearchDiagnostics(){
 const {settings}=useSettings();const {filters}=useFilters();const [runs,setRuns]=useState(0);
 const [mode,setMode]=useState<'traffic'|'devices'>('traffic');
 const query=`dataset=${quote(assertDatasetId(settings.dataset))}\n${filters.importSourceSha256?`| where sf_import_source_sha256==${quote(filters.importSourceSha256)}\n`:""}${mode==='traffic'?'| where tolower(type)=="traffic"\n| summarize count=count()':'| summarize devices=dcount(devid), named=dcount(devname)'}`;
 const wire={query,earliest:searchTime(filters.timeRange.earliest),latest:searchTime(filters.timeRange.latest),timezone:searchTimezone(filters.timeRange.timezone)};
 const result=useResource(async signal=>{const response=await runSearch<Record<string,unknown>>({...wire,earliest:filters.timeRange.earliest,latest:filters.timeRange.latest,dataset:settings.dataset,limit:2,cacheTtlMs:0,signal});return {data:response};},[runs,query,filters.timeRange],{enabled:runs>0,isEmpty:()=>false});
 return <div className="sf-stack"><p>Run the same traffic-count query as native Search, using the global time picker. No country, unit or text filters are added.</p>
 <QueryInspector query={query} timeRange={filters.timeRange} deepLink={searchDeepLink(query,filters.timeRange.earliest,filters.timeRange.latest)}/>
 <details><summary>Exact Search request body</summary><pre>{JSON.stringify(wire,null,2)}</pre></details>
 <Button onPress={()=>{setMode('traffic');setRuns(n=>n+1);}} disabled={result.resource.status==='loading'}>Validate traffic search</Button>
 <Button onPress={()=>{setMode('devices');setRuns(n=>n+1);}} disabled={result.resource.status==='loading'}>Validate device search</Button>
 <PanelState resource={result.resource} onRetry={result.reload} emptyMessage="No results returned">{data=><><p>Job: {data.jobId}</p><details><summary>Search response metadata and rows</summary><pre>{JSON.stringify({header:data.header,rows:data.rows,truncated:data.truncated},null,2)}</pre></details><DataTable rows={data.rows.map((row,i)=>({id:String(i),...row}))} rowKey={r=>r.id} ariaLabel="Search validation results" columns={(mode==='traffic'?['count']:['devices','named']).map(key=>({key,header:key,render:r=>String((r as Record<string,unknown>)[key]??'Unavailable')}))} /><ExportButton filename="smartfit-search-diagnostics.json" getContent={()=>JSON.stringify({request:wire,jobId:data.jobId,header:data.header,rows:data.rows},null,2)} /></>}</PanelState>
 </div>;
}
