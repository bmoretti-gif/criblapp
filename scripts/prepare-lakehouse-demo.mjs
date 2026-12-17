import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {sourceLayers,normalizeEvent} from '../src/adapters/fortinet.ts';
const input=process.argv[2];if(!input)throw Error('Provide the source NDJSON path');
const output=path.resolve('artifacts/lakehouse-demo');fs.mkdirSync(output,{recursive:true});
const hash=createHash('sha256');for await(const chunk of fs.createReadStream(input))hash.update(chunk);
const sha256=hash.digest('hex');
const ready=fs.createWriteStream(path.join(output,'smartfit-demo-normalized.ndjson'));
const rejected=fs.createWriteStream(path.join(output,'smartfit-demo-quarantine.ndjson'));
const report={source:path.basename(input),sourceSha256:sha256,sourceBytes:fs.statSync(input).size,partialExport:true,lines:0,ready:0,quarantined:0,internal:0,malformed:0,recoveredCoreFields:0,missingTimestamp:0,types:{},subtypes:{},fields:{},unmappedFields:{},topLevelCore:{},minSeconds:null,maxSeconds:null};
const devices=new Set(),fingerprints=new Set();let duplicates=0;
async function write(stream,row){if(!stream.write(JSON.stringify(row)+'\n'))await once(stream,'drain');}
for await(const line of readline.createInterface({input:fs.createReadStream(input),crlfDelay:Infinity})){
 if(!line.trim())continue;report.lines++;let row;
 try{row=JSON.parse(line);if(!row||typeof row!=='object'||Array.isArray(row))throw Error('not an event object');}catch{report.malformed++;report.quarantined++;await write(rejected,{sf_import_line:report.lines,sf_reject_reason:'malformed-json',original_line:line});continue;}
 const event=normalizeEvent(row),{merged}=sourceLayers(row);
 for(const key of ['type','subtype','devid','devname','action'])if(row[key]!=null&&row[key]!=='')report.topLevelCore[key]=(report.topLevelCore[key]??0)+1;
 const internal=merged.data_source==='cribl'||merged._metric!==undefined;
 const identified=Boolean(event.devid&&event.devname&&event.type);
 if(internal||!identified||!Number.isFinite(event._time)){
  report.quarantined++;if(internal)report.internal++;if(!Number.isFinite(event._time))report.missingTimestamp++;
  await write(rejected,{sf_import_line:report.lines,sf_reject_reason:internal?'cribl-internal':!identified?'missing-fortinet-identifiers':'missing-timestamp',original_event:row});continue;
 }
 const prepared={...merged};
 // Preserve original bytes and original timestamp semantics. Canonical typed
 // fields come from the app adapter; do not copy its millisecond _time as seconds.
 const originalValues={};
 for(const [key,value] of Object.entries(event))if(!['_time','raw','category','unmapped','unit'].includes(key)&&value!==undefined){if(prepared[key]!==undefined&&prepared[key]!==value)originalValues[key]=prepared[key];prepared[key]=value;}
 prepared._time=event._time/1000;prepared._raw=typeof row._raw==='string'?row._raw:typeof row.message==='string'?row.message:JSON.stringify(row);
 if(row._time!==prepared._time)originalValues._time=row._time;
 // dataset is Search response context, not an ingestion routing directive.
 delete prepared.dataset;
 delete prepared.fortinet;delete prepared.syslog;
 prepared.sf_import_source_sha256=sha256;prepared.sf_import_line=report.lines;prepared.sf_demo_partial_export=true;prepared.sf_normalization_version='1';
 prepared.sf_import_row_id=sha256+':'+report.lines;
 const fingerprint=createHash('sha256').update(String(prepared._time)+'\0'+prepared._raw).digest('hex');
 if(fingerprints.has(fingerprint))duplicates++;else fingerprints.add(fingerprint);
 if(Object.keys(originalValues).length)prepared.sf_original_field_values=JSON.stringify(originalValues);
 if(Object.keys(event.unmapped??{}).length)for(const key of Object.keys(event.unmapped))report.unmappedFields[key]=(report.unmappedFields[key]??0)+1;
 if(['type','subtype','devid','devname'].some(key=>!row[key]&&prepared[key]))report.recoveredCoreFields++;
 for(const key of Object.keys(prepared))report.fields[key]=(report.fields[key]??0)+1;
 report.types[event.type]=(report.types[event.type]??0)+1;report.subtypes[event.subtype??'(missing)']=(report.subtypes[event.subtype??'(missing)']??0)+1;
 devices.add(event.devid);report.minSeconds=report.minSeconds===null?prepared._time:Math.min(report.minSeconds,prepared._time);report.maxSeconds=report.maxSeconds===null?prepared._time:Math.max(report.maxSeconds,prepared._time);
 report.ready++;await write(ready,prepared);
}
ready.end();rejected.end();await Promise.all([once(ready,'finish'),once(rejected,'finish')]);
const range=report.minSeconds===null?null:{earliest:Math.floor(report.minSeconds)*1000,latest:(Math.floor(report.maxSeconds)+1)*1000,timezone:'UTC'};
Object.assign(report,{observedDevices:devices.size,duplicatePayloads:duplicates,duplicatesRemoved:0,minUtc:report.minSeconds===null?null:new Date(report.minSeconds*1000).toISOString(),maxUtc:report.maxSeconds===null?null:new Date(report.maxSeconds*1000).toISOString(),demoTimeRange:range});
fs.writeFileSync(path.join(output,'analysis.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,fields:Object.keys(report.fields),unmappedFields:Object.entries(report.unmappedFields).sort((a,b)=>b[1]-a[1]).slice(0,20)},null,2));
