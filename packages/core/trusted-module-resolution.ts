import {realpathSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {isAbsolute, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const PACKAGE_FOLDERS = new Set(['node_modules', '.node_modules', '.node_libraries']);
const fold = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
const isBare = (specifier: string) =>
  !specifier.startsWith('.') && !specifier.startsWith('#') && !specifier.includes(':') && !isAbsolute(specifier);

/** Real paths (with a trailing separator) under which the host may load modules: the install root and its `node_modules`. */
export function trustedModuleRoots(hostRoot: string, realpath: (path: string) => string = realpathSync): string[] {
  const roots = new Set<string>();
  for (const path of [hostRoot, join(hostRoot, 'node_modules')]) {
    let real: string;
    try { real = resolve(fold(realpath(path))); } catch { continue; /* an absent node_modules adds no root */ }
    roots.add(real.endsWith(sep) ? real : real + sep);
  }
  if (!roots.size) throw new Error(`Trusted module root ${hostRoot} cannot be resolved.`);
  return [...roots];
}

/**
 * Why a resolved module must not load, or null. Outside the trusted roots, a bare specifier or any file inside a
 * package folder (`node_modules`, `.node_modules`, `.node_libraries`) is refused, which covers upward and global
 * Node lookup folders and absolute paths built from `require.resolve.paths()`.
 */
export function untrustedModuleProblem(
  specifier: string, url: string, roots: readonly string[], realpath: (path: string) => string = realpathSync
): string | null {
  if (!url.startsWith('file:')) return null;
  let path: string;
  try { path = realpath(fileURLToPath(url)); } catch { return `${specifier} resolved to a path that cannot be read.`; }
  const folded = fold(path);
  if (roots.some(root => folded.startsWith(root))) return null;
  if (isBare(specifier) || folded.split(sep).some(part => PACKAGE_FOLDERS.has(part))) {
    return `${specifier} resolved outside the trusted install tree (${path}).`;
  }
  return null;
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
