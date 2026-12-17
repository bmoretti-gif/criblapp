import { useEffect, useState } from 'react';
import { Button, Card, Checkbox, TextField } from '@capra/core';
import { Cell, ModulePage, MetricCard, MetricRow, DataTable, BarRanking, InsightBanner, ExportButton, ErrorState } from '../../components';
import { useSettings } from '../../app/providers';
import { getCurrentUser } from '../../services/configuration';
import type { RoiAssumptions } from '../../types';
import { formatGb, formatPercent, formatCurrency } from '../../utils/format';
import { useOptimizationMetrics } from '../optimization/metrics';
import { buildRoiModel, COMPARABILITY_ASSUMPTION, LINEARITY_ASSUMPTION } from './roi-model';
import { useLinearLicensingAssumption } from './assumption-store';
import './roi.css';

export default function BusinessImpactPage() {
  const { settings, update, saving, error } = useSettings();
  const metrics = useOptimizationMetrics();
  const linear = useLinearLicensingAssumption();
  const [draft,setDraft] = useState(settings.roi);
  const [linearDraft,setLinearDraft] = useState(linear.value);
  const [invalid,setInvalid] = useState('');
  useEffect(()=>setDraft(settings.roi),[settings.roi]);
  useEffect(()=>setLinearDraft(linear.value),[linear.value]);
  // Never silently apply an estate route percentage to the customer's licensed
  // volume: the user explicitly enters the comparable scenario reduction.
  const model = buildRoiModel({assumptions:draft, measured:{pct:metrics.publishable?.pct ?? null,scope:metrics.publishable?.scope ?? 'none',publishable:false},assumeLinearLicensing:linearDraft});
  const numberField = (key: keyof RoiAssumptions, label:string) => <TextField label={label} type="number" min={0} value={draft[key] == null ? '' : String(draft[key])} onChange={v=>{setInvalid('');setDraft(d=>({...d,[key]:v===''?null:Number(v)}));}} />;
  const persist = async () => {
    const values=[draft.contractedGbPerDay,draft.currentGbPerDay,draft.projectedGbPerDay];
    if(values.some(v=>v==null || !Number.isFinite(v) || v<0) || (draft.appliedReductionPct!==null && (!Number.isFinite(draft.appliedReductionPct)||draft.appliedReductionPct<0||draft.appliedReductionPct>100)) || [draft.retentionDays,draft.costPerGbPerMonth,draft.criblCostPerMonth].some(v=>v!==null&&(!Number.isFinite(v)||v<0))) {setInvalid('Enter finite nonnegative volumes and costs, and a reduction between 0 and 100%.');return;}
    await update({roi:draft}); const user=await getCurrentUser(); await linear.set(linearDraft,user?.username);
  };
  const money=(v:number|null)=>formatCurrency(v,draft.currency);
  const provenance={kind:'projected' as const,source:'user-input' as const,note:'Scenario using editable assumptions; no quoted licensing savings.'};
  return <ModulePage title="Business Impact & ROI" description="Capacity and cost scenarios under explicit commercial assumptions." actions={<><ExportButton filename="smartfit-business-impact.json" getContent={()=>JSON.stringify(model,null,2)}/><Button onClick={()=>window.print()}>Print report / PDF</Button></>}>
    <Cell span={12}><InsightBanner title="Measured route reduction is not a licensing saving" description={`${COMPARABILITY_ASSUMPTION} A scenario reduction must be entered explicitly after validating serialization and the contract measurement point.`} intent="info" /></Cell>
    <Cell span={12}><MetricRow columns={4}><MetricCard label="Contracted capacity" value={formatGb(draft.contractedGbPerDay)} unit="/day" provenance={provenance}/><MetricCard label="Current processing assumption" value={formatGb(draft.currentGbPerDay)} unit="/day" provenance={provenance}/><MetricCard label="Projected processing assumption" value={formatGb(draft.projectedGbPerDay)} unit="/day" provenance={provenance}/><MetricCard label="Required reduction to fit" value={formatPercent(model.requiredReductionFromProjected)} provenance={{...provenance,kind:'calculated'}}/></MetricRow></Cell>
    <Cell span={6}><Card><Card.Header><Card.Title>Assumptions</Card.Title></Card.Header><Card.Content><div className="sf-roi-form">{numberField('contractedGbPerDay','Contracted GB/day')}{numberField('currentGbPerDay','Current GB/day')}{numberField('projectedGbPerDay','Projected GB/day')}{numberField('appliedReductionPct','Scenario reduction % (optional)')}{numberField('retentionDays','Retention days (optional)')}{numberField('costPerGbPerMonth','Cost per GB per month (optional)')}{numberField('criblCostPerMonth','Additional Cribl cost per month (optional)')}<TextField label="Currency (ISO code)" value={draft.currency} onChange={currency=>setDraft(d=>({...d,currency}))}/><TextField label="Commercial and comparability evidence" value={draft.notes??''} onChange={notes=>setDraft(d=>({...d,notes}))}/><Checkbox checked={linearDraft} onChange={e=>setLinearDraft(e.target.checked)}>The validated commercial model scales linearly with volume</Checkbox><p>{LINEARITY_ASSUMPTION}</p>{invalid&&<p role="alert">{invalid}</p>}<div><Button variant="primary" pending={saving || linear.saving} onClick={()=>void persist()}>Save assumptions</Button> <Button onClick={()=>{setDraft(settings.roi);setLinearDraft(linear.value);setInvalid('');}}>Cancel changes</Button></div></div>{error&&<ErrorState error={error}/ >}{linear.error&&<ErrorState error={linear.error}/>}</Card.Content></Card></Cell>
    <Cell span={6}><Card><Card.Header><Card.Title>Capacity scenarios · GB/day</Card.Title></Card.Header><Card.Content><BarRanking rows={model.scenarios.map(s=>({key:s.label,count:s.dailyGb}))} ariaLabel="Projected daily volume by scenario" valueFormatter={formatGb}/><MetricRow columns={2}><MetricCard label="Observed route reduction" value={metrics.publishable ? formatPercent(metrics.publishable.pct) : null} caption="Route scope; not automatically applied" provenance={metrics.snapshot.provenance}/><MetricCard label="Estimated downstream scenario" value={model.downstreamGbPerDay===null?null:formatGb(model.downstreamGbPerDay)} unit="/day" provenance={provenance}/></MetricRow></Card.Content></Card></Cell>
    <Cell span={12}><MetricRow columns={4}><MetricCard label="Avoided monthly cost scenario" value={money(model.avoidedMonthlyCost)} caption="Requires supplied price and linearity assertion" provenance={provenance}/><MetricCard label="Net annual benefit scenario" value={draft.criblCostPerMonth===null?null:money(model.netAnnual)} caption="Additional Cribl costs must be supplied" provenance={provenance}/><MetricCard label="Break-even reduction" value={formatPercent(model.breakEvenReductionPct)} provenance={provenance}/><MetricCard label="Annual downstream volume" value={model.downstreamAnnualGb===null?null:formatGb(model.downstreamAnnualGb)} provenance={provenance}/></MetricRow></Cell>
    <Cell span={12}><Card><Card.Header><Card.Title>Scenario comparison</Card.Title></Card.Header><Card.Content><DataTable rows={model.scenarios} rowKey={s=>s.id} ariaLabel="Financial and volume scenarios" columns={[{key:'label',header:'Scenario',render:s=>s.label},{key:'daily',header:'GB/day',render:s=>formatGb(s.dailyGb),numeric:true},{key:'monthly',header:'30-day GB',render:s=>formatGb(s.monthlyGb),numeric:true},{key:'annual',header:'365-day GB',render:s=>formatGb(s.annualGb),numeric:true},{key:'capacity',header:'Contracted capacity',render:s=>s.withinContractedCapacity?'Within':'Above'},{key:'cost',header:'Monthly cost model',render:s=>money(s.monthlyCost),numeric:true},{key:'basis',header:'Evidence / assumption',render:s=>s.basis}]}/>{model.notes.map(n=><p key={n}>{n}</p>)}</Card.Content></Card></Cell>
  </ModulePage>;
}
