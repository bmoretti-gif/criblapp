import fs from 'node:fs';
const walk = dir => fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${dir}/${e.name}`):[`${dir}/${e.name}`]);
// Repair known UTF-8 text that was previously decoded as Windows-1252.
const replacements = [['â€™','’'],['â€”','—'],['â€“','–'],['Â·','·'],['PortuguÃªs','Português'],['EspaÃ±ol','Español']];
for(const p of walk('src').filter(p=>/\.(tsx?|css)$/.test(p))) {
 let s=fs.readFileSync(p,'utf8'); const before=s;
 for(const [a,b] of replacements) s=s.split(a).join(b);
 if(s!==before) fs.writeFileSync(p,s);
}
let p='src/modules/optimization/OptimizationAdvisorPage.tsx';
let s=fs.readFileSync(p,'utf8').replace('metrics.comparison.comparableWindow ?','metrics.comparison.deltaPct !== null ?');
fs.writeFileSync(p,s);
p='src/modules/executive/ExecutiveOverviewPage.tsx';s=fs.readFileSync(p,'utf8');
s=s.replace('formatBytes, formatPercent','formatBytes, formatPercent, bucketSecondsForRange');
s=s.replace('const buckets=await fetchRouteBuckets','const bucketSeconds=bucketSecondsForRange(latest-earliest);const buckets=await fetchRouteBuckets');
s=s.replace('earliest,latest,workerGroups:','earliest,latest,bucketSeconds,workerGroups:');
s=s.replace('data:computeReduction(buckets)','data:computeReduction(buckets,{expectedBuckets:Math.max(1,Math.ceil((latest-earliest)/1000/bucketSeconds))})');
fs.writeFileSync(p,s);
