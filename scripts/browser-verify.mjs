import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const out='artifacts/browser';await fs.mkdir(out,{recursive:true});
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:1000},colorScheme:'dark',reducedMotion:'reduce'});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
let settings=null; const writes=[];
await page.addInitScript(()=>{window.CRIBL_API_URL='/api/v1';window.getCriblUser=async()=>({id:'qa',username:'local-fixture-reviewer'});});
await page.route('**/api/v1/**',async route=>{
 const path=new URL(route.request().url()).pathname,method=route.request().method();
 let data={items:[]};
 if(path.includes('/kvstore/')){ if(method==='PUT'){settings=route.request().postDataJSON();writes.push({path,data:settings});}data=settings;}
 else if(path.endsWith('/datasets'))data={items:[]};
 else if(path.endsWith('/jobs')&&method==='POST')data={items:[{id:'qa-empty',status:'completed',stages:[]}]};
 else if(path.endsWith('/results')){await route.fulfill({status:200,contentType:'application/x-ndjson',body:'{"isFinished":true,"totalEventCount":0}\n'});return;}
 else if(path.endsWith('/groups'))data={items:[{id:'Lab',name:'Lab'}]};
 else if(path.endsWith('/routes'))data={items:[{routes:[{id:'qa-original',name:'QA Original',pipeline:'qa-pipeline',output:'qa-destination'}]}]};
 else if(path.endsWith('/pipelines'))data={items:[{id:'qa-pipeline',conf:{functions:[]}}]};
 else if(path.endsWith('/info'))data={items:[{version:'QA fixture'}]};
 else if(path.endsWith('/metrics/query'))data={results:[]};
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
const paths=['/','/optimization','/units','/investigate','/wifi','/identity','/security','/vpn','/turnstiles','/assistant','/roi','/governance','/data-quality','/settings'];
const results=[];
await page.goto('http://127.0.0.1:5173/');
for(const path of paths){
 if(path!=='/')await page.locator(`nav a[href="${path}"]`).first().click();
 await page.waitForTimeout(700);
 const text=await page.locator('main').innerText();
 if(path==='/')assert.ok(text.includes('could not be verified'),'Unresolved dataset is explicit');
 if(text.length<150) { await page.screenshot({path:`${out}/failure.png`}); console.log({text,errors}); }
 assert.ok(text.length>150,`content ${path}`);assert.ok(!text.includes('This workspace could not render'),`boundary ${path}`);
 await page.screenshot({path:`${out}/${path==='/'?'overview':path.slice(1)}-dark.png`,fullPage:true});
 results.push({path,heading:await page.locator('h1').allTextContents(),source:'local API fixtures; dataset absent'});
}
await page.getByLabel('Fortinet dataset',{exact:true}).fill('smart_fortigate');
page.on('dialog',d=>d.accept());
await page.getByRole('button',{name:'Save settings',exact:true}).click();await page.waitForTimeout(400);
assert.ok(writes.some(w=>w.data.dataset==='smart_fortigate'),'KV settings saved');
await page.locator('input[type=file]').setInputFiles({name:'inventory.csv',mimeType:'text/csv',buffer:Buffer.from('devid,srcintf,unit_id,unit_name,country\nFG-QA,port1,QA1,QA unit,Brazil')});
await page.getByText('QA unit',{exact:true}).waitFor();
await page.getByRole('button',{name:'Save settings',exact:true}).click();await page.waitForTimeout(300);
assert.equal(writes.at(-1).data.inventory.units[0].unitId,'QA1');
await page.locator('nav a[href="/roi"]').first().click();await page.waitForTimeout(300);
await page.getByLabel('Projected GB/day',{exact:true}).fill('600');
assert.ok((await page.locator('main').innerText()).includes('50.0'),'ROI recomputed');
await page.screenshot({path:`out/${out}/roi-edited.png`.replace('out/',''),fullPage:true});
await page.setViewportSize({width:768,height:900});
await page.screenshot({path:`${out}/roi-tablet.png`,fullPage:true});
await page.setViewportSize({width:1440,height:1000});
await page.evaluate(()=>window.postMessage({type:'CRIBL_APP_LAYOUT',theme:'light'},'*'));
await page.emulateMedia({colorScheme:'light'});await page.reload();await page.waitForTimeout(500);
await page.screenshot({path:`${out}/roi-light.png`,fullPage:true});
assert.deepEqual(errors,[],'No uncaught browser errors');
await fs.writeFile(`${out}/results.json`,JSON.stringify({results,errors,settingsWrites:writes.length,checks:['14 navigation routes','missing dataset states','KV persistence','CSV import','ROI recomputation','tablet render','light render']},null,2));
await browser.close();console.log(JSON.stringify({pages:results.length,errors,writes:writes.length,out}));
