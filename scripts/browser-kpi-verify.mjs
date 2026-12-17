import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:1000}});
const jobs=new Map(),requests=[],errors=[];let missingDeviceColumn=false;
page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{window.CRIBL_API_URL='/api/v1';});
await page.route('**/api/v1/**',async route=>{
 const url=new URL(route.request().url()),p=url.pathname;let data={items:[]};
 if(p.includes('/kvstore/'))data={dataset:'smart_fortigate',defaultTimeRange:{earliest:1792620000000,latest:1792623600000,timezone:'UTC'}};
 else if(p.endsWith('/datasets'))data={items:[{id:'smart_fortigate'}]};
 else if(p.endsWith('/jobs')&&route.request().method()==='POST'){
  const body=route.request().postDataJSON();requests.push(body);const id=`kpi-${requests.length}`;jobs.set(id,body.query);data={items:[{id,status:'completed'}]};
 }else if(p.endsWith('/results')){
  const query=jobs.get(p.split('/').at(-2))??'';
  const row=query.includes('devices=dcount')?(missingDeviceColumn?{count:0}:{devices:1362,named:1362}):query.includes('summarize total=')?{total:41730000}:{count:12345};
  await route.fulfill({status:200,contentType:'application/x-ndjson',body:JSON.stringify({isFinished:true,persistedEventCount:1,totalEventCount:1,offset:0})+'\n'+JSON.stringify(row)+'\n'});return;
 }
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
try{
 await page.goto('http://127.0.0.1:5173/');
 const card=label=>page.locator('.sf-metric').filter({has:page.getByText(label,{exact:true})});
 await card('Observed firewalls').locator('.sf-metric__value').filter({hasText:'1.4'}).waitFor();
 assert.equal(await card('Observed firewalls').locator('.sf-metric__value').innerText(),'1.4K');
 for(const label of ['Observed firewalls','Fortinet events','Traffic events','UTM events']){
  await card(label).locator('.sf-metric__value').waitFor();assert.ok(!(await card(label).innerText()).includes('partial'));
 }
 assert.ok(requests.every(r=>r.earliest===1792620000&&r.latest===1792623600&&r.query.startsWith('dataset="smart_fortigate"')));
 await page.screenshot({path:'artifacts/browser/kpi-complete-fixture.png',fullPage:true});
 missingDeviceColumn=true;await page.reload();await page.getByText('Device cardinality unavailable.',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
 await fs.writeFile('artifacts/browser/kpi-results.json',JSON.stringify({fixture:true,errors,checks:['1362 devices rendered from aggregate','all executive scalar KPIs complete','missing devices column is unavailable rather than unrelated zero','exact user interval converted to seconds'],requests},null,2));
 console.log('KPI browser regression passed');
}finally{await browser.close();}
