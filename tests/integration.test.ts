import test from 'node:test';
import assert from 'node:assert/strict';
import { runSearch, cancelJob, createJob } from '../src/services/cribl-search.ts';
import { invalidateCache, parseNdjson } from '../src/services/api.ts';
import { computeReduction, compareRoutes, isReductionPublishable, fetchRouteBuckets } from '../src/services/route-metrics.ts';
import { parseInventoryCsv, resolveUnit } from '../src/adapters/inventory.ts';
import { normalizeEvent, parseKeyValue } from '../src/adapters/fortinet.ts';
import { DEFAULT_SETTINGS, type RouteMetricBucket } from '../src/types/index.ts';
import { quote, assertDatasetId, translateFilters } from '../src/queries/kql.ts';
import { normalizeSettings } from '../src/services/configuration.ts';
import { formatGb, setDisplayLocale } from '../src/utils/format.ts';
import * as fortinetQueries from '../src/queries/fortinet.ts';
import { EMPTY_FILTERS } from '../src/types/index.ts';
import { provenanceFor } from '../src/queries/types.ts';

Object.assign(globalThis, { window: {} });
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
const job = { id: 'test-job', status: 'completed', stages: [{resolvedDatasetIds:['smart_fortigate']}] };
const bucket = (extra: Partial<RouteMetricBucket> = {}): RouteMetricBucket => ({ route:'original', workerGroup:'Lab', startTime:100, endTime:160, bytesIn:1000, bytesOut:800, eventsIn:10, eventsOut:8, eventsDropped:2, ...extra });

test('all scalar aggregates preserve values and are complete at a one-row limit',async()=>{
 for(const row of [{devices:1362,named:1362},{total:41730000},{count:12345},{count:0}]){
  invalidateCache();let requestBody:Record<string,unknown>={};
  globalThis.fetch=async(url,options)=>{
   if(String(url).endsWith('/datasets'))return json({items:[{id:'smart_fortigate'}]});
   if(String(url).includes('/results?')){assert.equal(new URL(String(url),'http://localhost').searchParams.get('limit'),'2');return new Response(JSON.stringify({isFinished:true,totalEventCount:1,persistedEventCount:1,offset:0})+'\n'+JSON.stringify(row)+'\n');}
   requestBody=JSON.parse(String(options?.body));return json({items:[job]});
  };
  const spec=fortinetQueries.distinctDeviceCount({dataset:'smart_fortigate',filters:EMPTY_FILTERS});
  const range={earliest:1792620000000,latest:1792623600000,timezone:'UTC'};
  const result=await runSearch({...spec,...range,limit:1});
  assert.deepEqual(result.rows,[row]);assert.equal(result.truncated,false);
  assert.equal(requestBody.earliest,1792620000);assert.equal(requestBody.latest,1792623600);
  assert.equal(provenanceFor(spec,range,result).complete,true);assert.equal(provenanceFor(spec,range,result).note,undefined);
 }
});
test('additional aggregate rows and backend persistence limits remain partial',async()=>{
 for(const [header,rows] of [[{isFinished:true,persistedEventCount:2,totalEventCount:2},[{count:3},{count:4}]],[{isFinished:true,persistedEventCount:1,totalEventCount:5},[{count:3}]] ] as const){
  invalidateCache();globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[{id:'smart_fortigate'}]}):String(url).includes('/results?')?new Response([header,...rows].map(r=>JSON.stringify(r)).join('\n')):json({items:[job]});
  const result=await runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | summarize count=count() by type',earliest:'-1h',latest:'now',limit:1});
  assert.equal(result.rows.length,1);assert.equal(result.truncated,true);
 }
});
test('unfinished results are retried rather than rendering an intermediate zero',async()=>{
 invalidateCache();let reads=0;
 globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[{id:'smart_fortigate'}]}):String(url).includes('/results?')?new Response(++reads===1?'{"isFinished":false}\n{"devices":0}\n':'{"isFinished":true,"persistedEventCount":1,"totalEventCount":1}\n{"devices":1362,"named":1362}\n'):json({items:[job]});
 const result=await runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | summarize devices=dcount(devid), named=dcount(devname)',earliest:'-1h',latest:'now',limit:1,pollIntervalMs:1});
 assert.equal(reads,2);assert.deepEqual(result.rows,[{devices:1362,named:1362}]);assert.equal(result.truncated,false);
});

