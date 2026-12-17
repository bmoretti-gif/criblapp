import type { TurnstileSettings } from '../types';
export interface TurnstileEvent {timestamp:number|null;unitId:string|null;eventType:string|null;deviceId:string|null}
export function normalizeTurnstile(row:Record<string,unknown>,config:TurnstileSettings):TurnstileEvent {
  const text=(field:string|null)=>field&&row[field]!==null&&row[field]!==undefined?String(row[field]):null;
  const value=config.timestampField?row[config.timestampField]:row._time;
  let timestamp=typeof value==='number'?value:typeof value==='string'?(value.trim()&&Number.isFinite(Number(value))?Number(value):Date.parse(value)):NaN;
  if(Number.isFinite(timestamp)&&timestamp<1e12)timestamp*=1000;
  return {timestamp:Number.isFinite(timestamp)?timestamp:null,unitId:text(config.unitField),eventType:text(config.eventTypeField),deviceId:row.device_id?String(row.device_id):null};
}
