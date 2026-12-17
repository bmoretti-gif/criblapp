import fs from 'node:fs';
const config=fs.readFileSync(`${process.env.USERPROFILE}/.codex/config.toml`,'utf8');
const section=config.match(/^\[mcp_servers\."?cribl-cloud"?\]([\s\S]*?)(?=^\[mcp_servers\.(?!"?cribl-cloud)|$(?![\s\S]))/m)?.[0];
const endpoint=section?.match(/^url\s*=\s*"([^"]+)"/m)?.[1],auth=section?.match(/^Authorization\s*=\s*"([^"]+)"/m)?.[1];
if(!endpoint||!auth)throw Error('Configuration unavailable');
for(const id of process.argv.slice(2)) {
 if(!/^[a-zA-Z0-9.]+$/.test(id))throw Error('Invalid job id');
 const res=await fetch(`${endpoint.replace(/\/mcp$/,'')}/m/default_search/search/jobs/${id}`,{headers:{Authorization:auth},signal:AbortSignal.timeout(15000)});
 if(!res.ok){console.log({id,status:res.status});continue;}
 const data=await res.json(),j=data.items?.[0]??data;
 const plan=[];
 const visit=(value,path='stages')=>{
  if(!value||typeof value!=='object')return;
  for(const [key,item] of Object.entries(value)){
   if(/canDistributeAggregation|canFullyPushToFederated|searchAggMode|cacheStatus|reason/.test(key))plan.push({path:`${path}.${key}`,value:item});
   else if(typeof item==='object')visit(item,`${path}.${key}`);
  }
 };
 visit(j.stages);
 console.log(JSON.stringify({id,status:j.status,timeCreated:j.timeCreated,timeStarted:j.timeStarted,timeCompleted:j.timeCompleted,error:j.error,plan},null,2));
}
