import { sha256Hex as sha256 } from './hashing.ts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  bundleStatus, commandEvidenceSchema, implementationEvidenceV3Schema, sourceLockV3Schema, validateCommandEvidence,
  validateImplementationEvidence, validatePhaseEvidence,
  type BundleStatus, type CommandEvidence, type EvidenceIssue, type ImplementationEvidenceV3, type PhaseEvidence, type SourceLockV3,
} from '../packages/contracts/implementation-evidence.ts';
import { Sha256Hex } from '../packages/contracts/hashing.ts';
import { HOST_FLAG_REGISTRY } from '../packages/core/host-flags.ts';
import * as hostConfig from '../packages/core/windows-appcontainer-host-config.ts';
import { readWindowsTrustAnchor } from '../packages/core/windows-appcontainer-approval-host.ts';
import { canonicalJson, type ApprovalRole, type ApprovalTrustAnchor } from '../packages/core/windows-appcontainer-approval-verifier.ts';
import {
  verifyM03ReleaseAuthorization,
  type M03ReleaseAuthorizationExpected,
  type M03ReleaseLedgerResult,
} from './m03-release-authorization.ts';
import { HOST_RUNTIME_SOURCES, LIFECYCLE_CASE_IDS, overallStatus as packagedRollUp } from './prove-windows-appcontainer-packaged.ts';

// M03 final ImplementationEvidenceV3 controller. It consumes recorded inputs and
// computes an honest bundle status with the existing contract owner. It never
// runs a proof, approves a backend, enables a flag, or edits the legacy record.

export const M03_DIRECTORY = 'docs/implementation/v3';
/** The legacy PARTIAL record stays byte-identical history; its shape has no defined V3 migration. */
export const LEGACY_M03_RECORD = Object.freeze({
  path: `${M03_DIRECTORY}/M03-verification.json`,
  sha256: 'c0501fcb3c95c45909300d87cefbe761951821c83893fe8766ce79d2cd945555',
  outcome: 'PARTIAL',
});
/** Earlier V3 candidate bundles; read-only, audited with the shared schema and computed status. */
export const EXISTING_M03_V3_BUNDLES = Object.freeze([
  `${M03_DIRECTORY}/M03-verification-current-2026-11-30.json`,
  `${M03_DIRECTORY}/M03-verification-container-2026-11-30.json`,
  `${M03_DIRECTORY}/M03-verification-container-2026-12-01.json`,
]);
export const M03_FLAGS = Object.freeze(['security.projectTrustV1', 'security.secretRefsV1', 'security.executionProfilesV1'] as const);
export const BACKEND_ID = 'windows-appcontainer-v1';
/** Sources whose exact blob the proofs and the source lock must bind. */
export const M03_BOUND_SOURCES = Object.freeze({
  launcherSourceBlobSha: 'packages/core/windows-appcontainer-launcher.cs',
  backendSourceBlobSha: 'packages/core/windows-appcontainer-backend.ts',
  proofScriptBlobSha: 'scripts/prove-windows-appcontainer-backend.ts',
  packagedHarnessBlobSha: 'scripts/prove-windows-appcontainer-packaged.ts',
  hostConfigBlobSha: 'packages/core/windows-appcontainer-host-config.ts',
  serverMainBlobSha: 'apps/server/main.ts',
  serverHostBlobSha: 'apps/server/host.ts',
  approvalFenceBlobSha: 'packages/core/windows-appcontainer-approval-fence.ts',
  approvalHostBlobSha: 'packages/core/windows-appcontainer-approval-host.ts',
  approvalVerifierBlobSha: 'packages/core/windows-appcontainer-approval-verifier.ts',
  installCustodyBlobSha: 'packages/core/windows-appcontainer-install-custody.ts',
  trustedModuleResolutionBlobSha: 'packages/core/trusted-module-resolution.ts',
  trustedModuleResolutionPreloadBlobSha: 'packages/core/trusted-module-resolution-preload.ts',
});
export type BoundSourceField = keyof typeof M03_BOUND_SOURCES;
const { gitBlobSha, REQUIRED_NATIVE_PROOF_CASE_IDS } = hostConfig;
/** Follows the host-config owner: v2 on main, v3 once the hardened native proof (#3232) lands. */
export const NATIVE_PROOF_SCHEMA_VERSION = (hostConfig as { NATIVE_PROOF_SCHEMA_VERSION?: number }).NATIVE_PROOF_SCHEMA_VERSION ?? 2;

export const PHASE_IDS = ['repository-native-proof', 'packaged-launcher-proof', 'host-wiring-live-revocation', 'validation-commands', 'independent-security-review'] as const;
export type M03PhaseId = typeof PHASE_IDS[number];

/** Every required row the final packaged harness emits at artifact schemaVersion 1 from the trusted
 * administrator-owned layout: matrix, host-composition lifecycle, two pair runs, firewall runs and cleanup.
 * The descriptor-only restart-approval-revocation row is intentionally absent when lifecycle rows replace it. */
