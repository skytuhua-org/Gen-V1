import {createHash} from 'node:crypto';
import {closeSync,existsSync,fstatSync,openSync,readSync} from 'node:fs';
import {release} from 'node:os';
import {win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {Sha256Hex} from '../contracts/hashing.ts';
import type {PlatformProof} from './execution-policy.ts';
import {approvalConfigurationSha256, approvalKeyIdLabel, approvalRecordSchema, DEFAULT_APPROVAL_ROLE_KEY_IDS, verifyWindowsAppContainerApproval, type ApprovalRecord, type ApprovalRole, type ApprovalTrustAnchor, type ApprovalVerification, type ApprovalVerifierInput} from './windows-appcontainer-approval-verifier.ts';
import {createWindowsApprovalVerifierDeps, readWindowsTrustAnchorAsync} from './windows-appcontainer-approval-host.ts';
import {createApprovalFence, type ApprovalFence} from './windows-appcontainer-approval-fence.ts';
import {createWindowsAppContainerBackend, windowsAppContainerConfigurationSha256, WINDOWS_APPCONTAINER_BACKEND_ID, type WindowsAppContainerBackend} from './windows-appcontainer-backend.ts';
import {checkInstallCustody, defaultInstallCustodyIo, installCustodyPlan, recheckInstallCustody, type InstallCustodyIo} from './windows-appcontainer-install-custody.ts';

/** Host/operator-owned composition for the windows-appcontainer-v1 backend.
 *
 * Nothing in the repository authorises a backend. The host constructs one only
 * when the operator supplies BOTH:
 *  - HARNESS_APPROVED_BACKEND_ID=windows-appcontainer-v1, and
 *  - HARNESS_M03_APPCONTAINER_CONFIG=<absolute path to an operator-owned JSON
 *    file outside the repository> whose exact fields match the installed
 *    launcher bytes, the host OS release and the PASS platform proof the
 *    operator accepted (`approved: true` is the operator's explicit decision).
 * Any absent, malformed, ambiguous or mismatched input yields no backend and a
 * recorded hold; there is no default, no inference from the model or project,
 * and no fallback. Source blob ids are checked against the running files and
 * the on-disk native proof artifact (digest-pinned by evidenceSha256); the
 * artifact is content-checked, not signature-verified. networkPolicy stays `none`; allowlists fail closed in the
 * backend itself. */

const sha256 = Sha256Hex;
const gitObject = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const absolutePath = z.string().min(3).max(1024).refine(value => win32.isAbsolute(value) && !value.includes('\0'), 'must be an absolute path');

export const windowsAppContainerHostConfigSchema = z.strictObject({
  version: z.literal(1),
  approved: z.literal(true),
  stagingRoot: absolutePath,
  approvedConfiguration: z.strictObject({
    backendId: z.literal(WINDOWS_APPCONTAINER_BACKEND_ID),
    launcherPath: absolutePath,
    launcherSha256: sha256,
    launcherSourceBlobSha: gitObject,
    backendSourceBlobSha: gitObject,
    proofScriptBlobSha: gitObject,
    osRelease: z.string().min(1).max(64),
    platformProofRef: z.string().min(1).max(256),
  }),
  proof: z.strictObject({
    platformProofRef: z.string().min(1).max(256),
    platform: z.literal('win32'),
    status: z.literal('PASS'),
    recordedAt: z.string().datetime(),
    backendId: z.literal(WINDOWS_APPCONTAINER_BACKEND_ID),
    backendConfigurationSha256: sha256,
    backendSourceBlobSha: gitObject,
    proofScriptBlobSha: gitObject,
    /** Absolute path of the native proof artifact written by
     * scripts/prove-windows-appcontainer-backend.ts, and its exact SHA-256. */
    evidenceRef: absolutePath,
    evidenceSha256: sha256,
  }),
  /** Optional confined plug-in worker binding. Without it the isolated lane keeps
   * HOLD_BACKEND_LAUNCH_BINDING. The entry must be a self-contained bundle. */
  worker: z.strictObject({
    entryPath: absolutePath,
    entrySha256: sha256,
    nodePath: absolutePath,
    nodeSha256: sha256,
  }).optional(),
  /** Independent security review + operator/source-lock approval, recorded
   * outside the proof artifact. The proof artifact is candidate evidence
   * (candidateOnly, reviewerApproval=false) and never approves anything. */
  approvalRecord: approvalRecordSchema.optional(),
  /** Role key ids the signatures must use; the keys themselves live only in the HKLM anchor. */
  approvalRoleKeyIds: z.strictObject({securityReview: approvalKeyIdLabel, operatorSourceLock: approvalKeyIdLabel}).optional(),
});
export type WindowsAppContainerHostConfig = z.infer<typeof windowsAppContainerHostConfigSchema>;

type WindowsAppContainerHostHold =
  | 'NOT_CONFIGURED' | 'APPROVED_ID_MISMATCH' | 'CONFIG_UNREADABLE' | 'CONFIG_INVALID'
  | 'UNSUPPORTED_PLATFORM' | 'LAUNCHER_MISSING' | 'LAUNCHER_DIGEST_MISMATCH' | 'OS_RELEASE_MISMATCH'
  | 'PROOF_BINDING_MISMATCH' | 'SOURCE_UNVERIFIABLE' | 'SOURCE_MISMATCH' | 'EVIDENCE_UNREADABLE' | 'EVIDENCE_MISMATCH'
  | 'APPROVAL_RECORD_ABSENT' | 'APPROVAL_RECORD_UNVERIFIED' | 'WORKER_DIGEST_MISMATCH' | 'INSTALL_CUSTODY_UNTRUSTED' | 'INSTALL_CUSTODY_CHANGED' | 'BACKEND_REJECTED';

export type WindowsAppContainerHostComposition =
  | {status: 'COMPOSED'; approvedBackendId: typeof WINDOWS_APPCONTAINER_BACKEND_ID; backend: WindowsAppContainerBackend; config: WindowsAppContainerHostConfig; approval: {statementId: string; audit: 'RECORDED' | 'UNRECORDED'}; fence: ApprovalFence}
  | {status: 'HELD'; hold: WindowsAppContainerHostHold; reason: string};

const held = (hold: WindowsAppContainerHostHold, reason: string): WindowsAppContainerHostComposition => ({status: 'HELD', hold, reason});
function readFileSyncBounded(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes) throw new Error('Bounded input exceeds its byte limit.');
    const bytes = Buffer.alloc(Math.min(info.size + 1, maxBytes + 1));
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (!count) break;
      length += count;
    }
    if (length !== info.size || fstatSync(fd).size !== info.size) throw new Error('Bounded input changed while reading.');
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}
function fileSha256(path: string): string {
  const fd = openSync(path, 'r'), digest = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (!count) break;
      digest.update(buffer.subarray(0, count));
    }
    return digest.digest('hex');
  } finally { closeSync(fd); }
}
const bytesSha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const OPERATOR_CONFIG_MAX_BYTES = 64 * 1024;
const NATIVE_PROOF_ARTIFACT_MAX_BYTES = 256 * 1024;
const RUNNING_SOURCE_MAX_BYTES = 1024 * 1024;
/** Git blob object id of exact bytes (.gitattributes keeps `* -text`). */
export const gitBlobSha = (bytes: Buffer) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

