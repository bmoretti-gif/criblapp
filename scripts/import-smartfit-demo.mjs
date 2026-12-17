import fs from 'node:fs';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
const file='artifacts/lakehouse-demo/smartfit-demo-normalized.ndjson';
const ledgerFile='artifacts/lakehouse-demo/import-ledger.json';
const config=fs.readFileSync(`${process.env.USERPROFILE}/.codex/config.toml`,'utf8');
const section=config.match(/^\[mcp_servers\."?cribl-cloud"?\]([\s\S]*?)(?=^\[mcp_servers\.(?!"?cribl-cloud)|$(?![\s\S]))/m)?.[0];
const endpoint=section?.match(/^url\s*=\s*"([^"]+)"/m)?.[1];
const auth=section?.match(/^Authorization\s*=\s*"([^"]+)"/m)?.[1];
if(!endpoint||!auth)throw Error('Cribl configuration unavailable');
const fileSha256=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ledger=fs.existsSync(ledgerFile)?JSON.parse(fs.readFileSync(ledgerFile,'utf8')):{fileSha256,endpoint,submitted:0,batches:[]};
if(ledger.fileSha256!==fileSha256||ledger.endpoint!==endpoint)throw Error('Import ledger does not match file or environment');
if(ledger.pending && process.argv.includes('--clear-blocked-connect') && ledger.submitted===0){delete ledger.pending;fs.writeFileSync(ledgerFile,JSON.stringify(ledger,null,2));}
if(ledger.pending)throw Error('Previous submission outcome uncertain; reconcile Search before continuing');
const pilot=process.argv.includes('--pilot');
const max=pilot?5:50000;
const save=()=>fs.writeFileSync(ledgerFile,JSON.stringify(ledger,null,2));
let row=0,batch=[];
async function submit(){
 if(!batch.length)return;
 const start=ledger.submitted+1,end=ledger.submitted+batch.length;
 ledger.pending={start,end,at:new Date().toISOString()};save();
 const response=await fetch(`${endpoint.replace(/\/mcp$/,'')}/m/default_search/search/local_search/sample_ingest`,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify({events:batch}),signal:AbortSignal.timeout(45000)});
 if(!response.ok){ledger.pending.httpStatus=response.status;save();throw Error(`Import HTTP ${response.status}; stopped without retry`);}
 const result=await response.json();
 if(result.eventsSubmitted!==batch.length)throw Error('Submitted count differs; reconcile pending batch');
 ledger.submitted=end;ledger.batches.push({...ledger.pending,eventsSubmitted:result.eventsSubmitted});delete ledger.pending;save();
 console.log(`Submitted ${ledger.submitted}/50000`);batch=[];
}
for await(const line of readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})){
 row++;if(row<=ledger.submitted)continue;if(row>max)break;
 batch.push(JSON.parse(line));if(batch.length===(pilot?5:500))await submit();
}
await submit();
console.log(`Import submission complete: ${ledger.submitted} events`);
