import test from 'node:test';
import assert from 'node:assert/strict';
import { SearchWorkCache, JobQueue } from '../src/services/search-work.ts';
import { runSearch } from '../src/services/cribl-search.ts';
import { invalidateCache } from '../src/services/api.ts';
import { executiveKpis, eventsByCategory, parsingCompleteness, categoryPredicate, quicPredicate } from '../src/queries/fortinet.ts';
import { EMPTY_FILTERS } from '../src/types/index.ts';
import { scheduleResourceRefresh } from '../src/hooks/resource-refresh.ts';
import { searchCacheTtl } from '../src/services/search-time.ts';

Object.assign(globalThis, { window: {} });
test('historical reuse excludes relative and recent windows and lasts at most five minutes',()=>{
  const now=Date.parse('2026-10-23T18:00:00Z');
  assert.equal(searchCacheTtl('2026-10-20T16:00:00Z','2026-10-20T17:00:00Z',now),300000);
  assert.equal(searchCacheTtl('-1h','now',now),60000);
  assert.equal(searchCacheTtl('2026-10-23T17:00:00Z','2026-10-23T17:59:00Z',now),60000);
  assert.equal(searchCacheTtl('-1h','2026-10-20T17:00:00Z',now),60000);
});
const deferred = <T>() => { let resolve!: (value:T)=>void; const promise=new Promise<T>(r=>{resolve=r;}); return {promise,resolve}; };
const tick = () => new Promise(resolve=>setImmediate(resolve));
const json = (v: unknown) => new Response(JSON.stringify(v));

test('shared search survives one subscriber abort; completed results cache with AbortSignal', async()=>{
  const cache=new SearchWorkCache(),value=deferred<number>(),a=new AbortController(),b=new AbortController(); let calls=0,aborted=false;
  const produce=(signal:AbortSignal)=>{calls++;signal.addEventListener('abort',()=>{aborted=true;});return value.promise;};
  const first=cache.run('search:same',60000,a.signal,produce),second=cache.run('search:same',60000,b.signal,produce);
  const rejected=assert.rejects(first,{name:'AbortError'});a.abort();await rejected;
  assert.equal(aborted,false);value.resolve(42);assert.equal(await second,42);
  assert.equal(await cache.run('search:same',60000,new AbortController().signal,produce),42);assert.equal(calls,1);
});

test('last subscriber abort cancels work and abandoned work cannot poison a retry',async()=>{
  const cache=new SearchWorkCache(),a=new AbortController(),old=deferred<number>();let aborted=false;
  const abandoned=cache.run('search:a',60000,a.signal,signal=>{signal.addEventListener('abort',()=>{aborted=true;});return old.promise;});
  await tick();const rejected=assert.rejects(abandoned,{name:'AbortError'});a.abort();await rejected;assert.equal(aborted,true);
  assert.equal(await cache.run('search:a',60000,undefined,async()=>2),2);old.resolve(1);await tick();
  assert.equal(await cache.run('search:a',60000,undefined,async()=>3),2);
});

test('refresh invalidation rejects stale cache fills; failed and bypassed results are not cached',async()=>{
  const cache=new SearchWorkCache(),old=deferred<number>();
  const first=cache.run('search:a',60000,undefined,()=>old.promise);await tick();cache.invalidate('search:');
  assert.equal(await cache.run('search:a',60000,undefined,async()=>2),2);old.resolve(1);assert.equal(await first,1);
  assert.equal(await cache.run('search:a',60000,undefined,async()=>3),2);
  await assert.rejects(cache.run('search:error',60000,undefined,async()=>{throw Error('failed');}),/failed/);
  assert.equal(await cache.run('search:error',60000,undefined,async()=>4),4);
  assert.equal(await cache.run('search:a',0,undefined,async()=>5),5);
  assert.equal(await cache.run('search:a',60000,undefined,async()=>6),2);
});

test('job queue removes aborted waiters and reserves each released slot exactly once',async()=>{
  const queue=new JobQueue(1),a=new AbortController(),b=new AbortController();
  const release=await queue.acquire(a.signal),waiting=queue.acquire(b.signal);const rejected=assert.rejects(waiting,{name:'AbortError'});b.abort();await rejected;
  let entered=false;const next=queue.acquire(a.signal).then(r=>{entered=true;return r;});await tick();assert.equal(entered,false);
  release();const done=await next;assert.equal(entered,true);release();done();
  (await queue.acquire(a.signal))();
});

test('entire job and result readiness retain a slot; at most three Search jobs run',async()=>{
  invalidateCache();let created=0,active=0,maximum=0;const gates=new Map<string,ReturnType<typeof deferred<void>>>();
  globalThis.fetch=async(url)=>{
    const path=String(url);
    if(path.endsWith('/datasets'))return json({items:[{id:'smart_fortigate'}]});
    if(path.endsWith('/jobs')){const id=String(++created);active++;maximum=Math.max(maximum,active);gates.set(id,deferred<void>());return json({items:[{id,status:'completed'}]});}
    const id=path.match(/jobs\/(\d+)/)?.[1];assert.ok(id);
    await gates.get(id)!.promise;active--;return new Response('{"isFinished":true,"totalEventCount":1}\n{"total":9}\n');
  };
  const tasks=Array.from({length:5},(_,i)=>runSearch({dataset:'smart_fortigate',query:`dataset="smart_fortigate" | summarize total=count() // ${i}`,earliest:'-1h',latest:'now',signal:new AbortController().signal}));
  await tick();await tick();assert.equal(created,3);
  gates.get('1')!.resolve();await tasks[0];await tick();assert.equal(created,4);
  gates.get('2')!.resolve();await tasks[1];await tick();assert.equal(created,5);
  for(const gate of gates.values())gate.resolve();await Promise.all(tasks);assert.equal(maximum,3);assert.equal(active,0);
});

