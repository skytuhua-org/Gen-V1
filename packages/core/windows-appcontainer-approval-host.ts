import {execFile, spawnSync} from 'node:child_process';
import {z} from 'zod';
import {lstatSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {win32} from 'node:path';
import {readFileSyncBounded} from './file-access.ts';
import {APPROVAL_ROLES, approvalKeyIdLabel, canonicalJson, hostBindingSha256, unavailableApprovalVerifierDeps, type ApprovalAnchorKey, type ApprovalRole, type ApprovalTrustAnchor, type ApprovalVerifierDeps, type HostTokenState, type LedgerResult} from './windows-appcontainer-approval-verifier.ts';

/** Windows host dependencies for the approval verifier (design r2, V2).
 *
 * - Trust anchor and revocations: read only from HKLM policy keys whose owners
 *   and DACLs admit no writer other than SYSTEM, Administrators or
 *   TrustedInstaller.
 * - Host token: refused when it is SYSTEM, holds Administrators (even
 *   deny-only), or has High/System integrity; only Medium passes.
 * - Host binding: sha256 over the machine SID and the host user SID.
 * - Ledger: an administrator-provisioned directory where the host user may
 *   only add files. Each entry is locked on creation (protected DACL with an
 *   OWNER RIGHTS read-only ACE) so the host user cannot rewrite, delete or
 *   re-permission it; entries that are not locked that way, or that are hard
 *   links, are treated as tampered and fail closed.
 * Nothing here provisions keys or policy, and every error fails closed. The
 * ledger cannot authorise anything: it only refuses. */

export const APPROVAL_POLICY_PATHS = {
  policies: String.raw`HKLM:\SOFTWARE\Policies`,
  gen: String.raw`HKLM:\SOFTWARE\Policies\Gen`,
  root: String.raw`HKLM:\SOFTWARE\Policies\Gen\M03`,
  keys: String.raw`HKLM:\SOFTWARE\Policies\Gen\M03\AppContainerApprovalKeys`,
  revocations: String.raw`HKLM:\SOFTWARE\Policies\Gen\M03\AppContainerApprovalRevocations`,
} as const;

const SYSTEM = 'S-1-5-18', ADMINISTRATORS = 'S-1-5-32-544', CREATOR_OWNER = 'S-1-3-0', OWNER_RIGHTS = 'S-1-3-4';
const TRUSTED_INSTALLER = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';
const TRUSTED = new Set([SYSTEM, ADMINISTRATORS, TRUSTED_INSTALLER]);
const GENERIC_READ = 0x80000000, GENERIC_EXECUTE = 0x20000000, SYNCHRONIZE = 0x100000;
/** KEY_READ (READ_CONTROL | QUERY_VALUE | ENUMERATE_SUB_KEYS | NOTIFY). */
export const REGISTRY_READ_MASK = (0x20019 | SYNCHRONIZE | GENERIC_READ | GENERIC_EXECUTE) >>> 0;
/** FILE_GENERIC_READ | FILE_GENERIC_EXECUTE. */
export const FILE_READ_MASK = (0x1200a9 | GENERIC_READ | GENERIC_EXECUTE) >>> 0;
/** FILE_ADD_FILE: create a file in a directory (no subdirectories, no deletes). */
export const FILE_ADD_FILE = 0x2;

export const windowsAccessRightsSchema = z.number().int().min(-0x80000000).max(0xffffffff);
const aclEntrySchema = z.strictObject({sid: z.string(), allow: z.boolean(), rights: windowsAccessRightsSchema, inheritOnly: z.boolean(), objectInherit: z.boolean()});
type AclEntry = z.infer<typeof aclEntrySchema>;
const securedObjectSchema = z.strictObject({path: z.string(), exists: z.boolean(), ownerSid: z.string().nullable().optional(), protected: z.boolean().optional(), reparsePoint: z.boolean().optional(), entries: z.array(aclEntrySchema).optional()});
export interface SecuredObject {path: string; exists: boolean; ownerSid?: string | null; protected?: boolean; reparsePoint?: boolean; entries?: AclEntry[]}
function checkedPowerShellJson<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`${label} JSON shape is invalid.`);
  return parsed.data;
}

/** Returns a problem, or null when only trusted principals can modify the object.
 * `extraThisObject` is extra rights untrusted principals may hold on the object
 * itself (never via inheritable ACEs). */
