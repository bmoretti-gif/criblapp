export function redactConfig(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactConfig);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,/password|secret|token|authorization|credential|api.?key/i.test(key)?'[REDACTED]':redactConfig(item)]));
}
export function rawPreservation(functions: Array<{id:string;disabled?:boolean;conf?:Record<string,unknown>}>): string {
  const active=functions.filter(f=>!f.disabled);
  const explicit=active.some(f=>f.id==='eval' && Array.isArray(f.conf?.remove) && (f.conf.remove as unknown[]).includes('_raw'));
  return explicit ? 'Active eval removes _raw' : 'Not verified end to end; inspect all function effects and destination serialization';
}