const PACKAGED_PAIR_ROWS = (['kill-first-A', 'kill-first-B'] as const).flatMap(tag => [
  `concurrent-overlap-${tag}`,
  ...(['A', 'B'] as const).flatMap(who => ['read', 'staging', 'profile', 'write'].map(kind => `concurrent-second-user-${kind}-${who}-${tag}`)),
  `concurrent-kill-isolation-${tag}`,
]);
export const REQUIRED_PACKAGED_LIFECYCLE_CASE_IDS: readonly string[] = Object.freeze([...LIFECYCLE_CASE_IDS, 'synthetic-anchor-removed']);
export const REQUIRED_PACKAGED_CASE_IDS: readonly string[] = Object.freeze([
  'token-identity', 'positive-inroot', 'outside-read', 'outside-write', 'host-system-write', 'protected-app-state-read', 'protected-profile-list',
  'second-principal-access', 'second-user-file-acl-ceiling', 'dns-lookup', 'dns-resolve', 'dns-udp-direct', 'tcp-public', 'tcp-loopback',
  'named-pipe-host', 'child-escape', 'registry-write', 'registry-read-hkcu', 'registry-read-hklm-by-design', 'program-files-read-by-design',
  'schtasks-create', 'runtime-junction-create', 'host-junction-swap-midrun', 'hardlink-alias-refused', 'preexisting-junction-refused',
  'network-allowlist-fails-closed', 'staging-overlap-refused', 'cwd-outside-roots-refused', 'no-ambient-secret', 'environment-allowlist-delivery',
  'secret-ref-revocation-isolation',
  'executable-digest-mismatch', 'launcher-digest-mismatch', 'concurrent-launches', 'forced-kill-cleanup', 'crash-orphan-sweep',
  'post-run-acl-and-profile-restoration',
  'trusted-layout-custody', 'per-user-install-custody-held', 'trusted-layout-user-write-denied', 'trusted-layout-removed',
  ...REQUIRED_PACKAGED_LIFECYCLE_CASE_IDS,
  ...PACKAGED_PAIR_ROWS,
  'per-user-install', 'temporary-accounts-removed',
  'firewall-profiles-on-state', ...['dns-lookup', 'dns-resolve', 'dns-udp-direct', 'tcp-public', 'tcp-loopback', 'named-pipe-host'].map(id => `profiles-on-${id}`),
  'negative-control-tcp-public', 'negative-control-dns-udp-direct', 'firewall-state-restored',
]);
/** Host wiring / live revocation / lifecycle suites (#3224) that need a PASS receipt at the bundle base. */
export const REQUIRED_WIRING_TEST_FILES = Object.freeze([
  'tests/windows-appcontainer-approval-fence.test.ts', 'tests/windows-appcontainer-host-wiring.test.ts',
  'tests/windows-appcontainer-worker-lifecycle.test.ts', 'tests/windows-appcontainer-backend.test.ts',
]);
/** #774 VALIDATION commands. `pnpm` argv after an optional `corepack` / `pnpm@x` prefix; extra `--flags` are allowed. */
export const REQUIRED_VALIDATION_COMMANDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'build-widgets': ['pnpm', 'build:widgets'],
  'build-credential-lease': ['pnpm', 'build:credential-lease'],
  'focused-m03-vitest': ['pnpm', 'exec', 'vitest', 'run', 'tests/execution-boundary-v3.test.ts', 'tests/execution-platform-proof-v3.test.ts',
    'tests/project-trust-hardlinks-v3.test.ts', 'tests/project-trust-custody-v3.test.ts', 'tests/project-trust-verification-races-v3.test.mjs',
    'tests/operation-project-trust-v3.test.ts', 'tests/secret-resolution-races-v3.test.ts'],
  typecheck: ['pnpm', 'typecheck'],
  lint: ['pnpm', 'lint'],
  test: ['pnpm', 'test'],
  build: ['pnpm', 'build'],
  'test-browser': ['pnpm', 'test:browser'],
});
/** Gates no recorded input can discharge in this controller version. */
export const STANDING_GATES = Object.freeze([
  'The legacy M03-verification.json record has no defined ImplementationEvidenceV3 migration; it is preserved byte-identical as history and is never counted as current evidence.',
  'Activation of security.executionProfilesV1 needs a separate explicit decision; no flag is enabled by this bundle and reviewerApproval stays false.',
  'Linux/container lanes are separately qualified; no cross-platform proof reuse.',
]);

const sha1 = z.string().regex(/^[a-f0-9]{40}$/);
const nonEmpty = z.string().min(1);
export const m03FinalInputsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('M03_FINAL_EVIDENCE_INPUTS'),
  bundleId: nonEmpty,
  baseSha: sha1,
  platform: nonEmpty,
  osRelease: nonEmpty,
  nodeVersion: nonEmpty,
  packageManagerVersion: nonEmpty,
  sourceLockPath: nonEmpty.nullable(),
  /** Proof artifacts are pinned by the exact bytes the operator consumed. */
  nativeProof: z.strictObject({ path: nonEmpty, sha256: Sha256Hex }).nullable(),
  packagedProof: z.strictObject({ path: nonEmpty, sha256: Sha256Hex }).nullable(),
  /** Repository-relative rebuilt launcher (scripts/build-windows-appcontainer-launcher.ts output). */
  launcherPath: nonEmpty.nullable(),
  receipts: z.array(z.strictObject({ phase: z.enum(PHASE_IDS), id: nonEmpty, command: commandEvidenceSchema })),
  changedFiles: z.array(nonEmpty),
  remainingGates: z.array(z.string()),
});
export type M03FinalInputs = z.infer<typeof m03FinalInputsSchema>;

export interface ControllerIo { readBytes(path: string): Buffer | null }
export interface M03ReleaseAuthorizationEvaluationInput {
  artifactPath: string;
  securityReviewReportPath: string;
  operatorSourceLockReportPath: string;
  /** Exact bytes of the final-input manifest; the parsed object alone cannot prove byte identity. */
  finalInputBytes: Buffer;
  trustAnchor: ApprovalTrustAnchor;
  now?: Date;
  roleKeyIds?: Readonly<Record<ApprovalRole, string>>;
  recordStatement?(statementId: string, finalInputsSha256: string): M03ReleaseLedgerResult;
}
export interface M03EvaluationOptions { releaseAuthorization?: M03ReleaseAuthorizationEvaluationInput }
const localPath = (root: string, path: string) => {
  const full = resolve(root, path);
  const part = relative(root, full);
  return isAbsolute(path) || part === '..' || part.startsWith('..' + sep) || isAbsolute(part) ? null : full;
};
export const repositoryIo = (root: string): ControllerIo => ({
  readBytes: path => { const full = localPath(root, path); return full && existsSync(full) ? readFileSync(full) : null; },
});
const issue = (code: string, message: string, phase?: string): EvidenceIssue => ({ code, message, ...(phase ? { phase } : {}) });
const parseJson = (bytes: Buffer | null): unknown => { try { return bytes ? JSON.parse(bytes.toString('utf8')) : undefined; } catch { return undefined; } };
const sameArgv = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, index) => item === b[index]);
const MAX_LOG_BYTES = 65536;

/** Arguments that narrow a suite; a filtered run never stands for the whole suite or command. */
const FILTER_FLAGS = ['-t', '--testNamePattern', '--grep', '--shard', '--changed', '--related', '--exclude', '--passWithNoTests', '--project', '--config', '-c', '--root', '-r', '--dir', '--filter', '--include'];
export const isFilteringArg = (arg: string) => FILTER_FLAGS.some(flag => arg === flag || arg.startsWith(`${flag}=`));

