import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source=JSON.parse(fs.readFileSync('package.json','utf8'));
const archive=`build/${source.name}-${source.version}.tgz`;
const entries=execFileSync('tar',['-tf',archive],{encoding:'utf8'}).trim().split(/\r?\n/);
const manifest=JSON.parse(execFileSync('tar',['-xOf',archive,'./package.json'],{encoding:'utf8'}));
const legacySchema=process.argv.includes('--compat-legacy');
assert.deepEqual(manifest.cribl,legacySchema?{type:'app'}:{type:'app',appAuthMode:'policiesOnly'});
let found=false;
for(const file of entries.filter(p=>p.endsWith('.js'))){
 const code=execFileSync('tar',['-xOf',archive,file],{encoding:'utf8',maxBuffer:10_000_000});
 assert.ok(!/\bsmart_forti\b/.test(code),`Obsolete dataset in ${file}`);
 if(code.includes('smart_fortigate'))found=true;
}
assert.ok(found,'Correct dataset must appear in distributed app');
assert.ok(entries.includes('./default/policies.yml'));
assert.equal(execFileSync('tar',['-xOf',archive,'./default/policies.yml'],{encoding:'utf8'}),fs.readFileSync('config/policies.yml','utf8'));
fs.writeFileSync('artifacts/install-compatibility.json',JSON.stringify({archive,manifest:manifest.cribl,authorization:legacySchema?'legacy; Strict not guaranteed':'policiesOnly',policies:'unchanged',dataset:'smart_fortigate',obsoleteDatasetReferences:0,serverInstallation:'not exercised; target Cribl version not yet provided'},null,2));
console.log({archive,manifest:manifest.cribl,dataset:'smart_fortigate',obsoleteDatasetReferences:0});