export function securedObjectProblem(object: SecuredObject, readMask: number, extraThisObject = 0, allowCreatorOwner = true): string | null {
  if (!object.exists) return `${object.path} does not exist.`;
  if (object.reparsePoint) return `${object.path} is a reparse point.`;
  if (!object.ownerSid || !TRUSTED.has(object.ownerSid)) return `${object.path} is not owned by SYSTEM, Administrators or TrustedInstaller.`;
  for (const entry of object.entries ?? []) {
    if (!entry.allow || TRUSTED.has(entry.sid)) continue;
    if (entry.sid === CREATOR_OWNER && allowCreatorOwner && entry.inheritOnly) continue;
    if (entry.sid === CREATOR_OWNER && !allowCreatorOwner) return `${object.path} has a CREATOR OWNER ACE.`;
    const allowed = readMask | (!entry.inheritOnly && !entry.objectInherit ? extraThisObject : 0);
    if (((entry.rights >>> 0) & ~allowed) >>> 0) return `${object.path} grants ${entry.sid} rights beyond read.`;
  }
  return null;
}

/** A ledger entry must carry a protected DACL with OWNER RIGHTS read-only (so its
 * creator loses implicit WRITE_DAC) and no non-trusted writer. */
export function ledgerEntryProblem(object: SecuredObject): string | null {
  if (!object.exists) return `${object.path} does not exist.`;
  if (object.reparsePoint) return `${object.path} is a reparse point.`;
  if (object.protected !== true) return `${object.path} does not have a protected DACL.`;
  const entries = object.entries ?? [];
  if (!entries.some(entry => entry.allow && entry.sid === OWNER_RIGHTS)) return `${object.path} lacks the OWNER RIGHTS read-only ACE.`;
  for (const entry of entries) {
    if (!entry.allow || TRUSTED.has(entry.sid)) continue;
    if (entry.sid === CREATOR_OWNER || ((entry.rights >>> 0) & ~FILE_READ_MASK) >>> 0) return `${object.path} grants ${entry.sid} rights beyond read.`;
  }
  return null;
}

/** Fixed system locations: never derived from the user-controlled environment
 * (SystemRoot, ProgramData, PATH, PSModulePath). A non-standard Windows
 * directory fails closed because the tools are not found. */
export const WINDOWS_DIR = win32.join('C:', win32.sep, 'Windows');
const systemTool = (...parts: string[]) => win32.join(WINDOWS_DIR, 'System32', ...parts);
/** Minimal fixed child environment for system tools. */
export function systemToolEnv(): NodeJS.ProcessEnv {
  const system32 = win32.join(WINDOWS_DIR, 'System32');
  return {SystemRoot: WINDOWS_DIR, windir: WINDOWS_DIR, SystemDrive: 'C:', ComSpec: win32.join(system32, 'cmd.exe'), PATH: system32, PATHEXT: '.COM;.EXE', PSModulePath: win32.join(system32, 'WindowsPowerShell', 'v1.0', 'Modules'), TEMP: tmpdir(), TMP: tmpdir()};
}

