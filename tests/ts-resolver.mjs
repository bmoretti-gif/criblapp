/**
 * ESM resolver hook that makes the app's own import specifiers work in Node.
 *
 * Vite resolves extensionless specifiers (`./kql`, `../types`); Node's ESM
 * loader does not. This hook tries `.ts`, `.tsx` and the `/index.*` forms for
 * relative specifiers, so the test suite imports the SAME source files the app
 * ships rather than a copy that can drift away from them.
 *
 * It deliberately does not set `format`: leaving it unset lets Node detect the
 * `.ts` extension itself and apply `--experimental-strip-types`.
 */
import { stat } from 'node:fs/promises';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const isFile = async (path) => {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
};

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('.') && !/\.(ts|tsx|mjs|cjs|js|json)$/.test(specifier)) {
    const base = dirname(fileURLToPath(context.parentURL));
    for (const suffix of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
      const candidate = resolvePath(base, specifier + suffix);
      if (await isFile(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
}
