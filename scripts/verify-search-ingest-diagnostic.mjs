import fs from 'node:fs';
import assert from 'node:assert/strict';
const path=process.argv[2];
assert.ok(path,'Pass the completed diagnostic JSON path');
const text=fs.readFileSync(path,'utf8'),r=JSON.parse(text);
assert.ok(r.completedAt,'Diagnostic must be complete');
assert.equal(r.origin,'user workstation');
assert.equal(r.checks.length,5);
assert.ok(r.checks.every(c=>c.status===200),'Baseline configuration requests must succeed');
const sources=r.checks.find(c=>c.path.endsWith('/local_search/sources')).data.items;
assert.ok(sources.every(s=>s.authTokens===undefined||s.authTokens==='[REDACTED]'),'Source credentials must be redacted');
const ports=new Set(sources.filter(s=>s.disabled!==true).map(s=>s.port).filter(Number.isInteger));
const ips=r.dns.filter(a=>a.family===4);
for(const round of [1,2]) for(const a of ips) for(const port of [443,...ports]) {
  const checks=r.network.filter(n=>n.round===round&&n.tcp.ip===a.address&&n.tcp.port===port);
  assert.equal(checks.length,1,'Each round must cover every IP and port exactly once');
  if(checks[0].tcp.ok) assert.ok(checks[0].tls,'Successful TCP must be followed by TLS');
}
assert.deepEqual(r.submissions.map(s=>s.eventCount),[0,1,5]);
assert.equal(r.submissions[0].status,400,'Empty sample must exercise validation');
for(const s of r.submissions) {
  assert.notEqual(s.state,'pending');
  if(!(s.status>=200&&s.status<300)) assert.equal(s.state,'unconfirmed','Failed calls must not be treated as absent or retried');
}
console.log('PASS: complete matrix, successful baseline, credential redaction, six-event cap, validation control and uncertain-outcome tracking');
