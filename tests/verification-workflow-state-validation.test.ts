import {afterEach, expect, it} from 'vitest';
import {lstatSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store, digest} from '../packages/storage/store.ts';
import {VerificationWorkflow} from '../packages/core/verification-workflow.ts';
import {recipeDigest} from '../packages/core/project-verification.ts';
import {verificationRecipeV1Schema} from '../packages/contracts/verification.ts';
import {verificationIntentSchema} from '../packages/contracts/verification-workflow.ts';
import type {ToolOwner} from '../packages/contracts/tool-effects.ts';
import {
  storedVerificationApproval, storedVerificationEffect, storedVerificationObservations, storedVerificationOperation, storedVerificationWorkspacePath,
} from '../packages/core/verification-state.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {for (const dispose of cleanup.splice(0).reverse()) dispose();});
const owner: ToolOwner = {threadId: 'verification-thread', runId: 'run-1', epoch: 1, projectId: null, workspaceId: null, accountBinding: null};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'verification-state-')), store = new Store(join(root, 'state'));
  cleanup.push(() => {store.close(); rmSync(root, {recursive: true, force: true});});
  const stamp = new Date().toISOString(), stat = lstatSync(root, {bigint: true});
  const thread = {id: owner.threadId, title: 'Verification', projectName: null, projectId: null, accountId: null, kind: 'main', mode: 'build', status: 'working', runId: owner.runId, epoch: owner.epoch, modelId: 'fixture/model', sessionPath: null, createdAt: stamp, updatedAt: stamp};
  const recipeInput = verificationRecipeV1Schema.parse({version: 1, recipeId: 'recipe-1', workspaceIdentity: {canonicalPath: root, dev: String(stat.dev), ino: String(stat.ino)}, approvedDigest: '0'.repeat(64),
    environment: {platform: process.platform, nodeVersion: process.version, packageManager: null}, phases: [{name: 'TEST', executableId: 'fixture-tool', argv: ['check'], relativeCwd: '.', environmentRefs: [], timeoutMs: 10_000}], createdAt: stamp, revision: 1});
  const recipe = {...recipeInput, approvedDigest: recipeDigest(recipeInput)};
  const binding = {
    profile: {profileId: 'fixture-profile', version: 1, backendId: 'fixture-backend', capabilities: ['process.execute'], readRoots: [root], writeRoots: [], networkPolicy: {mode: 'none'}, secretRefs: [], executableAllowlist: [], platformProofRef: 'fixture-proof'},
    profileDigest: 'd'.repeat(64), backendId: 'fixture-backend', platformProofRef: 'fixture-proof', environmentId: 'fixture-environment', browserRequired: false,
    rootIdentity: recipe.workspaceIdentity, executables: [{id: 'fixture-tool', canonicalPath: join(root, 'fixture-tool'), sha256: 'e'.repeat(64)}],
  };
  const intent = verificationIntentSchema.parse({version: 1, owner, executionId: 'execution-1', baseRecipeRevision: 0, priorDeclarationDigest: digest(null), recipe, binding,
    sourceFiles: ['app.ts'], dependencyFiles: ['lock.yaml'], sourceCut: {codeDigest: 'a'.repeat(64), dependencyDigest: 'b'.repeat(64)}, readiness: null, checklist: null,
    requirements: [{id: 'tests-pass', checks: [{phase: 'TEST'}]}]});
  const managed = {operationId: 'operation-1', intent, status: 'succeeded' as const, outcome: 'PASS' as const};
  store.internal('fixture.valid', owner.threadId, () => {
    store.put('thread', owner.threadId, owner.threadId, thread);
    store.put('verificationManaged', owner.threadId, owner.threadId, managed);
    store.put('verificationRecipe', recipe.recipeId, owner.threadId, recipe);
  });
  const workflow = new VerificationWorkflow(store, {} as never, {HARNESS_FLAG_VERIFICATION_WORKFLOW_V1: '1'});
  return {store, workflow, recipe, intent, managed};
}

it('reruns a valid retained verification recipe', () => {
  const f = fixture();
  const input = f.workflow.rerunInput(owner, {executionId: f.intent.executionId});
  expect(input).toMatchObject({recipeId: f.recipe.recipeId, baseRevision: f.recipe.revision, profileId: 'fixture-profile'});
  expect(input.requirements).toEqual([{id: 'tests-pass', checks: [{phase: 'TEST'}]}]);
});

it('fails closed for a malformed durable managed-verification row', () => {
  const f = fixture();
  f.store.internal('fixture.corrupt-managed', owner.threadId, () => f.store.put('verificationManaged', owner.threadId, owner.threadId, {...f.managed, intent: null}));
  expect(() => f.workflow.rerunInput(owner, {executionId: f.intent.executionId})).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));
});

it('fails closed for a managed-verification row with inconsistent storage custody', () => {
  const f = fixture();
  f.store.internal('fixture.corrupt-managed-custody', owner.threadId, () => f.store.put('verificationManaged', owner.threadId, 'other-thread', f.managed));
  expect(() => f.workflow.rerunInput(owner, {executionId: f.intent.executionId})).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));
});

it('fails closed for a durable recipe whose key or schema is inconsistent', () => {
  const f = fixture();
  f.store.internal('fixture.corrupt-recipe', owner.threadId, () => f.store.put('verificationRecipe', f.recipe.recipeId, owner.threadId, {...f.recipe, recipeId: 'other-recipe'}));
  expect(() => f.workflow.rerunInput(owner, {executionId: f.intent.executionId})).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));

  const g = fixture();
  g.store.internal('fixture.corrupt-recipe-shape', owner.threadId, () => g.store.put('verificationRecipe', g.recipe.recipeId, owner.threadId, {...g.recipe, phases: []}));
  expect(() => g.workflow.rerunInput(owner, {executionId: g.intent.executionId})).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));
});

