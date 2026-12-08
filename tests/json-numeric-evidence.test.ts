import {describe, expect, it} from 'vitest';
import {diagnosticObservationV1Schema, renamePlanV1Schema} from '../packages/contracts/code-intelligence.ts';
import {executionProfileV1Schema, packageScreeningV1Schema, projectTrustV1Schema} from '../packages/contracts/execution-profile.ts';
import {benchmarkRecordSchema, commandEvidenceSchema} from '../packages/contracts/implementation-evidence.ts';
import {managedChildWorkspaceBindingV1Schema} from '../packages/contracts/managed-child-workspace.ts';
import {manualEditSaveResponseV1} from '../packages/contracts/manual-edit.ts';
import {modelRequestObservationV1Schema, warmTransportKeySchema} from '../packages/contracts/model-request.ts';
import {operationExecutionTargetSchema} from '../packages/contracts/operation-execution-review.ts';
import {memoryActionSchema, memoryMutationResultSchema, memoryRecallV1Schema, memorySourceRefV1Schema, memoryUsageReportSchema, projectMemoryViewSchema} from '../packages/contracts/project-memory.ts';
import {researchPassageSchema} from '../packages/contracts/research.ts';
import {draftContextV1Schema, selectedSourceV1Schema, sourceLocatorV1Schema, workbenchViewV1Schema} from '../packages/contracts/source-selection.ts';
import {programJournalV1Schema, pythonKernelV1Schema, toolProgramV1Schema} from '../packages/contracts/tool-program.ts';
import {verificationRepairIntentSchema, verificationRepairNextSchema, verificationRepairPlanSchema} from '../packages/contracts/verification-repair.ts';
import {verificationIntentSchema, verificationPrepareSchema} from '../packages/contracts/verification-workflow.ts';
import {browserChecklistSchema, checkObservationV1Schema, securityFindingV1Schema, verificationRecipeV1Schema, visualObservationV1Schema} from '../packages/contracts/verification.ts';
import {editReceiptV1Schema, selectiveCommitV1Schema} from '../packages/contracts/workspace-checkpoints.ts';
import {gitSyncResultSchema} from '../packages/contracts/workspace-sync.ts';
import {splitWorkspaceLayoutSchema} from '../packages/contracts/split-workspace.ts';

const maximum = Number.MAX_SAFE_INTEGER;
const unsafe = maximum + 2; // MAX_SAFE_INTEGER + 1 rounds back to MAX_SAFE_INTEGER.
const unsafeNegative = -unsafe;

const inner = (schema: any) => typeof schema.unwrap === 'function' ? schema.unwrap() : schema;
const element = (schema: any) => schema.element;
const leaf = (schema: any) => {
  const value = inner(schema);
  expect(value.type).toBe('number');
  return value;
};
const unionOption = (schema: any, discriminator: string, kind: string) => schema.options.find((option: any) => option.shape[discriminator].safeParse(kind).success);

function expectSafeInteger(schema: any, kind: 'nonnegative' | 'positive' | 'signed') {
  const numeric = leaf(schema);
  expect(numeric.safeParse(maximum).success).toBe(true);
  expect(numeric.safeParse(unsafe).success).toBe(false);
  expect(numeric.safeParse(unsafeNegative).success).toBe(false);
  expect(numeric.safeParse(0.5).success).toBe(false);
  if (kind === 'signed') {
    expect(numeric.safeParse(0).success).toBe(true);
    expect(numeric.safeParse(-maximum).success).toBe(true);
  } else {
    expect(numeric.safeParse(-1).success).toBe(false);
    expect(numeric.safeParse(0).success).toBe(kind === 'nonnegative');
  }
}