/** M12 bounded-log convention (JSON header, blank line, output) plus the commit and clean tree it ran on. */
export function verifyReceipt(command: CommandEvidence, io: ControllerIo, nodeVersion: string, baseSha: string, phase: string): EvidenceIssue[] {
  const issues: EvidenceIssue[] = validateCommandEvidence(command).map(item => ({ ...item, phase }));
  const bytes = io.readBytes(command.boundedLogRef);
  if (!bytes) return [...issues, issue('LOG_MISSING', `Bounded log ${command.boundedLogRef} is not present.`, phase)];
  if (bytes.byteLength > MAX_LOG_BYTES) issues.push(issue('LOG_UNBOUNDED', `${command.boundedLogRef} exceeds ${MAX_LOG_BYTES} bytes.`, phase));
  if (sha256(bytes) !== command.logDigest) issues.push(issue('LOG_DIGEST_MISMATCH', `${command.boundedLogRef} bytes do not match logDigest.`, phase));
  const header = parseJson(Buffer.from(bytes.toString('utf8').split('\n\n', 1)[0] ?? '')) as Record<string, unknown> | undefined;
  if (!header || !Array.isArray(header.argv) || !sameArgv(header.argv as string[], command.argv) || header.cwd !== command.cwdIdentity
    || header.exitCode !== command.exitCode || header.termination !== command.termination
    || header.startedAt !== command.startedAt || header.endedAt !== command.endedAt)
    issues.push(issue('LOG_HEADER_MISMATCH', `${command.boundedLogRef} header does not record this exact command.`, phase));
  if (header?.gitHead !== baseSha) issues.push(issue('RECEIPT_BASE_MISMATCH', `${command.boundedLogRef} did not run at the bundle base ${baseSha}.`, phase));
  if (header?.worktreeClean !== true) issues.push(issue('RECEIPT_DIRTY_WORKTREE', `${command.boundedLogRef} does not record a clean tracked worktree.`, phase));
  const start = Date.parse(command.startedAt), end = Date.parse(command.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) issues.push(issue('RECEIPT_TIME_INVALID', `${command.boundedLogRef} has invalid timestamps.`, phase));
  if (!command.executableIdentity.includes(nodeVersion)) issues.push(issue('EXECUTABLE_IDENTITY_MISMATCH', `${command.boundedLogRef} was not run by node ${nodeVersion}.`, phase));
  return issues;
}

/** Strips an optional `corepack` and `pnpm@<version>` prefix so `pnpm` argv compare exactly. */
export function normalizePnpmArgv(argv: readonly string[]): string[] {
  const rest = argv[0] === 'corepack' ? argv.slice(1) : [...argv];
  if (rest[0]?.startsWith('pnpm@')) rest[0] = 'pnpm';
  return rest;
}
/** Exact required argv, optionally followed only by `--flag` options. */
export function matchesRequiredCommand(argv: readonly string[], required: readonly string[]): boolean {
  const actual = normalizePnpmArgv(argv);
  const extra = actual.slice(required.length);
  return sameArgv(actual.slice(0, required.length), required) && extra.every(item => item.startsWith('--') && item !== '--' && !isFilteringArg(item));
}

interface PhaseDraft { id: M03PhaseId; cases: Map<string, 'PASS' | 'FAIL' | 'EXPECTED_NEGATIVE' | 'NOT_RUN'>; commands: CommandEvidence[]; artifactRefs: string[]; issues: EvidenceIssue[]; missing: string[] }
const draft = (id: M03PhaseId, caseIds: readonly string[]): PhaseDraft => ({ id, cases: new Map(caseIds.map(caseId => [caseId, 'NOT_RUN'])), commands: [], artifactRefs: [], issues: [], missing: [] });

/** A phase is PASS only with no issue, every required case PASS and a verified receipt; FAIL needs an observed failure. */
function finishPhase(phase: PhaseDraft): PhaseEvidence {
  const requiredCases = [...phase.cases].map(([id, status]) => ({ id, status }));
  const observedFailure = requiredCases.some(item => item.status === 'FAIL') || phase.commands.some(command => command.status === 'FAIL');
  const clean = !phase.issues.length && !phase.missing.length && requiredCases.length > 0 && requiredCases.every(item => item.status === 'PASS' || item.status === 'EXPECTED_NEGATIVE');
  const evidence: PhaseEvidence = { id: phase.id, status: observedFailure ? 'FAIL' : clean ? 'PASS' : 'BLOCKED', requiredCases, commands: phase.commands, artifactRefs: phase.artifactRefs };
  if (evidence.status === 'PASS' && validatePhaseEvidence(evidence).length) evidence.status = 'BLOCKED';
  return evidence;
}

/** Adds verified receipts to the phase; unverifiable receipts are rejected, never counted. */
function takeReceipts(phase: PhaseDraft, inputs: M03FinalInputs, io: ControllerIo): CommandEvidence[] {
  const accepted: CommandEvidence[] = [];
  for (const receipt of inputs.receipts.filter(item => item.phase === phase.id)) {
    const problems = verifyReceipt(receipt.command, io, inputs.nodeVersion, inputs.baseSha, phase.id);
    if (problems.length) { phase.issues.push(...problems); continue; }
    accepted.push(receipt.command);
    phase.commands.push(receipt.command);
    if (!phase.artifactRefs.includes(receipt.command.boundedLogRef)) phase.artifactRefs.push(receipt.command.boundedLogRef);
  }
  return accepted;
}
const brackets = (command: CommandEvidence, from: unknown, to: unknown) =>
  typeof from === 'string' && typeof to === 'string' && Date.parse(command.startedAt) <= Date.parse(from) && Date.parse(from) <= Date.parse(to) && Date.parse(to) <= Date.parse(command.endedAt);

export const digestRef = (path: string, digest: string) => `${path}#sha256=${digest}`;
export const parseDigestRef = (ref: string) => { const at = ref.lastIndexOf('#sha256='); return at < 0 ? null : { path: ref.slice(0, at), sha256: ref.slice(at + 8) }; };

interface SourceContext { lock: SourceLockV3 | null; lockRef: string | null; lockDigest: string | null; current: Partial<Record<BoundSourceField, string>>; issues: EvidenceIssue[]; missing: string[] }
/** Current bound-source blobs must equal the source lock; no drift is accepted for final evidence. */
export function bindSources(baseSha: string, lockPath: string | null, io: ControllerIo): SourceContext {
  const ctx: SourceContext = { lock: null, lockRef: null, lockDigest: null, current: {}, issues: [], missing: [] };
  for (const [field, path] of Object.entries(M03_BOUND_SOURCES) as [BoundSourceField, string][]) {
    const bytes = io.readBytes(path);
    if (bytes) ctx.current[field] = gitBlobSha(bytes);
    else if (field === 'approvalFenceBlobSha') ctx.missing.push(`${path} (#3224 host wiring/live revocation) is not on the bundle base.`);
    else ctx.issues.push(issue('SOURCE_MISSING', `Bound source ${path} is not present.`));
  }
  if (!lockPath) { ctx.missing.push('SourceLockV3 for the exact final integrated base.'); return ctx; }
  const bytes = io.readBytes(lockPath);
  const parsed = sourceLockV3Schema.safeParse(parseJson(bytes));
  if (!bytes || !parsed.success) { ctx.issues.push(issue('SOURCE_LOCK_INVALID', `${lockPath} is missing or not a SourceLockV3.`)); return ctx; }
  ctx.lock = parsed.data; ctx.lockDigest = sha256(bytes); ctx.lockRef = digestRef(lockPath, ctx.lockDigest);
  if (parsed.data.executionBaseSha !== baseSha) ctx.issues.push(issue('STALE_SOURCE_LOCK', `Source lock base ${parsed.data.executionBaseSha} is not the bundle base ${baseSha}.`));
  for (const [field, path] of Object.entries(M03_BOUND_SOURCES) as [BoundSourceField, string][]) {
    const entry = parsed.data.inspectedPaths.find(item => item.path === path);
    if (!entry) ctx.issues.push(issue('SOURCE_LOCK_INCOMPLETE', `Source lock does not inspect ${path}.`));
    else if (ctx.current[field] && entry.blobSha !== ctx.current[field]) ctx.issues.push(issue('STALE_BACKEND_SOURCE', `${path} blob ${ctx.current[field]} differs from the locked ${entry.blobSha}.`));
    if (parsed.data.approvedDrift.some(item => item.path === path)) ctx.issues.push(issue('UNREVIEWED_DRIFT', `Final evidence accepts no drift for bound source ${path}.`));
  }
  return ctx;
}

