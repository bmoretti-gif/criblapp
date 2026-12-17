import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoiModel, requiredReductionPct } from '../src/modules/roi/roi-model.ts';
import { redactConfig, rawPreservation } from '../src/modules/governance/evidence.ts';
import { completenessFindings } from '../src/modules/data-quality/findings.ts';
import { simulate } from '../src/modules/optimization/simulation.ts';
import { aggregateReduction, publishableReduction, isSafeRouteReduction } from '../src/modules/optimization/route-calculation.ts';
import type { RouteReduction } from '../src/types/index.ts';

test('700 to 300 requires 57.14 percent on comparable volume',()=>{
  assert.ok(Math.abs(requiredReductionPct(700,300)!-57.14285714285714)<1e-9);
  assert.equal(requiredReductionPct(0,300),null);
});
test('ROI refuses fabricated money without validated linear pricing',()=>{
  const model=buildRoiModel({measured:{pct:60,scope:'route',publishable:false},assumeLinearLicensing:false});
  assert.equal(model.downstreamGbPerDay,null);assert.equal(model.netAnnual,null);
  const scenario=buildRoiModel({assumptions:{appliedReductionPct:60,costPerGbPerMonth:1,criblCostPerMonth:100},measured:{pct:null,scope:'none',publishable:false},assumeLinearLicensing:true});
  assert.equal(scenario.downstreamGbPerDay,280);assert.equal(scenario.appliedSource,'user-override');
});
test('nested governance export masks secrets without changing original',()=>{
  const config={nested:{authToken:'private',password:'private',filter:'true'}};
  assert.deepEqual(redactConfig(config),{nested:{authToken:'[REDACTED]',password:'[REDACTED]',filter:'true'}});
  assert.equal(config.nested.password,'private');
  assert.match(rawPreservation([{id:'eval',conf:{remove:['_raw']}}]),/removes/);
  assert.match(rawPreservation([{id:'eval',disabled:true,conf:{remove:['_raw']}}]),/Not verified/);
});
test('quality findings distinguish missing numbers from zero',()=>{
  const findings=completenessFindings({total:'20',no_type:'0',no_devid:null});
  assert.equal(findings[0].severity,'ok');assert.equal(findings[1].affected,null);
});
test('overlapping candidate simulations do not publish additive reduction',()=>{
  const ids=['quic-pass-low-risk','appctrl-pass-low-risk-sample'];
  const measurements=new Map(ids.map(id=>[id,{id,matchedEvents:100,matchedBytes:1000,query:'fixture'}]));
  const result=simulate({selectedIds:ids,measurements,baseline:{events:300,bytes:3000},union:{events:100,bytes:1000}});
  assert.equal(result.overlapping,true);assert.equal(result.additive,false);assert.equal(result.reductionPct,null);
});
test('missing candidate byte measurements cannot become zero bytes avoided',()=>{
  const id='quic-pass-low-risk';
  const result=simulate({selectedIds:[id],measurements:new Map([[id,{id,matchedEvents:100,matchedBytes:null,query:'fixture'}]]),baseline:{events:300,bytes:3000},union:{events:100,bytes:null}});
  assert.equal(result.simulatedBytes,null);assert.equal(result.reductionPct,null);
});
test('missing selected candidates prevent a combined simulation',()=>{
  const id='quic-pass-low-risk';
  const result=simulate({selectedIds:[id,'webfilter-pass-sample'],measurements:new Map([[id,{id,matchedEvents:100,matchedBytes:1000,query:'fixture'}]]),baseline:{events:300,bytes:3000},union:{events:100,bytes:1000}});
  assert.equal(result.additive,false);assert.equal(result.reductionPct,null);
});
const routeFixture=(id:string):RouteReduction=>({route:id,workerGroup:'Lab',bytesIn:1000,bytesOut:500,eventsIn:100,eventsOut:100,eventsDropped:0,reductionBytes:500,reductionPct:50,fanOutRatio:1,caveats:[],coverage:{bucketsWithData:2,bucketsExpected:2},buckets:[]});
test('multiple potentially cloned routes never create an estate saving headline',()=>{
  const routes=[routeFixture('original'),routeFixture('optimized')];
  assert.equal(aggregateReduction(routes).publishable,false);
  assert.equal(publishableReduction(routes),null);
  assert.equal(publishableReduction([routes[0]])?.scope,'route');
});
test('partial interval and nonfinite measurements prevent reduction headlines',()=>{
  const route=routeFixture('optimized'); route.coverage.bucketsWithData=1;
  assert.equal(isSafeRouteReduction(route),false);
  route.coverage.bucketsWithData=2;route.bytesOut=NaN;
  assert.equal(isSafeRouteReduction(route),false);
});