describe('JSON numeric evidence exactness', () => {
  it('bounds code-intelligence positions and document versions', () => {
    expectSafeInteger(diagnosticObservationV1Schema.shape.documentVersion, 'nonnegative');
    const diagnostic = element(diagnosticObservationV1Schema.shape.diagnostics);
    expectSafeInteger(diagnostic.shape.range.shape.start.shape.line, 'nonnegative');
    expectSafeInteger(diagnostic.shape.range.shape.start.shape.character, 'nonnegative');
    expectSafeInteger(element(renamePlanV1Schema.shape.sourceVersions).shape.documentVersion, 'nonnegative');
  });

  it('bounds execution profile revisions and cache age', () => {
    expectSafeInteger(projectTrustV1Schema.shape.revision, 'positive');
    expectSafeInteger(executionProfileV1Schema.shape.version, 'positive');
    expectSafeInteger(packageScreeningV1Schema.shape.cacheAgeMs, 'nonnegative');
  });

  it('bounds implementation command exits, benchmark counts and seeds', () => {
    expectSafeInteger(commandEvidenceSchema.shape.exitCode, 'signed');
    const measurement = inner(benchmarkRecordSchema.shape.baseline).shape.measurement;
    for (const key of ['requests', 'inputBytes', 'outputBytes', 'cacheInputBytes', 'cacheOutputBytes', 'totalCostBytes', 'backgroundCostBytes'])
      expectSafeInteger(measurement.shape[key], 'nonnegative');
    expectSafeInteger(benchmarkRecordSchema.shape.seed, 'signed');
  });

  it('bounds revision and byte evidence in workspace edit contracts', () => {
    expectSafeInteger(managedChildWorkspaceBindingV1Schema.shape.revision, 'positive');
    expectSafeInteger(manualEditSaveResponseV1.shape.bytes, 'nonnegative');
    expectSafeInteger(operationExecutionTargetSchema.shape.operationRevision, 'positive');
  });

  it('bounds model request owner, usage and warm-transport counters', () => {
    expectSafeInteger(modelRequestObservationV1Schema.shape.owner.shape.epoch, 'nonnegative');
    expectSafeInteger(modelRequestObservationV1Schema.shape.owner.shape.sequence, 'positive');
    for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const)
      expectSafeInteger(modelRequestObservationV1Schema.shape.usage.shape[key], 'nonnegative');
    expectSafeInteger(warmTransportKeySchema.shape.profileGeneration, 'nonnegative');
  });

  it('bounds project-memory revisions and measured counters', () => {
    expectSafeInteger(memorySourceRefV1Schema.shape.capturedSeq, 'nonnegative');
    expectSafeInteger(memoryRecallV1Schema.shape.contextGeneration, 'nonnegative');
    const score = element(memoryRecallV1Schema.shape.scores);
    expectSafeInteger(score.shape.projectOverlap, 'nonnegative');
    expectSafeInteger(score.shape.symbolOverlap, 'nonnegative');
    expectSafeInteger(projectMemoryViewSchema.shape.configRevision, 'nonnegative');
    expectSafeInteger(unionOption(memoryActionSchema, 'action', 'configure').shape.baseRevision, 'nonnegative');
    expectSafeInteger(memoryMutationResultSchema.shape.eventSeq, 'nonnegative');
    expectSafeInteger(memoryMutationResultSchema.shape.result.shape.revision, 'nonnegative');
    expectSafeInteger(memoryUsageReportSchema.shape.extraction.shape.modelCalls, 'nonnegative');
    expectSafeInteger(memoryUsageReportSchema.shape.extraction.shape.inputTokens, 'nonnegative');
    expectSafeInteger(memoryUsageReportSchema.shape.extraction.shape.outputTokens, 'nonnegative');
    expectSafeInteger(memoryUsageReportSchema.shape.extraction.shape.pending, 'nonnegative');
    expectSafeInteger(memoryUsageReportSchema.shape.retrieval.shape.requests, 'nonnegative');
    expectSafeInteger(memoryUsageReportSchema.shape.retrieval.shape.injectedBytes, 'nonnegative');
  });

  it('bounds research passage and source-selection positions', () => {
    expectSafeInteger(researchPassageSchema.shape.revision, 'positive');
    expectSafeInteger(researchPassageSchema.shape.start, 'nonnegative');
    expectSafeInteger(researchPassageSchema.shape.end, 'positive');

    const diffLocator = unionOption(sourceLocatorV1Schema, 'kind', 'DIFF_HUNK');
    expectSafeInteger(unionOption(diffLocator.shape.comparison, 'kind', 'pull-request').shape.number, 'positive');
    const message = unionOption(selectedSourceV1Schema, 'kind', 'MESSAGE');
    expectSafeInteger(message.shape.range.shape.start, 'nonnegative');
    expectSafeInteger(message.shape.range.shape.end, 'positive');
    for (const kind of ['FILE_RANGE', 'DIFF_HUNK']) {
      const range = unionOption(selectedSourceV1Schema, 'kind', kind).shape.range;
      expectSafeInteger(range.shape.startLine, 'positive');
      expectSafeInteger(range.shape.endLine, 'positive');
    }
    expectSafeInteger(draftContextV1Schema.shape.revision, 'nonnegative');
    expectSafeInteger(workbenchViewV1Schema.shape.revision, 'nonnegative');
  });

  it('bounds tool-program clocks and kernel generations', () => {
    expectSafeInteger(toolProgramV1Schema.shape.createdAt, 'nonnegative');
    expectSafeInteger(toolProgramV1Schema.shape.startedAt, 'nonnegative');
    expectSafeInteger(toolProgramV1Schema.shape.deadlineAt, 'nonnegative');
    expectSafeInteger(toolProgramV1Schema.shape.elapsedMs, 'nonnegative');
    expectSafeInteger(programJournalV1Schema.shape.startClock, 'nonnegative');
    expectSafeInteger(programJournalV1Schema.shape.deadlineAt, 'nonnegative');
    expectSafeInteger(element(programJournalV1Schema.shape.deliveries).shape.clock, 'nonnegative');
    expectSafeInteger(pythonKernelV1Schema.shape.generation, 'positive');
    expectSafeInteger(pythonKernelV1Schema.shape.updatedAt, 'nonnegative');
  });

  it('bounds verification revisions, exits, lines and viewport evidence', () => {
    expectSafeInteger(verificationRepairNextSchema.shape.revision, 'positive');
    expectSafeInteger(verificationRepairIntentSchema.shape.planRevision, 'positive');
    expectSafeInteger(verificationRepairPlanSchema.shape.revision, 'positive');
    expectSafeInteger(verificationRepairPlanSchema.shape.chargedTokens, 'nonnegative');
    const attempt = element(verificationRepairPlanSchema.shape.attempts);
    expectSafeInteger(attempt.shape.reservedTokens, 'nonnegative');
    expectSafeInteger(attempt.shape.observedTokens, 'nonnegative');
    expectSafeInteger(verificationPrepareSchema.shape.baseRevision, 'nonnegative');
    expectSafeInteger(verificationIntentSchema.shape.baseRecipeRevision, 'nonnegative');
    expectSafeInteger(verificationRecipeV1Schema.shape.revision, 'positive');
    expectSafeInteger(checkObservationV1Schema.shape.exitCode, 'signed');
    expectSafeInteger(securityFindingV1Schema.shape.source.shape.line, 'positive');
    for (const schema of [visualObservationV1Schema, browserChecklistSchema]) {
      expectSafeInteger(schema.shape.viewport.shape.width, 'positive');
      expectSafeInteger(schema.shape.viewport.shape.height, 'positive');
    }
  });

  it('bounds checkpoint, sync and split-workspace counters', () => {
    expectSafeInteger(element(editReceiptV1Schema.shape.boundedBlobRefs).shape.bytes, 'nonnegative');
    expectSafeInteger(element(selectiveCommitV1Schema.shape.selectedHunks).shape.index, 'nonnegative');
    expectSafeInteger(gitSyncResultSchema.shape.ahead, 'nonnegative');
    expectSafeInteger(gitSyncResultSchema.shape.behind, 'nonnegative');

    const layout = {
      version: 2, id: 'workspace', revision: 0,
      root: {kind: 'pane', paneId: 'pane-main'},
      panes: {'pane-main': {id: 'pane-main', viewIds: [], collapsed: false}},
      views: {}, parkedViewIds: [], focusedPaneId: 'pane-main', undoDepth: 0, redoDepth: 0,
    };
    expect(splitWorkspaceLayoutSchema.safeParse({...layout, revision: maximum}).success).toBe(true);
    expect(splitWorkspaceLayoutSchema.safeParse({...layout, revision: unsafe}).success).toBe(false);
  });
});