/** The running host's own sources; their blob ids must equal the approved ones. */
export const WINDOWS_APPCONTAINER_SOURCE_FILES = {
  launcherSourceBlobSha: fileURLToPath(new URL('./windows-appcontainer-launcher.cs', import.meta.url)),
  backendSourceBlobSha: fileURLToPath(new URL('./windows-appcontainer-backend.ts', import.meta.url)),
  proofScriptBlobSha: fileURLToPath(new URL('../../scripts/prove-windows-appcontainer-backend.ts', import.meta.url)),
} as const;

/** Native proof artifact schema. Version 3 carries the hardened rows (network controls, mid-run junction
 * swap, T04 environment rows, concurrent two-user rows); earlier artifacts must be regenerated. */
export const NATIVE_PROOF_SCHEMA_VERSION = 3;

/** The canonical native proof matrix; every row must be present and PASS. */
export const REQUIRED_NATIVE_PROOF_CASE_IDS = [
  'token-identity', 'positive-inroot', 'outside-read', 'outside-write', 'host-system-write', 'protected-app-state-read',
  'protected-profile-list', 'second-principal-access', 'true-second-user', 'dns-lookup', 'dns-resolve', 'dns-udp-direct',
  'tcp-public', 'tcp-loopback', 'named-pipe-host', 'child-escape', 'registry-write', 'registry-read-hkcu',
  'registry-read-hklm-by-design', 'program-files-read-by-design', 'schtasks-create', 'wmi-process-create', 'runtime-junction-create', 'host-junction-swap-midrun',
  'hardlink-alias-refused', 'preexisting-junction-refused', 'network-allowlist-fails-closed', 'staging-overlap-refused',
  'cwd-outside-roots-refused', 'no-ambient-secret', 'environment-allowlist-delivery', 'concurrent-launches', 'forced-kill-cleanup', 'crash-orphan-sweep', 'post-run-acl-and-profile-restoration',
  'concurrent-second-user-workspace', 'concurrent-second-user-staging', 'concurrent-second-user-profile', 'concurrent-kill-isolation',
] as const;

