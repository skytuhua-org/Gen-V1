import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {homedir} from 'node:os';
import {win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DESCRIBE_SECURED_OBJECT_PS, FILE_ADD_FILE, FILE_READ_MASK, runPowerShellJson, runPowerShellJsonAsync, securedObjectProblem, type SecuredObject} from './windows-appcontainer-approval-host.ts';

/** Install custody for windows-appcontainer-v1 (verifier design R3-1).
 *
 * A signed approval binds byte digests, but digests alone do not stop a
 * same-user swap between check and use when the files are user-writable. The
 * host therefore composes only when the launcher, confined worker entry, Node
 * runtime and the running host tree are in an administrator-owned location
 * that no non-administrator can modify:
 *  - every custody object (each bound file, its directory, the host root, the
 *    host runtime files and every folder between them and the host root) is owned by SYSTEM, Administrators or
 *    TrustedInstaller, is not a reparse point, and grants every other principal
 *    at most read/execute (an inherit-only CREATOR OWNER ACE is allowed);
 *  - every ancestor above those, up to the volume root, is trusted-owned and not a reparse
 *    point, and grants other principals at most read/execute plus creating new
 *    entries (as C:\ does for Users); never delete, delete-child, write-DAC,
 *    write-owner or write-attribute rights that would let a custody entry be
 *    renamed, replaced or re-permissioned.
 * The Gen desktop installer is per-user (NSIS perMachine:false), so every
 * packaged install under %LOCALAPPDATA% fails this check and holds
 * INSTALL_CUSTODY_UNTRUSTED. The trusted layout is an administrator-provisioned
 * copy (for example under C:\Program Files). Installer code-signing is a
 * separate, unproven supply-chain question, not a substitute for custody.
 *  - every `node_modules` folder Node could search from a custody directory or
 *    ancestor (`<dir>\node_modules` up to the volume root) and Node's global
 *    folders is either absent or meets the full custody rule: the host has
 *    optional bare imports, so a lookup that misses the host's own
 *    `node_modules` must not land in a user-created folder.
 * Not enumerated: every file inside the host tree. Files created in an
 * administrator-owned directory inherit its ACL; an administrator who adds a
 * non-admin write ACE to one file inside the tree is outside the model. */

const FILE_ADD_SUBDIRECTORY = 0x4;
const DRIVE_ABSOLUTE = /^[A-Za-z]:\\/;

/** Files of the running host that decide what is launched. */
export const HOST_RUNTIME_MODULES = [
  '../../apps/server/main.ts', '../../apps/server/host.ts', './windows-appcontainer-host-config.ts', './windows-appcontainer-backend.ts',
  './windows-appcontainer-approval-fence.ts', './windows-appcontainer-approval-host.ts', './windows-appcontainer-approval-verifier.ts',
  './windows-appcontainer-install-custody.ts', './windows-appcontainer-launcher.cs', '../../scripts/prove-windows-appcontainer-backend.ts',
].map(part => fileURLToPath(new URL(part, import.meta.url)));
export const HOST_ROOT = win32.resolve(fileURLToPath(new URL('../../', import.meta.url)));

export interface InstallCustodyInput {launcherPath: string; workerEntryPath?: string; nodePath?: string; hostRuntime: readonly string[]; hostRoot?: string; moduleGlobalFolders?: readonly string[]}
export interface InstallCustodyPlan {custody: string[]; ancestors: string[]; moduleLookup: string[]}

const key = (path: string) => path.toLowerCase();
function checkedPath(path: string): string {
  if (!DRIVE_ABSOLUTE.test(path) || win32.normalize(path) !== path || path.split('\\').includes('..')) throw new Error(`${path} is not a normalized drive-absolute path.`);
  return path.length > 3 ? path.replace(/\\+$/, '') : path;
}

/** Custody objects (files, their directories, the host root and every folder
 * inside it on the way to a host file) plus every ancestor above them. Folders
 * inside the host root get the full rule: an added `node_modules` or module
 * folder there would change what the host loads. */
export function installCustodyPlan(input: InstallCustodyInput): InstallCustodyPlan {
  const files = [input.launcherPath, input.workerEntryPath, input.nodePath, ...input.hostRuntime].filter((path): path is string => !!path).map(path => checkedPath(win32.resolve(path)));
  const custody = new Map<string, string>(), dirs = new Map<string, string>();
  for (const file of files) { custody.set(key(file), file); custody.set(key(win32.dirname(file)), win32.dirname(file)); dirs.set(key(win32.dirname(file)), win32.dirname(file)); }
  const hostRootKey = key(win32.resolve(input.hostRoot ?? HOST_ROOT));
  const inHostRoot = (path: string) => key(path) === hostRootKey || key(path).startsWith(`${hostRootKey}\\`);
  const hostTree = input.hostRuntime.some(path => inHostRoot(win32.resolve(path)));
  if (hostTree) { const root = checkedPath(win32.resolve(input.hostRoot ?? HOST_ROOT)); custody.set(key(root), root); dirs.set(key(root), root); }
  const ancestors = new Map<string, string>();
  for (const path of [...custody.values()]) {
    for (let child = path, parent = win32.dirname(path); parent !== child; child = parent, parent = win32.dirname(parent)) {
      if (hostTree && inHostRoot(parent)) { custody.set(key(parent), parent); dirs.set(key(parent), parent); }
      else ancestors.set(key(parent), parent);
    }
  }
  for (const custodyKey of custody.keys()) ancestors.delete(custodyKey);
  const moduleLookup = new Map<string, string>();
  for (const dir of [...dirs.values(), ...ancestors.values()]) { const folder = win32.join(dir, 'node_modules'); if (!custody.has(key(folder))) moduleLookup.set(key(folder), folder); }
  for (const folder of input.moduleGlobalFolders ?? []) { const path = checkedPath(win32.resolve(folder)); if (!custody.has(key(path))) moduleLookup.set(key(path), path); }
  return {custody: [...custody.values()], ancestors: [...ancestors.values()], moduleLookup: [...moduleLookup.values()]};
}

