import fs from 'node:fs';
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { performance } from 'node:perf_hooks';

const host = 'search.main.keen-cerf-qe00evw.cribl.cloud';
const config = fs.readFileSync(`${process.env.USERPROFILE}/.codex/config.toml`, 'utf8');
const section = config.match(/^\[mcp_servers\."?cribl-cloud"?\]([\s\S]*?)(?=^\[mcp_servers\.(?!"?cribl-cloud)|$(?![\s\S]))/m)?.[0];
const endpoint = section?.match(/^url\s*=\s*"([^"]+)"/m)?.[1];
const auth = section?.match(/^Authorization\s*=\s*"([^"]+)"/m)?.[1];
if (!endpoint || !auth) throw Error('Cribl configuration unavailable');
const base = endpoint.replace(/\/mcp$/, '');
const runId = `sf-diag-${Date.now()}`;
const out = `artifacts/lakehouse-demo/${runId}.json`;
const report = { runId, startedAt: new Date().toISOString(), origin: 'user workstation', host, checks: [], submissions: [] };
function clean(value) {
  if (typeof value === 'string') return value.replaceAll(auth, '[REDACTED]');
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, /token|password|secret|privKey|authorization/i.test(k) ? '[REDACTED]' : clean(v)]));
  return value;
}
const save = () => fs.writeFileSync(out, JSON.stringify(clean(report), null, 2));
async function request(path, body) {
  const startedAt = new Date().toISOString(), start = performance.now();
  try {
    const r = await fetch(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    const text = await r.text(); let data;
    try { data = clean(JSON.parse(text)); } catch { data = text.slice(0,2000); }
    return { path, startedAt, elapsedMs: Math.round(performance.now()-start), status: r.status, requestId: r.headers.get('x-request-id'), data };
  } catch(e) { return {path, startedAt, elapsedMs: Math.round(performance.now()-start), error:e.name, code:e.cause?.code, message:e.message}; }
}
for (const path of ['/system/info', '/m/default_search/search/local_search/engines', '/m/default_search/search/local_search/sources', '/m/default_search/search/local_search/dataset-rulesets', '/m/search/system/status/inputs']) {
  const check = await request(path); report.checks.push(check); save(); console.log(JSON.stringify({path,status:check.status,elapsedMs:check.elapsedMs,error:check.error}));
}
try { report.dns = await dns.lookup(host,{all:true}); } catch(e) { report.dnsError={code:e.code,message:e.message}; }
function connect(ip, port, secure) {
  return new Promise(resolve => {
    const start = performance.now(); let done = false;
    const s = secure ? tls.connect({host:ip,port,servername:host,rejectUnauthorized:true}) : net.connect({host:ip,port});
    const finish = result => { if(done)return; done=true; s.destroy(); resolve({ip,port,secure,elapsedMs:Math.round(performance.now()-start),...result}); };
    const timer = setTimeout(()=>finish({ok:false,code:'TIMEOUT'}),8000);
    s.once('close',()=>clearTimeout(timer));
    s.once('error',e=>finish({ok:false,code:e.code,message:e.message}));
    s.once(secure?'secureConnect':'connect',()=>finish({ok:true,...(secure?{authorized:s.authorized,protocol:s.getProtocol()}: {})}));
  });
}
const sourceCheck = report.checks.find(c=>c.path.endsWith('/local_search/sources'));
const ports = [...new Set((sourceCheck?.data?.items ?? []).filter(s=>s.disabled !== true).map(s=>s.port).filter(Number.isInteger))];
report.network=[];
for (let round=1; round<=2; round++) {
  const tasks=(report.dns??[]).filter(a=>a.family===4).flatMap(a=>[443,...ports].map(port=>({ip:a.address,port})));
  for (let i=0;i<tasks.length;i+=3) {
    const batch=await Promise.all(tasks.slice(i,i+3).map(async ({ip,port})=>{
      const tcp=await connect(ip,port,false); const result={round,tcp};
      if(tcp.ok) result.tls=await connect(ip,port,true);
      return result;
    })); report.network.push(...batch); save(); batch.forEach(c=>console.log(JSON.stringify(c)));
  }
}
if (process.argv.includes('--samples')) {
  const original = fs.readFileSync('artifacts/lakehouse-demo/smartfit-demo-normalized.ndjson','utf8').trim().split(/\r?\n/).slice(0,5).map(JSON.parse);
  const now = Date.now()/1000;
  const cases = [
    {name:'empty-validation',events:[]},
    {name:'minimal-current',events:[{_time:now,host:'diagnostic',message:'Cribl ingestion diagnostic',sf_diagnostic_run_id:runId,sf_diagnostic_case:'minimal-current'}]},
    {name:'original-five-current',events:original.map(e=>({...e,_time:now,sf_diagnostic_run_id:runId,sf_diagnostic_case:'original-five-current'}))}
  ];
  for(const test of cases) {
    report.submissions.push({name:test.name,eventCount:test.events.length,state:'pending',startedAt:new Date().toISOString()}); save();
    const result=await request('/m/default_search/search/local_search/sample_ingest',{events:test.events});
    Object.assign(report.submissions.at(-1),result,{state:result.status>=200&&result.status<300?'acknowledged':'unconfirmed'}); save();
    console.log(JSON.stringify({case:test.name,status:result.status,elapsedMs:result.elapsedMs,data:result.data,error:result.error}));
  }
}
report.completedAt=new Date().toISOString(); save(); console.log(`REPORT ${out}`);
