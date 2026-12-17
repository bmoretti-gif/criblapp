import {chromium} from 'playwright';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({timezoneId:'America/Sao_Paulo',colorScheme:'dark',viewport:{width:1440,height:1000}});
const requests=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{window.CRIBL_API_URL='/api/v1';});
await page.route('**/api/v1/**',async route=>{
 const url=new URL(route.request().url()),p=url.pathname;let data={items:[]};
 if(p.includes('/kvstore/'))data={dataset:'smart_fortigate',defaultTimeRange:{earliest:Date.parse('2026-10-21T16:00:00-03:00'),latest:Date.parse('2026-10-21T17:00:00-03:00'),timezone:'Local'}};
 // Deliberately omit the dataset from discovery to verify that query results win.
 else if(p.endsWith('/jobs')&&route.request().method()==='POST'){
  const body=route.request().postDataJSON();requests.push(body);
  // Reproduce the target validator: ISO strings and milliseconds must fail.
  const valid=v=>typeof v==='number' ? v>1e9 && v<2e10 : v==='now'||/^[+-]\d+(ms|s|m|h|d|w)(@[a-z]+)?$/.test(v);
  if(!valid(body.earliest)||!valid(body.latest)){await route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({status:'error',message:'Invalid absoluteRelativeTime: absolute timestamps must be numeric Unix seconds'})});return;}
  data={items:[{id:'qa-time',status:'completed'}]};
 }
 else if(p.endsWith('/results')){await route.fulfill({status:200,contentType:'application/x-ndjson',body:'{"isFinished":true,"totalEventCount":1}\n{"count":12345}\n'});return;}
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
await page.goto('http://127.0.0.1:5173/settings');
await page.getByRole('button',{name:'Validate traffic search',exact:true}).waitFor();await page.waitForTimeout(300);
await page.getByRole('button',{name:'Validate traffic search',exact:true}).click();
await page.getByText('12345',{exact:true}).waitFor();
assert.equal(requests[0].earliest,Date.parse('2026-10-21T19:00:00Z')/1000);
assert.equal(requests[0].latest,Date.parse('2026-10-21T20:00:00Z')/1000);
assert.equal(requests[0].timezone,'America/Sao_Paulo');
assert.equal(requests[0].query,'dataset="smart_fortigate"\n| where tolower(type)=="traffic"\n| summarize count=count()');
await page.screenshot({path:'artifacts/browser/search-absolute-fixture.png',fullPage:true});
await page.getByText('24h',{exact:true}).first().click();await page.waitForTimeout(300);
assert.ok(requests.some(r=>r.earliest==='-24h'&&r.latest==='now'));
assert.deepEqual(errors,[]);
await fs.writeFile('artifacts/browser/search-time-results.json',JSON.stringify({requests,errors,fixture:true,checks:['absolute ms converted to numeric Unix seconds','target validator rejects ISO/milliseconds','browser IANA timezone sent','catalog omission does not block valid result','relative 24h preserved']},null,2));
await browser.close();console.log({requests:requests.length,errors});