const tokenContext = z.object({ integrityLevel: z.string(), elevated: z.boolean(), administratorsGroupMember: z.boolean() });
const standardUser = (token: z.infer<typeof tokenContext>) => token.integrityLevel === 'Medium' && !token.elevated && !token.administratorsGroupMember;
const nativeProofShape = z.object({
  schemaVersion: z.number().refine(version => version === NATIVE_PROOF_SCHEMA_VERSION), proofKind: z.literal('WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK'), nativeTokenProof: z.literal(true),
  backendId: z.literal(BACKEND_ID), reviewerApproval: z.boolean(), status: z.string(), gitHead: sha1, worktreeCleanBeforeProof: z.boolean(),
  startedAt: z.string(), completedAt: z.string(), host: z.object({ platform: z.string(), osRelease: z.string() }), hostTokenContext: tokenContext,
  approvedConfiguration: z.object({ backendId: z.string(), launcherSha256: Sha256Hex, launcherSourceBlobSha: sha1, backendSourceBlobSha: sha1, proofScriptBlobSha: sha1, osRelease: z.string() }),
  cases: z.array(z.object({ caseId: z.string(), status: z.string() })),
});
const packagedProofShape = z.object({
  schemaVersion: z.literal(1), proofKind: z.literal('WINDOWS_APPCONTAINER_PACKAGED_LAUNCHER_NO_NETWORK'), backendId: z.literal(BACKEND_ID),
  nativeTokenProof: z.literal(true), candidateOnly: z.literal(true), independentSecurityReview: z.literal('ABSENT'), operatorSourceLockApproval: z.literal('ABSENT'),
  networkPolicy: z.literal('none only; allowlist fails closed'), reviewerApproval: z.boolean(), activates: z.boolean(), status: z.string(), harness: z.object({ gitBlobSha: sha1 }),
  packagedBinding: z.object({
    gitHead: sha1, trackedWorktreeClean: z.boolean(),
    inputs: z.object({ ok: z.boolean(), launcherSha256: Sha256Hex }),
    sourceBlobs: z.array(z.object({ path: z.string(), gitHead: sha1, match: z.boolean() })),
    hostConfigBlob: z.object({ path: z.string(), gitHead: sha1, match: z.boolean() }),
    hostRuntimeBlobs: z.array(z.object({ path: z.string(), gitHead: sha1.nullable(), present: z.boolean(), match: z.boolean() })),
    rebuild: z.object({ matchesPackaged: z.boolean() }), installed: z.object({ launcherSha256: Sha256Hex, sameLauncherAsUnpacked: z.boolean() }),
  }),
  matrixRun: z.object({ startedAt: z.string(), completedAt: z.string(), osRelease: z.string(), launcherSha256: Sha256Hex, hostTokenContext: tokenContext }),
  cases: z.array(z.object({ caseId: z.string(), kind: z.string(), status: z.enum(['PASS', 'FAIL', 'BLOCKED', 'INCONCLUSIVE']) })),
});

/** Reads a pinned proof artifact; altered bytes are never parsed or consumed. */
function readPinned(phase: PhaseDraft, pin: { path: string; sha256: string } | null, io: ControllerIo, missing: string): unknown {
  if (!pin) { phase.missing.push(missing); return undefined; }
  const bytes = io.readBytes(pin.path);
  if (!bytes) { phase.missing.push(`${pin.path} is not present.`); return undefined; }
  if (sha256(bytes) !== pin.sha256) { phase.issues.push(issue('PROOF_DIGEST_MISMATCH', `${pin.path} bytes differ from the pinned sha256.`, phase.id)); return undefined; }
  phase.artifactRefs.push(digestRef(pin.path, pin.sha256));
  return parseJson(bytes);
}
/** Required rows take the recorded status; binding problems discard every row (stale evidence is not a result). */
function applyRows(phase: PhaseDraft, rows: { caseId: string; status: string }[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.caseId)) phase.issues.push(issue('DUPLICATE_CASE', `Case ${row.caseId} appears twice.`, phase.id));
    seen.add(row.caseId);
    if (phase.cases.has(row.caseId)) phase.cases.set(row.caseId, row.status === 'PASS' ? 'PASS' : row.status === 'FAIL' ? 'FAIL' : 'NOT_RUN');
    else if (row.status !== 'PASS') phase.issues.push(issue('NON_PASS_ROW', `Additional case ${row.caseId} is ${row.status}; BLOCKED or INCONCLUSIVE is never PASS.`, phase.id));
  }
  for (const [id, status] of phase.cases) if (status === 'NOT_RUN' && !seen.has(id)) phase.missing.push(`Required case ${id} is absent from the artifact.`);
  if (phase.issues.some(item => item.code !== 'NON_PASS_ROW')) for (const id of phase.cases.keys()) phase.cases.set(id, 'NOT_RUN');
}

