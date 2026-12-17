import fs from 'node:fs';
import readline from 'node:readline';
import assert from 'node:assert/strict';
const source=readline.createInterface({input:fs.createReadStream('C:/Users/BrunnoMoretti/Downloads/results_20261022_171740.ndjson'),crlfDelay:Infinity})[Symbol.asyncIterator]();
let n=0;
for await(const line of readline.createInterface({input:fs.createReadStream('artifacts/lakehouse-demo/smartfit-demo-normalized.ndjson'),crlfDelay:Infinity})){
 const original=JSON.parse((await source.next()).value),event=JSON.parse(line);n++;
 assert.equal(event._raw,original._raw);assert.equal(typeof event._time,'number');assert.ok(Number.isFinite(event._time));
 assert.ok(['traffic','utm','event'].includes(event.type));assert.ok(event.devid&&event.devname);assert.equal(event.sf_import_line,n);
}
assert.equal(n,50000);assert.equal((await source.next()).done,true);
fs.writeFileSync('artifacts/lakehouse-demo/integrity-validation.json',JSON.stringify({passed:true,events:n,checks:['all original _raw strings preserved exactly','numeric epoch-second timestamps','clean Fortinet categories and identifiers','one-to-one source line provenance']},null,2));
console.log('All 50000 normalized rows passed integrity validation');
