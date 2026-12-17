const searches=[
 ['akamai','summary'],['cloudflare','summary'],['akamai','regions'],['cloudflare','regions'],
 ['akamai','fingerprints'],['cloudflare','fingerprints'],['akamai','detections'],['cloudflare','detections']
].map(([provider,view])=>({provider,view,id:`telefonica_waf_intelligence_v1_${provider}_${view}`}));

const jobs='/m/default_search/search/jobs';
const request=async(path)=>{const response=await fetch(path);if(!response.ok)throw Error(`HTTP ${response.status} ${path}`);return response;};
const json=async path=>await(await request(path)).json();
const rows=async id=>{const response=await request(`${jobs}/${encodeURIComponent(id)}/results-poll?offset=0&limit=500&lastJobStatus=completed`);const body=await response.text();return body.split('\n').map(line=>line.trim()).filter(Boolean).flatMap(line=>{try{const value=JSON.parse(line);return value?.results??value?.items??(value&&typeof value==='object'&&!('status' in value)?[value]:[])}catch{return[]}});};

async function latest(search){
 const query=new URLSearchParams({correlationId:search.id,type:'scheduled',limit:'8',offset:'0',sortExp:'timeCreated',sortDir:'desc',output:'short'});
 const list=(await json(`${jobs}?${query}`)).items??[];
 const job=list.find(item=>item.status==='completed');
 if(!job)return {id:search.id,provider:search.provider,view:search.view,state:'waiting',updatedAt:null,rows:[]};
 const data=await rows(job.id);
 const age=Date.now()-Number(job.timeCreated||0);
 return {id:search.id,provider:search.provider,view:search.view,state:age>15*60_000?'stale':'ready',updatedAt:Number(job.timeCreated),jobId:job.id,rows:data};
}

export async function onRequest(request){
 const action=new URL(request.url).searchParams.get('action')??'list';
 if(action!=='list')return Response.json({error:'Ação inválida'},{status:400});
 const settled=await Promise.allSettled(searches.map(latest));
 const materializations=settled.map((result,index)=>result.status==='fulfilled'?result.value:{id:searches[index].id,provider:searches[index].provider,view:searches[index].view,state:'failed',updatedAt:null,rows:[],error:String(result.reason?.message??result.reason)});
 const updated=materializations.map(item=>item.updatedAt).filter(Number.isFinite);
 return Response.json({updatedAt:updated.length?Math.max(...updated):null,stale:materializations.some(item=>item.state!=='ready'),materializations,health:{state:materializations.every(item=>item.state==='ready')?'healthy':materializations.some(item=>item.state==='ready')?'partial':'waiting',ready:materializations.filter(item=>item.state==='ready').length,total:materializations.length,gaps:materializations.filter(item=>item.state!=='ready').map(item=>({id:item.id,state:item.state,error:item.error}))}});
}
