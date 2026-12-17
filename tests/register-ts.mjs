/**
 * Installs the `.ts` resolver hook so the suite can import the app's real
 * TypeScript sources under `node --experimental-strip-types` — no bundler, no
 * build step, no test framework.
 */
import { register } from 'node:module';

register('./ts-resolver.mjs', import.meta.url);
