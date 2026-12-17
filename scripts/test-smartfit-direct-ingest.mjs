import fs from 'node:fs';
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
const host='search.main.keen-cerf-qe00evw.cribl.cloud';
const out='artifacts/lakehouse-demo/direct-ingest-test.json';
const report={startedAt:new Date().toISOString(),origin:'User workstation (not the Sample service)',host,tests:[]};
const save=()=>fs.writeFileSync(out,JSON.stringify(report,null,2));
try{report.dns=await dns.lookup(host,{all:true});console.log('DNS:',JSON.stringify(report.dns));}
catch(e){report.dnsError={code:e.code,message:e.message};console.log('DNS failed:',e.code);save();process.exit(2);}
function connect(port,secure,target=host){return new Promise(resolve=>{
 const start=Date.now();let done=false;
 const s=secure?tls.connect({host:target,port,servername:host,rejectUnauthorized:true}):net.connect({host:target,port});
 const finish=r=>{if(done)return;done=true;s.destroy();resolve({...r,elapsedMs:Date.now()-start});};
 s.setTimeout(10000,()=>finish({ok:false,code:'TIMEOUT'}));
 s.once('error',e=>finish({ok:false,code:e.code,message:e.message}));
 s.once(secure?'secureConnect':'connect',()=>finish(secure?{ok:true,protocol:s.getProtocol(),authorized:s.authorized,peerSubject:s.getPeerCertificate().subject}:{ok:true}));
});}
const tcpOnly=process.argv.includes('--tcp10070');
report.tests=await Promise.all((tcpOnly?[10070]:[10200,8088,10092]).map(async port=>{
 const addresses=await Promise.all(report.dns.filter(a=>a.family===4).map(async a=>({ip:a.address,...await connect(port,false,a.address)})));
 const tcp=addresses.find(a=>a.ok)||addresses[0];const result={port,tcp,addresses};
 if(tcp.ok&&!tcpOnly)result.tls=await connect(port,true);
 console.log(JSON.stringify(result));return result;
}));
if(tcpOnly){fs.writeFileSync('artifacts/lakehouse-demo/tcp-10070-test.json',JSON.stringify(report,null,2));process.exit(0);}
save();
try{const control=await fetch('https://main-keen-cerf-qe00evw.cribl.cloud/',{signal:AbortSignal.timeout(10000)});report.controlHTTPS443={status:control.status};console.log('Control HTTPS 443:',control.status);}catch(e){report.controlHTTPS443={error:e.name,code:e.cause?.code};}save();
if(!report.tests.some(x=>x.tls?.ok)){console.log('No reachable TLS endpoint; no payload submitted.');process.exit(2);}
const source=JSON.parse(fs.readFileSync('artifacts/lakehouse-demo/current-sources.json','utf8'));
const hecToken=source.items.find(s=>s.type==='splunk_hec')?.authTokens?.[0]?.token;
const events=fs.readFileSync('artifacts/lakehouse-demo/smartfit-demo-normalized.ndjson','utf8').trim().split(/\r?\n/).slice(0,5).map(JSON.parse);
report.testId=`smartfit-direct-${Date.now()}`;
async function post(port,path,body,headers){
 const r=report.tests.find(t=>t.port===port);if(!r.tls?.ok)return;
 const startedAt=new Date().toISOString();
 try{const response=await fetch(`https://${host}:${port}${path}`,{method:'POST',headers,body,signal:AbortSignal.timeout(20000)});let text=await response.text();if(hecToken)text=text.replaceAll(hecToken,'[REDACTED]');r.post={path,startedAt,status:response.status,body:text.slice(0,1500)};}
 catch(e){r.post={path,startedAt,error:e.name,code:e.cause?.code,message:e.message};}
 console.log(JSON.stringify({port,post:r.post}));save();
}
// Cribl HTTP wire payload preserves each original normalized event.
if(report.tests.find(t=>t.port===10200).tls?.ok)await post(10200,'/api/v1/cribl',JSON.stringify({events:events.map(e=>({...e,sf_direct_test_id:report.testId,sf_direct_test_transport:'cribl_http'}))}),{'Content-Type':'application/json'});
if(hecToken)await post(8088,'/services/collector',events.map(e=>JSON.stringify({time:e._time,host:e.host,event:{...e,sf_direct_test_id:report.testId,sf_direct_test_transport:'hec'}})).join('\n'),{'Content-Type':'application/json',Authorization:`Splunk ${hecToken}`});
else console.log('HEC submission skipped: token unavailable.');
// Empty valid Remote Write request (protobuf WriteRequest + Snappy raw block).
// Tests protocol acceptance without inventing or ingesting synthetic metrics.
await post(10092,'/api/v1/write',Buffer.from([0]),{'Content-Type':'application/x-protobuf','Content-Encoding':'snappy','X-Prometheus-Remote-Write-Version':'0.1.0'});
report.completedAt=new Date().toISOString();save();