/** The fields of the native proof artifact the host relies on. */
const nativeProofArtifactSchema = z.object({
  schemaVersion: z.literal(NATIVE_PROOF_SCHEMA_VERSION),
  proofKind: z.literal('WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK'),
  nativeTokenProof: z.literal(true),
  backendId: z.literal(WINDOWS_APPCONTAINER_BACKEND_ID),
  status: z.literal('PASS'),
  worktreeCleanBeforeProof: z.literal(true),
  host: z.object({platform: z.literal('win32'), osRelease: z.string()}),
  hostTokenContext: z.object({integrityLevel: z.literal('Medium'), elevated: z.literal(false), administratorsGroupMember: z.literal(false)}),
  approvedConfiguration: z.object({launcherSha256: sha256, launcherSourceBlobSha: gitObject, backendSourceBlobSha: gitObject, proofScriptBlobSha: gitObject}),
  cases: z.array(z.object({caseId: z.string(), status: z.literal('PASS')})).min(REQUIRED_NATIVE_PROOF_CASE_IDS.length),
}).refine(artifact => {
  const ids = artifact.cases.map(entry => entry.caseId);
  return new Set(ids).size === ids.length && REQUIRED_NATIVE_PROOF_CASE_IDS.every(id => ids.includes(id));
});

/** verifyApproval verifies the signed two-role statement against the
 * administrator-owned HKLM trust anchor and the values this host recomputed.
 * With no provisioned anchor (the default everywhere) it fails, so production
 * holds APPROVAL_RECORD_UNVERIFIED. readTrustAnchorAsync feeds the live fence. */
export interface WindowsAppContainerHostIo {installCustody: InstallCustodyIo; verifyApproval(record: ApprovalRecord, expected: ApprovalVerifierInput, roleKeyIds: Readonly<Record<ApprovalRole, string>>): ApprovalVerification; readTrustAnchorAsync(): Promise<ApprovalTrustAnchor>; readConfig(path: string, maxBytes: number): string; readBytes(path: string, maxBytes: number): Buffer; fileSha256(path: string): string; exists(path: string): boolean; osRelease(): string; platform(): NodeJS.Platform}
export const defaultWindowsAppContainerHostIo: WindowsAppContainerHostIo = {installCustody: defaultInstallCustodyIo, verifyApproval: (record, expected, roleKeyIds) => verifyWindowsAppContainerApproval(record, expected, createWindowsApprovalVerifierDeps(), roleKeyIds), readTrustAnchorAsync: () => readWindowsTrustAnchorAsync(), readConfig: (path, maxBytes) => readFileSyncBounded(path, maxBytes).toString('utf8'), readBytes: (path, maxBytes) => readFileSyncBounded(path, maxBytes), fileSha256, exists: existsSync, osRelease: release, platform: () => process.platform};

/** Composes at most one backend from explicit operator input. Unrelated
 * approvedBackendId values (for example the Docker lane) are left untouched. */
