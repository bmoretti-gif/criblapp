import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
const files = readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.test.ts')).map(f => `tests/${f}`);
const result = spawnSync(process.execPath, ['--experimental-strip-types', '--import', './tests/register-ts.mjs', '--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
