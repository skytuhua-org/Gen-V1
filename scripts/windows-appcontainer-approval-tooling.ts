import {createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify, type KeyObject} from 'node:crypto';
import {existsSync, lstatSync, readFileSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve, win32} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {z} from 'zod';
import {Sha256Hex} from '../packages/contracts/hashing.ts';
import {APPROVAL_MAX_VALIDITY_MS, APPROVAL_ROLES, DEFAULT_APPROVAL_ROLE_KEY_IDS, approvalConfigurationSha256, approvalKeyId, approvalKeyIdLabel, approvalRecordSchema, approvalSignedBytes, approvalStatementSchema, canonicalJson, hostBindingSha256, parseCanonicalJson, verifyWindowsAppContainerApproval, type ApprovalAnchorKey, type ApprovalRecord, type ApprovalRole, type ApprovalStatement, type ApprovalTrustAnchor, type ApprovalVerification, type ApprovalVerifierInput} from '../packages/core/windows-appcontainer-approval-verifier.ts';
import {APPROVAL_POLICY_PATHS, DESCRIBE_SECURED_OBJECT_PS, WINDOWS_DIR, readWindowsTrustAnchor, runPowerShellJson, systemToolEnv, windowsHostBinding, type SecuredObject} from '../packages/core/windows-appcontainer-approval-host.ts';
import {REQUIRED_NATIVE_PROOF_CASE_IDS, gitBlobSha, windowsAppContainerHostConfigSchema} from '../packages/core/windows-appcontainer-host-config.ts';
import {WINDOWS_APPCONTAINER_BACKEND_ID, windowsAppContainerConfigurationSha256} from '../packages/core/windows-appcontainer-backend.ts';

/** Administrator / security-owner tooling for windows-appcontainer-v1 approval
 * records (verifier design r3, runbook
 * docs/implementation/v3/m03-windows-appcontainer-approval-provisioning-runbook.md).
 *
 * NOTHING HERE APPROVES ANYTHING. The tool generates role keys into
 * operator-chosen files, emits reviewable PowerShell for an administrator to
 * provision or revoke the HKLM trust anchor, builds the canonical statement from
 * recomputed bindings, signs one role at a time and assembles/checks a record.
 * A key or signature only proves that a key holder signed. Organizational
 * approval requires real signer custody, a real independent security review,
 * a real operator source-lock and a separate security-owner authorization.
 * Keys and signatures produced by tests are synthetic and never approval. */

export const TOOLING_NOTICE = 'Not an approval: signatures only prove that a key holder signed. Real approval needs separate signer custody, an independent security review and operator source-lock authorization.';
export const PUBLIC_KEY_KIND = 'M03_APPCONTAINER_APPROVAL_PUBLIC_KEY';
export const SIGNATURE_KIND = 'M03_APPCONTAINER_APPROVAL_ROLE_SIGNATURE';
export const MAX_SUPERSESSION_EPOCH = 2147483647;
const DAY_MS = 24 * 60 * 60 * 1000;
const STATEMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RAW_KEY = /^[a-f0-9]{64}$/;
const MACHINE_SID = /^S-1-5-21-[0-9]+-[0-9]+-[0-9]+$/;
const USER_SID = /^S-1-5-21-[0-9]+-[0-9]+-[0-9]+-[0-9]+$/;
const roleSchema = z.enum(APPROVAL_ROLES);

export const rolePublicKeySchema = z.strictObject({
  kind: z.literal(PUBLIC_KEY_KIND),
  keyId: approvalKeyIdLabel,
  role: roleSchema,
  publicKeyHex: z.string().regex(RAW_KEY),
  fingerprint: Sha256Hex,
}).refine(value => value.fingerprint === approvalKeyId(value.publicKeyHex), 'fingerprint must be sha256 of the raw public key');
export type RolePublicKey = z.infer<typeof rolePublicKeySchema>;

export const roleSignatureSchema = z.strictObject({
  kind: z.literal(SIGNATURE_KIND),
  role: roleSchema,
  keyId: approvalKeyIdLabel,
  publicKeyHex: z.string().regex(RAW_KEY),
  statementSha256: Sha256Hex,
  signature: z.base64().refine(value => Buffer.from(value, 'base64').length === 64),
});
export type RoleSignature = z.infer<typeof roleSignatureSchema>;

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const rawPublicKeyHex = (key: KeyObject) => Buffer.from(key.export({format: 'jwk'}).x!, 'base64url').toString('hex');