test('mandatory corrected dataset and fixed search group', () => { assert.equal(DEFAULT_SETTINGS.dataset,'smart_fortigate'); assert.equal(normalizeSettings({}).dataset,'smart_fortigate'); });
test('Fortinet analytics query builders target the corrected dataset',()=>{
 const ctx={dataset:DEFAULT_SETTINGS.dataset,filters:EMPTY_FILTERS,inventory:null};
 const builders=[fortinetQueries.totalEventCount,fortinetQueries.distinctDeviceCount,fortinetQueries.eventsByCategory,fortinetQueries.topPolicies,fortinetQueries.topDevices,fortinetQueries.topApplications,fortinetQueries.topDestinations,fortinetQueries.quicActivity,fortinetQueries.appRiskBreakdown,fortinetQueries.authEvents,fortinetQueries.fssoActivity,fortinetQueries.wirelessEvents,fortinetQueries.apInventory,fortinetQueries.ssidBreakdown,fortinetQueries.vpnEvents,fortinetQueries.datasetFreshness,fortinetQueries.parsingCompleteness,fortinetQueries.unknownActions,fortinetQueries.missingIdentifiers];
 for(const build of builders){const spec=build(ctx);assert.equal(spec.dataset,'smart_fortigate');assert.match(spec.query,/^dataset="smart_fortigate"(?:\s|$)/);}
 assert.match(fortinetQueries.eventsOverTime(ctx,{span:'1h'}).query,/^dataset="smart_fortigate"/);
});
test('query strings are escaped and unsafe dataset is rejected',()=>{ assert.equal(quote('x" | export evil'),'"x\\" | export evil"'); assert.throws(()=>assertDatasetId('x" | export evil')); });
test('Fortinet KV values and numeric variants normalize without fake timestamps',()=>{
 assert.equal(parseKeyValue('devname="Gym Firewall" action=pass').devname,'Gym Firewall');
 const event=normalizeEvent({_time:1700000000,_raw:'type=traffic subtype=forward policyid=280 srcport=443 action=pass'});
 assert.equal(event.policyid,'280');assert.equal(event.srcport,443);assert.equal(event.category,'traffic-forward');
 assert.ok(Number.isNaN(normalizeEvent({})._time));
});
test('concentrator mapping refuses ambiguous attribution and invented coordinates',()=>{
 const {mapping}=parseInventoryCsv('devid,srcintf,unit_id,unit_name\nFG1,port1,U1,Unit1\nFG1,port2,U2,Unit2');
 assert.equal(resolveUnit('FG1',null,mapping),undefined);assert.equal(resolveUnit('FG1','port1',mapping)?.unitId,'U1');assert.equal(mapping.units[0].latitude,undefined);
});
test('route reduction is arithmetic over measured bytes, not packet bytes',()=>{const r=computeReduction([bucket()])[0];assert.equal(r.reductionPct,20);assert.equal(r.reductionBytes,200);});
test('zero input is unavailable and clones cannot publish savings',()=>{assert.equal(computeReduction([bucket({bytesIn:0})])[0].reductionPct,null);assert.equal(isReductionPublishable(computeReduction([bucket({eventsOut:20})])[0]),false);});
test('missing metric field does not become zero or 100 percent savings',async()=>{
 invalidateCache();globalThis.fetch=async()=>json({results:[{route:'r',__worker_group:'Lab',starttime:100,endtime:160,bytesIn:1000,eventsIn:10}]});
 const rows=await fetchRouteBuckets({earliest:100000,latest:160000});const r=computeReduction(rows)[0];
 assert.ok(Number.isNaN(r.bytesOut));assert.equal(r.reductionPct,null);assert.ok(r.caveats.includes('missing-metrics'));assert.equal(isReductionPublishable(r),false);
});
test('quiet retained bucket is not falsely classified as Worker counter reset',()=>{
 const r=computeReduction([bucket(),bucket({startTime:160,endTime:220,bytesIn:0,bytesOut:0}),bucket({startTime:220,endTime:280})],{expectedBuckets:3})[0];
 assert.ok(!r.caveats.includes('counter-reset'));assert.equal(r.coverage.bucketsWithData,3);
});
test('route comparison rejects group/cohort/window/identity mismatches',()=>{
 const a=computeReduction([bucket()])[0];const b=computeReduction([bucket({route:'optimized',bytesOut:600})])[0];
 assert.equal(compareRoutes([a,b],'original','optimized').deltaPct,25);
 assert.equal(compareRoutes([a,b],'original','original').deltaPct,null);
 assert.equal(compareRoutes([a,{...b,workerGroup:'Other'}],'original','optimized').deltaPct,null);
 assert.equal(compareRoutes([a,{...b,bytesIn:2000}],'original','optimized').deltaPct,null);
 assert.equal(compareRoutes([a,{...b,buckets:[bucket({startTime:160,endTime:220})]}],'original','optimized').deltaPct,null);
});
test('unlisted unresolved empty dataset is not trusted as a zero result',async()=>{
 invalidateCache();globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[]}):String(url).includes('/results?')?new Response('{"isFinished":true,"totalEventCount":0}\n'):json({items:[{...job,stages:[]}]});
 await assert.rejects(runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | count',earliest:'-1h',latest:'now'}),/could not be verified/);
});
test('catalog omission does not block a Search query with actual results',async()=>{
 invalidateCache();globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[]}):String(url).includes('/results?')?new Response('{"isFinished":true,"totalEventCount":1}\n{"count":123}\n'):json({items:[{...job,stages:undefined}]});
 const result=await runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | where tolower(type)=="traffic" | summarize count=count()',earliest:'-24h',latest:'now'});
 assert.deepEqual(result.rows,[{count:123}]);
});
test('unresolved catalog omission with a zero-count aggregate remains unavailable',async()=>{
 invalidateCache();globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[]}):String(url).includes('/results?')?new Response('{"isFinished":true,"totalEventCount":1}\n{"count":0}\n'):json({items:[{...job,stages:undefined}]});
 await assert.rejects(runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | count',earliest:'-24h',latest:'now'}),/could not be verified/);
});
test('October 21 16 to 17 Sao Paulo is sent as numeric Unix seconds rather than milliseconds',async()=>{
 let body:Record<string,unknown>={};globalThis.fetch=async(_url,options)=>{body=JSON.parse(String(options?.body));return json({items:[job]});};
 await createJob('dataset="smart_fortigate" | where tolower(type)=="traffic" | summarize count=count()',Date.parse('2026-10-21T16:00:00-03:00'),Date.parse('2026-10-21T17:00:00-03:00'),undefined,'America/Sao_Paulo');
 assert.equal(body.earliest,Date.parse('2026-10-21T19:00:00Z')/1000);assert.equal(body.latest,Date.parse('2026-10-21T20:00:00Z')/1000);assert.equal(body.timezone,'America/Sao_Paulo');
 await createJob('dataset="smart_fortigate" | count','2026-10-21T20:00:00.000Z','2026-10-21T21:00:00.000Z',undefined,'UTC');
 assert.equal(typeof body.earliest,'number');assert.equal(body.earliest,Date.parse('2026-10-21T20:00:00Z')/1000);assert.equal(body.latest,Date.parse('2026-10-21T21:00:00Z')/1000);
 await createJob('dataset="smart_fortigate" | count','-24h','now',undefined,'UTC');assert.equal(body.earliest,'-24h');assert.equal(body.latest,'now');assert.equal(body.timezone,'UTC');
});
test('job stages absent at submission do not falsely mark known dataset missing',async()=>{
 invalidateCache();globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[{id:'smart_fortigate'}]}):String(url).includes('/results?')?new Response('{"isFinished":true,"totalEventCount":1}\n{"count":12}\n'):json({items:[{...job,stages:undefined}]});
 const result=await runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | count',earliest:'-1h',latest:'now'});assert.deepEqual(result.rows,[{count:12}]);assert.equal(result.truncated,false);
});
test('malformed NDJSON is incomplete error rather than trusted result',async()=>{
 invalidateCache();globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[{id:'smart_fortigate'}]}):String(url).includes('/results?')?new Response('{"isFinished":true}\nBROKEN\n'):json({items:[job]});
 await assert.rejects(runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | count',earliest:'-1h',latest:'now'}),/malformed/);assert.equal(parseNdjson('{}\nBROKEN').malformed,1);
});
test('cancellation uses documented POST cancel and never deletes results',async()=>{
 let path='',method='';globalThis.fetch=async(url,options)=>{path=String(url);method=options?.method??'';return json({});};
 await cancelJob('my job');assert.ok(path.endsWith('/my%20job/cancel'));assert.equal(method,'POST');
});
test('abort during poll delay cancels the created Search job',async()=>{
 invalidateCache(); const controller=new AbortController();let cancelled=false;
 globalThis.fetch=async(url)=>{
  const path=String(url);
  if(path.endsWith('/datasets'))return json({items:[{id:'smart_fortigate'}]});
  if(path.endsWith('/cancel')){cancelled=true;return json({});}
  setTimeout(()=>controller.abort(),10);
  return json({items:[{...job,status:'running'}]});
 };
 await assert.rejects(runSearch({dataset:'smart_fortigate',query:'dataset="smart_fortigate" | count',earliest:'-1h',latest:'now',signal:controller.signal,pollIntervalMs:100}),/Aborted/);
 assert.equal(cancelled,true);
});
test('unit and geography filters never widen a shared concentrator',()=>{
 const {mapping}=parseInventoryCsv('devid,srcintf,unit_id,unit_name,country\nFG1,port1,U1,One,Brazil\nFG1,port2,U2,Two,Colombia');
 const filters={country:null,region:null,unitId:'U1',devid:null,search:null};
 const scoped=translateFilters(filters,mapping);assert.ok(scoped.predicates.join(' ').includes('port1'));assert.ok(!scoped.predicates.join(' ').includes('port2'));
 const absent=translateFilters({...filters,unitId:'missing'},mapping);assert.ok(absent.predicates.includes('false'));assert.ok(absent.unapplied.length);
 const geography=translateFilters({...filters,unitId:null,country:'Brazil'},mapping);assert.ok(geography.predicates.join(' ').includes('port1'));assert.ok(!geography.predicates.join(' ').includes('dstcountry'));
});
test('saved locale changes number presentation without changing measured value',()=>{
 setDisplayLocale('pt-BR');assert.equal(formatGb(1234.5),'1.234,5 GB');setDisplayLocale('en');assert.equal(formatGb(1234.5),'1,234.5 GB');
});
