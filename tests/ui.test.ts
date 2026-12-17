import test from 'node:test';
import assert from 'node:assert/strict';
import { tooltipFormatter } from '../src/design-system/charts.ts';
import { chartAnimation } from '../src/design-system/motion.ts';

test('chart tooltips escape telemetry labels and unknown numeric values',()=>{
 const render=tooltipFormatter({});
 const html=render({name:'<script>alert(1)</script>',seriesName:'" onmouseover="alert(1)',value:Number.NaN});
 assert.ok(!html.includes('<script>'));
 assert.ok(html.includes('&lt;script&gt;'));
 assert.ok(html.includes('&quot;'));
 assert.ok(html.includes('—'));
 assert.ok(!html.includes('NaN'));
});
test('time-series tooltips display measured value rather than epoch',()=>{
 const html=tooltipFormatter({valueFormatter:v=>`${v} B`})({seriesName:'Bytes In',value:[1_700_000_000_000,4096]});
 assert.ok(html.includes('4096 B'));
 assert.ok(!html.includes('1700000000000 B'));
});
test('reduced-motion chart defaults disable animated transitions',()=>{
 assert.equal(chartAnimation(true).animation,false);
 assert.equal(chartAnimation(false).animation,true);
});
test('geographic tooltips display observed measure rather than latitude',()=>{
 const html=tooltipFormatter({})({name:'Verified inventory unit',value:[-46.6,-23.5,250]});
 assert.ok(html.includes('250'));
 assert.ok(!html.includes('-23.5'));
});