/** Refuses a path inside any git work tree, so keys are never committed. */
export function assertOutsideGitWorkTree(path: string): void {
  let dir = dirname(resolve(path));
  for (;;) {
    if (existsSync(join(dir, '.git'))) throw new Error(`Refusing to write a private key inside the git work tree ${dir}.`);
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

function systemTool(...parts: string[]) { return join(WINDOWS_DIR, 'System32', ...parts); }

function currentWindowsUserSid(): string {
  const result = spawnSync(systemTool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {encoding: 'utf8', windowsHide: true, env: systemToolEnv(), timeout: 10_000});
  const sid = /"(S-1-[0-9-]+)"/.exec(result.stdout ?? '')?.[1];
  if (result.status !== 0 || !sid) throw new Error('The current user SID could not be read.');
  return sid;
}

/** Returns a problem, or null when only `ownerSid` (and nobody else) has access. */
export function privateKeyAclProblem(object: SecuredObject, userSid: string): string | null {
  if (!object.exists) return 'The private key file does not exist.';
  if (object.reparsePoint) return 'The private key file is a reparse point.';
  if (object.protected !== true) return 'The private key file inherits permissions.';
  const entries = object.entries ?? [];
  if (!entries.some(entry => entry.allow && entry.sid === userSid)) return 'The custodian has no access entry.';
  const other = entries.find(entry => entry.allow && entry.sid !== userSid);
  return other ? `The private key file grants ${other.sid} access.` : null;
}

export interface KeyFileOptions {platform?: NodeJS.Platform}

/** Creates an empty file exclusively, restricts it to the current user (protected
 * DACL replaced by one ACE on Windows, mode 0600 elsewhere), verifies the restriction
 * and only then writes the secret bytes. Any failure deletes the file. */
export function writeRestrictedSecretFile(path: string, contents: string, options: KeyFileOptions = {}): void {
  const platform = options.platform ?? process.platform;
  if (!isAbsolute(path)) throw new Error('The private key path must be absolute.');
  assertOutsideGitWorkTree(path);
  writeFileSync(path, '', {flag: 'wx', mode: 0o600});
  try {
    if (platform === 'win32') {
      const userSid = currentWindowsUserSid();
      // Replace the whole DACL: a file created where nothing is inheritable gets the
      // token's default DACL as explicit ACEs (e.g. SYSTEM), which a grant keeps.
      const described = runPowerShellJson(`${DESCRIBE_SECURED_OBJECT_PS}
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier(${psQuote(userSid)})), 'FullControl', 'Allow')))
Set-Acl -LiteralPath ${psQuote(path)} -AclObject $acl
ConvertTo-Json -Depth 6 -Compress (Describe ${psQuote(path)})`) as SecuredObject;
      const problem = privateKeyAclProblem(described, userSid);
      if (problem) throw new Error(problem);
    } else if ((statSync(path).mode & 0o077) !== 0) throw new Error('The private key file is accessible to group or others.');
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0) throw new Error('The private key file is not a fresh single-link regular file.');
    writeFileSync(path, contents, {flag: 'r+'});
  } catch (cause) {
    try { unlinkSync(path); } catch { /* best effort */ }
    throw cause;
  }
}

export interface GenerateRoleKeyOptions extends KeyFileOptions {
  role: ApprovalRole;
  keyId?: string;
  privateKeyPath: string;
  publicKeyPath: string;
  /** Encrypts the PKCS#8 PEM (aes-256-cbc). Supply through an environment variable, never argv. */
  passphrase?: string;
}

/** Generates ONE role key. Each role's custodian runs this separately on their
 * own machine; the tool never generates both roles' keys in one call. */
export function generateRoleKey(options: GenerateRoleKeyOptions): RolePublicKey {
  const role = roleSchema.parse(options.role);
  const keyId = approvalKeyIdLabel.parse(options.keyId ?? DEFAULT_APPROVAL_ROLE_KEY_IDS[role]);
  if (!isAbsolute(options.publicKeyPath)) throw new Error('The public key path must be absolute.');
  if (existsSync(options.publicKeyPath)) throw new Error('The public key file already exists; refusing to overwrite.');
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const pem = options.passphrase
    ? privateKey.export({type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: options.passphrase})
    : privateKey.export({type: 'pkcs8', format: 'pem'});
  const publicKeyHex = rawPublicKeyHex(publicKey);
  const record: RolePublicKey = {kind: PUBLIC_KEY_KIND, keyId, role, publicKeyHex, fingerprint: approvalKeyId(publicKeyHex)};
  writeRestrictedSecretFile(options.privateKeyPath, pem.toString(), options);
  try { writeFileSync(options.publicKeyPath, `${JSON.stringify(record, null, 2)}\n`, {flag: 'wx'}); }
  catch (cause) { unlinkSync(options.privateKeyPath); throw cause; }
  return record;
}

export const readRolePublicKey = (path: string): RolePublicKey => rolePublicKeySchema.parse(JSON.parse(readFileSync(path, 'utf8')));

export function loadRolePrivateKey(pem: string, passphrase?: string): KeyObject {
  const key = createPrivateKey(passphrase ? {key: pem, format: 'pem', passphrase} : {key: pem, format: 'pem'});
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The private key is not Ed25519.');
  return key;
}

/** Exactly one key per role, distinct ids and distinct key material. */
export function checkRoleKeySet(keys: readonly RolePublicKey[], roleKeyIds: Readonly<Record<ApprovalRole, string>> = DEFAULT_APPROVAL_ROLE_KEY_IDS): Record<ApprovalRole, RolePublicKey> {
  if (roleKeyIds.securityReview === roleKeyIds.operatorSourceLock) throw new Error('The two role key ids must differ.');
  if (keys.length !== 2) throw new Error('Exactly two role public keys are required.');
  const byRole = {} as Record<ApprovalRole, RolePublicKey>;
  for (const key of keys.map(value => rolePublicKeySchema.parse(value))) {
    if (byRole[key.role]) throw new Error(`Two keys are registered for ${key.role}.`);
    if (key.keyId !== roleKeyIds[key.role]) throw new Error(`The ${key.role} key id ${key.keyId} is not the configured id ${roleKeyIds[key.role]}.`);
    byRole[key.role] = key;
  }
  if (byRole.securityReview.publicKeyHex === byRole.operatorSourceLock.publicKeyHex) throw new Error('One public key is registered for both roles.');
  return byRole;
}

export const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;
export type ApprovalPolicyPaths = {readonly [K in keyof typeof APPROVAL_POLICY_PATHS]: string};
/** The same key layout under another base, for staging checks and tests only. */
export function approvalPolicyPathsUnder(base: string): ApprovalPolicyPaths {
  const gen = `${base}${String.raw`\Gen`}`, root = `${gen}${String.raw`\M03`}`;
  return {policies: base, gen, root, keys: `${root}${String.raw`\AppContainerApprovalKeys`}`, revocations: `${root}${String.raw`\AppContainerApprovalRevocations`}`};
}
const sep = win32.sep;

const PS_PRELUDE = `$ErrorActionPreference='Stop'
Set-StrictMode -Version 3
# Generated by scripts/windows-appcontainer-approval-tooling.ts. Review before running.
# ${TOOLING_NOTICE}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){ throw 'Run this script from an elevated administrator PowerShell.' }`;

/** Administrators owner; protected DACL: SYSTEM and Administrators full,
 * Authenticated Users read, all container-inherited. Matches what
 * evaluateTrustAnchorSnapshot accepts (only KEY_READ for non-admins). */
const PS_LOCK = `$sys=New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
$adm=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
$au=New-Object Security.Principal.SecurityIdentifier('S-1-5-11')
function Rule($sid,$rights){ New-Object Security.AccessControl.RegistryAccessRule($sid,[Security.AccessControl.RegistryRights]$rights,[Security.AccessControl.InheritanceFlags]::ContainerInherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow) }
function Lock([string]$p){
  $a=New-Object Security.AccessControl.RegistrySecurity
  $a.SetOwner($adm); $a.SetAccessRuleProtection($true,$false)
  $a.AddAccessRule((Rule $sys 'FullControl')); $a.AddAccessRule((Rule $adm 'FullControl')); $a.AddAccessRule((Rule $au 'ReadKey'))
  Set-Acl -LiteralPath $p -AclObject $a
}
function Ensure([string]$p){ if(-not (Test-Path -LiteralPath $p)){ New-Item -Path $p | Out-Null; Write-Output "created $p" }; Lock $p }`;

function checkEpoch(epoch: number): number {
  if (!Number.isSafeInteger(epoch) || epoch < 1 || epoch > MAX_SUPERSESSION_EPOCH) throw new Error(`An epoch must be an integer from 1 to ${MAX_SUPERSESSION_EPOCH}.`);
  return epoch;
}

/** PowerShell that creates the trust-anchor structure read by
 * packages/core/windows-appcontainer-approval-host.ts. It never overwrites: an
 * existing key id with different role or material aborts (rotate with a new id),
 * and existing revocation values and MinimumEpoch are kept. */
export function buildTrustAnchorProvisioningScript(options: {keys: readonly RolePublicKey[]; minimumEpoch?: number; roleKeyIds?: Readonly<Record<ApprovalRole, string>>; paths?: ApprovalPolicyPaths}): string {
  const byRole = checkRoleKeySet(options.keys, options.roleKeyIds);
  const epoch = checkEpoch(options.minimumEpoch ?? 1);
  const p = options.paths ?? APPROVAL_POLICY_PATHS;
  const keyBlocks = APPROVAL_ROLES.map(role => {
    const key = byRole[role], path = psQuote(`${p.keys}${sep}${key.keyId}`);
    return `$kp=${path}
if(Test-Path -LiteralPath $kp){
  $k=Get-Item -LiteralPath $kp
  if($k.GetValue('Role') -ne ${psQuote(role)} -or $k.GetValue('PublicKey') -ne ${psQuote(key.publicKeyHex)}){ throw "Key ${key.keyId} already exists with a different role or public key. Rotate by provisioning a new key id; never overwrite." }
  Write-Output 'key ${key.keyId} already provisioned with the same role and key'
} else {
  New-Item -Path $kp | Out-Null
  New-ItemProperty -LiteralPath $kp -Name Role -PropertyType String -Value ${psQuote(role)} | Out-Null
  New-ItemProperty -LiteralPath $kp -Name PublicKey -PropertyType String -Value ${psQuote(key.publicKeyHex)} | Out-Null
  Write-Output 'provisioned key ${key.keyId} (${role}, fingerprint ${key.fingerprint})'
}
Lock $kp`;
  });
  return `${PS_PRELUDE}
${PS_LOCK}
if(-not (Test-Path -LiteralPath ${psQuote(p.policies)})){ throw 'The policy parent key does not exist.' }
foreach($x in @(${[p.gen, p.root, p.keys].map(psQuote).join(',')})){ Ensure $x }
${keyBlocks.join('\n')}
$r=${psQuote(p.revocations)}
if(Test-Path -LiteralPath $r){
  Write-Output 'revocation key exists; StatementIds, KeyIds and MinimumEpoch left unchanged'
} else {
  New-Item -Path $r | Out-Null
  New-ItemProperty -LiteralPath $r -Name StatementIds -PropertyType MultiString -Value ([string[]]@()) | Out-Null
  New-ItemProperty -LiteralPath $r -Name KeyIds -PropertyType MultiString -Value ([string[]]@()) | Out-Null
  New-ItemProperty -LiteralPath $r -Name MinimumEpoch -PropertyType DWord -Value ${epoch} | Out-Null
  Write-Output 'created revocation key: nothing revoked, MinimumEpoch ${epoch}'
}
Lock $r
Write-Output 'Done. Verify read-only with: pnpm exec tsx scripts/windows-appcontainer-approval-tooling.ts check-anchor'
`;
}

/** PowerShell that appends revoked statement ids / key ids (append-only, never
 * removes) and optionally raises MinimumEpoch. It aborts when the revocation
 * values are missing or of the wrong kind, and when the new MinimumEpoch is not
 * strictly greater than the current one: the floor is never lowered. */
export function buildRevocationScript(options: {statementIds?: readonly string[]; keyIds?: readonly string[]; minimumEpoch?: number; paths?: ApprovalPolicyPaths}): string {
  const statementIds = [...new Set(options.statementIds ?? [])], keyIds = [...new Set(options.keyIds ?? [])];
  for (const id of statementIds) if (!STATEMENT_ID.test(id)) throw new Error(`Statement id ${JSON.stringify(id)} is not a lowercase UUID.`);
  for (const id of keyIds) if (!approvalKeyIdLabel.safeParse(id).success && !RAW_KEY.test(id)) throw new Error(`Key id ${JSON.stringify(id)} is neither a key id nor a 64-hex fingerprint.`);
  const epoch = options.minimumEpoch === undefined ? null : checkEpoch(options.minimumEpoch);
  if (statementIds.length === 0 && keyIds.length === 0 && epoch === null) throw new Error('Nothing to revoke: supply statement ids, key ids or a new MinimumEpoch.');
  const r = psQuote((options.paths ?? APPROVAL_POLICY_PATHS).revocations);
  const list = (values: string[]) => `@(${values.map(psQuote).join(',')})`;
  return `${PS_PRELUDE}
$r=${r}
if(-not (Test-Path -LiteralPath $r)){ throw 'The revocation key does not exist; provision the trust anchor first.' }
$k=Get-Item -LiteralPath $r
foreach($n in @('StatementIds','KeyIds')){ if($k.GetValueNames() -notcontains $n -or $k.GetValueKind($n).ToString() -ne 'MultiString'){ throw "$n must be an existing REG_MULTI_SZ value." } }
if($k.GetValueNames() -notcontains 'MinimumEpoch' -or $k.GetValueKind('MinimumEpoch').ToString() -ne 'DWord'){ throw 'MinimumEpoch must be an existing REG_DWORD value.' }
$current=[int64]$k.GetValue('MinimumEpoch')
${epoch === null ? '' : `if(${epoch} -le $current){ throw "MinimumEpoch ${epoch} must be greater than the current $current; the floor is never lowered." }`}
function Append([string]$name,[string[]]$add){
  $values=@($k.GetValue($name) | Where-Object { $_ })
  foreach($x in $add){ if($values -notcontains $x){ $values+=$x; Write-Output "revoked $name $x" } else { Write-Output "already revoked $name $x" } }
  Set-ItemProperty -LiteralPath $r -Name $name -Type MultiString -Value ([string[]]$values)
}
${statementIds.length ? `Append 'StatementIds' ${list(statementIds)}` : ''}
${keyIds.length ? `Append 'KeyIds' ${list(keyIds)}` : ''}
${epoch === null ? '' : `Set-ItemProperty -LiteralPath $r -Name MinimumEpoch -Type DWord -Value ${epoch}
Write-Output "MinimumEpoch raised from $current to ${epoch}"`}
Write-Output 'Done. Running hosts re-check currentness on their next poll; verify with check-anchor.'
`;
}

/** Read-only snapshot of the same structure under any paths, in the shape
 * evaluateTrustAnchorSnapshot accepts. For staging checks and tests; the host
 * reads only HKLM through readWindowsTrustAnchor. */
export function trustAnchorSnapshotScript(paths: ApprovalPolicyPaths, includePolicies = true): string {
  const roots = [...(includePolicies ? [paths.policies] : []), paths.gen, paths.root, paths.keys, paths.revocations];
  return `${DESCRIBE_SECURED_OBJECT_PS}
$o=@(); foreach($x in @(${roots.map(psQuote).join(',')})){ $o+=Describe $x }
function Kind($k,$n){ if($k.GetValueNames() -contains $n){ $k.GetValueKind($n).ToString() } else { $null } }
$keys=@(); if(Test-Path -LiteralPath ${psQuote(paths.keys)}){ foreach($c in @(Get-ChildItem -LiteralPath ${psQuote(paths.keys)})){
  $cp=${psQuote(paths.keys + sep)}+$c.PSChildName; $o+=Describe $cp; $k=Get-Item -LiteralPath $cp
  $keys+=@{id=$c.PSChildName;role=$k.GetValue('Role');roleKind=(Kind $k 'Role');publicKey=$k.GetValue('PublicKey');publicKeyKind=(Kind $k 'PublicKey')} } }
$rev=$null; if(Test-Path -LiteralPath ${psQuote(paths.revocations)}){ $k=Get-Item -LiteralPath ${psQuote(paths.revocations)}
  $rev=@{statementIds=@($k.GetValue('StatementIds'));statementIdsKind=(Kind $k 'StatementIds');keyIds=@($k.GetValue('KeyIds'));keyIdsKind=(Kind $k 'KeyIds');minimumEpoch=$k.GetValue('MinimumEpoch');minimumEpochKind=(Kind $k 'MinimumEpoch')} }
ConvertTo-Json -Depth 8 -Compress @{objects=$o;keys=$keys;revocations=$rev}`;
}

const evidenceSchema = z.object({
  schemaVersion: z.literal(2), proofKind: z.literal('WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK'), nativeTokenProof: z.literal(true),
  backendId: z.literal(WINDOWS_APPCONTAINER_BACKEND_ID), status: z.literal('PASS'), worktreeCleanBeforeProof: z.literal(true),
  host: z.object({platform: z.literal('win32'), osRelease: z.string()}),
  hostTokenContext: z.object({integrityLevel: z.literal('Medium'), elevated: z.literal(false), administratorsGroupMember: z.literal(false)}),
  approvedConfiguration: z.object({launcherSha256: Sha256Hex, launcherSourceBlobSha: z.string(), backendSourceBlobSha: z.string(), proofScriptBlobSha: z.string()}),
  cases: z.array(z.object({caseId: z.string(), status: z.literal('PASS')})),
});
const configWithoutApproval = windowsAppContainerHostConfigSchema.omit({approvalRecord: true});
/** Repository-relative sources whose git blob ids are bound (host: WINDOWS_APPCONTAINER_SOURCE_FILES). */
export const APPROVAL_SOURCE_FILES = {
  launcherSourceBlobSha: 'packages/core/windows-appcontainer-launcher.cs',
  backendSourceBlobSha: 'packages/core/windows-appcontainer-backend.ts',
  proofScriptBlobSha: 'scripts/prove-windows-appcontainer-backend.ts',
} as const;

/** Recomputes every bound value from the actual bytes: the operator config
 * (validated exactly, approvalRecord ignored), the launcher, the evidence
 * artifact named by the config, the source files under `sourceRoot` (the exact
 * tree the host runs) and the worker files. Declared digests are only
 * cross-checked, never copied, and any disagreement throws. */
export function recomputeApprovalVerifierInput(options: {configPath: string; sourceRoot: string}): ApprovalVerifierInput {
  const raw: unknown = JSON.parse(readFileSync(options.configPath, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The operator config is not a JSON object.');
  const {approvalRecord: _ignored, ...rest} = raw as Record<string, unknown>;
  const config = configWithoutApproval.parse(rest);
  const approved = config.approvedConfiguration, proof = config.proof;
  const mismatch = (what: string) => new Error(`Binding mismatch: ${what}.`);
  const launcherSha256 = sha256(readFileSync(approved.launcherPath));
  if (launcherSha256 !== approved.launcherSha256) throw mismatch('the launcher bytes differ from approvedConfiguration.launcherSha256');
  if (approved.platformProofRef !== proof.platformProofRef) throw mismatch('platformProofRef differs between approvedConfiguration and proof');
  if (proof.backendConfigurationSha256 !== windowsAppContainerConfigurationSha256(approved)) throw mismatch('proof.backendConfigurationSha256 is not the digest of approvedConfiguration');
  const blobs = Object.fromEntries(Object.entries(APPROVAL_SOURCE_FILES).map(([field, path]) => [field, gitBlobSha(readFileSync(join(options.sourceRoot, path)))])) as Record<keyof typeof APPROVAL_SOURCE_FILES, string>;
  for (const field of Object.keys(APPROVAL_SOURCE_FILES) as (keyof typeof APPROVAL_SOURCE_FILES)[]) if (blobs[field] !== approved[field]) throw mismatch(`the source file for ${field} differs from approvedConfiguration`);
  if (proof.backendSourceBlobSha !== blobs.backendSourceBlobSha || proof.proofScriptBlobSha !== blobs.proofScriptBlobSha) throw mismatch('proof source blob ids differ from the sources');
  const evidenceBytes = readFileSync(proof.evidenceRef);
  const evidenceSha256 = sha256(evidenceBytes);
  if (evidenceSha256 !== proof.evidenceSha256) throw mismatch('the evidence artifact bytes differ from proof.evidenceSha256');
  const artifact = evidenceSchema.parse(JSON.parse(evidenceBytes.toString('utf8')));
  const ids = artifact.cases.map(entry => entry.caseId);
  if (new Set(ids).size !== ids.length || !REQUIRED_NATIVE_PROOF_CASE_IDS.every(id => ids.includes(id))) throw new Error('The evidence artifact does not contain every required native proof case exactly once.');
  if (artifact.host.osRelease !== approved.osRelease) throw mismatch('the evidence osRelease differs from approvedConfiguration.osRelease');
  if (artifact.approvedConfiguration.launcherSha256 !== launcherSha256 || (Object.keys(blobs) as (keyof typeof blobs)[]).some(field => artifact.approvedConfiguration[field] !== blobs[field])) throw mismatch('the evidence approvedConfiguration differs from the launcher or sources');
  let workerEntrySha256: string | null = null, nodeSha256: string | null = null;
  if (config.worker) {
    workerEntrySha256 = sha256(readFileSync(config.worker.entryPath));
    nodeSha256 = sha256(readFileSync(config.worker.nodePath));
    if (workerEntrySha256 !== config.worker.entrySha256 || nodeSha256 !== config.worker.nodeSha256) throw mismatch('the worker entry or node bytes differ from the config');
  }
  return {evidenceSha256, launcherSha256, ...blobs, osRelease: approved.osRelease, workerEntrySha256, nodeSha256, configurationSha256: approvalConfigurationSha256(raw as Record<string, unknown>)};
}

export function hostBindingFromSids(machineSid: string, userSid: string): string {
  if (!MACHINE_SID.test(machineSid)) throw new Error('The machine SID must look like S-1-5-21-a-b-c.');
  if (!USER_SID.test(userSid)) throw new Error('The host user SID must be an account SID (S-1-5-21-a-b-c-rid).');
  return hostBindingSha256(machineSid, userSid);
}

const isoSeconds = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;

/** Builds the canonical statement. statementId is always a fresh random UUID. */
export function buildApprovalStatement(options: {input: ApprovalVerifierInput; hostBinding: string; securityReviewRef: string; operatorSourceLockRef: string; supersessionEpoch: number; validDays: number; notBefore?: Date}): {statement: ApprovalStatement; text: string} {
  if (!Number.isInteger(options.validDays) || options.validDays < 1 || options.validDays * DAY_MS > APPROVAL_MAX_VALIDITY_MS) throw new Error('validDays must be an integer from 1 to 30.');
  const notBefore = new Date(Math.floor((options.notBefore ?? new Date()).getTime() / 1000) * 1000);
  const statement = approvalStatementSchema.parse({
    schemaVersion: 1, supersessionEpoch: checkEpoch(options.supersessionEpoch), statementKind: 'M03_APPCONTAINER_APPROVAL', backendId: WINDOWS_APPCONTAINER_BACKEND_ID,
    ...options.input, hostBinding: options.hostBinding, securityReviewRef: options.securityReviewRef, operatorSourceLockRef: options.operatorSourceLockRef,
    notBefore: isoSeconds(notBefore), notAfter: isoSeconds(new Date(notBefore.getTime() + options.validDays * DAY_MS)), statementId: randomUUID(),
  });
  return {statement, text: canonicalJson(statement)};
}

/** Parses canonical statement text and enforces the validity rules the verifier applies. */
export function parseApprovalStatementText(text: string): ApprovalStatement {
  const parsed = parseCanonicalJson(Buffer.from(text, 'utf8'));
  if (!parsed.ok) throw new Error('The statement is not RFC 8785 canonical JSON.');
  const statement = approvalStatementSchema.parse(parsed.value);
  const window = Date.parse(statement.notAfter) - Date.parse(statement.notBefore);
  if (!(window > 0) || window > APPROVAL_MAX_VALIDITY_MS) throw new Error('The validity window is empty or longer than 30 days.');
  return statement;
}

/** Signs ONE role over the domain-separated canonical statement. Refuses
 * non-canonical, over-long or already-expired statements and a key id other
 * than the configured one for the role. */
export function signApprovalStatement(options: {statementText: string; role: ApprovalRole; privateKey: KeyObject; keyId?: string; now?: Date}): RoleSignature {
  const role = roleSchema.parse(options.role);
  const statement = parseApprovalStatementText(options.statementText);
  if ((options.now ?? new Date()).getTime() > Date.parse(statement.notAfter)) throw new Error('The statement has already expired.');
  const keyId = approvalKeyIdLabel.parse(options.keyId ?? DEFAULT_APPROVAL_ROLE_KEY_IDS[role]);
  if (options.privateKey.asymmetricKeyType !== 'ed25519') throw new Error('The private key is not Ed25519.');
  const signature = sign(null, approvalSignedBytes(role, options.statementText), options.privateKey).toString('base64');
  return roleSignatureSchema.parse({kind: SIGNATURE_KIND, role, keyId, publicKeyHex: rawPublicKeyHex(createPublicKey(options.privateKey)), statementSha256: sha256(options.statementText), signature});
}

const verifyRaw = (publicKeyHex: string, data: Buffer, signature: string) => {
  try { return verify(null, data, createPublicKey({key: {kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKeyHex, 'hex').toString('base64url')}, format: 'jwk'}), Buffer.from(signature, 'base64')); }
  catch { return false; }
};

/** Assembles the record from one signature per role. Each signature must be by
 * the TRUSTED public key for its role (the key embedded in a signature file is
 * not trusted), over this exact statement, and the two keys must differ. */
export function assembleApprovalRecord(options: {statementText: string; signatures: readonly RoleSignature[]; trustedKeys: readonly RolePublicKey[]; roleKeyIds?: Readonly<Record<ApprovalRole, string>>}): ApprovalRecord {
  const byRole = checkRoleKeySet(options.trustedKeys, options.roleKeyIds);
  parseApprovalStatementText(options.statementText);
  const signatures = options.signatures.map(value => roleSignatureSchema.parse(value));
  const out = {} as ApprovalRecord['signatures'];
  for (const role of APPROVAL_ROLES) {
    const matching = signatures.filter(entry => entry.role === role);
    if (matching.length !== 1) throw new Error(`Exactly one ${role} signature is required.`);
    const entry = matching[0]!, trusted = byRole[role];
    if (entry.statementSha256 !== sha256(options.statementText)) throw new Error(`The ${role} signature is over a different statement.`);
    if (entry.keyId !== trusted.keyId || entry.publicKeyHex !== trusted.publicKeyHex) throw new Error(`The ${role} signature is not by the trusted ${role} key ${trusted.keyId}.`);
    if (!verifyRaw(trusted.publicKeyHex, approvalSignedBytes(role, options.statementText), entry.signature)) throw new Error(`The ${role} signature does not verify.`);
    out[role] = {keyId: entry.keyId, signature: entry.signature};
  }
  if (signatures.length !== 2) throw new Error('Exactly two role signatures are required.');
  return approvalRecordSchema.parse({statement: options.statementText, signatures: out});
}

export const anchorFromPublicKeys = (keys: readonly RolePublicKey[], revocations: {statementIds?: string[]; keyIds?: string[]; minimumEpoch?: number} = {}): ApprovalTrustAnchor => ({
  status: 'AVAILABLE', keys: keys.map((key): ApprovalAnchorKey => ({keyId: key.keyId, role: key.role, publicKeyHex: key.publicKeyHex})),
  revokedStatementIds: revocations.statementIds ?? [], revokedKeyIds: revocations.keyIds ?? [], minimumEpoch: revocations.minimumEpoch ?? 1,
});

/** OFFLINE check through the real verifier: bindings recomputed by the caller,
 * host binding from the target SIDs, an anchor from trusted public key files (or
 * the HKLM anchor when run on the target host). The host token is NOT inspected
 * and nothing is recorded (the replay ledger is stubbed), so a pass is not a host verification and not approval. */
export function checkApprovalRecordOffline(options: {record: unknown; input: ApprovalVerifierInput; hostBinding: string; anchor: ApprovalTrustAnchor; now?: Date; roleKeyIds?: Readonly<Record<ApprovalRole, string>>}): ApprovalVerification {
  return verifyWindowsAppContainerApproval(options.record, options.input, {
    readTrustAnchor: () => options.anchor, inspectHostToken: () => ({status: 'UNPRIVILEGED'}), hostBinding: () => options.hostBinding, now: () => options.now ?? new Date(),
    recordStatement: () => ({status: 'ACCEPTED'}),
  }, options.roleKeyIds);
}

const USAGE = `windows-appcontainer-approval-tooling <command> [options]
  generate-key  --role R --private-key ABS --public-key ABS [--key-id ID] [--passphrase-env VAR]
  anchor-script --public-key F --public-key F --out F.ps1 [--minimum-epoch N]
  revoke-script --out F.ps1 [--statement-id UUID]... [--key-id ID|FINGERPRINT]... [--minimum-epoch N]
  check-anchor                              (read-only HKLM read through the host reader)
  host-binding                              (run on the target host as the host user)
  statement     --config F --source-root DIR --machine-sid S --user-sid S --security-review-ref REF
                --operator-source-lock-ref REF --supersession-epoch N --valid-days 1..30 --out F [--not-before ISO]
  sign          --statement F --role R --private-key F --out F [--key-id ID] [--passphrase-env VAR]
  assemble      --statement F --signature F --signature F --public-key F --public-key F --out F
  check-record  --record F --config F --source-root DIR --machine-sid S --user-sid S
                (--public-key F --public-key F [--minimum-epoch N] | --hklm-anchor)
Roles: ${APPROVAL_ROLES.join(', ')}. Outputs are never overwritten. ${TOOLING_NOTICE}`;

const writeNew = (path: string, text: string) => writeFileSync(path, text, {flag: 'wx'});
const passphraseFrom = (name: string | undefined, env: NodeJS.ProcessEnv) => {
  if (name === undefined) return undefined;
  const value = env[name];
  if (!value) throw new Error(`Environment variable ${name} is empty.`);
  return value;
};
const intOption = (value: string | undefined, name: string) => {
  if (value === undefined || !/^[0-9]+$/.test(value)) throw new Error(`--${name} must be a non-negative integer.`);
  return Number(value);
};

export function runApprovalToolingCli(argv: readonly string[], io: {log(line: string): void; env: NodeJS.ProcessEnv} = {log: line => console.log(line), env: process.env}): number {
  const [command, ...rest] = argv;
  const {values} = parseArgs({args: [...rest], strict: true, options: {
    role: {type: 'string'}, 'key-id': {type: 'string', multiple: true}, 'private-key': {type: 'string'}, 'public-key': {type: 'string', multiple: true},
    'passphrase-env': {type: 'string'}, out: {type: 'string'}, 'minimum-epoch': {type: 'string'}, 'statement-id': {type: 'string', multiple: true},
    config: {type: 'string'}, 'source-root': {type: 'string'}, 'machine-sid': {type: 'string'}, 'user-sid': {type: 'string'},
    'security-review-ref': {type: 'string'}, 'operator-source-lock-ref': {type: 'string'}, 'supersession-epoch': {type: 'string'},
    'valid-days': {type: 'string'}, 'not-before': {type: 'string'}, statement: {type: 'string'}, signature: {type: 'string', multiple: true},
    record: {type: 'string'}, 'hklm-anchor': {type: 'boolean'},
  }});
  const need = <K extends keyof typeof values>(name: K): NonNullable<(typeof values)[K]> => { const value = values[name]; if (value === undefined) throw new Error(`--${String(name)} is required.\n${USAGE}`); return value as NonNullable<(typeof values)[K]>; };
  const singleKeyId = () => { const ids = values['key-id'] ?? []; if (ids.length > 1) throw new Error('--key-id may be given once.'); return ids[0]; };
  const publicKeys = () => need('public-key').map(readRolePublicKey);
  const epoch = () => values['minimum-epoch'] === undefined ? undefined : intOption(values['minimum-epoch'], 'minimum-epoch');
  const recompute = () => ({input: recomputeApprovalVerifierInput({configPath: need('config'), sourceRoot: need('source-root')}), hostBinding: hostBindingFromSids(need('machine-sid'), need('user-sid'))});
  switch (command) {
    case 'generate-key': {
      const key = generateRoleKey({role: need('role') as ApprovalRole, keyId: singleKeyId(), privateKeyPath: need('private-key'), publicKeyPath: need('public-key')[0]!, passphrase: passphraseFrom(values['passphrase-env'], io.env)});
      io.log(JSON.stringify({generated: key, privateKey: 'written with an owner-only ACL; keep it under the role custodian, never commit or share it', notice: TOOLING_NOTICE}, null, 2));
      return 0;
    }
    case 'anchor-script': writeNew(need('out'), buildTrustAnchorProvisioningScript({keys: publicKeys(), minimumEpoch: epoch()})); io.log(`Wrote ${values.out}. Review it, then run it in an elevated administrator PowerShell.`); return 0;
    case 'revoke-script': writeNew(need('out'), buildRevocationScript({statementIds: values['statement-id'], keyIds: values['key-id'], minimumEpoch: epoch()})); io.log(`Wrote ${values.out}. Review it, then run it in an elevated administrator PowerShell.`); return 0;
    case 'check-anchor': { const anchor = readWindowsTrustAnchor(); io.log(JSON.stringify(anchor, null, 2)); return anchor.status === 'AVAILABLE' ? 0 : 2; }
    case 'host-binding': {
      const binding = windowsHostBinding();
      io.log(JSON.stringify({hostBinding: binding, note: 'Pass the machine and user SIDs of this host user to the statement command; the binding is recomputed from them.'}, null, 2));
      return binding ? 0 : 2;
    }
    case 'statement': {
      const {input, hostBinding} = recompute();
      const notBefore = values['not-before'] === undefined ? undefined : new Date(values['not-before']);
      if (notBefore && Number.isNaN(notBefore.getTime())) throw new Error('--not-before is not a date.');
      const {statement, text} = buildApprovalStatement({input, hostBinding, securityReviewRef: need('security-review-ref'), operatorSourceLockRef: need('operator-source-lock-ref'), supersessionEpoch: intOption(values['supersession-epoch'], 'supersession-epoch'), validDays: intOption(values['valid-days'], 'valid-days'), notBefore});
      writeNew(need('out'), text);
      io.log(JSON.stringify({statement, notice: 'Each role signer must review every field before signing.'}, null, 2));
      return 0;
    }
    case 'sign': {
      const text = readFileSync(need('statement'), 'utf8');
      const signature = signApprovalStatement({statementText: text, role: need('role') as ApprovalRole, keyId: singleKeyId(), privateKey: loadRolePrivateKey(readFileSync(need('private-key'), 'utf8'), passphraseFrom(values['passphrase-env'], io.env))});
      writeNew(need('out'), `${JSON.stringify(signature, null, 2)}\n`);
      io.log(JSON.stringify({signed: parseApprovalStatementText(text), role: signature.role, keyId: signature.keyId}, null, 2));
      return 0;
    }
    case 'assemble': {
      const record = assembleApprovalRecord({statementText: readFileSync(need('statement'), 'utf8'), signatures: need('signature').map(path => roleSignatureSchema.parse(JSON.parse(readFileSync(path, 'utf8')))), trustedKeys: publicKeys()});
      writeNew(need('out'), `${JSON.stringify(record, null, 2)}\n`);
      io.log(`Wrote ${values.out}. ${TOOLING_NOTICE}`);
      return 0;
    }
    case 'check-record': {
      const {input, hostBinding} = recompute();
      const anchor = values['hklm-anchor'] ? readWindowsTrustAnchor() : anchorFromPublicKeys(publicKeys(), {minimumEpoch: epoch()});
      const result = checkApprovalRecordOffline({record: JSON.parse(readFileSync(need('record'), 'utf8')), input, hostBinding, anchor});
      io.log(JSON.stringify({offlineCheck: result.ok ? 'PASS' : 'FAIL', result: result.ok ? {statementId: result.statementId} : result, notice: 'Offline check: the host token is not inspected and nothing is recorded. A pass is not host verification and not approval.'}, null, 2));
      return result.ok ? 0 : 2;
    }
    default: io.log(USAGE); return command === undefined || command === 'help' ? 0 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = runApprovalToolingCli(process.argv.slice(2)); }
  catch (error) { console.error((error as Error).message); process.exitCode = 1; }
}