function nativePhase(inputs: M03FinalInputs, io: ControllerIo, ctx: SourceContext): { phase: PhaseDraft; launcherSha256?: string } {
  const phase = draft('repository-native-proof', REQUIRED_NATIVE_PROOF_CASE_IDS);
  const raw = readPinned(phase, inputs.nativeProof, io, 'Repository native proof: 31-case scripts/prove-windows-appcontainer-backend.ts run as a standard user at the final base.');
  if (raw === undefined) return { phase };
  const parsed = nativeProofShape.safeParse(raw);
  if (!parsed.success) { phase.issues.push(issue('PROOF_SHAPE_INVALID', `Native proof is not a schemaVersion ${NATIVE_PROOF_SCHEMA_VERSION} windows-appcontainer-v1 native-token artifact.`, phase.id)); return { phase }; }
  const proof = parsed.data, approved = proof.approvedConfiguration;
  const bad = (code: string, message: string) => phase.issues.push(issue(code, message, phase.id));
  if (proof.reviewerApproval) bad('SELF_APPROVAL_CLAIM', 'A proof artifact cannot carry reviewer approval.');
  if (proof.gitHead !== inputs.baseSha) bad('STALE_PROOF_BASE', `Native proof ran at ${proof.gitHead}, not the bundle base ${inputs.baseSha}.`);
  if (!proof.worktreeCleanBeforeProof) bad('DIRTY_PROOF_WORKTREE', 'Native proof ran on a dirty worktree.');
  if (proof.host.platform !== 'win32' || proof.host.osRelease !== inputs.osRelease || approved.osRelease !== inputs.osRelease) bad('PLATFORM_MISMATCH', `Native proof platform ${proof.host.platform} ${proof.host.osRelease} is not win32 ${inputs.osRelease}.`);
  if (!standardUser(proof.hostTokenContext)) bad('PRIVILEGED_PROOF_TOKEN', 'Native proof host token is not a Medium, non-elevated, non-administrator user.');
  if (approved.backendId !== BACKEND_ID) bad('BACKEND_MISMATCH', `Native proof approved backend ${approved.backendId} is not ${BACKEND_ID}.`);
  for (const field of ['launcherSourceBlobSha', 'backendSourceBlobSha', 'proofScriptBlobSha'] as const)
    if (approved[field] !== ctx.current[field]) bad('STALE_BACKEND_SOURCE', `Native proof ${field} ${approved[field]} differs from the current ${M03_BOUND_SOURCES[field]} blob.`);
  const launcher = inputs.launcherPath ? io.readBytes(inputs.launcherPath) : null;
  if (!inputs.launcherPath) phase.missing.push('Exact rebuilt launcher executable bytes (launcherPath).');
  else if (!launcher) phase.missing.push(`${inputs.launcherPath} is not present.`);
  else if (sha256(launcher) !== approved.launcherSha256) bad('EXECUTABLE_DIGEST_MISMATCH', `${inputs.launcherPath} differs from the proven launcher ${approved.launcherSha256}.`);
  const allPass = proof.cases.length > 0 && proof.cases.every(row => row.status === 'PASS');
  if ((proof.status === 'PASS') !== allPass) bad('STATUS_MISMATCH', `Native proof status ${proof.status} is not the roll-up of its rows.`);
  applyRows(phase, proof.cases);
  const receipts = takeReceipts(phase, inputs, io);
  if (!receipts.some(command => command.status === 'PASS' && command.argv.includes('scripts/prove-windows-appcontainer-backend.ts') && brackets(command, proof.startedAt, proof.completedAt)))
    phase.missing.push('A verified PASS command receipt for the native proof run that brackets its startedAt/completedAt.');
  return { phase, launcherSha256: approved.launcherSha256 };
}

function packagedPhase(inputs: M03FinalInputs, io: ControllerIo, ctx: SourceContext, nativeLauncher?: string): PhaseDraft {
  const phase = draft('packaged-launcher-proof', REQUIRED_PACKAGED_CASE_IDS);
  const raw = readPinned(phase, inputs.packagedProof, io, 'Packaged-launcher proof regenerated at the final base (scripts/prove-windows-appcontainer-packaged.ts drive).');
  if (raw === undefined) return phase;
  const parsed = packagedProofShape.safeParse(raw);
  if (!parsed.success) { phase.issues.push(issue('PROOF_SHAPE_INVALID', 'Packaged proof is not a schemaVersion 1 packaged-launcher artifact.', phase.id)); return phase; }
  const proof = parsed.data, binding = proof.packagedBinding;
  const bad = (code: string, message: string) => phase.issues.push(issue(code, message, phase.id));
  if (proof.reviewerApproval || proof.activates) bad('SELF_APPROVAL_CLAIM', 'A packaged proof cannot approve or activate anything.');
  if (proof.harness.gitBlobSha !== ctx.current.packagedHarnessBlobSha) bad('STALE_HARNESS', `Packaged proof harness ${proof.harness.gitBlobSha} is not the current harness blob.`);
  if (binding.gitHead !== inputs.baseSha) bad('STALE_PROOF_BASE', `Packaged proof bound ${binding.gitHead}, not the bundle base ${inputs.baseSha}.`);
  if (!binding.trackedWorktreeClean || !binding.inputs.ok || !binding.rebuild.matchesPackaged || !binding.installed.sameLauncherAsUnpacked) bad('PACKAGED_BINDING_FAILED', 'Packaged binding is not clean, verified, reproducible and installed.');
  for (const item of [...binding.sourceBlobs, binding.hostConfigBlob]) {
    const field = (Object.entries(M03_BOUND_SOURCES) as [BoundSourceField, string][]).find(([, path]) => path === item.path)?.[0];
    if (!item.match || !field || item.gitHead !== ctx.current[field]) bad('STALE_BACKEND_SOURCE', `Packaged source ${item.path} is not bound to the current blob.`);
  }
  for (const path of HOST_RUNTIME_SOURCES) {
    const item = binding.hostRuntimeBlobs.find(entry => entry.path === path);
    const field = (Object.entries(M03_BOUND_SOURCES) as [BoundSourceField, string][]).find(([, sourcePath]) => sourcePath === path)?.[0];
    if (!item?.present || !item.match || !field || item.gitHead !== ctx.current[field]) bad('STALE_HOST_RUNTIME_SOURCE', `Packaged host runtime source ${path} is absent or not bound to the current blob.`);
  }
  const launchers = new Set([binding.inputs.launcherSha256, binding.installed.launcherSha256, proof.matrixRun.launcherSha256, ...(nativeLauncher ? [nativeLauncher] : [])]);
  if (launchers.size !== 1) bad('EXECUTABLE_DIGEST_MISMATCH', 'Packaged, installed, matrix and native launcher digests differ.');
  if (proof.matrixRun.osRelease !== inputs.osRelease) bad('PLATFORM_MISMATCH', `Packaged matrix ran on ${proof.matrixRun.osRelease}, not ${inputs.osRelease}.`);
  if (!standardUser(proof.matrixRun.hostTokenContext)) bad('PRIVILEGED_PROOF_TOKEN', 'Packaged matrix host token is not a standard user.');
  if (proof.status !== packagedRollUp(proof.cases)) bad('STATUS_MISMATCH', `Packaged status ${proof.status} is not the roll-up ${packagedRollUp(proof.cases)} of its rows.`);
  applyRows(phase, proof.cases);
  const receipts = takeReceipts(phase, inputs, io);
  if (!receipts.some(command => command.status === 'PASS' && command.argv.includes('scripts/prove-windows-appcontainer-packaged.ts') && brackets(command, proof.matrixRun.startedAt, proof.matrixRun.completedAt)))
    phase.missing.push('A verified PASS command receipt for the packaged drive that brackets matrixRun startedAt/completedAt.');
  return phase;
}

