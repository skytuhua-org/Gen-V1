import {realpathSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

/** Node arguments that load the trusted resolution preload; put them after the tsx `--import` and before the entry. */
export const TRUSTED_MODULE_PRELOAD_ARGUMENTS: readonly string[] = Object.freeze([
  '--import', new URL('./trusted-module-resolution-preload.ts', import.meta.url).href
]);

type Realpath = (path: string) => string;
const canonical: Realpath = path => realpathSync.native(path);
// Only ASCII case is folded: NTFS compares names with its own upcase table, and full Unicode folding would map
// look-alikes such as KELVIN SIGN (U+212A) onto `k` and accept a different folder.
const fold = (path: string) => process.platform === 'win32' ? path.replace(/[A-Z]/g, c => c.toLowerCase()) : path;
const withSep = (path: string) => path.endsWith(sep) ? path : path + sep;

/** Canonical real paths (with a trailing separator) under which the host may load modules: the install root and its `node_modules`. */
export function trustedModuleRoots(hostRoot: string, realpath: Realpath = canonical): string[] {
  const roots = new Set<string>();
  for (const path of [hostRoot, join(hostRoot, 'node_modules')]) {
    try { roots.add(withSep(fold(realpath(path)))); } catch { /* an absent node_modules adds no root */ }
  }
  if (!roots.size) throw new Error(`Trusted module root ${hostRoot} cannot be resolved.`);
  return [...roots];
}

/**
 * Why a resolved module must not load, or null. Every `file:` result must canonicalize to a path inside a trusted
 * root (whole path segments); anything else, including upward/global lookup folders, `<node dir>\lib\node`,
 * absolute paths and look-alike siblings, is refused. Non-file results (`node:` builtins, `data:`) pass.
 */
export function untrustedModuleProblem(specifier: string, url: string, roots: readonly string[], realpath: Realpath = canonical): string | null {
  if (!url.startsWith('file:')) return null;
  let path: string;
  try { path = realpath(fileURLToPath(url)); } catch { return `${specifier} resolved to a path that cannot be read.`; }
  const folded = fold(path);
  return roots.some(root => folded.startsWith(root)) ? null : `${specifier} resolved outside the trusted install tree (${path}).`;
}

/** Confines module resolution in this thread to the trusted install tree; refusals surface as module-not-found. */
export function installTrustedModuleResolution(hostRoot: string): void {
  const roots = trustedModuleRoots(hostRoot);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      const problem = untrustedModuleProblem(specifier, result.url, roots);
      if (!problem) return result;
      const code = context.conditions?.includes('require') ? 'MODULE_NOT_FOUND' : 'ERR_MODULE_NOT_FOUND';
      throw Object.assign(new Error(`Cannot find module '${specifier}': ${problem}`), {code});
    }
  });
}
