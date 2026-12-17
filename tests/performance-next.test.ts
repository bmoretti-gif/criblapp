import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateMeasurements } from '../src/modules/optimization/queries.ts';
import { CANDIDATE_DEFINITIONS } from '../src/modules/optimization/candidates.ts';
import { EMPTY_FILTERS } from '../src/types/index.ts';
import { searchRefreshInterval } from '../src/services/search-time.ts';
import { runSearch } from '../src/services/cribl-search.ts';
import { invalidateCache } from '../src/services/api.ts';
import { datasetFreshness, parsingCompleteness } from '../src/queries/fortinet.ts';
import { authEvents, quicActivity } from '../src/queries/fortinet.ts';
import { unitKpis } from '../src/modules/units/queries.ts';
import { mapScalar, mapCountRows } from '../src/queries/fortinet.ts';
import { readFileSync } from 'node:fs';

test('Units count and firewall cards read explicit fields from one shared job', async()=>{
  const spec=unitKpis({dataset:'smart_fortigate',filters:EMPTY_FILTERS});
  assert.ok(!spec.query.includes('strlen(_raw)'));
  const page=readFileSync(new URL('../src/modules/units/UnitExplorerPage.tsx',import.meta.url),'utf8');
  assert.match(page,/build=\{unitKpis\}\s+measureField="devices"/);
  assert.match(page,/build=\{unitKpis\}\s+measureField="total"/);
  assert.ok(!page.includes('sparklineBuild='));
  Object.assign(globalThis,{window:{}}); invalidateCache();let jobs=0;
  globalThis.fetch=async(url)=>String(url).endsWith('/datasets')
    ? new Response(JSON.stringify({items:[{id:'smart_fortigate'}]}))
    : String(url).includes('/results?')
      ? new Response('{"isFinished":true,"totalEventCount":1}\n{"total":35082417,"devices":1423}\n')
      : new Response(JSON.stringify({items:[{id:'units-'+(++jobs),status:'completed'}]}));
  const [events,devices]=await Promise.all([1,2].map(()=>runSearch({...spec,earliest:'-1h',latest:'now'})));
  assert.equal(jobs,1);
  assert.equal(mapScalar(events.rows,'total'),35082417);
  assert.equal(mapScalar(devices.rows,'devices'),1423);
  assert.equal(mapScalar([{total:0,devices:0}],'devices'),0);
});

test('Units firewall rankings return device keys; default authentication grouping remains action',()=>{
  const ctx={dataset:'smart_fortigate',filters:{...EMPTY_FILTERS,devid:'FG"1'}};
  for(const build of [authEvents,quicActivity]){
    const spec=build(ctx,{by:'devid',limit:15});
    assert.match(spec.query,/devid=="FG\\"1"/);
    assert.ok(spec.query.includes(' by devid'));
    assert.ok(!spec.query.includes(' by action'));
  }
  assert.ok(authEvents(ctx).query.includes(' by action'));
  const rows=mapCountRows([{devid:'FG1',count:10},{devid:'FG2',count:5}]);
  assert.deepEqual(rows.map(r=>r.key),['FG1','FG2']);
});

test('quality freshness and missing fields share the same scoped search', async () => {
  const ctx={dataset:'smart_fortigate',filters:EMPTY_FILTERS};
  const fresh=datasetFreshness(ctx), complete=parsingCompleteness(ctx);
  assert.equal(fresh.query,complete.query);
  assert.ok(fresh.query.includes('latest=max(_time), earliest=min(_time)'));
  Object.assign(globalThis,{window:{}}); invalidateCache(); let jobs=0;
  globalThis.fetch=async(url)=>String(url).endsWith('/datasets')
    ? new Response(JSON.stringify({items:[{id:'smart_fortigate'}]}))
    : String(url).includes('/results?')
      ? new Response('{"isFinished":true,"totalEventCount":1}\n{"total":3,"latest":1792515600,"earliest":1792512000,"no_type":0}\n')
      : new Response(JSON.stringify({items:[{id:'quality-'+(++jobs),status:'completed'}]}));
  const results=await Promise.all([fresh,complete].map(spec=>runSearch({...spec,earliest:'-1h',latest:'now'})));
  assert.equal(jobs,1); assert.deepEqual(results[0].rows,results[1].rows);
});

test('candidate batch preserves independent overlapping predicates and scoped baseline', () => {
  const spec = candidateMeasurements({dataset:'smart_fortigate', filters:{...EMPTY_FILTERS,devid:'FG"1'}}, CANDIDATE_DEFINITIONS);
  assert.match(spec.query, /devid=="FG\\"1"/);
  assert.equal((spec.query.match(/summarize /g) ?? []).length, 1);
  assert.ok(!spec.query.includes('case('));
  assert.ok(!spec.query.includes('countif('));
  assert.equal((spec.query.match(/strlen\(_raw\)/g) ?? []).length, 1);
  CANDIDATE_DEFINITIONS.forEach((definition, i) => {
    assert.ok(spec.query.includes(`__sf_match_${i}=iff(${definition.predicate},1,0)`));
    assert.ok(spec.query.includes(`matched_${i}=sum(__sf_match_${i})`));
    assert.ok(spec.query.includes(`bytes_${i}=sum(__sf_bytes_${i})`));
  });
  const missing = candidateMeasurements({dataset:'smart_fortigate',filters:{...EMPTY_FILTERS,unitId:'missing'},inventory:null}, []);
  assert.ok(missing.unappliedFilters?.length);
  assert.ok(!missing.query.includes('extend \n'));
});

test('historical periodic refresh stops while relative/recent bounds follow Settings', () => {
  const now=Date.parse('2026-10-23T18:00:00Z');
  assert.equal(searchRefreshInterval('2026-10-20T16:00:00Z','2026-10-20T17:00:00Z',60000,now),null);
  assert.equal(searchRefreshInterval('-1h','now',60000,now),60000);
  assert.equal(searchRefreshInterval('2026-10-23T17:00:00Z','2026-10-23T17:59:00Z',60000,now),60000);
  assert.equal(searchRefreshInterval('-1h','now',null,now),null);
});

test('truncated results remain disclosed and cannot be reused as completed cache hits',async()=>{
  Object.assign(globalThis,{window:{}}); invalidateCache(); let jobs=0;
  globalThis.fetch=async(url)=>{
    const p=String(url);
    if(p.endsWith('/datasets'))return new Response(JSON.stringify({items:[{id:'smart_fortigate'}]}));
    if(p.includes('/results?'))return new Response('{"isFinished":true,"totalEventCount":2}\n{"total":1}\n{"total":2}\n');
    return new Response(JSON.stringify({items:[{id:'job-'+(++jobs),status:'completed'}]}));
  };
  const args={dataset:'smart_fortigate',query:'dataset="smart_fortigate" | summarize total=count()',earliest:'-1h',latest:'now',limit:1};
  assert.equal((await runSearch(args)).truncated,true);
  assert.equal((await runSearch(args)).truncated,true);
  assert.equal(jobs,2);
});
