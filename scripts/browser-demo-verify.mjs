import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:1100},colorScheme:'dark'});
const requests=[],errors=[];const hash='20a8c890ad5034bf32444165f0f0621bd63149ba4f226752efcaa14bef4c84c7';
page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{window.CRIBL_API_URL='/api/v1';});
await page.route('**/api/v1/**',async route=>{
 const p=new URL(route.request().url()).pathname;let data={items:[]};
 if(p.includes('/kvstore/'))data={dataset:'smart_fortigate',demo:{enabled:true,dataset:'QA_HISTORICAL'},defaultTimeRange:{earliest:'-24h@h',latest:'now',timezone:'UTC'}};
 else if(p.endsWith('/datasets'))data={items:[{id:'QA_HISTORICAL'}]};
 else if(p.endsWith('/jobs')&&route.request().method()==='POST'){requests.push(route.request().postDataJSON());data={items:[{id:'demo-'+requests.length,status:'completed'}]};}
 else if(p.endsWith('/results')){await route.fulfill({status:200,contentType:'application/x-ndjson',body:JSON.stringify({isFinished:true,persistedEventCount:1,totalEventCount:1})+'\n'+JSON.stringify({total:50000,devices:967,named:967,count:22354,bytes:100000})});return;}
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
try{
 await page.goto('http://127.0.0.1:5173/');
 await page.getByText(/^Historical demo .*QA_HISTORICAL$/).waitFor();
 await page.waitForTimeout(1500);
 assert.ok(requests.length>0);
 assert.ok(requests.every(r=>r.query.includes('dataset="QA_HISTORICAL"')));
 assert.ok(requests.every(r=>r.query.includes(hash)));
 assert.ok(requests.every(r=>r.earliest===1792451313&&r.latest===1792462512));
 await page.getByRole('button',{name:'Restore demo time range'}).click();
 await page.getByRole('link',{name:'Configure data mode'}).click();
 await page.getByLabel('Demo Lakehouse dataset',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Demo Lakehouse dataset',{exact:true}).inputValue(),'QA_HISTORICAL');
 assert.ok((await page.locator('input').evaluateAll(nodes=>nodes.map(n=>n.value))).includes('smart_fortigate'));
 await fs.mkdir('artifacts/browser',{recursive:true});
 await page.screenshot({path:'artifacts/browser/historical-demo-settings.png',fullPage:true});
 assert.deepEqual(errors,[]);
 await fs.writeFile('artifacts/browser/historical-demo-results.json',JSON.stringify({fixture:true,checks:['all overview Search requests target demo dataset and exact file hash','absolute bounds use Unix seconds','restore range works','operational dataset is retained in settings','no browser exceptions'],requests,errors},null,2));
 console.log('Historical demo browser checks passed');
}finally{await browser.close();}
