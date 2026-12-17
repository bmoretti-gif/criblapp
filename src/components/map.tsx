import * as echarts from 'echarts';
import { Button } from '@capra/core';
import world from '../assets/world.geojson?raw';
import type { GeoMapProps } from './contracts';
import { ChartFrame } from './charts';
import { choroplethRange, tooltipDefaults, tooltipFormatter } from '../design-system/charts';
import { useHostTheme } from '../app/providers';
import { formatCompact } from '../utils/format';

const geography=JSON.parse(world);
// Natural Earth names are public geography, never customer-location enrichment.
for(const feature of geography.features) feature.properties.name=feature.properties.ADMIN;
echarts.registerMap('smartfit-world',geography);
export function GeoMap({markers,regions,height=460,selectedId,onMarkerClick,onRegionClick,unmappedCount=0,onUnmappedClick,valueFormatter=formatCompact,ariaLabel}:GeoMapProps) {
 const mode=useHostTheme();const [low,high]=choroplethRange(mode);const valid=markers.filter(m=>Number.isFinite(m.latitude)&&Number.isFinite(m.longitude)&&Math.abs(m.latitude)<=90&&Math.abs(m.longitude)<=180);
 return <div className="sf-stack-sm"><ChartFrame height={height} ariaLabel={ariaLabel} option={{tooltip:{...tooltipDefaults(mode,'item'),formatter:tooltipFormatter({valueFormatter})},geo:{map:'smartfit-world',roam:true,center:[-65,-14],zoom:2.2,scaleLimit:{min:1,max:15},itemStyle:{areaColor:low,borderColor:high,borderWidth:.5},emphasis:{label:{show:true},itemStyle:{areaColor:high}},silent:false},visualMap:regions.length?{min:0,max:Math.max(...regions.map(r=>r.value),1),inRange:{color:[low,high]},seriesIndex:0,calculable:true,left:0,bottom:0}:undefined,series:[{name:'Observed regional telemetry',type:'map',map:'smartfit-world',geoIndex:0,data:regions.map(r=>({name:r.name,value:r.value}))},{name:'Mapped units',type:'scatter',coordinateSystem:'geo',symbolSize:(_v:unknown,p:{data?:{id?:string}})=>p.data?.id===selectedId?18:11,itemStyle:{color:high},data:valid.map(m=>({id:m.id,name:m.label,value:[m.longitude,m.latitude,m.value]}))}]}} dataTable={{columns:['Location','Latitude','Longitude','Observed value'],rows:valid.map(m=>[m.label,m.latitude,m.longitude,valueFormatter(m.value)])}} onDataPointClick={p=>{const marker=valid.find(m=>m.label===p.name);if(marker)onMarkerClick?.(marker.id);else onRegionClick?.(p.name);}}/><p className="sf-muted">Natural Earth geography · Only imported coordinates create unit markers. Drag to pan; scroll to zoom.</p>{unmappedCount>0 && <div className="sf-row"><span>{unmappedCount} devices lack verified unit coordinates.</span>{onUnmappedClick && <Button size="sm" onClick={onUnmappedClick}>View unmapped devices</Button>}</div>}{onMarkerClick && valid.length>0 && <details><summary>Select a mapped location</summary><div className="sf-stack-sm">{valid.map(m=><Button size="sm" key={m.id} onClick={()=>onMarkerClick(m.id)}>{m.label}</Button>)}</div></details>}{onRegionClick && regions.length>0 && <details><summary>Select a region</summary><div className="sf-row">{regions.map(r=><Button size="sm" key={r.name} onClick={()=>onRegionClick(r.name)}>{r.name}</Button>)}</div></details>}</div>;
}
