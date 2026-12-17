import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeEvent} from '../src/adapters/fortinet.ts';
import {normalizeSettings} from '../src/services/configuration.ts';
import {effectiveSettings} from '../src/services/demo.ts';
import {DEMO_PROFILE} from '../src/config/demo-profile.ts';
test('historical nested Fortinet and nested message recover fields without changing raw evidence',()=>{
 const raw=JSON.stringify({fortinet:{type:'traffic',subtype:'forward',devid:'QA-FG',devname:'QA-Firewall',action:'accept',policyid:'280',latency:'35.75'},syslog:{host:'qa-host'}});
 const event=normalizeEvent({_time:1792451313.991,_raw:raw});
 assert.equal(event.type,'traffic');assert.equal(event.devid,'QA-FG');assert.equal(event.latency,35.75);assert.equal(event.raw,raw);assert.equal(event._time,1792451313991);
 const message=JSON.stringify({message:'type=utm subtype=app-ctrl devid=QA-FG devname=QA-Firewall action=pass'});
 assert.equal(normalizeEvent({_time:1792451313.991,_raw:message}).type,'utm');
});
test('historical CSV-escaped syslog recovers identifiers and clean category',()=>{
 const raw='2026-10-19,23:08:33,-0300,meta,"date=2026-10-19 devname=\\""QA-Firewall\\"" devid=\\""QA-FG\\"" type=\\""traffic\\"" subtype=\\""forward\\"" action=\\""accept\\"""';
 const event=normalizeEvent({_time:1792451313.991,_raw:raw});
 assert.equal(event.type,'traffic');assert.equal(event.subtype,'forward');assert.equal(event.devname,'QA-Firewall');assert.equal(event.devid,'QA-FG');assert.equal(event.raw,raw);
});
test('demo uses configured historical dataset without overwriting operational settings',()=>{
 const configured=normalizeSettings({dataset:'smart_fortigate',demo:{enabled:true,dataset:'QA_HISTORICAL'},refreshIntervalMs:60000});
 const effective=effectiveSettings(configured);
 assert.equal(effective.dataset,'QA_HISTORICAL');assert.equal(effective.refreshIntervalMs,null);assert.equal(configured.dataset,'smart_fortigate');assert.equal(configured.refreshIntervalMs,60000);
 assert.equal(effectiveSettings(normalizeSettings({})).dataset,'smart_fortigate');
 assert.equal(effectiveSettings(normalizeSettings({demo:{enabled:true}})).dataset,'');
 assert.equal(DEMO_PROFILE.timeRange.earliest,1792451313000);assert.equal(DEMO_PROFILE.timeRange.latest,1792462512000);
});
test('observed wireless and SD-WAN fields retain measurements, not AP name guesses',()=>{
 const event=normalizeEvent({_time:1792451313.991,ap:'QA-AP',signal:'-68',snr:'31',packetloss:'0.5',jitter:'2.75',msg:'observed message',vpntunnel:'QA-TUNNEL'});
 assert.equal(event.ap,'QA-AP');assert.equal(event.apname,undefined);assert.equal(event.signal,-68);assert.equal(event.jitter,2.75);assert.equal(event.packetloss,0.5);assert.equal(event.msg,'observed message');
});

import {translateFilters} from '../src/queries/kql.ts';
test('demo file scope remains an escaped exact import hash predicate',()=>{
 const result=translateFilters({country:null,region:null,unitId:null,devid:null,search:null,importSourceSha256:DEMO_PROFILE.sha256});
 assert.deepEqual(result.predicates,[`sf_import_source_sha256=="${DEMO_PROFILE.sha256}"`]);
});