function wiringPhase(inputs: M03FinalInputs, io: ControllerIo, ctx: SourceContext): PhaseDraft {
  const phase = draft('host-wiring-live-revocation', REQUIRED_WIRING_TEST_FILES);
  if (!ctx.current.approvalFenceBlobSha) phase.missing.push('Host wiring with live revocation (#3224) merged into the bundle base.');
  for (const command of takeReceipts(phase, inputs, io)) {
    if (!normalizePnpmArgv(command.argv).includes('vitest')) continue;
    if (command.argv.some(isFilteringArg)) { phase.issues.push(issue('FILTERED_SUITE_RECEIPT', `${command.boundedLogRef} narrows the suites and cannot stand for them.`, phase.id)); continue; }
    for (const file of REQUIRED_WIRING_TEST_FILES) if (command.argv.includes(file))
      phase.cases.set(file, command.status === 'FAIL' ? 'FAIL' : command.status === 'PASS' && phase.cases.get(file) !== 'FAIL' ? 'PASS' : phase.cases.get(file)!);
  }
  for (const [file, status] of phase.cases) if (status === 'NOT_RUN') phase.missing.push(`A verified vitest receipt covering ${file}.`);
  return phase;
}

function validationPhase(inputs: M03FinalInputs, io: ControllerIo, ctx: SourceContext): PhaseDraft {
  const phase = draft('validation-commands', Object.keys(REQUIRED_VALIDATION_COMMANDS));
  if (ctx.lockRef) phase.artifactRefs.push(ctx.lockRef);
  for (const command of takeReceipts(phase, inputs, io))
    for (const [id, argv] of Object.entries(REQUIRED_VALIDATION_COMMANDS)) if (matchesRequiredCommand(command.argv, argv))
      phase.cases.set(id, command.status === 'FAIL' ? 'FAIL' : command.status === 'PASS' && phase.cases.get(id) !== 'FAIL' ? 'PASS' : phase.cases.get(id)!);
  for (const [id, status] of phase.cases) if (status === 'NOT_RUN') phase.missing.push(`A verified receipt for ${REQUIRED_VALIDATION_COMMANDS[id]!.join(' ')} at the bundle base.`);
  return phase;
}

interface ReleaseBindings {
  expected?: M03ReleaseAuthorizationExpected;
  authorizationBytes?: Buffer;
  securityReportBytes?: Buffer;
  operatorReportBytes?: Buffer;
  missing: string[];
}
function finalInputBytesRepresentInputs(inputs: M03FinalInputs, bytes: Buffer): boolean {
  try {
    const parsed = m03FinalInputsSchema.safeParse(parseJson(bytes));
    return parsed.success && canonicalJson(parsed.data) === canonicalJson(inputs);
  } catch { return false; }
}

/** Recomputes every release-authorization binding from exact bytes and current source; nothing is read back out of the signed object. */
function releaseAuthorizationBindings(inputs: M03FinalInputs, io: ControllerIo, ctx: SourceContext, release: M03ReleaseAuthorizationEvaluationInput): ReleaseBindings {
  const missing: string[] = [];
  const bytesFor = (path: string | null, label: string): Buffer | null => {
    if (!path) { missing.push(`${label} path is absent.`); return null; }
    const bytes = io.readBytes(path);
    if (!bytes) missing.push(`${label} ${path} is not present.`);
    return bytes;
  };
  const authorizationBytes = bytesFor(release.artifactPath, 'Release authorization artifact');
  const securityReportBytes = bytesFor(release.securityReviewReportPath, 'Independent security review report');
  const operatorReportBytes = bytesFor(release.operatorSourceLockReportPath, 'Operator source-lock report');
  const lockBytes = inputs.sourceLockPath ? bytesFor(inputs.sourceLockPath, 'Source lock') : null;
  const nativeBytes = inputs.nativeProof ? bytesFor(inputs.nativeProof.path, 'Native proof artifact') : null;
  const packagedBytes = inputs.packagedProof ? bytesFor(inputs.packagedProof.path, 'Packaged proof artifact') : null;
  const launcherBytes = inputs.launcherPath ? bytesFor(inputs.launcherPath, 'Launcher executable') : null;
  if (!inputs.sourceLockPath) missing.push('Source lock path is absent.');
  if (!inputs.nativeProof) missing.push('Native proof pin is absent.');
  if (!inputs.packagedProof) missing.push('Packaged proof pin is absent.');
  if (!inputs.launcherPath) missing.push('Launcher path is absent.');
  if (!release.finalInputBytes?.length) missing.push('Exact final-input manifest bytes for release-authorization verification.');
  else if (!finalInputBytesRepresentInputs(inputs, release.finalInputBytes)) missing.push('Exact final-input manifest bytes that decode to the same final-input object being evaluated.');
  if (new Set([release.artifactPath, release.securityReviewReportPath, release.operatorSourceLockReportPath]).size !== 3) missing.push('Release authorization, security review report and operator source-lock report paths must be three distinct artifacts.');
  const blob = (field: BoundSourceField): string | null => ctx.current[field] ?? null;
  const fixedBlobs = {
    launcherSourceBlobSha: blob('launcherSourceBlobSha'), backendSourceBlobSha: blob('backendSourceBlobSha'), proofScriptBlobSha: blob('proofScriptBlobSha'),
    packagedHarnessBlobSha: blob('packagedHarnessBlobSha'), hostConfigBlobSha: blob('hostConfigBlobSha'),
  };
  for (const [field, value] of Object.entries(fixedBlobs)) if (!value) missing.push(`Current blob for ${field} is unavailable.`);
  const hostRuntimeBlobs: {path: string; blobSha: string}[] = [];
  for (const path of [...HOST_RUNTIME_SOURCES].sort()) {
    const field = (Object.entries(M03_BOUND_SOURCES) as [BoundSourceField, string][]).find(([, sourcePath]) => sourcePath === path)?.[0];
    const value = field ? ctx.current[field] : undefined;
    if (!field || !value) missing.push(`Current controller-bound host runtime blob for ${path} is unavailable.`);
    else hostRuntimeBlobs.push({path, blobSha: value});
  }
  if (authorizationBytes && securityReportBytes && operatorReportBytes && new Set([sha256(authorizationBytes), sha256(securityReportBytes), sha256(operatorReportBytes)]).size !== 3)
    missing.push('Release authorization, security review report and operator source-lock report bytes must be three distinct artifacts.');
  if (missing.length || !authorizationBytes || !securityReportBytes || !operatorReportBytes || !lockBytes || !nativeBytes || !packagedBytes || !launcherBytes) return {missing};
  return {
    missing,
    authorizationBytes, securityReportBytes, operatorReportBytes,
    expected: {
      baseSha: inputs.baseSha,
      sourceLockSha256: sha256(lockBytes),
      finalInputsSha256: sha256(release.finalInputBytes),
      nativeProofSha256: sha256(nativeBytes),
      packagedProofSha256: sha256(packagedBytes),
      launcherSha256: sha256(launcherBytes),
      ...(fixedBlobs as Record<keyof typeof fixedBlobs, string>),
      hostRuntimeBlobs,
      osRelease: inputs.osRelease,
      securityReviewReportSha256: sha256(securityReportBytes),
      operatorSourceLockReportSha256: sha256(operatorReportBytes),
    },
  };
}

