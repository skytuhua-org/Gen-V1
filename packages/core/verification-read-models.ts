import {assertVerificationReadBasis, type ManagedVerificationRecord, type VerificationReadBasis} from './verification-workflow.ts';
import {attestVerificationArtifacts} from './verification-artifacts.ts';
import type { Store } from '../storage/store.ts';
import { z } from 'zod';
import { HarnessError, type Thread } from '../contracts/index.ts';
import { toolEffectSchema, type ToolEffectRecord } from '../contracts/tool-effects.ts';
import type {VerificationWorkflowView} from '../contracts/verification-repair.ts';
import {
  checkObservationV1Schema, deliverableAssessmentV1Schema, verificationDeclarationV1Schema, visualObservationV1Schema,
  type CheckObservationV1, type CompletionLabel, type DeliverableAssessmentV1,
  type VerificationDeclarationV1, type VisualObservationV1,
} from '../contracts/verification.ts';
import { verificationIntentSchema } from '../contracts/verification-workflow.ts';
import { computeAssessment, observationDigestFreshness, observationMatchesThreadOwner, SecurityFindingLedger } from './verification-gate.ts';
import { assertVerificationSourceRoot, readVerificationSourceCut } from './project-verification.ts';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { SecurityFindingV1 } from '../contracts/verification.ts';

/** M06 additive read model for the verification panel. Columns: requirement,
 * observed check, source revision, outcome, freshness, verifier and evidence.
 * A stale result is a result attached to a different source cut — it never
 * renders as a green badge, and the panel shows a Stale banner. */

export interface VerificationCheckDetails {
  argv: string[];
  cwdIdentity: string;
  codeDigest: string;
  dependencyDigest: string;
  recipeDigest: string;
  environmentId: string;
  startedAt: string;
  endedAt: string;
  exitCode: number | null;
  observationKind: CheckObservationV1['observationKind'];
  detail: string | null;
  visual: Pick<VisualObservationV1, 'checklistItemId' | 'actionTraceId' | 'origin' | 'viewport' | 'assertion' | 'observed' | 'screenshotDigest'> | null;
}

export interface VerificationPanelRow {
  requirement: string;
  checkId: string | null;
  check: string;
  phase: string | null;
  sourceRevision: string;
  outcome: string;
  freshness: 'CURRENT' | 'STALE' | 'INDETERMINATE' | null;
  verifier: string | null;
  evidence: string[];
  missing: string[];
  details?: VerificationCheckDetails;
}

/** M06 T03 bounded scoped security evidence. Findings are recorded advisory
 * observations — never executable reproductions and never a numeric severity
 * or confidence score. `sourceState` compares the recorded blob against the
 * live workspace file: CURRENT byte-identical, STALE edited since recording,
 * UNAVAILABLE missing/out-of-root/unreadable custody, INDETERMINATE when no
 * attested source root exists to compare against. */
export interface VerificationFindingRow {
  findingId: string;
  path: string;
  line: number | null;
  blobRevision: string;
  sourceState: 'CURRENT' | 'STALE' | 'UNAVAILABLE' | 'INDETERMINATE';
  authorizedScope: string;
  observation: string;
  impact: string;
  status: SecurityFindingV1['status'];
  reproductionRecorded: boolean;
  evidenceQuality: 'ADVISORY';
  updatedAt: string;
}

export interface SecurityFindingView extends Omit<SecurityFindingV1, 'provenance' | 'evidenceQuality'> {
  evidenceQuality: NonNullable<SecurityFindingV1['evidenceQuality']>;
  freshness: 'CURRENT' | 'STALE' | 'INDETERMINATE';
  scopeAuthority: 'HOST_RECORDED' | 'UNVERIFIED';
  executionId: string | null;
}

export interface VerificationPanelModel {
  workflow?: VerificationWorkflowView | null;
  label: CompletionLabel | null;
  staleBanner: boolean;
  summary: { verified: number; failed: number; unverified: number; blocked: number; missing: string[] };
  rows: VerificationPanelRow[];
  /** Bounded scoped findings for the current owner only. `omitted` counts
   * findings beyond the cap so the panel can say the list is truncated. */
  findings: { rows: VerificationFindingRow[]; omitted: number };
  securityFindings?: {items: SecurityFindingView[]; truncated: boolean; invalid: number};
}

