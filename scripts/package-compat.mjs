import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Scaffold lineage belongs in the source project, not older install manifests. */
export function installManifest(manifest, { legacySchema = false } = {}) {
  const copy = structuredClone(manifest);
  if (copy.cribl) delete copy.cribl.createAppScriptVersion;
  if (legacySchema) copy.cribl = { type: 'app' };
  return copy;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  const legacySchema=args.includes('--compat-legacy');
  execFileSync(process.execPath, ['node_modules/@cribl/apps/bin/apps', 'package', ...args.filter(a=>a!=='--compat-legacy')], { stdio: 'inherit' });
  const source = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const archive = path.resolve('build', `${source.name}-${source.version}.tgz`);
  const entries = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' }).trim().split(/\r?\n/);
  if (entries.some(p => path.isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).includes('..'))) throw Error('Unsafe archive path');
  const stage = fs.mkdtempSync(path.resolve('build', 'install-manifest-'));
  execFileSync('tar', ['-xf', archive, '-C', stage]);
  const manifestPath = path.join(stage, 'package.json');
  const packed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const compatible = installManifest(packed, { legacySchema });
  if (!legacySchema && compatible.cribl?.appAuthMode !== 'policiesOnly') throw Error('Strict app authorization must be preserved');
  const policies=fs.readFileSync(path.join(stage,'default','policies.yml'));
  if (!policies.equals(fs.readFileSync('config/policies.yml'))) throw Error('Declared policies must be unchanged');
  fs.writeFileSync(manifestPath, `${JSON.stringify(compatible, null, 2)}\n`);
  if(legacySchema){
    const readme=path.join(stage,'README.md');
    fs.writeFileSync(readme,'> Installation compatibility package: `cribl.appAuthMode` is omitted for older schemas. The host uses legacy authorization; Strict enforcement is not guaranteed. Declared policies are unchanged. No deployment or permission changes were performed by the packager.\n\n'+fs.readFileSync(readme,'utf8'));
  }
  execFileSync('tar', ['-czf', archive, '-C', stage, '.']);
  const verified = JSON.parse(execFileSync('tar', ['-xOf', archive, './package.json'], { encoding: 'utf8' }));
  const expected=legacySchema ? {type:'app'} : {type:'app',appAuthMode:'policiesOnly'};
  if (JSON.stringify(verified.cribl)!==JSON.stringify(expected)) throw Error('Install manifest verification failed');
  console.log(`Compatibility package verified: ${archive}`);
  if(legacySchema) console.log('Legacy-schema artifact: Strict appAuthMode is absent. No deployment or permission changes performed.');
}