/** The review phase passes only for a cryptographically valid external dual-role release authorization plus verified role-artifact receipts. */
function reviewPhase(inputs: M03FinalInputs, io: ControllerIo, ctx: SourceContext, release: M03ReleaseAuthorizationEvaluationInput | undefined, technicalEvidencePass: boolean): PhaseDraft {
  const phase = draft('independent-security-review', ['independent-security-review', 'operator-source-lock-approval']);
  const receipts = takeReceipts(phase, inputs, io);
  if (!release) {
    phase.missing.push('External M03 final-evidence release authorization with distinct independent security-review and operator source-lock signatures; self-review is never independent.');
    return phase;
  }
  if (!technicalEvidencePass) {
    phase.missing.push('Release authorization cannot count because the technical evidence phases are not all PASS.');
    return phase;
  }
  const bindings = releaseAuthorizationBindings(inputs, io, ctx, release);
  phase.missing.push(...bindings.missing);
  if (!bindings.expected || !bindings.authorizationBytes) return phase;
  const artifact = parseJson(bindings.authorizationBytes);
  const verified = verifyM03ReleaseAuthorization(artifact, bindings.expected, {
    readTrustAnchor: () => release.trustAnchor,
    now: () => release.now ?? new Date(),
    ...(release.recordStatement ? {recordStatement: release.recordStatement} : {}),
  }, release.roleKeyIds);
  if (!verified.ok) {
    phase.issues.push(issue('RELEASE_AUTHORIZATION_INVALID', `${verified.failure}: ${verified.detail}`, phase.id));
    return phase;
  }
  for (const [path, bytes] of [
    [release.artifactPath, bindings.authorizationBytes],
    [release.securityReviewReportPath, bindings.securityReportBytes],
    [release.operatorSourceLockReportPath, bindings.operatorReportBytes],
  ] as const) if (bytes) phase.artifactRefs.push(digestRef(path, sha256(bytes)));
  const covers = (path: string) => receipts.some(command => (command.status === 'PASS' || command.status === 'EXPECTED_NEGATIVE') && command.argv.includes(path));
  if (covers(release.securityReviewReportPath)) phase.cases.set('independent-security-review', 'PASS');
  else phase.missing.push(`A verified PASS command receipt whose argv includes independent security review report ${release.securityReviewReportPath}.`);
  if (covers(release.operatorSourceLockReportPath)) phase.cases.set('operator-source-lock-approval', 'PASS');
  else phase.missing.push(`A verified PASS command receipt whose argv includes operator source-lock report ${release.operatorSourceLockReportPath}.`);
  return phase;
}

export interface LegacyRecordState { path: string; preserved: boolean; outcome: unknown; migration: 'HOLD_CONTRACT_SHAPE'; parsesAsV3: boolean }
export function checkLegacyRecord(io: ControllerIo): LegacyRecordState {
  const bytes = io.readBytes(LEGACY_M03_RECORD.path), raw = parseJson(bytes) as { outcome?: unknown } | undefined;
  return { path: LEGACY_M03_RECORD.path, preserved: !!bytes && sha256(bytes) === LEGACY_M03_RECORD.sha256, outcome: raw?.outcome,
    migration: 'HOLD_CONTRACT_SHAPE', parsesAsV3: implementationEvidenceV3Schema.safeParse(raw).success };
}

export interface ExistingBundleAudit { path: string; schemaValid: boolean; computedStatus: BundleStatus | null; issues: string[]; reviewerApproval: boolean | null }
/** Validates earlier V3 bundles with the shared owner; their status is computed, never taken from prose. */
export function auditExistingM03Bundles(io: ControllerIo, paths: readonly string[] = EXISTING_M03_V3_BUNDLES): ExistingBundleAudit[] {
  return paths.map(path => {
    const parsed = implementationEvidenceV3Schema.safeParse(parseJson(io.readBytes(path)));
    if (!parsed.success) return { path, schemaValid: false, computedStatus: null, issues: ['SCHEMA_INVALID'], reviewerApproval: null };
    return { path, schemaValid: true, computedStatus: bundleStatus(parsed.data.phases), reviewerApproval: parsed.data.reviewerApproval,
      issues: validateImplementationEvidence(parsed.data, { expectedBaseSha: parsed.data.baseSha }).map(item => item.code) };
  });
}

const flagState = () => M03_FLAGS.map(key => ({ key, enabled: false }));
const flagsDefaultOff = () => M03_FLAGS.every(key => HOST_FLAG_REGISTRY[key].default === false);

export interface M03FinalResult {
  status: BundleStatus; accepted: boolean; phases: PhaseEvidence[]; bundle: ImplementationEvidenceV3 | null;
  issues: EvidenceIssue[]; missingInputs: { phase: string; input: string }[]; legacy: LegacyRecordState; remainingGates: string[];
}

