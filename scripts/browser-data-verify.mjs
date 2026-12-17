import {chromium} from 'playwright';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const out='artifacts/browser';const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:1000},colorScheme:'dark',reducedMotion:'reduce'});
const errors=[],jobs=new Map();let n=0;
page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{window.CRIBL_API_URL='/api/v1';window.getCriblUser=async()=>({id:'qa',username:'fixture-reviewer'});});
const inventory={units:[{unitId:'QA1',unitName:'QA reference unit',country:'Brazil',city:'Reference coordinates',latitude:-23.55,longitude:-46.63,devids:['FG-QA'],srcintf:'port1'}],devices:[{devid:'FG-QA',devname:'QA Firewall',unitIds:['QA1'],unmapped:false}],unmappedDevids:[],source:'csv-import'};
function rows(query){
 if(query.includes('timestats'))return Array.from({length:12},(_,i)=>({_time:Date.now()/1000-3600+i*300,count:100+i*10,subtype:['forward','wireless','vpn'][i%3]}));
 if(!query.includes('summarize'))return [{_time:Date.now()/1000,devid:'FG-QA',devname:'QA Firewall',srcintf:'port1',type:'traffic',subtype:'forward',action:'deny',policyid:'280',srcip:'192.0.2.10',dstip:'198.51.100.10',sessionid:'QA-session',_raw:'QA FIXTURE type=traffic action=deny policyid=280'}];
 const fields=[...query.matchAll(/(?:summarize.*?\bby |summarize.*?\bby\s+)([\w, ]+)/g)].flatMap(m=>m[1].split(',').map(x=>x.trim())).filter(Boolean);
 if(fields.length)return [0,1,2].map(i=>Object.fromEntries([...fields.map(k=>[k,k==='devid'?'FG-QA':k==='devname'?'QA Firewall':k==='srcintf'?'port1':k==='subtype'?['forward','wireless','vpn'][i]:k==='action'?['pass','deny','close'][i]:k==='policyid'?['280','46','10'][i]:`QA ${k} ${i+1}`]),['count',300-i*60],['bytes',50000-i*10000]]));
 const row={count:900,total:900,devices:1,bytes:150000};for(const m of query.matchAll(/\b(\w+)\s*=\s*(?:count|sum|dcount|max|min)/g))row[m[1]]=m[1]==='devices'?1:900;
 return [row];
}
await page.route('**/api/v1/**',async route=>{
 const path=new URL(route.request().url()).pathname,method=route.request().method();let data={items:[]};
 if(path.includes('/kvstore/'))data=path.endsWith('/settings/v1')?{dataset:'smart_fortigate',workerGroups:['Lab'],originalRoute:'qa-original',optimizedRoute:'qa-optimized',inventory}:null;
 else if(path.endsWith('/datasets'))data={items:[{id:'smart_fortigate'}]};
 else if(path.endsWith('/jobs')&&method==='POST'){const id=`qa-${++n}`;jobs.set(id,route.request().postDataJSON().query);data={items:[{id,status:'completed',stages:[{resolvedDatasetIds:['smart_fortigate']}]}]};}
 else if(path.endsWith('/results')){const id=path.split('/').at(-2),result=rows(jobs.get(id)||'');await route.fulfill({status:200,contentType:'application/x-ndjson',body:[{isFinished:true,totalEventCount:result.length},...result].map(v=>JSON.stringify(v)).join('\n')});return;}
 else if(path.endsWith('/groups'))data={items:[{id:'Lab',name:'Lab'}]};
 else if(path.endsWith('/routes'))data={items:[{routes:['original','optimized'].map(x=>({id:`qa-${x}`,name:`QA ${x}`,pipeline:'qa-pipeline',output:'qa-output',filter:'true'}))}]};
 else if(path.endsWith('/pipelines'))data={items:[{id:'qa-pipeline',conf:{functions:[]}}]};
 else if(path.endsWith('/metrics/enum'))data={items:[{name:'route.in_bytes',dims:[{name:'route',values:['qa-original','qa-optimized']},{name:'__worker_group',values:['Lab']}]}]};
 else if(path.endsWith('/metrics/query')){const b=route.request().postDataJSON();const start=Number(b.earliest),end=Number(b.latest),step=b.aggs.timeWindowSeconds;data={results:[]};for(let t=start/1000;t<end/1000;t+=step)for(const id of ['qa-original','qa-optimized'])data.results.push({route:id,name:`QA ${id}`,__worker_group:'Lab',starttime:t,endtime:Math.min(t+step,end/1000),bytesIn:100000,bytesOut:id==='qa-original'?100000:60000,eventsIn:100,eventsOut:id==='qa-original'?100:60,eventsDropped:id==='qa-original'?0:40});}
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
await page.goto('http://127.0.0.1:5173/');
for(const path of ['/','/optimization','/units','/investigate','/wifi','/identity','/security','/vpn','/data-quality']){
 if(path!=='/')await page.locator(`nav a[href="${path}"]`).first().click();await page.waitForTimeout(900);
 const text=await page.locator('main').innerText();assert.ok(!text.includes('This workspace could not render'),path);
 await page.screenshot({path:`${out}/${path==='/'?'overview':path.slice(1)}-fixture.png`,fullPage:true});
}
await page.locator('nav a[href="/"]').first().click();await page.waitForTimeout(500);
assert.ok((await page.locator('main').innerText()).includes('900'),'KPI fixture rendered');
await page.getByText('6h',{exact:true}).first().click();await page.waitForTimeout(500);
assert.ok(jobs.size>0,'Search jobs exercised');
await page.locator('nav a[href="/units"]').first().click();await page.waitForTimeout(700);
await page.screenshot({path:`${out}/units-inventory-fixture.png`,fullPage:true});
await page.getByText('Select a mapped location',{exact:true}).click();
await page.getByRole('button',{name:'QA reference unit',exact:true}).click();await page.waitForTimeout(500);
assert.ok([...jobs.values()].some(q=>q.includes('port1')),'Map selection scopes concentrator interface');
await page.getByRole('button',{name:'Reset all filters',exact:true}).click();
await page.locator('nav a[href="/investigate"]').first().click();await page.waitForTimeout(500);
const input=page.locator('input[placeholder*="IP, username"]');if(await input.count()){await input.fill('192.0.2.10');await page.waitForTimeout(800);assert.ok([...jobs.values()].some(q=>q.includes('192.0.2.10')),'Investigation scope queries');}
await page.screenshot({path:`${out}/investigation-timeline-fixture.png`,fullPage:true});
const exports=page.getByRole('button',{name:/Export evidence/});if(await exports.count()){const download=page.waitForEvent('download');await exports.first().click();await (await download).saveAs(`${out}/fixture-evidence-download`);}
assert.deepEqual(errors,[]);await fs.writeFile(`${out}/fixture-results.json`,JSON.stringify({errors,jobs:jobs.size,source:'Local QA fixtures only. Coordinates and metrics are deliberately test data, never included in app production settings.'},null,2));await browser.close();console.log({jobs:jobs.size,errors});