/** Runs a PowerShell script (Windows PowerShell 5.1 in System32) that writes one JSON document. */
const powerShellArgs = (script: string) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${script}`, 'utf16le').toString('base64')];
const POWERSHELL = () => systemTool('WindowsPowerShell', 'v1.0', 'powershell.exe');
// PowerShell startup can be delayed well beyond 30s on a heavily parallel Windows host.
export const WINDOWS_POWERSHELL_TIMEOUT_MS = 120_000;
export function runPowerShellJson(script: string): unknown {
  const result = spawnSync(POWERSHELL(), powerShellArgs(script), {encoding: 'utf8', windowsHide: true, env: systemToolEnv(), timeout: WINDOWS_POWERSHELL_TIMEOUT_MS});
  if (result.status !== 0 || !result.stdout.trim()) throw new Error(`PowerShell query failed (${result.status ?? result.error?.message ?? "no status"}): ${(result.stderr ?? "").trim().replace(/_x000D__x000A_/g, " ").replace(/<[^>]*>/g, " ").slice(-400) ?? ""}`);
  return JSON.parse(result.stdout);
}
/** Same query without blocking the event loop (used by the live revocation fence). */
export function runPowerShellJsonAsync(script: string, timeoutMs = WINDOWS_POWERSHELL_TIMEOUT_MS): Promise<unknown> {
  return new Promise((accept, reject) => {
    execFile(POWERSHELL(), powerShellArgs(script), {encoding: 'utf8', windowsHide: true, env: systemToolEnv(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024}, (error, stdout) => {
      if (error || !stdout.trim()) { reject(new Error(`PowerShell query failed: ${error?.message ?? 'no output'}`.slice(0, 400))); return; }
      try { accept(JSON.parse(stdout)); } catch (cause) { reject(cause as Error); }
    });
  });
}

const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;
/** PowerShell function that describes the owner, protection, reparse state and
 * SID-form DACL of a registry key or file-system path. */
export const DESCRIBE_SECURED_OBJECT_PS = `function Describe($p){
  if(-not (Test-Path -LiteralPath $p)){ return @{path=$p;exists=$false} }
  $i=Get-Item -LiteralPath $p -Force; $a=$i.GetAccessControl(); $rp=$false
  if($i.PSProvider.Name -eq 'FileSystem'){ $rp=[bool]($i.Attributes -band [IO.FileAttributes]::ReparsePoint) }
  $e=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object {
    $r=if($_ -is [Security.AccessControl.RegistryAccessRule]){[int64]$_.RegistryRights.value__}else{[int64]$_.FileSystemRights.value__}
    @{sid=$_.IdentityReference.Value;allow=($_.AccessControlType -eq 'Allow');rights=$r;inheritOnly=(([int]$_.PropagationFlags -band 2) -ne 0);objectInherit=(([int]$_.InheritanceFlags -band 2) -ne 0)} })
  @{path=$p;exists=$true;ownerSid=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;protected=$a.AreAccessRulesProtected;reparsePoint=$rp;entries=$e}
}`;

/** Raw HKLM snapshot. Kinds are RegistryValueKind names. */
export interface TrustAnchorSnapshot {
  objects: SecuredObject[];
  keys: {id: string; role: string | null; roleKind: string | null; publicKey: string | null; publicKeyKind: string | null}[];
  revocations: {statementIds: string[] | null; statementIdsKind: string | null; keyIds: string[] | null; keyIdsKind: string | null; minimumEpoch?: number | null; minimumEpochKind?: string | null} | null;
}
const trustAnchorSnapshotSchema = z.strictObject({
  objects: z.array(securedObjectSchema),
  keys: z.array(z.strictObject({id: z.string(), role: z.string().nullable(), roleKind: z.string().nullable(), publicKey: z.string().nullable(), publicKeyKind: z.string().nullable()})),
  revocations: z.strictObject({
    statementIds: z.array(z.string()).nullable(), statementIdsKind: z.string().nullable(),
    keyIds: z.array(z.string()).nullable(), keyIdsKind: z.string().nullable(),
    minimumEpoch: z.number().nullable().optional(), minimumEpochKind: z.string().nullable().optional(),
  }).nullable(),
});

function trustAnchorSnapshotScript(): string {
  const p = APPROVAL_POLICY_PATHS;
  return `${DESCRIBE_SECURED_OBJECT_PS}
$o=@(); foreach($x in @(${[p.policies, p.gen, p.root, p.keys, p.revocations].map(psQuote).join(',')})){ $o+=Describe $x }
function Kind($k,$n){ if($k.GetValueNames() -contains $n){ $k.GetValueKind($n).ToString() } else { $null } }
$keys=@(); if(Test-Path -LiteralPath ${psQuote(p.keys)}){ foreach($c in @(Get-ChildItem -LiteralPath ${psQuote(p.keys)})){
  $cp=${psQuote(p.keys + win32.sep)}+$c.PSChildName; $o+=Describe $cp; $k=Get-Item -LiteralPath $cp
  $keys+=@{id=$c.PSChildName;role=$k.GetValue('Role');roleKind=(Kind $k 'Role');publicKey=$k.GetValue('PublicKey');publicKeyKind=(Kind $k 'PublicKey')} } }
$rev=$null; if(Test-Path -LiteralPath ${psQuote(p.revocations)}){ $k=Get-Item -LiteralPath ${psQuote(p.revocations)}
  $rev=@{statementIds=@($k.GetValue('StatementIds'));statementIdsKind=(Kind $k 'StatementIds');keyIds=@($k.GetValue('KeyIds'));keyIdsKind=(Kind $k 'KeyIds');minimumEpoch=$k.GetValue('MinimumEpoch');minimumEpochKind=(Kind $k 'MinimumEpoch')} }
