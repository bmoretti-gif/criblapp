import test from 'node:test';
import assert from 'node:assert/strict';
import { installManifest } from '../scripts/package-compat.mjs';

test('installation manifest excludes scaffold metadata without relaxing authorization', () => {
  const source={name:'smartfit',version:'1.0.1',cribl:{type:'app',appAuthMode:'policiesOnly',createAppScriptVersion:'1.3.0'}};
  const packed=installManifest(source);
  assert.deepEqual(packed.cribl,{type:'app',appAuthMode:'policiesOnly'});
  assert.equal(source.cribl.createAppScriptVersion,'1.3.0');
  assert.equal(installManifest(packed).cribl.appAuthMode,'policiesOnly');
});
test('explicit legacy compatibility uses only app type and leaves source strict',()=>{
  const source={name:'smartfit',version:'1.0.2',cribl:{type:'app',appAuthMode:'policiesOnly',createAppScriptVersion:'1.3.0'}};
  const packed=installManifest(source,{legacySchema:true});
  assert.deepEqual(packed.cribl,{type:'app'});
  assert.equal(source.cribl.appAuthMode,'policiesOnly');
  assert.deepEqual(installManifest(source).cribl,{type:'app',appAuthMode:'policiesOnly'});
});
