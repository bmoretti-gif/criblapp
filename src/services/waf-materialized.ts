import {request,responseCache} from './api';
import {QUERIES,type Provider} from '../modules/waf/queries';
import {runSearch} from './cribl-search';
import {DATASETS} from '../modules/waf/queries';

export type MaterializedView='summary'|'regions'|'fingerprints'|'detections';
export type Materialization={id:string;provider:'akamai'|'cloudflare';view:MaterializedView;state:'ready'|'stale'|'waiting'|'failed';updatedAt:number|null;jobId?:string;rows:Record<string,unknown>[];error?:string};
export type WafFeed={updatedAt:number|null;stale:boolean;materializations:Materialization[];health:{state:'healthy'|'partial'|'waiting';ready:number;total:number;gaps:Array<{id:string;state:string;error?:string}>}};

const emptyFeed=():WafFeed=>({updatedAt:null,stale:true,materializations:[],health:{state:'waiting',ready:0,total:8,gaps:[]}});
type FeedRange={earliest:string|number;latest:string|number;timezone:string};
const CONTRACT_VERSION='waf-ocsf-v2';
export function hasCurrentContract(item:Materialization){
 if(item.rows.length===0)return true;
 if(item.view==='fingerprints'||item.view==='detections')return item.rows.every(row=>row.contractVersion===CONTRACT_VERSION);
 return true;
}
export const loadWafFeed=(view:MaterializedView,range:FeedRange,signal?:AbortSignal)=>responseCache.run(`waf-view-${view}-${range.earliest}-${range.latest}-${range.timezone}`,60_000,async()=>{
 let feed:WafFeed;
 try{feed=await request<WafFeed>('/endpoints/operations?action=list',{signal,timeoutMs:5_000})}catch{feed=emptyFeed()}
 const snapshot=feed.materializations.filter(item=>item.view===view),snapshotRange=range.earliest==='-1h'&&range.latest==='now';
 if(snapshotRange&&snapshot.length===2&&snapshot.every(item=>item.state==='ready'&&hasCurrentContract(item)))return feed;
 const settled=await Promise.allSettled((['akamai','cloudflare'] as Provider[]).map(async provider=>{const result=await runSearch<Record<string,unknown>>({query:QUERIES[provider][view],dataset:DATASETS[provider],earliest:range.earliest,latest:range.latest,timezone:range.timezone,limit:500,timeoutMs:60_000,signal});return{id:`live_${provider}_${view}`,provider,view,state:'ready' as const,updatedAt:Date.now(),jobId:result.jobId,rows:result.rows}}));
 const live=settled.map((result,index):Materialization=>result.status==='fulfilled'?result.value:{id:`live_${index}_${view}`,provider:index===0?'akamai':'cloudflare',view,state:'failed',updatedAt:null,rows:[],error:String(result.reason)});
 const ready=live.filter(item=>item.state==='ready').length;
 const state:WafFeed['health']['state']=ready===2?'healthy':ready?'partial':'waiting';
 return{updatedAt:Date.now(),stale:ready<2,materializations:[...feed.materializations.filter(item=>item.view!==view),...live],health:{state,ready,total:2,gaps:live.filter(item=>item.state!=='ready').map(item=>({id:item.id,state:item.state,error:item.error}))}} satisfies WafFeed;
});
export const selectRows=(feed:WafFeed,view:MaterializedView)=>feed.materializations.filter(item=>item.view===view).flatMap(item=>item.rows.map(row=>({...row,provider:item.provider==='akamai'?'Akamai':'Cloudflare'})));