/** An ancestor may let others list, read and add entries, nothing that renames,
 * replaces or re-permissions an existing child. Inherit-only ACEs apply only to
 * new children; existing custody objects are checked with their own ACLs. */
export function ancestorProblem(object: SecuredObject): string | null {
  if (!object.exists) return `${object.path} does not exist.`;
  if (object.reparsePoint) return `${object.path} is a reparse point.`;
  const trusted = securedObjectProblem({...object, entries: []}, FILE_READ_MASK);
  if (trusted) return trusted;
  const allowed = (FILE_READ_MASK | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY) >>> 0;
  for (const entry of object.entries ?? []) {
    if (!entry.allow || entry.inheritOnly) continue;
    const only = securedObjectProblem({...object, entries: [entry]}, allowed);
    if (only) return only;
  }
  return null;
}

/** null when every object meets its rule; otherwise the first problem. */
export function installCustodyProblem(plan: InstallCustodyPlan, objects: readonly SecuredObject[]): string | null {
  const byPath = new Map(objects.map(object => [key(object.path), object]));
  for (const path of plan.custody) {
    const object = byPath.get(key(path));
    const problem = object ? securedObjectProblem(object, FILE_READ_MASK) : `${path} could not be described.`;
    if (problem) return problem;
  }
  for (const path of plan.ancestors) {
    const object = byPath.get(key(path));
    const problem = object ? ancestorProblem(object) : `${path} could not be described.`;
    if (problem) return problem;
  }
  for (const path of plan.moduleLookup) {
    const object = byPath.get(key(path));
    if (!object) return `${path} could not be described.`;
    if (!object.exists) continue;
    const problem = object.reparsePoint ? `${path} is a reparse point.` : securedObjectProblem(object, FILE_READ_MASK);
    if (problem) return `Module lookup folder ${problem}`;
  }
  return null;
}

const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;
const describeScript = (paths: readonly string[]) => `${DESCRIBE_SECURED_OBJECT_PS}
$o=@(); foreach($x in @(${paths.map(psQuote).join(',')})){ $o+=Describe $x }
ConvertTo-Json -Depth 6 -Compress -InputObject @($o)`;
const asObjects = (value: unknown) => (Array.isArray(value) ? value : [value]) as SecuredObject[];

export interface InstallCustodyIo {
  hostRuntimePaths(): readonly string[];
  /** Node's global CommonJS folders (`~/.node_modules`, `~/.node_libraries`, `<node dir>/lib/node`). */
  moduleGlobalFolders?(): readonly string[];
  describe(paths: readonly string[]): readonly SecuredObject[];
  describeAsync(paths: readonly string[]): Promise<readonly SecuredObject[]>;
  sha256Async(path: string): Promise<string>;
}
export const defaultInstallCustodyIo: InstallCustodyIo = {
  hostRuntimePaths: () => [process.execPath, ...HOST_RUNTIME_MODULES],
  moduleGlobalFolders: () => [win32.join(homedir(), '.node_modules'), win32.join(homedir(), '.node_libraries'), win32.join(win32.dirname(process.execPath), 'lib', 'node')],
  describe: paths => asObjects(runPowerShellJson(describeScript(paths))),
  describeAsync: async paths => asObjects(await runPowerShellJsonAsync(describeScript(paths))),
  sha256Async: async path => { const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer); return hash.digest('hex'); },
};

const allPaths = (plan: InstallCustodyPlan) => [...plan.custody, ...plan.ancestors, ...plan.moduleLookup];
/** Synchronous composition-time check; any failure to describe fails closed. */
export function checkInstallCustody(plan: InstallCustodyPlan, io: InstallCustodyIo): string | null {
  try { return installCustodyProblem(plan, io.describe(allPaths(plan))); } catch (cause) { return `Install custody could not be verified: ${(cause as Error).message}`.slice(0, 400); }
}

/** Launch-time / poll recheck: custody again, then the bound digests. */
export async function recheckInstallCustody(plan: InstallCustodyPlan, digests: ReadonlyMap<string, string>, io: InstallCustodyIo): Promise<string | null> {
  try {
    const problem = installCustodyProblem(plan, await io.describeAsync(allPaths(plan)));
    if (problem) return problem;
    for (const [path, sha256] of digests) if (await io.sha256Async(path) !== sha256) return `${path} no longer matches its approved digest.`;
    return null;
  } catch (cause) { return `Install custody could not be re-verified: ${(cause as Error).message}`.slice(0, 400); }
}
