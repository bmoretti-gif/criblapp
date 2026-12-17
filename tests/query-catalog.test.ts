import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
test('manual Search catalog reproduces overview and all query module families',()=>{
 execFileSync(process.execPath,['--experimental-strip-types','--import','./tests/register-ts.mjs','scripts/export-query-catalog.mjs']);
 const catalog=JSON.parse(readFileSync('artifacts/manual-search/SMARTFIT-QUERIES.json','utf8'));
 assert.equal(catalog.dataset,'smart_fortigate');
 const entries=catalog.entries as Array<{module:string;title:string;query:string}>;
 assert.equal(entries[0].query,'dataset="smart_fortigate"\n| summarize total=count(), bytes=sum(strlen(_raw))');
 assert.equal(entries[1].query,'dataset="smart_fortigate"\n| summarize devices=dcount(devid), named=dcount(devname)');
 assert.match(entries[2].query,/tolower\(type\)=="traffic"/);assert.match(entries[3].query,/tolower\(type\)=="utm"/);
 for(const module of ['Overview','Wi-Fi','Identity','Security','VPN / SD-WAN','Units','Data Quality','Optimization','Investigation','Investigation presets','Guided AI','Shared library appendix'])assert.ok(entries.some(e=>e.module===module));
 for(const entry of entries){assert.ok(entry.query.startsWith('dataset="smart_fortigate"'));assert.ok(!/\b(undefined|NaN)\b/.test(entry.query));}
 const apQueries=entries.filter(e=>e.module==='Wi-Fi' && ['AP event volume (ap)','Low-RSSI events by AP (ap)'].includes(e.title));
 assert.equal(apQueries.length,2);
 for(const entry of apQueries){assert.match(entry.query,/summarize count=count\(\) by ap\n/);assert.ok(!entry.query.includes('apname'));assert.match(entry.query,/tolower\(subtype\)=="wireless"/);}
});
