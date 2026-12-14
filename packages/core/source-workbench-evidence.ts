import {attestVerificationArtifacts, VerificationArtifactStore} from './verification-artifacts.ts';
import {checkObservationV1Schema, visualObservationV1Schema, type CheckObservationV1} from '../contracts/verification.ts';
import type {LogicalOwnerV1, SourceOpenV1, SourceRefV1, WorkbenchEvidenceItemV1, WorkbenchModuleV1} from '../contracts/source-selection.ts';
import type {Store} from '../storage/store.ts';
import {HarnessError} from '../contracts/index.ts';
import {capabilityEnabled} from './capability-flags.ts';
import {hostFlagEnabled} from './host-flags.ts';
import {computeAssessment, observationMatchesThreadOwner} from './verification-gate.ts';
import {assertVerificationSourceRoot, sourceDigestSync} from './project-verification.ts';
import {
  latestAssessment,
  latestStoredArtifacts,
  latestStoredSourceCaptures,
  rethrowInvalidWorkbenchState,
  storedToolEffects,
  storedVerificationDeclaration,
  storedVerificationManaged,
  storedWorkbenchThread,
  workbenchJson,
} from './source-workbench-state.ts';

/** Host-owned module reads expose metadata only and retain the owning read fence. */
export interface WorkbenchModuleRead {
  readonly state: Exclude<WorkbenchModuleV1['state'], 'UNSUPPORTED'>;
  readonly reason: string | null;
  readonly href: string | null;
  readonly assertCurrent: () => void;
}
export interface SourceWorkbenchHostReaders {
  readonly requestContextEnabled?: () => boolean;
  readonly readMemoryModule?: (owner: Readonly<LogicalOwnerV1 & {projectId: string}>) => Promise<WorkbenchModuleRead>;
  readonly readVerificationCurrent?: (threadId: string) => Promise<{readonly environmentId: string; readonly recipeDigest: string} | null>;
}

export interface SourceWorkbenchEvidenceHost {
  owner(threadId: string): LogicalOwnerV1;
  assertOwner(input: LogicalOwnerV1): string;
  open(raw: unknown): Promise<SourceOpenV1>;
}

function denied(message = 'The selected source is not available to this task.'): never {throw new HarnessError('CAPABILITY_DENIED', message);}

/** Owns the authorized evidence projection: artifact/source metadata,
 * module availability, verification freshness and assessment evidence. The
 * workbench coordinator retains capture/read authority; this boundary only
 * reads through its explicit owner/open custody callbacks. */
export class SourceWorkbenchEvidence {
  constructor(private readonly store: Store, private readonly host: SourceWorkbenchEvidenceHost, private readonly hostReaders: SourceWorkbenchHostReaders = {}) {}

