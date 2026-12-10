import { HarnessError, type Operation, type RunContext, type Thread, type ToolCall } from "../contracts/index.ts";
import type { ToolEffectRecord } from "../contracts/tool-effects.ts";
import type { CheckObservationV1, DeliverableAssessmentV1, VerificationDeclarationV1, VisualObservationV1 } from "../contracts/verification.ts";
import { Store, digest } from "../storage/store.ts";
import { readVerificationSourceCut } from "./project-verification.ts";
import { attestVerificationArtifacts } from './verification-artifacts.ts';
import { computeAssessment, observationMatchesThreadOwner } from "./verification-gate.ts";
import type { VerificationReadBasis } from "./verification-workflow.ts";
import type { WorkbenchQueuedInput } from "./source-workbench.ts";

export type CompletionEvidenceFailure = 'changed' | 'unreadable' | 'invalid' | 'unavailable';
export interface CompletionEvidence {
  declarationDigest: string;
  cut: Awaited<ReturnType<typeof readVerificationSourceCut>> | null;
  failure: CompletionEvidenceFailure | null;
}

interface ServiceCompletionDeps {
  store: Store;
  assertRun: (ctx: RunContext) => Thread;
  hasGate: (threadId: string) => boolean;
  readVerificationBasis: (threadId: string) => Promise<VerificationReadBasis | null>;
  privateArgumentCommitment: (call: ToolCall) => string;
}

function completionEvidenceFailure(error: unknown): CompletionEvidenceFailure {
  if (error instanceof HarnessError) {
    if (error.code === 'BLOCKED_SOURCE_DRIFT') return 'changed';
    if (error.code === 'CAPABILITY_DENIED') return 'invalid';
    if (error.code === 'INVALID_RESOURCE' || error.code === 'RESOURCE_LIMIT') return 'unreadable';
    throw error;
  }
  if (error instanceof Error && error.name === 'AbortError') throw error;
  if (typeof error === 'object' && error !== null && typeof (error as {code?: unknown}).code === 'string') return 'unreadable';
  throw error;
}

function completionEvidenceMessage(failure: CompletionEvidenceFailure): string {
  if (failure === 'changed') return 'completion source evidence changed before the completion write';
  if (failure === 'unreadable') return 'completion source evidence is unreadable or invalid';
  if (failure === 'invalid') return 'completion source evidence authority is invalid';
  return 'current authorized source inputs are unavailable';
}

/** Completion readiness, verification evidence, and assessment projection
 * boundary. Source preparation is asynchronous before the task_finish
 * transaction; readiness checks and assessment remain synchronous inside it. */
export class ServiceCompletion {
  constructor(private readonly deps: ServiceCompletionDeps) {}

  assertCompletionReady<T extends WorkbenchQueuedInput & {sendMode?: string}>(ctx: RunContext): T[] {
    if (this.deps.hasGate(ctx.threadId) || this.deps.store.all<Operation>("operation", ctx.threadId).some(o => ["running", "unknown", "prepared"].includes(o.status))) throw new HarnessError("REQUEST_GATED", "Resolve decisions and outstanding operations before completion");
    const current = this.deps.store.all<T>("outbox", ctx.threadId).filter(i => i.status !== "handled" && !(i.status === 'persisted' && (i.sendMode === 'AFTER_CURRENT' || i.sourceFailure || i.sourceRecovery?.resumeRequired) && i.runId === null));
    if (current.some(i => i.runId !== ctx.runId || !i.enteredRuntime)) throw new HarnessError("REQUEST_GATED", "There is unfinished input");
    return current;
  }

  async prepareCompletionEvidence(ctx: RunContext, signal?: AbortSignal): Promise<CompletionEvidence | null> {
    const declaration = this.deps.store.get<VerificationDeclarationV1>("verificationDeclaration", ctx.threadId);
    if (!declaration) return null;
    const declarationDigest = digest(declaration);
    try {
      signal?.throwIfAborted();
      this.deps.assertRun(ctx);
      // A managed verification completion depends on the current approved
      // executor/environment/recipe seal, not only byte-identical source files.
      if (this.deps.store.get('verificationManaged', ctx.threadId) && !(await this.deps.readVerificationBasis(ctx.threadId))) return { declarationDigest, cut: null, failure: 'invalid' };
      const cut = await readVerificationSourceCut(this.deps.store, ctx.threadId, declaration, signal);
      this.deps.assertRun(ctx);
      return { declarationDigest, cut, failure: null };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { declarationDigest, cut: null, failure: completionEvidenceFailure(error) };
    }
  }

