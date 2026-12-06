import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HarnessError, type Thread } from '../packages/contracts/index.ts';
import type { ActorRole } from '../packages/contracts/tool-effects.ts';
import { authorize, buildToolRegistry, ToolAuthority, TOOL_COVERAGE_NOTES, type RegistryEntry } from '../packages/core/tool-authority.ts';
import { createToolEffectFlags, ToolEffectLedger } from '../packages/core/tool-effects.ts';
import { createEffectAuthenticator } from '../packages/core/host-effect-authenticator.ts';
import { digest, Store } from '../packages/storage/store.ts';

const ACTOR_ROLES: readonly ActorRole[] = ['user', 'run', 'planning_child', 'learning', 'side', 'background_read'];
const COMMAND = 'pnpm exec tsx scripts/tool-authority-matrix.ts --out docs/review-evidence/issue-3503/tool-authority-matrix.json --markdown docs/review-evidence/issue-3503/tool-authority-matrix.md';

export interface ToolAuthorityMatrixRow {
  id: string;
  risk: RegistryEntry['risk'];
  replayClass: RegistryEntry['replayClass'];
  executorBinding: RegistryEntry['executorBinding'];
  approval: RegistryEntry['approval'];
  allowedRoles: ActorRole[];
  positiveAdmission: 'ALLOW' | 'REQUIRE_APPROVAL';
  positiveEvidence: 'DISPATCH_SUCCEEDED' | 'APPROVAL_REQUIRED_NO_DISPATCH';
  denyEvidence: 'ROLE_DENIED_RECORDED';
  ownerRevocationEvidence: 'OWNER_REVOKED';
  cancelEvidence: 'CANCEL_TRANSITION_RETAINED' | 'NOT_RUN_NO_APPROVAL_VEHICLE';
  historyEvidence: 'SUCCEEDED_TRANSITIONS_RETAINED' | 'PREPARED_APPROVAL_GATE_RETAINED';
  positiveTransitions: string[];
  cancelTransitions: string[];
  notes: string[];
}