ConvertTo-Json -Depth 8 -Compress @{objects=$o;keys=$keys;revocations=$rev}`;
}
const readTrustAnchorSnapshot = (): TrustAnchorSnapshot => checkedPowerShellJson(trustAnchorSnapshotSchema, runPowerShellJson(trustAnchorSnapshotScript()), 'Trust-anchor snapshot');
const readTrustAnchorSnapshotAsync = async (): Promise<TrustAnchorSnapshot> => checkedPowerShellJson(trustAnchorSnapshotSchema, await runPowerShellJsonAsync(trustAnchorSnapshotScript(), 30_000), 'Trust-anchor snapshot');

const STATEMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PUBLIC_KEY = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;

/** Evaluates an HKLM snapshot: every object must be admin/SYSTEM-owned with no
 * non-trusted writer, values must have exact kinds, and revocations must exist
 * (an empty REG_MULTI_SZ is the explicit "nothing revoked") with a REG_DWORD
 * MinimumEpoch rollback floor. */
export function evaluateTrustAnchorSnapshot(snapshot: TrustAnchorSnapshot): ApprovalTrustAnchor {
  const unavailable = (reason: string): ApprovalTrustAnchor => ({status: 'UNAVAILABLE', reason});
  for (const object of snapshot.objects) {
    const problem = securedObjectProblem(object, REGISTRY_READ_MASK);
    if (problem) return unavailable(`Trust anchor policy rejected: ${problem}`);
  }
  const keys: ApprovalAnchorKey[] = [];
  for (const key of snapshot.keys) {
    if (!approvalKeyIdLabel.safeParse(key.id).success) return unavailable(`Trust anchor key id ${JSON.stringify(key.id)} is malformed.`);
    if (key.roleKind !== 'String' || key.publicKeyKind !== 'String' || !APPROVAL_ROLES.includes(key.role as ApprovalRole) || !PUBLIC_KEY.test(key.publicKey ?? '')) return unavailable(`Trust anchor key ${key.id} must have REG_SZ Role (securityReview or operatorSourceLock) and REG_SZ PublicKey (64 lowercase hex).`);
    keys.push({keyId: key.id, role: key.role as ApprovalRole, publicKeyHex: key.publicKey!});
  }
  if (keys.length === 0) return unavailable('No trust anchor keys are provisioned.');
  const rev = snapshot.revocations;
  if (!rev || rev.statementIdsKind !== 'MultiString' || rev.keyIdsKind !== 'MultiString') return unavailable('The revocation key must exist with REG_MULTI_SZ StatementIds and KeyIds (empty is allowed).');
  const statementIds = (rev.statementIds ?? []).filter(value => value !== null && value !== '');
  const keyIds = (rev.keyIds ?? []).filter(value => value !== null && value !== '');
  if (!statementIds.every(value => STATEMENT_ID.test(value))) return unavailable('A revoked statement id is malformed.');
  if (!keyIds.every(value => approvalKeyIdLabel.safeParse(value).success || FINGERPRINT.test(value))) return unavailable('A revoked key id is malformed.');
  if (rev.minimumEpochKind !== 'DWord' || !Number.isSafeInteger(rev.minimumEpoch) || (rev.minimumEpoch as number) < 1) return unavailable('The revocation key must have a REG_DWORD MinimumEpoch of at least 1.');
  return {status: 'AVAILABLE', keys, revokedStatementIds: statementIds, revokedKeyIds: keyIds, minimumEpoch: rev.minimumEpoch as number};
}

/** Splits one whoami CSV line ("a","b",...). */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  for (const match of line.matchAll(/"((?:[^"]|"")*)"/g)) fields.push(match[1]!.replace(/""/g, '"'));
  return fields;
}

export interface TokenGroup {sid: string; attributes: string}
/** Refuses SYSTEM, any Administrators/admin-account/domain-admin group
 * (including deny-only), and High or System integrity. Only Medium passes. */
/** Operator groups that confer administrator-equivalent capability. */
const PRIVILEGED_GROUP_SIDS = new Set([ADMINISTRATORS, 'S-1-5-114', 'S-1-5-32-548', 'S-1-5-32-549', 'S-1-5-32-550', 'S-1-5-32-551']);
/** Privileges that defeat file/registry DACLs or token isolation; present (even disabled) means PRIVILEGED. */
const DANGEROUS_PRIVILEGES = new Set(['SeAssignPrimaryTokenPrivilege', 'SeBackupPrivilege', 'SeCreateTokenPrivilege', 'SeDebugPrivilege', 'SeImpersonatePrivilege', 'SeLoadDriverPrivilege', 'SeManageVolumePrivilege', 'SeRelabelPrivilege', 'SeRestorePrivilege', 'SeSecurityPrivilege', 'SeSystemEnvironmentPrivilege', 'SeTakeOwnershipPrivilege', 'SeTcbPrivilege']);
export function evaluateHostToken(userSid: string, groups: readonly TokenGroup[], privileges: readonly string[]): HostTokenState {
  if (!/^S-1-[0-9-]+$/.test(userSid)) return {status: 'UNKNOWN', reason: 'The host user SID could not be read.'};
  if (userSid === SYSTEM) return {status: 'PRIVILEGED', reason: 'The host runs as SYSTEM.'};
  const admin = groups.find(group => PRIVILEGED_GROUP_SIDS.has(group.sid) || /^S-1-5-21-[0-9-]+-(?:512|519)$/.test(group.sid));
  if (admin) return {status: 'PRIVILEGED', reason: `The host token holds administrator group ${admin.sid} (${admin.attributes || 'no attributes'}).`};
  const privilege = privileges.find(name => DANGEROUS_PRIVILEGES.has(name));
  if (privilege) return {status: 'PRIVILEGED', reason: `The host token holds ${privilege}.`};
  const labels = groups.filter(group => group.sid.startsWith('S-1-16-'));
  if (labels.length !== 1) return {status: 'UNKNOWN', reason: 'The host token integrity level could not be read.'};
  const level = Number(labels[0]!.sid.slice('S-1-16-'.length));
  if (level >= 12288) return {status: 'PRIVILEGED', reason: `The host token has integrity S-1-16-${level} (High or above).`};
  if (level !== 8192) return {status: 'UNKNOWN', reason: `The host token integrity S-1-16-${level} is not Medium.`};
  return {status: 'UNPRIVILEGED'};
}

function whoami(...args: string[]): string[][] {
  const result = spawnSync(systemTool('whoami.exe'), [...args, '/fo', 'csv', '/nh'], {encoding: 'utf8', windowsHide: true, env: systemToolEnv(), timeout: 10_000});
  if (result.status !== 0) throw new Error('whoami failed.');
  return result.stdout.split(/\r?\n/).filter(line => line.trim()).map(parseCsvLine);
}

function inspectWindowsHostToken(): HostTokenState {
  try {
    const user = whoami('/user')[0]?.[1] ?? '';
    const groups = whoami('/groups').map(row => ({sid: row[2] ?? '', attributes: row[3] ?? ''}));
    const privileges = whoami('/priv').map(row => row[0] ?? '');
    if (privileges.length === 0) return {status: 'UNKNOWN', reason: 'The host token privileges could not be read.'};
    return evaluateHostToken(user, groups, privileges);
  } catch (cause) { return {status: 'UNKNOWN', reason: `Host token inspection failed: ${(cause as Error).message}`}; }
}

const MACHINE_SID = /^S-1-5-21-[0-9]+-[0-9]+-[0-9]+$/;
/** sha256 over the local machine SID (account domain of the built-in RID-500
 * account) and the host user SID, or null. */
export function windowsHostBinding(): string | null {
  try {
    const user = whoami('/user')[0]?.[1] ?? '';
    const machine = checkedPowerShellJson(z.strictObject({sid: z.string().optional()}), runPowerShellJson(`ConvertTo-Json -Compress @{sid=[string](Get-LocalUser | Where-Object { $_.SID.Value -match '-500$' } | Select-Object -First 1).SID.AccountDomainSid.Value}`), 'Host-binding');
    if (!MACHINE_SID.test(machine.sid ?? '') || !/^S-1-[0-9-]+$/.test(user)) return null;
    return hostBindingSha256(machine.sid!, user);
  } catch { return null; }
}

export function readWindowsTrustAnchor(): ApprovalTrustAnchor {
  try { return evaluateTrustAnchorSnapshot(readTrustAnchorSnapshot()); }
  catch (cause) { return {status: 'UNAVAILABLE', reason: `HKLM trust anchor could not be read: ${(cause as Error).message}`}; }
}
/** Non-blocking variant for the live revocation fence; off Windows it is UNAVAILABLE. */
export async function readWindowsTrustAnchorAsync(platform: NodeJS.Platform = process.platform): Promise<ApprovalTrustAnchor> {
  if (platform !== 'win32') return {status: 'UNAVAILABLE', reason: 'The HKLM trust anchor exists only on Windows.'};
  try { return evaluateTrustAnchorSnapshot(await readTrustAnchorSnapshotAsync()); }
  catch (cause) { return {status: 'UNAVAILABLE', reason: `HKLM trust anchor could not be read: ${(cause as Error).message}`}; }
}

export const defaultApprovalLedgerDir = () => win32.join('C:', win32.sep, 'ProgramData', 'Gen', 'M03', 'approval-ledger');

function describe(paths: readonly string[]): SecuredObject[] {
  return checkedPowerShellJson(z.strictObject({objects: z.array(securedObjectSchema)}), runPowerShellJson(`${DESCRIBE_SECURED_OBJECT_PS}