test('eight executive consumers create one job and reuse it; explicit refresh creates a fresh job',async()=>{
  invalidateCache();let jobs=0;const spec=executiveKpis({dataset:'smart_fortigate',filters:EMPTY_FILTERS});
  const row={total:20,devices:3,traffic:10,utm:4,auth:2,wireless:1,vpn:2,quic:3};
  globalThis.fetch=async(url)=>String(url).endsWith('/datasets')?json({items:[{id:'smart_fortigate'}]}):String(url).includes('/results?')?new Response('{"isFinished":true,"totalEventCount":1}\n'+JSON.stringify(row)+'\n'):(jobs++,json({items:[{id:`kpi-${jobs}`,status:'completed'}]}));
  const run=()=>runSearch({...spec,earliest:'-1h',latest:'now',signal:new AbortController().signal});
  const results=await Promise.all(Array.from({length:8},run));assert.equal(jobs,1);results.forEach(r=>assert.deepEqual(r.rows,[row]));
  await run();assert.equal(jobs,1);invalidateCache('search:');await run();assert.equal(jobs,2);
});

test('consolidated executive KQL preserves category definitions, scoped filters and missing inventory disclosure',()=>{
  const spec=executiveKpis({dataset:'smart_fortigate',filters:{...EMPTY_FILTERS,devid:'FG"1'}});
  assert.match(spec.query,/devid=="FG\\"1"/);
  for(const category of ['auth','wireless','vpn'] as const)assert.ok(spec.query.includes(`__sf_count_${category}=iff(${categoryPredicate(category)},1,0)`));
  assert.ok(spec.query.includes(`__sf_count_quic=iff(${quicPredicate()},1,0)`));assert.ok(spec.query.includes('devices=dcount(devid)'));
  assert.ok(!spec.query.includes('strlen(_raw)'));assert.equal(spec.limit,1);
  const missing=executiveKpis({dataset:'smart_fortigate',filters:{...EMPTY_FILTERS,unitId:'missing'},inventory:null});
  assert.ok(missing.unappliedFilters?.length);
});

test('shared conditional aggregates lift predicates before summarize on every affected page',()=>{
  const ctx={dataset:'smart_fortigate',filters:EMPTY_FILTERS};
  for(const builder of [executiveKpis,eventsByCategory,parsingCompleteness]){
    const {query}=builder(ctx);
    assert.ok(!query.includes('countif('));
    assert.ok(query.indexOf('extend ')<query.indexOf('summarize '));
    const flags=[...query.matchAll(/(__sf_count_\w+)=iff\(/g)].map(m=>m[1]);
    assert.ok(flags.length>0);
    for(const flag of flags)assert.ok(query.includes(`sum(${flag})`));
  }
});

test('periodic refresh waits for a settled resource and its cleanup cancels the timer',t=>{
  t.mock.timers.enable({apis:['setTimeout']});let refreshes=0;
  scheduleResourceRefresh('loading',60000,()=>refreshes++);t.mock.timers.tick(120000);assert.equal(refreshes,0);
  const stop=scheduleResourceRefresh('success',60000,()=>refreshes++);t.mock.timers.tick(59999);assert.equal(refreshes,0);t.mock.timers.tick(1);assert.equal(refreshes,1);stop();
  const cleanup=scheduleResourceRefresh('success',60000,()=>refreshes++);cleanup();t.mock.timers.tick(60000);assert.equal(refreshes,1);
});

test('cache TTL expires and scope keys do not share data across windows or filters',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});const cache=new SearchWorkCache();let reads=0;
  const read=()=>cache.run('search:dataset:window:filter',60000,undefined,async()=>++reads);
  assert.equal(await read(),1);t.mock.timers.tick(59999);assert.equal(await read(),1);
  assert.equal(await cache.run('search:dataset:other-window:filter',60000,undefined,async()=>99),99);
  t.mock.timers.tick(1);assert.equal(await read(),2);
});

test('an aborted Search waiting for a slot never creates a backend job',async()=>{
  invalidateCache();let created=0;const gate=deferred<void>();
  globalThis.fetch=async(url)=>{
    if(String(url).endsWith('/datasets'))return json({items:[{id:'smart_fortigate'}]});
    if(String(url).endsWith('/jobs'))return json({items:[{id:String(++created),status:'completed'}]});
    await gate.promise;return new Response('{"isFinished":true,"totalEventCount":1}\n{"total":1}\n');
  };
  const run=(query:string,signal?:AbortSignal)=>runSearch({dataset:'smart_fortigate',query,earliest:'-1h',latest:'now',signal});
  const active=[run('a'),run('b'),run('c')];await tick();await tick();assert.equal(created,3);
  const controller=new AbortController(),queued=run('queued',controller.signal);await tick();
  const rejected=assert.rejects(queued,{name:'AbortError'});controller.abort();await rejected;
  gate.resolve();await Promise.all(active);await tick();assert.equal(created,3);
});
