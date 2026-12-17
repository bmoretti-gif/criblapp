import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:1100},colorScheme:'dark'});
const jobs=new Map(),requests=[],errors=[];
page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{window.CRIBL_API_URL='/api/v1';});
await page.route('**/api/v1/**',async route=>{
 const p=new URL(route.request().url()).pathname;let data={items:[]};
 if(p.includes('/kvstore/'))data={dataset:'smart_fortigate',defaultTimeRange:{earliest:1792515600000,latest:1792519200000,timezone:'UTC'}};
 else if(p.endsWith('/datasets'))data={items:[{id:'smart_fortigate'}]};
 else if(p.endsWith('/jobs')&&route.request().method()==='POST'){const body=route.request().postDataJSON();requests.push(body);const id=`wifi-${requests.length}`;jobs.set(id,body.query);data={items:[{id,status:'completed'}]};}
 else if(p.endsWith('/results')){
  const query=jobs.get(p.split('/').at(-2))??'';
  // Aggregate fixture represents wireless events with ap present and no apname.
  const rows=/by ap\n/.test(query)?[{ap:'QA-AP-A',count:9},{ap:'QA-AP-B',count:5}]:query.includes('by ssid')?[{ssid:'QA-SSID',count:14}]:query.includes('timestats')?[{_time:1792515600,action:'probe-req-low-rssi',count:14}]:[{action:'probe-req-low-rssi',devid:'QA-FG',count:14}];
  await route.fulfill({status:200,contentType:'application/x-ndjson',body:[{isFinished:true,persistedEventCount:rows.length,totalEventCount:rows.length},...rows].map(r=>JSON.stringify(r)).join('\n')});return;
 }
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
try{
 await page.goto('http://127.0.0.1:5173/wifi');
 for(const label of ['AP event volume (ap)','Low-RSSI events by AP (ap)']){
  const chart=page.getByRole('group',{name:label,exact:true});await chart.waitFor();
  assert.ok((await chart.innerText()).includes('QA-AP-A'));assert.ok((await chart.innerText()).includes('QA-AP-B'));
  assert.deepEqual(await chart.locator('strong').allTextContents(),['9','5']);
 }
 const apQueries=requests.filter(r=>/by ap\n/.test(r.query));assert.equal(apQueries.length,2);assert.ok(requests.every(r=>!r.query.includes('apname')));
 assert.deepEqual(errors,[]);
 await page.screenshot({path:'artifacts/browser/wifi-ap-fixture.png',fullPage:true});
 await fs.writeFile('artifacts/browser/wifi-ap-results.json',JSON.stringify({fixture:true,checks:['AP volume and low-RSSI charts render identifiers from ap without apname','both queries group by ap'],requests,errors},null,2));
 console.log('Wi-Fi ap regression passed');
}finally{await browser.close();}