export interface ToolAuthorityMatrix {
  schemaVersion: 1;
  kind: 'TOOL_AUTHORITY_MATRIX_V1';
  evidenceClass: 'SYNTHETIC_OFFLINE_AUTHORITY_LEDGER';
  command: string;
  generatedAt: string;
  platform: string;
  nodeVersion: string;
  registryDigest: string;
  registryEntries: number;
  rows: ToolAuthorityMatrixRow[];
  coverageGaps: { entryPoint: string; status: 'COVERAGE_GAP'; reason: string }[];
  limitations: string[];
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function transitions(record: { transitions: { from: string | null; to: string }[] } | null | undefined): string[] {
  return (record?.transitions ?? []).map(row => `${row.from ?? 'NONE'}>${row.to}`);
}

function registryBinding(entry: RegistryEntry) {
  return {
    id: entry.id,
    version: entry.version,
    schemaDigest: entry.schemaDigest,
    risk: entry.risk,
    replayClass: entry.replayClass,
    allowedRoles: entry.allowedRoles,
    executorBinding: entry.executorBinding,
    approval: entry.approval,
  };
}

export function toolAuthorityRegistryDigest(registry: readonly RegistryEntry[]): string {
  return digest(registry.map(registryBinding));
}

function threadFixture(): Thread {
  return {
    id: 'thread-matrix', title: 'authority matrix', projectName: null, createdAt: '', updatedAt: '', status: 'working',
    epoch: 1, runId: 'run-matrix', modelId: 'test/model', sessionPath: null, accountId: 'acct-matrix', projectId: 'project-matrix', workspaceId: 'workspace-matrix',
  } as Thread;
}

async function expectHarnessError(promise: Promise<unknown>, code: string, context: string): Promise<void> {
  const failure = await promise.then(() => null, error => error);
  assert(failure instanceof HarnessError, `${context}: expected ${code}, got no HarnessError`);
  assert(failure.code === code, `${context}: expected ${code}, got ${failure.code}`);
}

export async function buildToolAuthorityMatrix(now = () => new Date()): Promise<ToolAuthorityMatrix> {
  const root = await mkdtemp(join(tmpdir(), 'tool-authority-matrix-'));
  const signer = createEffectAuthenticator(randomBytes(32), randomUUID());
  try {
    const store = new Store(join(root, 'state'));
    try {
      const registry = buildToolRegistry();
      const authority = new ToolAuthority(registry);
      const ledger = new ToolEffectLedger(store, authority, createToolEffectFlags({ 'audit.effectsV1': true, 'security.authorityV1': true }), signer);
      const thread = threadFixture();
      const owner = { threadId: thread.id, runId: thread.runId, epoch: thread.epoch, projectId: thread.projectId ?? null, workspaceId: thread.workspaceId ?? null, accountBinding: thread.accountId ?? null };
      const current = { epoch: thread.epoch, runId: thread.runId, accountId: thread.accountId ?? null, projectId: thread.projectId ?? null, workspaceId: thread.workspaceId ?? null };
      const rows: ToolAuthorityMatrixRow[] = [];

      for (const entry of registry) {
        const positiveRole = entry.allowedRoles[0]!;
        const deniedRole = ACTOR_ROLES.find(role => !entry.allowedRoles.includes(role));
        assert(deniedRole, `${entry.id}: registry entry admits every actor role, so the matrix cannot prove role denial`);
        const positiveDecision = authorize(entry, positiveRole, owner, current);
        assert(positiveDecision.kind !== 'DENY', `${entry.id}: exact owner/role positive admission unexpectedly denied`);
        assert(authorize(entry, deniedRole, owner, current).kind === 'DENY', `${entry.id}: disallowed role was not denied`);
        const revoked = authorize(entry, positiveRole, { ...owner, epoch: owner.epoch + 1 }, current);
        assert(revoked.kind === 'DENY' && revoked.reason === 'owner_revoked', `${entry.id}: stale owner was not denied as owner_revoked`);

        const deniedId = `matrix:${entry.id}:deny`;
        let deniedExecutorRuns = 0;
        await expectHarnessError(ledger.invoke({
          call: { name: entry.id, args: { commandId: deniedId } }, ctx: { threadId: thread.id, runId: thread.runId, epoch: thread.epoch }, thread, role: deniedRole,
        }, async () => { deniedExecutorRuns++; return null; }), 'AUTHORITY_DENIED', `${entry.id}: denied invocation`);
        assert(deniedExecutorRuns === 0, `${entry.id}: denied invocation reached the executor`);
        assert(ledger.get(deniedId)?.state === 'DENIED', `${entry.id}: denied invocation did not retain a DENIED receipt`);

        const notes: string[] = [];
        let positiveEvidence: ToolAuthorityMatrixRow['positiveEvidence'];
        let cancelEvidence: ToolAuthorityMatrixRow['cancelEvidence'];
        let historyEvidence: ToolAuthorityMatrixRow['historyEvidence'];
        let positiveTransitions: string[];
        let cancelTransitions: string[] = [];

        if (positiveDecision.kind === 'REQUIRE_APPROVAL') {
          const approvalId = `matrix:${entry.id}:approval-gate`;
          let executorRuns = 0;
          await expectHarnessError(ledger.invoke({
            call: { name: entry.id, args: { commandId: approvalId } }, ctx: { threadId: thread.id, runId: thread.runId, epoch: thread.epoch }, thread, role: positiveRole,
          }, async () => { executorRuns++; return null; }), 'APPROVAL_REQUIRED', `${entry.id}: explicit-approval invocation`);
          assert(executorRuns === 0, `${entry.id}: approval-gated invocation reached the executor`);
          const prepared = ledger.get(approvalId);
          assert(prepared?.state === 'PREPARED', `${entry.id}: approval-gated invocation did not retain its PREPARED admission receipt`);
          positiveEvidence = 'APPROVAL_REQUIRED_NO_DISPATCH';
          cancelEvidence = 'NOT_RUN_NO_APPROVAL_VEHICLE';
          historyEvidence = 'PREPARED_APPROVAL_GATE_RETAINED';
          positiveTransitions = transitions(prepared);
          notes.push('Explicit per-call approval vehicle is not implemented; dispatch and cancellation are honestly NOT_RUN for this entry.');
        } else {
          const successId = `matrix:${entry.id}:positive`;
          const value = await ledger.invoke({
            call: { name: entry.id, args: { commandId: successId } }, ctx: { threadId: thread.id, runId: thread.runId, epoch: thread.epoch }, thread, role: positiveRole,
          }, async () => ({ probe: entry.id }));
          assert((value as { probe?: unknown }).probe === entry.id, `${entry.id}: positive invocation returned the wrong executor value`);
          const success = ledger.get(successId);
          assert(success?.state === 'SUCCEEDED', `${entry.id}: positive invocation did not settle SUCCEEDED`);
          positiveTransitions = transitions(success);
          assert(positiveTransitions.join('|') === 'NONE>PREPARED|PREPARED>DISPATCHED|DISPATCHED>SUCCEEDED', `${entry.id}: success transition history is incomplete`);

          const cancelId = `matrix:${entry.id}:cancel`;
          let rejectExecutor!: (error: Error) => void;
          const executorGate = new Promise<never>((_resolve, reject) => { rejectExecutor = reject; });
          const cancellationProbe = ledger.invoke({
            call: { name: entry.id, args: { commandId: cancelId } }, ctx: { threadId: thread.id, runId: thread.runId, epoch: thread.epoch }, thread, role: positiveRole,
          }, () => executorGate);
          assert(ledger.get(cancelId)?.state === 'DISPATCHED', `${entry.id}: cancellation probe did not reach DISPATCHED`);
          ledger.settle(cancelId, { error: 'matrix cancellation probe' }, 'CANCELLED');
          rejectExecutor(new Error('late executor failure after cancellation'));
          const lateFailure = await cancellationProbe.then(() => null, error => error);
          assert(lateFailure instanceof Error && lateFailure.message === 'late executor failure after cancellation', `${entry.id}: cancellation probe did not surface its late executor failure`);
          const cancelled = ledger.get(cancelId);
          assert(cancelled?.state === 'CANCELLED', `${entry.id}: late executor completion overwrote the cancellation receipt`);
          cancelTransitions = transitions(cancelled);
          assert(cancelTransitions.join('|') === 'NONE>PREPARED|PREPARED>DISPATCHED|DISPATCHED>CANCELLED', `${entry.id}: cancellation transition history is incomplete`);
          positiveEvidence = 'DISPATCH_SUCCEEDED';
          cancelEvidence = 'CANCEL_TRANSITION_RETAINED';
          historyEvidence = 'SUCCEEDED_TRANSITIONS_RETAINED';
          if (entry.approval === 'operation') notes.push('Operation approval is enforced at the operation dispatch boundary; this row proves host-tool ledger admission, not domain effect execution.');
        }

        rows.push({
          id: entry.id,
          risk: entry.risk,
          replayClass: entry.replayClass,
          executorBinding: entry.executorBinding,
          approval: entry.approval,
          allowedRoles: [...entry.allowedRoles],
          positiveAdmission: positiveDecision.kind,
          positiveEvidence,
          denyEvidence: 'ROLE_DENIED_RECORDED',
          ownerRevocationEvidence: 'OWNER_REVOKED',
          cancelEvidence,
          historyEvidence,
          positiveTransitions,
          cancelTransitions,
          notes,
        });
      }

      return {
        schemaVersion: 1,
        kind: 'TOOL_AUTHORITY_MATRIX_V1',
        evidenceClass: 'SYNTHETIC_OFFLINE_AUTHORITY_LEDGER',
        command: COMMAND,
        generatedAt: now().toISOString(),
        platform: process.platform,
        nodeVersion: process.version,
        registryDigest: toolAuthorityRegistryDigest(registry),
        registryEntries: registry.length,
        rows,
        coverageGaps: [
          { entryPoint: 'Hermes native skill_tool/shared_skill_tool', status: 'COVERAGE_GAP', reason: TOOL_COVERAGE_NOTES[0]! },
          { entryPoint: 'Plugin-supplied internal sub-effects', status: 'COVERAGE_GAP', reason: TOOL_COVERAGE_NOTES[1]! },
        ],
        limitations: [
          TOOL_COVERAGE_NOTES[2]!,
          'This matrix exercises the host authority and durable ledger with fake executors; it is not domain-effect, provider, native, installed, or live-model evidence.',
          'Cancellation rows prove ledger cancel admission and transition retention only; they do not prove interruption of a real domain executor.',
        ],
      };
    } finally {
      store.close();
    }
  } finally {
    signer.revoke();
    await rm(root, { recursive: true, force: true });
  }
}

function markdown(matrix: ToolAuthorityMatrix): string {
  const lines = [
    '# Tool authority matrix evidence',
    '',
    `- Command: \`${matrix.command}\``,
    `- Generated: ${matrix.generatedAt}`,
    `- Registry: ${matrix.registryEntries} entries, digest \`${matrix.registryDigest}\``,
    '- Evidence class: synthetic offline authority/ledger admission. This is not domain-effect, provider, native, installed, or live-model evidence.',
    '',
    '| Tool | Positive admission/evidence | Deny | Owner revocation | Cancel/history |',
    '|---|---|---|---|---|',
  ];
  for (const row of matrix.rows) {
    lines.push(`| \`${row.id}\` | ${row.positiveAdmission} / ${row.positiveEvidence} | ${row.denyEvidence} | ${row.ownerRevocationEvidence} | ${row.cancelEvidence}; ${row.historyEvidence} |`);
  }
  lines.push('', '## Coverage gaps', '');
  for (const gap of matrix.coverageGaps) lines.push(`- ${gap.entryPoint}: ${gap.status} — ${gap.reason}`);
  lines.push('', '## Limitations', '');
  for (const limitation of matrix.limitations) lines.push(`- ${limitation}`);
  return lines.join('\n') + '\n';
}

async function writeMatrix(out: string, markdownPath: string): Promise<void> {
  const matrix = await buildToolAuthorityMatrix();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(matrix, null, 2) + '\n');
  await mkdir(dirname(markdownPath), { recursive: true });
  await writeFile(markdownPath, markdown(matrix));
  console.log(JSON.stringify({ entries: matrix.registryEntries, registryDigest: matrix.registryDigest, out, markdown: markdownPath }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out'), markdownIndex = args.indexOf('--markdown');
  const out = outIndex >= 0 ? args[outIndex + 1] : undefined;
  const markdownPath = markdownIndex >= 0 ? args[markdownIndex + 1] : undefined;
  if (!out || !markdownPath) throw new Error('Usage: tsx scripts/tool-authority-matrix.ts --out JSON --markdown MD');
  await writeMatrix(out, markdownPath);
}
