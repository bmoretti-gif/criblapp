import test from 'node:test';
import assert from 'node:assert/strict';
import {hasCurrentContract,type Materialization} from '../src/services/waf-materialized.ts';

const materialization=(view:Materialization['view'],rows:Record<string,unknown>[]):Materialization=>({
  id:'qa',provider:'cloudflare',view,state:'ready',updatedAt:Date.now(),rows,
});

test('rejects legacy fingerprint and detection snapshots',()=>{
  assert.equal(hasCurrentContract(materialization('fingerprints',[{fingerprint:'Sem fingerprint',events:79047}])),false);
  assert.equal(hasCurrentContract(materialization('detections',[{events:8098,paths:50}])),false);
});

test('accepts current WAF analytics contract',()=>{
  assert.equal(hasCurrentContract(materialization('fingerprints',[{contractVersion:'waf-ocsf-v2',fingerprint:'51c64c'}])),true);
  assert.equal(hasCurrentContract(materialization('detections',[{contractVersion:'waf-ocsf-v2',indicator:'187.45.1.20',signal:'Enumeração de endpoints'}])),true);
});
