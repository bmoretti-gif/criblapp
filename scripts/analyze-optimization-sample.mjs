import fs from 'node:fs';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
const input='artifacts/lakehouse-demo/smartfit-demo-normalized.ndjson';
const groups=new Map(), hashes=new Set(),scopes=new Map();let total=0,duplicates=0,min=Infinity,max=-Infinity,rawBytes=0;
function classify(e){
 const key=`${e.type}/${e.subtype}`;
 if(key==='traffic/forward')return ['accept','close'].includes(e.action)&&e.apprisk==='low'&&e.level==='notice'?'forward-low':'forward-rest';
 if(key==='utm/app-ctrl')return e.action==='pass'&&e.apprisk==='low'&&e.level==='information'?'app-low':'app-rest';
 if(key==='utm/webfilter')return e.action==='passthrough'&&e.eventtype==='ftgd_allow'&&e.level==='notice'?'web-allow':'web-rest';
 if(key==='traffic/local')return e.msg==='cert-probe session'?'local-probe':['accept','close'].includes(e.action)?'local-allow':'local-rest';
 if(key==='event/wireless')return e.suppress||e.reduction_method||e.suppressCount?'wifi-reduced':e.action==='probe-req-low-rssi'&&e.level==='notice'?'wifi-probe':'wifi-rest';
 if(key==='event/sdwan')return ['SDWAN SLA information','SDWAN status information'].includes(e.logdesc)&&e.level==='information'&&!/failed|changed|out-of-sla/i.test(e.msg??'')?'sdwan-info':'sdwan-rest';
 if(key==='event/system')return e.action==='perf-stats'?'system-perf':'system-rest';
 if(key==='event/vpn')return e.logdesc==='IPsec tunnel statistics'?'vpn-stats':'vpn-rest';
 return key;
}
const inc=(map,key)=>{key=String(key??'(ausente)');map[key]=(map[key]??0)+1;};
for await(const line of readline.createInterface({input:fs.createReadStream(input),crlfDelay:Infinity})){
 const e=JSON.parse(line);total++;min=Math.min(min,e._time);max=Math.max(max,e._time);
 const scopeId=classify(e);if(!scopes.has(scopeId))scopes.set(scopeId,{id:scopeId,type:e.type,subtype:e.subtype,count:0,rawBytes:0,actions:{},levels:{}});const scope=scopes.get(scopeId);scope.count++;const eventRawBytes=Buffer.byteLength(e._raw??'','utf8');scope.rawBytes+=eventRawBytes;rawBytes+=eventRawBytes;inc(scope.actions,e.action);inc(scope.levels,e.level);
 const id=`${e.type}/${e.subtype}`;
 if(!groups.has(id))groups.set(id,{type:e.type,subtype:e.subtype,count:0,bytes:0,devices:new Set(),actions:{},levels:{},risks:{},logdescs:{},msgs:{},eventtypes:{},preReduced:0,repeatKeys:new Map()});
 const g=groups.get(id);g.count++;g.bytes+=Buffer.byteLength(line)+1;g.devices.add(e.devid);
 for(const [name,field] of [['actions','action'],['levels','level'],['risks','apprisk'],['logdescs','logdesc'],['msgs','msg'],['eventtypes','eventtype']])inc(g[name],e[field]);
 if(e.suppress||e.reduction_method||e.suppressCount)g.preReduced++;
 const hash=createHash('sha256').update(e._raw??line).digest('hex');if(hashes.has(hash))duplicates++;else hashes.add(hash);
 const stable=['devid','type','subtype','logid','eventtype','action','policyid','srcip','dstip','srcintf','dstintf','app','status','user','ssid','stamac','vpntunnel','reason','msg','logdesc'].map(k=>e[k]??'');
 const signature=JSON.stringify([Math.floor(e._time/60),...stable]);g.repeatKeys.set(signature,(g.repeatKeys.get(signature)??0)+1);
}
const top=m=>Object.entries(m).sort((a,b)=>b[1]-a[1]).slice(0,8).map(([value,count])=>({value,count}));
const output={total,rawBytes,minUtc:new Date(min*1000).toISOString(),maxUtc:new Date(max*1000).toISOString(),duplicatesRaw:duplicates,scopes:[...scopes.values()].sort((a,b)=>b.count-a.count),groups:[...groups.values()].sort((a,b)=>b.count-a.count).map(g=>({...g,devices:g.devices.size,share:g.count/total,repeatKeyExcess60s:[...g.repeatKeys.values()].reduce((s,n)=>s+Math.max(0,n-1),0),repeatKeys:undefined,actions:top(g.actions),levels:top(g.levels),risks:top(g.risks),logdescs:top(g.logdescs),msgs:top(g.msgs),eventtypes:top(g.eventtypes)}))};
fs.writeFileSync('artifacts/lakehouse-demo/optimization-evidence.json',JSON.stringify(output,null,2));console.log(JSON.stringify({total,duplicates,scopes:output.scopes},null,2));
