import type { DataQualityFinding } from '../../types';
export function completenessFindings(row: Record<string,unknown>, query?:string): DataQualityFinding[] {
  const number=(v:unknown)=>v!==null && v!==undefined && v!=='' && Number.isFinite(Number(v)) ? Number(v) : null;
  const total=number(row.total);
  return Object.entries(row).filter(([key])=>key.startsWith('no_')).map(([key,value])=>({id:key,title:'Missing '+key.slice(3),affected:number(value),total,severity:number(value)===0?'ok':'warning',detail:'Field availability varies by event type. Missing optional fields do not necessarily indicate parsing failure.',query}));
}