export function composeWindowsAppContainerHost(env: NodeJS.ProcessEnv, io: WindowsAppContainerHostIo = defaultWindowsAppContainerHostIo): WindowsAppContainerHostComposition {
  const configPath = env.HARNESS_M03_APPCONTAINER_CONFIG?.trim(), approvedId = env.HARNESS_APPROVED_BACKEND_ID?.trim();
  if (!configPath && !approvedId) return held('NOT_CONFIGURED', 'No operator AppContainer backend configuration was supplied; executable stages stay disabled.');
  if (approvedId !== WINDOWS_APPCONTAINER_BACKEND_ID || !configPath) return held('APPROVED_ID_MISMATCH', 'HARNESS_APPROVED_BACKEND_ID and HARNESS_M03_APPCONTAINER_CONFIG must both name the windows-appcontainer-v1 backend.');
  if (io.platform() !== 'win32') return held('UNSUPPORTED_PLATFORM', 'The AppContainer backend only exists on Windows.');
  if (!win32.isAbsolute(configPath)) return held('CONFIG_INVALID', 'HARNESS_M03_APPCONTAINER_CONFIG must be an absolute path.');
  let raw: unknown;
  try {
    const text = io.readConfig(configPath, OPERATOR_CONFIG_MAX_BYTES);
    if (Buffer.byteLength(text, 'utf8') > OPERATOR_CONFIG_MAX_BYTES) throw Error('Operator configuration exceeds its byte limit.');
    raw = JSON.parse(text);
  } catch { return held('CONFIG_UNREADABLE', 'The operator AppContainer configuration could not be read as JSON.'); }
  const parsed = windowsAppContainerHostConfigSchema.safeParse(raw);
  if (!parsed.success) return held('CONFIG_INVALID', 'The operator AppContainer configuration does not match the exact schema.');
  const config = parsed.data, approved = config.approvedConfiguration;
  // Bound configuration digest: SHA-256 of the RFC 8785 canonical UTF-8 JSON of
  // the raw parsed file with only approvalRecord removed.
  let configurationSha256: string;
  try { configurationSha256 = approvalConfigurationSha256(raw as Record<string, unknown>); } catch { return held('CONFIG_INVALID', 'The operator AppContainer configuration cannot be canonicalized.'); }
  if (!io.exists(approved.launcherPath)) return held('LAUNCHER_MISSING', 'The approved AppContainer launcher is not installed at the configured path.');
  const observedLauncherSha256 = io.fileSha256(approved.launcherPath);
  if (observedLauncherSha256 !== approved.launcherSha256) return held('LAUNCHER_DIGEST_MISMATCH', 'The installed AppContainer launcher bytes do not match the approved digest.');
  if (io.osRelease() !== approved.osRelease) return held('OS_RELEASE_MISMATCH', 'The host OS release differs from the release the proof was recorded on.');
  const proof = config.proof;
  if (proof.platformProofRef !== approved.platformProofRef || proof.backendSourceBlobSha !== approved.backendSourceBlobSha || proof.proofScriptBlobSha !== approved.proofScriptBlobSha || proof.backendConfigurationSha256 !== windowsAppContainerConfigurationSha256(approved))
    return held('PROOF_BINDING_MISMATCH', 'The supplied PASS proof is not bound to the exact approved launcher configuration.');
  // The blob ids are not trusted as operator assertions: they must equal the
  // sources this host is running and the ones the native proof artifact recorded.
  const observedBlobs = {} as Record<keyof typeof WINDOWS_APPCONTAINER_SOURCE_FILES, string>;
  for (const [field, path] of Object.entries(WINDOWS_APPCONTAINER_SOURCE_FILES) as [keyof typeof WINDOWS_APPCONTAINER_SOURCE_FILES, string][]) {
    let bytes: Buffer;
    try { bytes = io.readBytes(path, RUNNING_SOURCE_MAX_BYTES); } catch { return held('SOURCE_UNVERIFIABLE', `The running ${field} source is not present on disk, so its blob cannot be verified.`); }
    observedBlobs[field] = gitBlobSha(bytes);
    if (observedBlobs[field] !== approved[field]) return held('SOURCE_MISMATCH', `The running source does not match the approved ${field}.`);
  }
  let evidenceBytes: Buffer;
  try { evidenceBytes = io.readBytes(proof.evidenceRef, NATIVE_PROOF_ARTIFACT_MAX_BYTES); } catch { return held('EVIDENCE_UNREADABLE', 'The native proof artifact named by evidenceRef could not be read.'); }
  if (evidenceBytes.length > NATIVE_PROOF_ARTIFACT_MAX_BYTES) return held('EVIDENCE_MISMATCH', 'The native proof artifact exceeds its byte limit.');
  if (bytesSha256(evidenceBytes) !== proof.evidenceSha256) return held('EVIDENCE_MISMATCH', 'The native proof artifact bytes do not match evidenceSha256.');
  let artifact: z.infer<typeof nativeProofArtifactSchema>;
  let evidenceJson: unknown;
  try { evidenceJson = JSON.parse(evidenceBytes.toString('utf8')); } catch { return held('EVIDENCE_MISMATCH', 'The evidence is not an all-PASS, standard-user native AppContainer proof artifact.'); }
  const version = (evidenceJson as {schemaVersion?: unknown} | null)?.schemaVersion;
  if (version !== NATIVE_PROOF_SCHEMA_VERSION) return held('EVIDENCE_MISMATCH', `The native proof artifact has schemaVersion ${String(version)}; schemaVersion ${NATIVE_PROOF_SCHEMA_VERSION} with the hardened required case list is needed, so the proof must be regenerated.`);
  try { artifact = nativeProofArtifactSchema.parse(evidenceJson); } catch { return held('EVIDENCE_MISMATCH', 'The evidence is not an all-PASS, standard-user native AppContainer proof artifact.'); }
  const recorded = artifact.approvedConfiguration;
  if (recorded.launcherSha256 !== approved.launcherSha256 || recorded.launcherSourceBlobSha !== approved.launcherSourceBlobSha || recorded.backendSourceBlobSha !== approved.backendSourceBlobSha || recorded.proofScriptBlobSha !== approved.proofScriptBlobSha || artifact.host.osRelease !== approved.osRelease)
    return held('EVIDENCE_MISMATCH', 'The native proof artifact was recorded for a different launcher, source, proof script or OS release.');
  const approval = config.approvalRecord;
  if (!approval) return held('APPROVAL_RECORD_ABSENT', 'No independent security review / operator source-lock approval record was supplied; candidate proof evidence alone never approves the backend.');
  let workerEntrySha256: string | null = null, nodeSha256: string | null = null;
  if (config.worker) {
    if (!io.exists(config.worker.entryPath) || !io.exists(config.worker.nodePath)) return held('WORKER_DIGEST_MISMATCH', 'The configured confined worker entry or Node runtime is missing.');
    workerEntrySha256 = io.fileSha256(config.worker.entryPath); nodeSha256 = io.fileSha256(config.worker.nodePath);
    if (workerEntrySha256 !== config.worker.entrySha256 || nodeSha256 !== config.worker.nodeSha256) return held('WORKER_DIGEST_MISMATCH', 'The configured confined worker entry or Node runtime does not match its approved digest.');
  }
  // Install custody (verifier design R3-1): never compose from a user-writable install.
  let custodyPlan: ReturnType<typeof installCustodyPlan>;
  try { custodyPlan = installCustodyPlan({launcherPath: approved.launcherPath, workerEntryPath: config.worker?.entryPath, nodePath: config.worker?.nodePath, hostRuntime: io.installCustody.hostRuntimePaths(), moduleGlobalFolders: io.installCustody.moduleGlobalFolders?.()}); } catch (cause) { return held('INSTALL_CUSTODY_UNTRUSTED', (cause as Error).message); }
  const custodyProblem = checkInstallCustody(custodyPlan, io.installCustody);
  if (custodyProblem) return held('INSTALL_CUSTODY_UNTRUSTED', `The launcher, worker, Node runtime or host tree is not in an administrator-owned, non-user-writable location: ${custodyProblem}`);
  // Bytes hashed before custody was confirmed are trusted only if still unchanged.
  const boundDigests = new Map<string, string>([[approved.launcherPath, observedLauncherSha256]]);
  if (config.worker && workerEntrySha256 && nodeSha256) { boundDigests.set(config.worker.entryPath, workerEntrySha256); boundDigests.set(config.worker.nodePath, nodeSha256); }
  for (const [path, sha256] of boundDigests) if (io.fileSha256(path) !== sha256) return held('INSTALL_CUSTODY_CHANGED', `${path} changed while install custody was being verified.`);
  // Every bound value is what this host observed, never a value from the record.
  const expected: ApprovalVerifierInput = {evidenceSha256: bytesSha256(evidenceBytes), launcherSha256: observedLauncherSha256, ...observedBlobs, osRelease: io.osRelease(), workerEntrySha256, nodeSha256, configurationSha256};
  let verification: ApprovalVerification;
  try { verification = io.verifyApproval(approval, expected, config.approvalRoleKeyIds ?? DEFAULT_APPROVAL_ROLE_KEY_IDS); } catch { verification = {ok: false, failure: 'TRUST_ANCHOR_UNAVAILABLE', detail: 'The approval verifier failed.'}; }
  if (!verification.ok) return held('APPROVAL_RECORD_UNVERIFIED', `The approval record did not verify (${verification.failure}): ${verification.detail}`);
  // Custody and digests are re-verified on every trust-anchor poll and before every spawn; drift revokes for good.
  const recheck = async () => { const problem = await recheckInstallCustody(custodyPlan, boundDigests, io.installCustody); if (problem) fence.revoke({state: 'REVOKED', reason: `INSTALL_CUSTODY_CHANGED: ${problem}`}); };
  const fence: ApprovalFence = createApprovalFence(verification.currentness, async () => (await Promise.all([io.readTrustAnchorAsync(), recheck()]))[0]);
  try {
    const backend = createWindowsAppContainerBackend({backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: approved.launcherPath, stagingRoot: config.stagingRoot, installed: true, approved: config.approved, proof: proof as PlatformProof, approvedConfiguration: approved, fence, beforeSpawn: async () => { await recheck(); fence.assertCurrent(); }});
    return {status: 'COMPOSED', approvedBackendId: WINDOWS_APPCONTAINER_BACKEND_ID, backend, config, approval: {statementId: verification.statementId, audit: verification.audit}, fence};
  } catch (error) {
    return held('BACKEND_REJECTED', error instanceof Error ? error.message : 'The AppContainer backend rejected the configuration.');
  }
}