it('does not treat a valid foreign-owned recipe as this thread authority', () => {
  const f = fixture();
  f.store.internal('fixture.foreign-recipe', owner.threadId, () => f.store.put('verificationRecipe', f.recipe.recipeId, 'other-thread', f.recipe));
  expect(() => f.workflow.rerunInput(owner, {executionId: f.intent.executionId})).toThrowError(expect.objectContaining({code: 'CAPABILITY_DENIED'}));
});

it('fails closed before recording failure against malformed managed state', () => {
  const f = fixture();
  f.store.internal('fixture.corrupt-before-failure', owner.threadId, () => f.store.put('verificationManaged', owner.threadId, owner.threadId, {...f.managed, operationId: ''}));
  expect(() => f.workflow.recordFailure({id: 'operation-1', threadId: owner.threadId, revision: 1, kind: 'verification.run', description: 'verification', args: {}, resourceIds: [], preconditions: {}, status: 'failed', approved: true, createdAt: new Date().toISOString()})).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));
});

it('validates exact operation storage identity and custody', () => {
  const f = fixture(), stamp = new Date().toISOString();
  const operation = {id: 'operation-1', threadId: owner.threadId, revision: 1, kind: 'verification.run', description: 'verification', args: {}, resourceIds: [], preconditions: {}, status: 'prepared', approved: true, createdAt: stamp};
  f.store.internal('fixture.operation', owner.threadId, () => f.store.put('operation', operation.id, owner.threadId, operation));
  expect(storedVerificationOperation(f.store, operation.id)).toMatchObject({id: operation.id, threadId: owner.threadId});
  f.store.internal('fixture.operation-key', owner.threadId, () => f.store.put('operation', operation.id, owner.threadId, {...operation, id: 'other-operation'}));
  expect(() => storedVerificationOperation(f.store, operation.id)).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));

  const g = fixture();
  g.store.internal('fixture.operation-custody', owner.threadId, () => g.store.put('operation', operation.id, 'other-thread', operation));
  expect(() => storedVerificationOperation(g.store, operation.id)).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));
});

it('validates exact dispatch and approval custody before replay authority', () => {
  const f = fixture(), stamp = new Date().toISOString();
  const approval = {approvalId: 'approval-1', operationId: 'operation-1', actionCommitment: 'c'.repeat(64), owner, targetPreconditions: [], issuedAt: stamp, expiresAt: stamp, remainingUses: 0, issuer: 'authenticated_user'};
  const effect = {effectId: 'effect-1', invocationId: 'operation:operation-1@1', attemptId: 1, parentInvocationId: null, owner, toolId: 'operation:verification.run', definitionDigest: 'd'.repeat(64), privateArgumentCommitment: 'p'.repeat(64), publicRedactedSummary: 'verification', targetPreconditions: [], approvalId: approval.approvalId, state: 'DISPATCHED', providerReceiptRef: null, createdAt: stamp, updatedAt: stamp, threadId: owner.threadId, transitions: [{from: null, to: 'DISPATCHED', at: stamp}]};
  f.store.internal('fixture.replay-authority', owner.threadId, () => {
    f.store.put('approval', approval.approvalId, owner.threadId, approval);
    f.store.put('toolEffect', effect.invocationId, owner.threadId, effect);
  });
  expect(storedVerificationApproval(f.store, approval.approvalId)).toMatchObject({approvalId: approval.approvalId});
  expect(storedVerificationEffect(f.store, effect.invocationId)).toMatchObject({invocationId: effect.invocationId});

  const badApproval = fixture();
  badApproval.store.internal('fixture.bad-approval', owner.threadId, () => badApproval.store.put('approval', approval.approvalId, 'other-thread', approval));
  expect(() => storedVerificationApproval(badApproval.store, approval.approvalId)).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));

  const badEffect = fixture();
  badEffect.store.internal('fixture.bad-effect', owner.threadId, () => badEffect.store.put('toolEffect', effect.invocationId, owner.threadId, {...effect, invocationId: 'other-invocation'}));
  expect(() => storedVerificationEffect(badEffect.store, effect.invocationId)).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));
});

it('validates observation and workspace-root custody used as verification evidence', () => {
  const f = fixture(), stamp = new Date().toISOString();
  const observation = {version: 1 as const, checkId: 'check-1', executionId: 'execution-1', owner, codeDigest: 'a'.repeat(64), dependencyDigest: 'b'.repeat(64), recipeDigest: 'c'.repeat(64), environmentId: 'fixture-environment', argv: ['check'], cwdIdentity: 'cwd', phase: 'TEST' as const, startedAt: stamp, endedAt: stamp, exitCode: 0, outcome: 'PASS' as const, artifactRefs: [], observationKind: 'process' as const};
  f.store.internal('fixture.observation', owner.threadId, () => f.store.put('checkObservation', observation.checkId, owner.threadId, observation));
  expect(storedVerificationObservations(f.store, 'checkObservation', owner.threadId)).toHaveLength(1);
  f.store.internal('fixture.observation-owner', owner.threadId, () => f.store.put('checkObservation', observation.checkId, owner.threadId, {...observation, owner: {...owner, threadId: 'other-thread'}}));
  expect(() => storedVerificationObservations(f.store, 'checkObservation', owner.threadId)).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));

  const g = fixture();
  g.store.internal('fixture.bad-root', owner.threadId, () => g.store.put('workspaceProjectRoot', 'project-1', owner.threadId, {path: 'project'}));
  expect(() => storedVerificationWorkspacePath(g.store, 'workspaceProjectRoot', 'project-1')).toThrowError(expect.objectContaining({code: 'VERIFICATION_STORE_INVALID'}));
});