/** Computes the final M03 bundle from recorded inputs. accepted needs PASS, no issue, no missing input and no hold. */
export function evaluateM03FinalEvidence(rawInputs: unknown, io: ControllerIo, options: M03EvaluationOptions = {}): M03FinalResult {
  const inputs = m03FinalInputsSchema.parse(rawInputs);
  const ctx = bindSources(inputs.baseSha, inputs.sourceLockPath, io);
  const native = nativePhase(inputs, io, ctx);
  const technicalDrafts = [native.phase, packagedPhase(inputs, io, ctx, native.launcherSha256), wiringPhase(inputs, io, ctx), validationPhase(inputs, io, ctx)];
  const technicalEvidencePass = technicalDrafts.every(item => finishPhase(item).status === 'PASS');
  const drafts = [...technicalDrafts, reviewPhase(inputs, io, ctx, options.releaseAuthorization, technicalEvidencePass)];
  const phases = drafts.map(finishPhase);
  const legacy = checkLegacyRecord(io);
  const issues = [...ctx.issues, ...drafts.flatMap(item => item.issues)];
  if (!legacy.preserved) issues.push(issue('LEGACY_RECORD_ALTERED', `${LEGACY_M03_RECORD.path} must stay byte-identical history.`));
  if (!flagsDefaultOff()) issues.push(issue('FLAG_DEFAULT_CHANGED', 'An M03 host flag no longer defaults to false.'));
  if (!inputs.platform.includes('win32')) issues.push(issue('PLATFORM_MISMATCH', 'The M03 native bundle platform must be win32.'));
  const missingInputs = [...ctx.missing.map(input => ({ phase: 'source', input })), ...drafts.flatMap(item => item.missing.map(input => ({ phase: item.id, input })))];
  const remainingGates = [...new Set([...inputs.remainingGates, ...STANDING_GATES, ...missingInputs.map(item => `${item.phase}: ${item.input}`), ...issues.map(item => `${item.phase ?? 'bundle'}: ${item.code}: ${item.message}`)])];
  let bundle: ImplementationEvidenceV3 | null = null;
  if (ctx.lock && ctx.lockDigest) {
    bundle = implementationEvidenceV3Schema.parse({
      schemaVersion: 3, bundleId: inputs.bundleId, baseSha: inputs.baseSha, sourceLockDigest: ctx.lockDigest, platform: inputs.platform,
      nodeVersion: inputs.nodeVersion, packageManagerVersion: inputs.packageManagerVersion, phases, changedFiles: inputs.changedFiles,
      dependencyContracts: ctx.lock.publicContracts, flags: flagState(), remainingGates, reviewerApproval: false,
    });
    issues.push(...validateImplementationEvidence(bundle, { expectedBaseSha: ctx.lock.executionBaseSha, requiredContracts: ctx.lock.publicContracts }));
  }
  const status = bundleStatus(phases);
  const accepted = status === 'PASS' && !!bundle && !issues.length && !missingInputs.length && !remainingGates.some(gate => gate.startsWith('HOLD_'));
  return { status, accepted, phases, bundle, issues, missingInputs, legacy, remainingGates };
}

export interface ConsumptionResult { accepted: boolean; status: BundleStatus | null; issues: EvidenceIssue[] }
/** Re-derives the bundle from its inputs and current bytes; the bundle's own phases, cases and gates are never trusted.
 * Any altered proof, lock, log, backend source or launcher therefore fails, and so does any edited field. */
export function consumeM03FinalBundle(bytes: Buffer, rawInputs: unknown, io: ControllerIo, options: M03EvaluationOptions = {}): ConsumptionResult {
  const parsed = implementationEvidenceV3Schema.safeParse(parseJson(bytes));
  if (!parsed.success) return { accepted: false, status: null, issues: [issue('BUNDLE_SHAPE_INVALID', 'Not an ImplementationEvidenceV3 bundle.')] };
  const inputs = m03FinalInputsSchema.safeParse(rawInputs);
  if (!inputs.success) return { accepted: false, status: null, issues: [issue('INPUTS_INVALID', 'The bundle inputs manifest is missing or invalid.')] };
  const derived = evaluateM03FinalEvidence(inputs.data, io, options);
  const issues = [...derived.issues];
  if (!derived.bundle || JSON.stringify(derived.bundle) !== JSON.stringify(parsed.data))
    issues.push(issue('BUNDLE_NOT_REDERIVED', 'The bundle differs from the one its inputs and the current bytes produce.'));
  return { accepted: derived.accepted && !issues.length, status: derived.status, issues };
}

/** Writes a new accepted bundle file; never the legacy record, an earlier bundle, or an existing path. */
export function publishM03FinalBundle(result: Pick<M03FinalResult, 'accepted' | 'bundle'>, target: string, write: { exists(path: string): boolean; write(path: string, text: string): void }): string {
  const normalized = target.split(String.fromCharCode(92)).join('/');
  if (normalized === LEGACY_M03_RECORD.path || EXISTING_M03_V3_BUNDLES.includes(normalized)) throw new Error(`Refusing to overwrite preserved evidence ${normalized}.`);
  if (!normalized.startsWith(`${M03_DIRECTORY}/M03-verification-final-`) || !normalized.endsWith('.json')) throw new Error(`Final bundles are written as ${M03_DIRECTORY}/M03-verification-final-<id>.json.`);
  if (!result.accepted || !result.bundle) throw new Error('Only an accepted PASS bundle with no issue, missing input or hold is published.');
  if (write.exists(normalized)) throw new Error(`${normalized} already exists; evidence is append-only.`);
  const text = `${JSON.stringify(result.bundle, null, 2)}\n`;
  write.write(normalized, text);
  return normalized;
}

function main(argv: string[]) {
  const option = (name: string) => { const at = argv.indexOf(name); return at < 0 ? null : argv[at + 1] ?? null; };
  const inputsPath = option('--inputs'), root = process.cwd(), io = repositoryIo(root);
  if (!inputsPath) {
    console.log(JSON.stringify({ legacy: checkLegacyRecord(io), existingBundles: auditExistingM03Bundles(io), activationAuthorized: false }, null, 2));
    return;
  }
  const inputBytes = io.readBytes(inputsPath);
  const authorizationPath = option('--release-authorization'), securityReviewReportPath = option('--security-review-report'), operatorSourceLockReportPath = option('--operator-source-lock-report');
  const releaseAuthorization = authorizationPath && securityReviewReportPath && operatorSourceLockReportPath && inputBytes ? {
    artifactPath: authorizationPath, securityReviewReportPath, operatorSourceLockReportPath, finalInputBytes: inputBytes,
    trustAnchor: readWindowsTrustAnchor(), now: new Date(),
  } : undefined;
  const result = evaluateM03FinalEvidence(parseJson(inputBytes), io, releaseAuthorization ? {releaseAuthorization} : {});
  const target = option('--write');
  const written = target ? publishM03FinalBundle(result, target, { exists: path => existsSync(resolve(root, path)), write: (path, text) => writeFileSync(resolve(root, path), text, { flag: 'wx' }) }) : null;
  console.log(JSON.stringify({ status: result.status, accepted: result.accepted, written, phases: result.phases.map(phase => ({ id: phase.id, status: phase.status })),
    issues: result.issues, missingInputs: result.missingInputs, legacy: result.legacy, reviewerApproval: false, activationAuthorized: false }, null, 2));
  if (argv.includes('--require-pass') && !result.accepted) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