$o=@(); foreach($x in @(${paths.map(psQuote).join(',')})){ $o+=Describe $x }; ConvertTo-Json -Depth 6 -Compress @{objects=$o}`), 'Secured-object').objects;
}

/** Least-privileged ledger without a service. The administrator provisions
 * `dir` (and its two parents) owned by SYSTEM/Administrators with inheritance
 * removed, granting the host user only read and FILE_ADD_FILE on the directory
 * and read on files. The host creates `<statementId>.json` exclusively, then
 * locks it with a protected DACL (SYSTEM/Administrators full, Authenticated
 * Users and OWNER RIGHTS read). OWNER RIGHTS removes the creator's implicit
 * WRITE_DAC, so the host user cannot rewrite, delete, re-permission or take
 * ownership of an entry. */
export function createWindowsApprovalLedger(dir: string = defaultApprovalLedgerDir()): NonNullable<ApprovalVerifierDeps['recordStatement']> {
  return (statementId, hostBinding, configurationSha256): LedgerResult => {
    const unavailable = (reason: string): LedgerResult => ({status: 'UNAVAILABLE', reason});
    try {
      if (!STATEMENT_ID.test(statementId) || !win32.isAbsolute(dir)) return unavailable('Ledger input is malformed.');
      const parent = win32.dirname(dir), grandparent = win32.dirname(parent);
      const [gen, m03, ledger] = describe([grandparent, parent, dir]);
      const problem = securedObjectProblem(gen!, FILE_READ_MASK) ?? securedObjectProblem(m03!, FILE_READ_MASK) ?? securedObjectProblem(ledger!, FILE_READ_MASK, FILE_ADD_FILE, false);
      if (problem) return unavailable(`Ledger directory policy rejected: ${problem}`);
      const entry = win32.join(dir, `${statementId}.json`);
      const content = canonicalJson({configurationSha256, hostBinding, statementId});
      let created = false;
      try { writeFileSync(entry, content, {flag: 'wx'}); created = true; }
      catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') return unavailable(`Ledger entry could not be created: ${(cause as Error).message}`); }
      if (created) {
        const lock = spawnSync(systemTool('icacls.exe'), [entry, '/inheritance:r', '/grant:r', `*${SYSTEM}:F`, `*${ADMINISTRATORS}:F`, '*S-1-5-11:R', `*${OWNER_RIGHTS}:R`], {encoding: 'utf8', windowsHide: true, env: systemToolEnv(), timeout: 10_000});
        if (lock.status !== 0) return unavailable('The new ledger entry could not be locked.');
      }
      const stat = lstatSync(entry);
      if (!stat.isFile() || stat.nlink !== 1) return unavailable('The ledger entry is not a single-link regular file.');
      const entryProblem = ledgerEntryProblem(describe([entry])[0]!);
      if (entryProblem) return unavailable(`Ledger entry rejected as tampered: ${entryProblem}`);
      if (stat.size !== Buffer.byteLength(content, 'utf8')) return {status: 'REPLAY'};
      return readFileSyncBounded(entry, Buffer.byteLength(content, 'utf8')).toString('utf8') === content ? {status: 'ACCEPTED'} : {status: 'REPLAY'};
    } catch (cause) { return unavailable(`Ledger failed: ${(cause as Error).message}`); }
  };
}

/** The real Windows dependencies. On other platforms every dependency refuses. */
export function createWindowsApprovalVerifierDeps(options: {ledgerDir?: string; platform?: NodeJS.Platform} = {}): ApprovalVerifierDeps {
  if ((options.platform ?? process.platform) !== 'win32') return unavailableApprovalVerifierDeps;
  return {readTrustAnchor: readWindowsTrustAnchor, inspectHostToken: inspectWindowsHostToken, hostBinding: windowsHostBinding, recordStatement: createWindowsApprovalLedger(options.ledgerDir), now: () => new Date()};
}