const short = (value: string) => (value.length > 12 ? value.slice(0, 12) : value);

/* Durable verification read-model rows decide freshness, evidence ownership,
 * unresolved-effect risk and managed completion. Validate interpreted fields
 * plus exact storage key/custody before projecting them. */
function invalidVerificationReadState(): never {
  throw new HarnessError('VERIFICATION_STORE_INVALID', 'Durable verification state is invalid.');
}
function checkedVerificationReadState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidVerificationReadState();
  return parsed.data;
}
function verificationReadJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidVerificationReadState(); }
}
function verificationReadRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: verificationReadJson(row.body)};
}
function verificationReadRows(store: Store, kind: string, threadId: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => ({id: row.id, threadId: row.threadId, value: verificationReadJson(row.body)}));
}
const verificationReadThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(), kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(),
});
const managedVerificationReadSchema = z.strictObject({
  operationId: z.string().min(1), intent: verificationIntentSchema,
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), outcome: z.unknown().optional(), cleanupFailures: z.array(z.string()).optional(),
});
function storedVerificationReadThread(store: Store, threadId: string): Thread | null {
  const row = verificationReadRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedVerificationReadState(verificationReadThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidVerificationReadState();
  return thread;
}
function storedVerificationDeclaration(store: Store, threadId: string): VerificationDeclarationV1 | null {
  const row = verificationReadRow(store, 'verificationDeclaration', threadId);
  if (!row) return null;
  if (row.threadId !== threadId) invalidVerificationReadState();
  return checkedVerificationReadState(verificationDeclarationV1Schema.extend({declaredAt: z.string().optional()}), row.value);
}
function storedDeliverableAssessments(store: Store, threadId: string): DeliverableAssessmentV1[] {
  return verificationReadRows(store, 'assessment', threadId).map(row => {
    const assessment = checkedVerificationReadState(deliverableAssessmentV1Schema, row.value);
    if (assessment.assessmentId !== row.id || assessment.threadId !== threadId || row.threadId !== threadId) invalidVerificationReadState();
    return assessment;
  });
}
function storedVerificationObservations<T extends CheckObservationV1 | VisualObservationV1>(store: Store, kind: 'checkObservation' | 'visualObservation', threadId: string): T[] {
  const schema = kind === 'checkObservation' ? checkObservationV1Schema : visualObservationV1Schema;
  return verificationReadRows(store, kind, threadId).map(row => {
    const observation = checkedVerificationReadState(schema, row.value) as T;
    if (observation.checkId !== row.id || observation.owner.threadId !== threadId || row.threadId !== threadId) invalidVerificationReadState();
    return observation;
  });
}
function storedVerificationEffects(store: Store, threadId: string): ToolEffectRecord[] {
  const schema = toolEffectSchema.extend({threadId: z.string(), transitions: z.array(z.unknown()), outcome: z.strictObject({value: z.unknown().optional(), error: z.string().optional()}).optional()});
  return verificationReadRows(store, 'toolEffect', threadId).map(row => {
    const effect = checkedVerificationReadState(schema, row.value) as ToolEffectRecord;
    if (effect.invocationId !== row.id || effect.owner.threadId !== threadId || row.threadId !== threadId) invalidVerificationReadState();
    return effect;
  });
}
function storedManagedVerificationRead(store: Store, threadId: string): ManagedVerificationRecord | null {
  const row = verificationReadRow(store, 'verificationManaged', threadId);
  if (!row) return null;
  if (row.threadId !== threadId) invalidVerificationReadState();
  return checkedVerificationReadState(managedVerificationReadSchema, row.value) as ManagedVerificationRecord;
}
function rethrowInvalidVerificationReadState(error: unknown): void {
  if (error instanceof HarnessError && error.code === 'VERIFICATION_STORE_INVALID') throw error;
}
const sourceBasis = ({rootPath, sourceFiles, dependencyFiles, environmentId}: VerificationDeclarationV1) =>
  JSON.stringify([rootPath, sourceFiles, dependencyFiles, environmentId]);

function checkDetails(obs: CheckObservationV1 | VisualObservationV1): VerificationCheckDetails {
  // Functional browser assertions also carry visual fields. Their recorded
  // kind must not hide the expected/observed behavior or tested viewport.
  const visual = 'checklistItemId' in obs ? {
    checklistItemId: obs.checklistItemId, actionTraceId: obs.actionTraceId, origin: obs.origin,
    viewport: {...obs.viewport}, assertion: obs.assertion, observed: obs.observed, screenshotDigest: obs.screenshotDigest,
  } : null;
  return {
    argv: [...obs.argv], cwdIdentity: obs.cwdIdentity, codeDigest: obs.codeDigest,
    dependencyDigest: obs.dependencyDigest, recipeDigest: obs.recipeDigest, environmentId: obs.environmentId,
    startedAt: obs.startedAt, endedAt: obs.endedAt, exitCode: obs.exitCode,
    observationKind: obs.observationKind, detail: obs.detail?.slice(0, 2000) ?? null, visual,
  };
}

const FINDINGS_CAP = 50;
const FINDING_FILE_BYTES = 4 * 1024 * 1024;

/** Git-style blob digest (`sha1("blob <len>\0" + bytes)`) of one root-relative
 * file, bounded and confined to the attested root. Null when the file cannot
 * be read as ordinary in-root custody. */
function findingBlobDigest(rootPath: string, relative: string): string | null {
  try {
    const base = realpathSync.native(rootPath);
    const candidate = realpathSync.native(join(base, ...relative.split('/')));
    if (candidate !== base && !candidate.startsWith(base + sep)) return null;
    const fd = openSync(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > FINDING_FILE_BYTES) return null;
      const body = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < info.size) {
        const count = readSync(fd, body, offset, info.size - offset, null);
        if (count === 0) return null;
        offset += count;
      }
      const hash = createHash('sha1');
      hash.update(`blob ${info.size}\0`);
      hash.update(body);
      return hash.digest('hex');
    } finally { closeSync(fd); }
  } catch {
    return null;
  }
}

