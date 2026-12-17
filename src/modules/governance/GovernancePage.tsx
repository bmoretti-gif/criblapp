import { useState } from 'react';
import { Button, Card, TextField } from '@capra/core';
import { Cell, ModulePage, PanelState, DataTable, InsightBanner, ExportButton, DetailDrawer, ErrorState } from '../../components';
import { useFilters, useSettings } from '../../app/providers';
import { useResource } from '../../hooks/useResource';
import { listWorkerGroups, listRoutes, listPipelines } from '../../services/cribl-stream';
import { getCurrentUser, kvGet, saveApprovals, type OptimizationApproval } from '../../services/configuration';
import { CANDIDATE_DEFINITIONS } from '../optimization/candidates';
import { formatTimestamp } from '../../utils/format';
import { redactConfig, rawPreservation } from './evidence';
import type { AppError, StreamPipeline } from '../../types';

export default function GovernancePage() {
  const {settings}=useSettings(); const {refreshNonce}=useFilters();
  const [pipeline,setPipeline]=useState<StreamPipeline|null>(null);
  const [candidate,setCandidate]=useState(CANDIDATE_DEFINITIONS[0].id);
  const [notes,setNotes]=useState(''); const [saveError,setSaveError]=useState<AppError>(); const [saving,setSaving]=useState(false);
  const inventory=useResource(async signal=>{
    const groups=settings.workerGroups.length ? settings.workerGroups : (await listWorkerGroups(signal)).map(g=>g.id);
    const results=await Promise.allSettled(groups.map(async group=>({group,routes:await listRoutes(group,signal),pipelines:await listPipelines(group,signal)})));
    const good=results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
    return {data:{routes:good.flatMap(g=>g.routes),pipelines:good.flatMap(g=>g.pipelines),failures:results.flatMap((r,i)=>r.status==='rejected'?[groups[i]+': '+String(r.reason)]:[])},provenance:{kind:'measured' as const,source:'stream-config' as const,complete:results.every(r=>r.status==='fulfilled'),query:'GET /m/{group}/routes; GET /m/{group}/pipelines'}};
  },[settings.workerGroups,refreshNonce],{isEmpty:()=>false});
  const approvals=useResource(async signal=>({data:await kvGet<OptimizationApproval[]>('approvals/v1',signal)??[]}),[refreshNonce],{isEmpty:()=>false});
  const record=async(decision:'approved'|'rejected')=>{
    if(!window.confirm('Append a '+decision+' review for '+candidate+' to the app approval history? This writes the existing app history plus this review. No Stream configuration is changed.'))return;
    setSaving(true);setSaveError(undefined);
    try {const user=await getCurrentUser();if(!user)throw new Error('Signed-in reviewer identity unavailable'); const definition=CANDIDATE_DEFINITIONS.find(c=>c.id===candidate)!;
      const existing=await kvGet<OptimizationApproval[]>('approvals/v1')??[];
      await saveApprovals([...existing,{candidateId:candidate,candidateLabel:definition.label,decision,reviewer:user.username,decidedAt:Date.now(),notes,evidenceQuery:definition.predicate}]);approvals.reload();setNotes('');
    }catch(e){setSaveError({kind:'unknown',message:'Review was not saved.',detail:String(e)});}finally{setSaving(false);}
  };
  return <ModulePage title="Governance & Audit" description="Read-only configuration and app-scoped human review records." actions={<ExportButton filename="smartfit-governance.json" disabled={!inventory.resource.data} getContent={()=>JSON.stringify(redactConfig({inventory:inventory.resource.data,approvals:approvals.resource.data,capturedAt:new Date().toISOString()}),null,2)} />}>
    <Cell span={12}><InsightBanner title="Review records do not activate rules" description="Approvals remain in this app. Original preservation and runtime validation require independent evidence; current configuration does not establish delivery or historical change attribution." intent="info" /></Cell>
    <Cell span={12}><PanelState resource={inventory.resource} onRetry={inventory.reload} emptyMessage="No accessible configuration.">{data=><>{data.failures.map(f=><InsightBanner key={f} title="Incomplete inventory" description={f} intent="warning"/>)}<Card><Card.Header><Card.Title>Routes</Card.Title></Card.Header><Card.Content><DataTable rows={data.routes} rowKey={r=>r.group+':'+r.id} ariaLabel="Read-only route inventory" pageSize={10} filterFields={[r=>r.name,r=>r.group,r=>r.pipeline]} filterPlaceholder="Filter routes" columns={[{key:'name',header:'Route',render:r=>r.name??r.id},{key:'group',header:'Group',render:r=>r.group},{key:'pipeline',header:'Pipeline',render:r=>r.pipeline??'None'},{key:'output',header:'Destination',render:r=>r.output??'None'},{key:'state',header:'State',render:r=>r.disabled?'Disabled':'Enabled'},{key:'filter',header:'Filter',render:r=>r.filter??'true'}]}/></Card.Content></Card></>}</PanelState></Cell>
    <Cell span={12}><Card><Card.Header><Card.Title>Pipelines · select to inspect</Card.Title></Card.Header><Card.Content><DataTable rows={inventory.resource.data?.pipelines??[]} rowKey={p=>p.group+':'+p.id} onRowClick={setPipeline} ariaLabel="Read-only pipelines" pageSize={10} columns={[{key:'id',header:'Pipeline',render:p=>p.id},{key:'group',header:'Group',render:p=>p.group},{key:'functions',header:'Functions',render:p=>p.functionCount,numeric:true},{key:'raw',header:'Original _raw preservation',render:p=>rawPreservation(p.functions)}]}/></Card.Content></Card></Cell>
    <Cell span={6}><Card><Card.Header><Card.Title>Record a human review</Card.Title></Card.Header><Card.Content><TextField label="Candidate ID" value={candidate} onChange={setCandidate}/><p>Valid IDs: {CANDIDATE_DEFINITIONS.map(c=>c.id).join(', ')}</p><TextField label="Validation evidence and notes" value={notes} onChange={setNotes}/><Button pending={saving} disabled={approvals.resource.status!=='success'||!notes.trim()||!CANDIDATE_DEFINITIONS.some(c=>c.id===candidate)} onClick={()=>void record('approved')}>Record approval</Button> <Button pending={saving} disabled={approvals.resource.status!=='success'||!notes.trim()||!CANDIDATE_DEFINITIONS.some(c=>c.id===candidate)} onClick={()=>void record('rejected')}>Record rejection</Button>{saveError&&<ErrorState error={saveError}/>}</Card.Content></Card></Cell>
    <Cell span={6}><Card><Card.Header><Card.Title>Review and validation history</Card.Title></Card.Header><Card.Content><PanelState resource={approvals.resource} onRetry={approvals.reload} emptyMessage="No recorded reviews.">{rows=><DataTable rows={rows} rowKey={r=>r.candidateId+':'+r.decidedAt} ariaLabel="Approval history" columns={[{key:'candidate',header:'Candidate',render:r=>r.candidateLabel},{key:'decision',header:'Decision',render:r=>r.decision},{key:'reviewer',header:'Reviewer',render:r=>r.reviewer},{key:'time',header:'Recorded',render:r=>formatTimestamp(r.decidedAt)},{key:'notes',header:'Evidence',render:r=>r.notes??''}]}/>}</PanelState></Card.Content></Card></Cell>
    <DetailDrawer open={!!pipeline} onClose={()=>setPipeline(null)} title={pipeline?.id??'Pipeline'} subtitle={pipeline?.group}>{pipeline&&<><p>{rawPreservation(pipeline.functions)}</p><DataTable rows={pipeline.functions} rowKey={f=>String(pipeline.functions.indexOf(f))} ariaLabel="Rule states" columns={[{key:'id',header:'Function',render:f=>f.id},{key:'enabled',header:'State',render:f=>f.disabled?'Disabled':'Enabled'},{key:'filter',header:'Filter',render:f=>f.filter??'true'}]}/><details><summary>Redacted configuration</summary><pre>{JSON.stringify(redactConfig(pipeline),null,2)}</pre></details></>}</DetailDrawer>
  </ModulePage>;
}
