import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({locale:'en-US',timezoneId:'America/New_York'});
const errors=[],requests=[];page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{window.CRIBL_API_URL='/api/v1';});
await page.route('**/api/v1/**',async route=>{
 const p=new URL(route.request().url()).pathname;let data={items:[]};
 if(p.includes('/kvstore/'))data={dataset:'smart_fortigate',defaultTimeRange:{earliest:1792612800000,latest:1792616400000,timezone:'Local'}};
 if(p.endsWith('/jobs')&&route.request().method()==='POST'){requests.push(route.request().postDataJSON());data={items:[{id:'time-picker',status:'completed'}]};}
 if(p.endsWith('/results')){await route.fulfill({status:200,contentType:'application/x-ndjson',body:'{"isFinished":true,"persistedEventCount":1,"totalEventCount":1}\n{"count":254450}\n'});return;}
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
try{
 await page.goto('http://127.0.0.1:5173/settings');
 await page.getByRole('button',{name:'Open time range picker',exact:true}).click();
 await page.getByText('24-hour time.',{exact:false}).waitFor();
 const labels=await page.getByRole('spinbutton').evaluateAll(nodes=>nodes.map(n=>({label:n.getAttribute('aria-label'),max:n.getAttribute('aria-valuemax')})));
 const hours=labels.filter(n=>n.label?.toLowerCase().startsWith('hour'));
 assert.equal(hours.length,2);assert.ok(hours.every(n=>n.max==='23'));assert.ok(!labels.some(n=>/AM\/PM/i.test(n.label??'')));
 assert.ok((await page.locator('body').innerText()).includes('America/New_York'));
 for(const bound of ['Start','End'])for(const [unit,value] of [['month','10'],['day','21'],['year','2026'],['hour',bound==='Start'?'16':'17'],['minute','00'],['second','00']]){
  const segment=page.getByRole('spinbutton',{name:new RegExp(`^${unit}, ${bound} Date`)});
  await segment.click();await segment.press('ControlOrMeta+A');await segment.pressSequentially(value);
 }
 await page.getByRole('button',{name:'Apply',exact:true}).click();
 await page.getByRole('button',{name:'Validate traffic search',exact:true}).click();
 await page.getByText('254450',{exact:true}).waitFor();
 assert.equal(requests[0].earliest,1792612800);assert.equal(requests[0].latest,1792616400);assert.equal(requests[0].timezone,'America/New_York');
 assert.deepEqual(errors,[]);
 await page.screenshot({path:'artifacts/browser/time-24hour-fixture.png',fullPage:true});
 await fs.writeFile('artifacts/browser/time-24hour-results.json',JSON.stringify({fixture:true,locale:'en-US',timezone:'America/New_York',labels,requests,errors},null,2));
 console.log('24-hour picker regression passed');
}finally{await browser.close();}