  /** M06 additive completion projection. Runs synchronously inside the
   * task_finish store transaction after asynchronous source preparation — no
   * awaits or file-content reads. Verified only when every declared
   * requirement carries a fresh PASS observation against the current
   * source/environment digests and no external effect is unresolved. */
  completionAssessment(ctx: RunContext, call: ToolCall, prepared: CompletionEvidence | null = null): DeliverableAssessmentV1 | null {
    const thread = this.deps.assertRun(ctx);
    const declaration = this.deps.store.get<VerificationDeclarationV1>("verificationDeclaration", ctx.threadId);
    const observations: (CheckObservationV1 | VisualObservationV1)[] = [
      ...this.deps.store.all<CheckObservationV1>("checkObservation", ctx.threadId),
      ...this.deps.store.all<VisualObservationV1>("visualObservation", ctx.threadId),
    ].filter(observation => observationMatchesThreadOwner(observation, thread));
    if (!declaration && !observations.length) return null;
    // When effect auditing wraps task_finish, the ledger admits this very call
    // as DISPATCHED and settles it only after the body returns. That record is
    // the invocation itself, not an outstanding external effect — exclude it by
    // its argument commitment so audited completion does not block on itself.
    const selfCommitment = this.deps.privateArgumentCommitment(call);
    const unresolvedEffects = this.deps.store.all<ToolEffectRecord>("toolEffect", ctx.threadId)
      .filter(effect => !["SUCCEEDED", "FAILED", "CANCELLED", "DENIED"].includes(effect.state) || effect.state === "UNKNOWN_EXTERNAL_OUTCOME")
      .filter(effect => !(effect.toolId === "task_finish" && effect.privateArgumentCommitment === selfCommitment))
      .map(effect => effect.invocationId);
    const empty = "0".repeat(64);
    let sourceAvailable = false;
    let evidenceFailure: CompletionEvidenceFailure = 'unavailable';
    let sourceCut: { headSha: string | null; codeDigest: string; dependencyDigest: string; environmentId: string };
    if (declaration) {
      sourceCut = { headSha: null, codeDigest: empty, dependencyDigest: empty, environmentId: declaration.environmentId };
      evidenceFailure = prepared?.failure ?? 'unavailable';
      try {
        if (!prepared || prepared.declarationDigest !== digest(declaration)) evidenceFailure = 'changed';
        else if (prepared.cut) {
          prepared.cut.assertCurrent();
          sourceCut = { headSha: null, codeDigest: prepared.cut.codeDigest, dependencyDigest: prepared.cut.dependencyDigest, environmentId: prepared.cut.environmentId };
          sourceAvailable = true;
        }
      } catch (error) {
        evidenceFailure = completionEvidenceFailure(error);
        sourceAvailable = false;
      }
    } else {
      const last = observations.at(-1)!;
      sourceCut = { headSha: null, codeDigest: last.codeDigest, dependencyDigest: last.dependencyDigest, environmentId: last.environmentId };
    }
    const evidenceMessage = sourceAvailable ? null : completionEvidenceMessage(evidenceFailure);
    const assessment = computeAssessment({
      threadId: ctx.threadId,
      sourceCut,
      requirements: declaration?.requirements ?? [],
      observations,
      artifactAttestations: attestVerificationArtifacts(this.deps.store, observations, declaration?.requirements ?? []),
      unresolvedEffects,
      verifierIdentity: "service/" + ctx.runId,
      provenance: "task_finish completion projection" + (evidenceMessage ? "; " + evidenceMessage : ""),
    });
    if (!sourceAvailable) {
      for (const requirement of assessment.requirements) {
        if (requirement.assessment === 'VERIFIED') requirement.assessment = 'UNVERIFIED';
        requirement.missing = [...requirement.missing, evidenceMessage ?? 'current authorized source inputs are unavailable'].slice(0, 64);
      }
      if (assessment.label === 'VERIFIED') assessment.label = 'COMPLETED_UNVERIFIED';
    }
    return assessment;
  }
}