function findingRows(store: Store, threadId: string, rootPath: string | null): { rows: VerificationFindingRow[]; omitted: number } {
  const all = new SecurityFindingLedger(store).all(threadId)
    .slice()
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.updatedAt.localeCompare(a.updatedAt));
  const rows: VerificationFindingRow[] = [];
  for (const finding of all.slice(0, FINDINGS_CAP)) {
    let sourceState: VerificationFindingRow['sourceState'] = 'INDETERMINATE';
    if (rootPath) {
      const live = findingBlobDigest(rootPath, finding.source.path);
      sourceState = live === null ? 'UNAVAILABLE' : live === finding.source.blobSha ? 'CURRENT' : 'STALE';
    }
    rows.push({
      findingId: finding.findingId,
      path: finding.source.path,
      line: finding.source.line,
      blobRevision: finding.source.blobSha.slice(0, 12),
      sourceState,
      authorizedScope: finding.authorizedScope,
      observation: finding.observation,
      impact: finding.impact,
      status: finding.status,
      reproductionRecorded: finding.reproduction !== null,
      evidenceQuality: 'ADVISORY',
      updatedAt: finding.updatedAt,
    });
  }
  return { rows, omitted: Math.max(0, all.length - FINDINGS_CAP) };
}

export async function verificationPanelModel(store: Store, threadId: string, basisOrSignal?: VerificationReadBasis | AbortSignal | null, requestSignal?: AbortSignal): Promise<VerificationPanelModel> {
  const legacySignal = basisOrSignal && typeof (basisOrSignal as AbortSignal).throwIfAborted === 'function' ? basisOrSignal as AbortSignal : undefined;
  const signal = requestSignal ?? legacySignal;
  const basis = legacySignal ? null : basisOrSignal as VerificationReadBasis | null | undefined;
  signal?.throwIfAborted();
  let declaration = storedVerificationDeclaration(store, threadId);
  // Re-digest the declared inputs on each read. A lost root, changed input
  // or changed declaration makes that cut indeterminate.
  let current: { codeDigest: string; dependencyDigest: string; environmentId: string } | null = null;
  if (declaration) {
    const basis = sourceBasis(declaration);
    try {
      const cut = await readVerificationSourceCut(store, threadId, declaration, signal);
      cut.assertCurrent();
      current = cut;
    } catch (error) {
      rethrowInvalidVerificationReadState(error);
      signal?.throwIfAborted();
    }
    declaration = storedVerificationDeclaration(store, threadId);
    if (current && (!declaration || sourceBasis(declaration) !== basis)) current = null;
  }
  // Read the owner and evidence after the source I/O so in-flight state changes
  // are reflected in the returned projection.
  const thread = storedVerificationReadThread(store, threadId);
  const assessments = storedDeliverableAssessments(store, threadId);
  const latest = assessments.at(-1) ?? null;
  const observations: (CheckObservationV1 | VisualObservationV1)[] = [
    ...storedVerificationObservations<CheckObservationV1>(store, 'checkObservation', threadId),
    ...storedVerificationObservations<VisualObservationV1>(store, 'visualObservation', threadId),
  ];
  const ownedObservations = observations.filter(observation => observationMatchesThreadOwner(observation, thread));
  // Completion snapshots cannot attest today's source or external effects.
  // Recompute the projection without rewriting any saved observation/assessment.
  const unresolvedEffects = storedVerificationEffects(store, threadId)
    .filter(effect => !['SUCCEEDED', 'FAILED', 'CANCELLED', 'DENIED'].includes(effect.state))
    .map(effect => effect.invocationId);
  const recomputed = declaration || latest ? computeAssessment({
      threadId,
      sourceCut: {
        headSha: latest?.sourceCut.headSha ?? null,
        codeDigest: current?.codeDigest ?? '0'.repeat(64),
        dependencyDigest: current?.dependencyDigest ?? '0'.repeat(64),
        environmentId: declaration?.environmentId ?? latest!.sourceCut.environmentId,
      },
      requirements: declaration?.requirements ?? latest!.requirements,
      observations: ownedObservations,
      artifactAttestations: attestVerificationArtifacts(store, ownedObservations, declaration?.requirements ?? latest!.requirements),
      unresolvedEffects,
      verifierIdentity: latest?.verifierIdentity ?? 'verification-panel',
      provenance: 'read model recomputed against live source digests',
    }) : null;
  if (!current && recomputed) {
    // A fallback digest is serialization plumbing, never evidence that a live
    // source matches. Even a matching historical value cannot establish this.
    for (const requirement of recomputed.requirements) {
      if (requirement.assessment === 'VERIFIED') requirement.assessment = 'UNVERIFIED';
      requirement.missing = [...requirement.missing, declaration ? 'current source inputs are unavailable' : 'current verification declaration is unavailable'].slice(0, 64);
    }
    if (recomputed.label === 'VERIFIED') recomputed.label = 'COMPLETED_UNVERIFIED';
  }

  const matches = (obs: CheckObservationV1, ref: string) => obs.checkId === ref || obs.executionId === ref;
  const freshnessOf = (obs: CheckObservationV1) => (current && observationMatchesThreadOwner(obs, thread) ? observationDigestFreshness(obs, current) : 'INDETERMINATE' as const);

  const rows: VerificationPanelRow[] = [];
  const assessed = new Map((recomputed?.requirements ?? latest?.requirements ?? []).map(req => [req.id, req]));
  if (declaration) {
    for (const req of declaration.requirements) {
      const bound = observations.filter(obs => req.checkRefs.some(ref => matches(obs, ref)));
      const state = assessed.get(req.id);
      const missingRefs = req.checkRefs.filter(ref => !ownedObservations.some(obs => matches(obs, ref)));
      for (const ref of missingRefs) rows.push({requirement: req.id, checkId: null, check: ref, phase: null, sourceRevision: '—', outcome: 'UNVERIFIED', freshness: null, verifier: null, evidence: [], missing: [`no current-owner observation bound to ${ref} for ${req.id}`]});
      if (!bound.length && !missingRefs.length) {
        rows.push({ requirement: req.id, checkId: null, check: '—', phase: null, sourceRevision: '—', outcome: 'UNVERIFIED', freshness: null, verifier: null, evidence: [], missing: state?.missing ?? [`no observation bound to ${req.id}`] });
        continue;
      }
      for (const obs of bound) {
        const freshness = freshnessOf(obs);
        rows.push({
          requirement: req.id, checkId: obs.checkId, check: obs.argv.join(' ').slice(0, 200), phase: obs.phase,
          sourceRevision: short(obs.codeDigest), outcome: obs.outcome,
          freshness, verifier: obs.executionId, evidence: [...obs.artifactRefs], missing: [], details: checkDetails(obs),
        });
      }
    }
  }
  // Observations not bound to any declared requirement still render — the
  // panel reports what was observed, never just what was claimed.
  const boundIds = new Set(rows.map(row => row.checkId));
  for (const obs of observations) {
    if (boundIds.has(obs.checkId)) continue;
    const freshness = freshnessOf(obs);
    rows.push({
      requirement: '—', checkId: obs.checkId, check: obs.argv.join(' ').slice(0, 200), phase: obs.phase,
      sourceRevision: short(obs.codeDigest), outcome: obs.outcome,
      freshness, verifier: obs.executionId, evidence: [...obs.artifactRefs], missing: [], details: checkDetails(obs),
    });
  }

  const staleBanner = rows.some(row => row.freshness === 'STALE');
  // A completion label exists only after a saved completion assessment — the
  // task_finish boundary. Before that the panel still recomputes requirement
  // rows and freshness against the live cut, but shows no label.
  // Scoped findings are current-owner evidence only. Freshness compares the
  // recorded blob against the live file under the attested declaration root;
  // without a root the comparison is indeterminate — never silently current.
  let findingRoot: string | null = null;
  if (declaration) {
    try {
      assertVerificationSourceRoot(store, threadId, declaration.rootPath);
      findingRoot = declaration.rootPath;
    } catch (error) {
      rethrowInvalidVerificationReadState(error);
      findingRoot = null;
    }
  }
  // Managed verification evidence requires a host-created read basis. A
  // caller-fabricated or absent descriptor never attests managed completion.
  const managedVerification = storedManagedVerificationRead(store, threadId);
  if (managedVerification && recomputed) {
    let attested = false;
    try { assertVerificationReadBasis(store, threadId, basis); attested = true; } catch { attested = false; }
    if (!attested) {
      if (recomputed.label === 'VERIFIED') recomputed.label = 'BLOCKED';
      const uncertainCleanup = managedVerification.status === 'unknown' || Boolean(managedVerification.cleanupFailures?.length);
      for (const requirement of recomputed.requirements) if (uncertainCleanup ? requirement.assessment !== 'BLOCKED' : requirement.assessment === 'VERIFIED') requirement.assessment = 'BLOCKED';
    }
  }
  const counts = { verified: 0, failed: 0, unverified: 0, blocked: 0, missing: [] as string[] };
  for (const req of recomputed?.requirements ?? latest?.requirements ?? []) {
    if (req.assessment === 'VERIFIED') counts.verified += 1;
    else if (req.assessment === 'FAILED') counts.failed += 1;
    else if (req.assessment === 'BLOCKED') counts.blocked += 1;
    else counts.unverified += 1;
    counts.missing.push(...req.missing);
  }
  const allFindings = new SecurityFindingLedger(store).all(threadId);
  const securityItems: SecurityFindingView[] = allFindings.slice(0, FINDINGS_CAP).map(finding => {
    let freshness: SecurityFindingView['freshness'] = 'INDETERMINATE';
    if (findingRoot) {
      const live = findingBlobDigest(findingRoot, finding.source.path);
      freshness = live !== null && live === finding.source.blobSha ? 'CURRENT' : 'STALE';
    }
    const {provenance, evidenceQuality, ...rest} = finding;
    return {...rest, evidenceQuality: evidenceQuality ?? 'UNVERIFIED', freshness, scopeAuthority: provenance ? 'HOST_RECORDED' : 'UNVERIFIED', executionId: provenance?.executionId ?? null};
  });
  return { label: latest ? (recomputed?.label ?? latest.label) : null, staleBanner, summary: counts, rows, findings: findingRows(store, threadId, findingRoot), ...(allFindings.length ? {securityFindings: {items: securityItems, truncated: allFindings.length > FINDINGS_CAP, invalid: 0}} : {}) };
}