  async evidence(threadId: string): Promise<{logicalOwner: LogicalOwnerV1; items: WorkbenchEvidenceItemV1[]; modules: WorkbenchModuleV1[]}> {
    const logicalOwner = this.host.owner(threadId), ownerStamp = this.host.assertOwner(logicalOwner);
    const items: WorkbenchEvidenceItemV1[] = [];
    const latest = <T>(kind: string, limit: number): T[] => (this.store.db.prepare('SELECT body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid DESC LIMIT ?').all(kind, threadId, limit) as {body: string}[]).reverse().map(row => workbenchJson(row.body) as T);
    for (const artifact of latestStoredArtifacts(this.store, threadId, 100)) if (artifact.kind === 'structured' && artifact.lifecycle === 'active' && artifact.threadId === threadId) items.push({id: 'artifact:' + artifact.id, kind: 'ARTIFACT', label: artifact.title.slice(0, 2000) || 'Structured artifact', grade: 'REPORTED', freshness: 'CURRENT', outcome: 'ACTIVE', sourceRevision: String(artifact.revision), command: null, logRefs: [], screenshotRefs: []});
    for (const record of latestStoredSourceCaptures(this.store, threadId, 50)) {
      const ref: SourceRefV1 = {captureId: record.id, source: record.source, keepCaptured: true};
      try {const opened = await this.host.open({logicalOwner, ref}); items.push({id: record.id, kind: 'SOURCE', label: record.label, grade: record.source.kind === 'MESSAGE' ? 'REPORTED' : 'OBSERVED', freshness: opened.state === 'CURRENT' ? 'CURRENT' : opened.state === 'STALE' ? 'STALE' : 'UNKNOWN', outcome: opened.state, sourceRevision: record.source.sourceRevision, command: null, logRefs: [], screenshotRefs: [], sourceRef: ref, ...(record.source.kind === 'ARTIFACT_REGION' && items.some(item => item.id === 'artifact:' + record.source.sourceId) ? {parentId: 'artifact:' + record.source.sourceId} : {})});} catch (error) {rethrowInvalidWorkbenchState(error); /* Revoked material is excluded from the authorized evidence model. */}
    }
    const readMemoryModule = this.hostReaders.readMemoryModule;
    const memoryRead = logicalOwner.projectId && readMemoryModule ? await readMemoryModule({...logicalOwner, projectId: logicalOwner.projectId}) : null;
    const memoryModule: Pick<WorkbenchModuleV1, 'state' | 'reason' | 'href'> = memoryRead ?? (readMemoryModule
      ? {state: 'EMPTY', reason: null, href: null}
      : {state: 'UNSUPPORTED', reason: 'No tested typed memory-review contract is registered for this panel.', href: null});
    const requestContextEnabled = this.hostReaders.requestContextEnabled?.() ?? capabilityEnabled('context.compilerV1');
    const module = (id: WorkbenchModuleV1['id'], title: string, state: WorkbenchModuleV1['state'], reason: string | null, href: string | null): WorkbenchModuleV1 => ({id, title, state, reason, href, readOnly: true});
    const modules = [
      module('M04', 'Context and tools', requestContextEnabled ? 'AVAILABLE' : 'DISABLED', requestContextEnabled ? null : 'Context custody is not enabled by this host.', '/api/workbench/threads/' + threadId + '/context'),
      module('M05', 'Memory review', memoryModule.state, memoryModule.reason, memoryModule.href),
      module('M06', 'Verification', hostFlagEnabled('verification.workflowV1') ? 'AVAILABLE' : 'DISABLED', hostFlagEnabled('verification.workflowV1') ? null : 'The verification workflow is disabled; saved evidence remains readable.', '/api/threads/' + threadId + '/verification'),
      module('M08', 'Checkpoints and review', capabilityEnabled('workspace.checkpointsV1') ? 'AVAILABLE' : 'DISABLED', capabilityEnabled('workspace.checkpointsV1') ? null : 'Checkpoint capture and restore have separate host gates.', null),
      module('M09', 'Task tree', capabilityEnabled('agents.workV1') ? 'AVAILABLE' : 'DISABLED', capabilityEnabled('agents.workV1') ? null : 'Typed agent work is disabled.', null),
      module('M10', 'Background work', 'UNSUPPORTED', 'No tested background-work read contract is registered for this panel.', null),
      module('M11', 'Request timings', capabilityEnabled('models.requestMetricsV1') ? 'AVAILABLE' : 'DISABLED', capabilityEnabled('models.requestMetricsV1') ? null : 'Measured request timings are disabled. Unknown timings remain unknown.', '/api/snapshot'),
      module('M14', 'Conversation branches', 'UNSUPPORTED', 'No tested conversation-branch contract is registered for this panel.', null),
    ];
    memoryRead?.assertCurrent();
    if (this.host.assertOwner(logicalOwner) !== ownerStamp) denied('The evidence owner changed during this read.');
    // Finish verification after every metadata await so source, declaration and
    // effect changes cannot leave an earlier green cut in the returned model.
    const currentThread = storedWorkbenchThread(this.store, threadId), declaration = storedVerificationDeclaration(this.store, threadId);
    const verificationItems: WorkbenchEvidenceItemV1[] = [];
    const managedVerification = storedVerificationManaged(this.store, threadId);
    const verificationBasis = declaration && managedVerification && this.hostReaders.readVerificationCurrent ? await this.hostReaders.readVerificationCurrent(threadId) : null;
    let current: {codeDigest: string; dependencyDigest: string; environmentId: string} | null = null;
    if (declaration && (!managedVerification || verificationBasis)) try {assertVerificationSourceRoot(this.store, threadId, declaration.rootPath); current = {codeDigest: sourceDigestSync(declaration.rootPath, declaration.sourceFiles), dependencyDigest: sourceDigestSync(declaration.rootPath, declaration.dependencyFiles), environmentId: verificationBasis?.environmentId ?? declaration.environmentId};} catch {/* Unknown freshness remains unknown. */}
    const observations: CheckObservationV1[] = [], checkRows=latest('checkObservation',101), visualRows=latest('visualObservation',101);
    // One extra row proves whether the displayed cut is complete. A bound
    // failure outside that cut must never disappear into a Verified summary.
    const observationsComplete=checkRows.length<=100&&visualRows.length<=100;
    for (const raw of [...checkRows.slice(-100), ...visualRows.slice(-100)]) {
      const parsed = visualObservationV1Schema.safeParse(raw), fallback = parsed.success ? parsed : checkObservationV1Schema.safeParse(raw); if (!fallback.success) continue;
      const check = fallback.data; if (!observationMatchesThreadOwner(check, currentThread)) continue;
      observations.push(check);
    }
    // Reuse M06's assessment algorithm only for a complete authorized read cut.
    // An old-account observation cannot supply a hidden Verified requirement.
    const recorded = latestAssessment(this.store, threadId);
    const unresolvedEffects = storedToolEffects(this.store, threadId).filter(effect => !['SUCCEEDED', 'FAILED', 'CANCELLED', 'DENIED'].includes(effect.state)).map(effect => effect.invocationId);
    const assessment = observationsComplete && recorded && declaration && current ? computeAssessment({threadId, sourceCut: {headSha: recorded.sourceCut.headSha, ...current}, requirements: declaration.requirements, observations: observations.filter(check => check.observationKind !== 'review-advisory'), artifactAttestations: attestVerificationArtifacts(this.store, observations, declaration.requirements), unresolvedEffects: unresolvedEffects.slice(0, 64), verifierIdentity: recorded.verifierIdentity, provenance: `workbench read recomputed from complete current authorized observations; unresolved effects: ${unresolvedEffects.length}`}) : null;
    const assessed = new Map(assessment?.requirements.map(requirement => [requirement.id, requirement]));
    const freshnessOf = (check: CheckObservationV1): WorkbenchEvidenceItemV1['freshness'] => current ? check.codeDigest === current.codeDigest && check.dependencyDigest === current.dependencyDigest && check.environmentId === current.environmentId ? 'CURRENT' : 'STALE' : 'UNKNOWN';
    const artifactMetadata = new VerificationArtifactStore(this.store);
    for (const check of observations) {
      const freshness = freshnessOf(check);
      const screenshotRefs = check.artifactRefs.filter(ref => {
        if (!ref.startsWith('verification-artifact:')) return /\.(png|jpe?g|webp)(?:$|[?#])/i.test(ref);
        try {return artifactMetadata.describe(ref, check.owner, check.executionId).kind === 'SCREENSHOT';} catch {return false;}
      });
      const requirement = declaration?.requirements.find(requirement => requirement.checkRefs.includes(check.checkId) || requirement.checkRefs.includes(check.executionId));
      verificationItems.push({id: check.checkId, kind: 'CHECK', label: (check.detail ?? (check.argv.join(' ') || check.phase)).slice(0, 2000), grade: check.observationKind === 'review-advisory' ? 'REPORTED' : !unresolvedEffects.length && requirement && assessed.get(requirement.id)?.assessment === 'VERIFIED' && freshness === 'CURRENT' && check.outcome === 'PASS' ? 'VERIFIED' : 'OBSERVED', freshness, outcome: check.outcome, sourceRevision: check.codeDigest, command: check.argv, logRefs: check.artifactRefs.filter(ref => !screenshotRefs.includes(ref)), screenshotRefs, ...(requirement ? {parentId: 'requirement:' + requirement.id} : {})});
    }
    for (const requirement of declaration?.requirements ?? []) {
      const bound = observations.filter(check => requirement.checkRefs.includes(check.checkId) || requirement.checkRefs.includes(check.executionId));
      const freshness = !observationsComplete || !bound.length || !current ? 'UNKNOWN' : bound.some(check => freshnessOf(check) === 'STALE') ? 'STALE' : 'CURRENT';
      const assessedOutcome = observationsComplete ? assessed.get(requirement.id)?.assessment ?? 'UNVERIFIED' : 'UNVERIFIED_PARTIAL';
      const outcome = assessedOutcome === 'VERIFIED' && unresolvedEffects.length ? 'BLOCKED' : assessedOutcome;
      verificationItems.push({id: 'requirement:' + requirement.id, kind: 'REQUIREMENT', label: requirement.id, grade: outcome === 'VERIFIED' && freshness === 'CURRENT' ? 'VERIFIED' : 'REPORTED', freshness, outcome, sourceRevision: current?.codeDigest ?? null, command: null, logRefs: [], screenshotRefs: []});
    }
    if(!observationsComplete)verificationItems.push({id:'verification-partial',kind:'CLAIM',label:'Verification history exceeds this panel\'s read limit. Displayed checks are partial; requirements are not verified from this cut.',grade:'REPORTED',freshness:'UNKNOWN',outcome:'PARTIAL',sourceRevision:null,command:null,logRefs:[],screenshotRefs:[]});
    if (declaration && unresolvedEffects.length) verificationItems.push({id: 'verification-effects', kind: 'CLAIM', label: `${unresolvedEffects.length} unresolved external effects block current verification.`, grade: 'REPORTED', freshness: 'CURRENT', outcome: 'BLOCKED', sourceRevision: null, command: null, logRefs: [], screenshotRefs: []});
    items.unshift(...verificationItems);
    return {logicalOwner, items, modules};
  }
}
