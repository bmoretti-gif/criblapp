import fs from 'node:fs';
const config=fs.readFileSync(`${process.env.USERPROFILE}/.codex/config.toml`,'utf8');
const section=config.match(/^\[mcp_servers\."?cribl-cloud"?\]([\s\S]*?)(?=^\[mcp_servers\.(?!"?cribl-cloud)|$(?![\s\S]))/m)?.[0];
const endpoint=section?.match(/^url\s*=\s*"([^"]+)"/m)?.[1];
const auth=section?.match(/^Authorization\s*=\s*"([^"]+)"/m)?.[1];
if(!endpoint||!auth)throw Error('Cribl MCP configuration not found');
if(process.argv.includes('--cancel-diagnostic-search')){
 const res=await fetch(endpoint.replace(/\/mcp$/,'')+'/m/default_search/search/jobs/1792769528614.271m4i/cancel',{method:'POST',headers:{Authorization:auth},signal:AbortSignal.timeout(15000)});
 console.log(`Cancel diagnostic search HTTP ${res.status}`);process.exit(res.ok?0:1);
}
if(process.argv.includes('--search-failures')){
 const url=endpoint.replace(/\/mcp$/,'')+'/m/default_search/search/jobs';
 const res=await fetch(url,{headers:{Authorization:auth},signal:AbortSignal.timeout(25000)});
 if(!res.ok)throw Error(`Search jobs HTTP ${res.status}`);
 const data=await res.json();
 const items=(data.items??[]).filter(j=>j.status==='failed'&&j.query?.includes('smart_fortigate')).slice(0,6);
 for(const j of items){
  const r=await fetch(endpoint.replace(/\/mcp$/,'')+`/m/default_search/search/jobs/${encodeURIComponent(j.id)}`,{headers:{Authorization:auth},signal:AbortSignal.timeout(25000)});
  if(!r.ok){console.log(`Job detail HTTP ${r.status}`);continue;}
  const detail=await r.json();fs.writeFileSync('artifacts/lakehouse-demo/failed-search-'+j.id.replace(/[^a-z0-9.-]/gi,'_')+'.json',JSON.stringify(detail,null,2));
  const item=detail.items?.[0]??detail;
  console.log(JSON.stringify({id:j.id,status:j.status,query:j.query,timeCreated:j.timeCreated,error:item.error,errors:item.errors,messages:item.messages,stats:item.stats},null,2));
 }
 console.log(`Found ${items.length} failed Smart Fit jobs in returned list`);process.exit(0);
}
if(process.argv.includes('--bundle')){
 const res=await fetch(`${endpoint.replace(/\/mcp$/,'')}/system/diag/download?maxLogFiles=2&maxIncludeJobs=0&includeGit=false&includeMetrics=false`,{headers:{Authorization:auth},signal:AbortSignal.timeout(60000)});
 if(!res.ok){console.log(`diagnostic bundle: HTTP ${res.status}`);process.exit(1);}
 fs.writeFileSync('artifacts/lakehouse-demo/leader-diagnostic.tar.gz',Buffer.from(await res.arrayBuffer()));
 console.log('Diagnostic bundle downloaded locally');process.exit(0);
}
const resources=process.argv.includes('--diagnostic')?[
 ['local-status','/m/default_search/search/local_search'],
 ['local-config','/m/default_search/search/local_search/config'],
 ['all-workers','/master/workers'],
 ['diag-list','/system/diag'],
 ['search-outputs','/m/default_search/system/outputs'],
 ['cribl-http-doc','/m/default_search/search/local_search/source-docs/cribl_http'],
 ['ingest-workers','/master/workers?filterExp=group%3D%3D%3D%22search%22'],
 ['ingest-group-status','/m/search/system/status/inputs'],
 ['search-input-status','/m/default_search/system/status/inputs'],
 ['system-info','/system/info']
]:['engines','sources','dataset-rulesets'].map(r=>[r,`/m/default_search/search/local_search/${r}`]);
for(const [resource,path] of resources){
 const res=await fetch(`${endpoint.replace(/\/mcp$/,'')}${path}`,{headers:{Authorization:auth},signal:AbortSignal.timeout(25000)});
 if(!res.ok){console.log(`${resource}: HTTP ${res.status}`);continue;}
 const data=await res.json();
 fs.writeFileSync(`artifacts/lakehouse-demo/current-${resource}.json`,JSON.stringify(data,null,2));
 console.log(`${resource} retrieved`);
}
