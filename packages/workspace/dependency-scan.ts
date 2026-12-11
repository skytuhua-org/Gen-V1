import {randomUUID} from 'node:crypto';
import { sha256Hex as sha256 } from '../core/hash.ts';
import {HarnessError, type Operation} from '../contracts/index.ts';
import type {Store} from '../storage/store.ts';
import {storedExecutionOperation} from '../core/execution-context-state.ts';
import {capabilityEnabled} from '../core/capability-flags.ts';
import type {HostOperationExecutor} from '../core/service.ts';
import {
 dependencyScanResultSchema,
 type DependencyCoverageItem,
 type DependencyFinding,
 type DependencyOccurrence,
 type DependencyScanResult,
} from '../contracts/dependency-check.ts';
import {inventoryDependencies} from './dependency-inventory.ts';
import {queryOsv, osvTransport, type OsvTransport} from './dependency-osv.ts';
import {matchRemoteAlerts, normalizeFindings, type RemoteAlertEvidence} from './dependency-normalize.ts';

const DEPENDENCY_SCAN_KIND = 'integration.dependency.scan';
export const DEPENDENCY_SCAN_RESULT = 'dependencyScan';
export const dependencyScopeKey = (owner: unknown) => sha256(JSON.stringify(owner));
const RESULT_PAGE = 100;
function invalidDependencyScanState(): never {
 throw new HarnessError('DEPENDENCY_SCAN_STORE_INVALID', 'Durable dependency check state is invalid.');
}
function storedScanResult(store: Store, key: string, threadId: string | null): DependencyScanResult | null {
 const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(DEPENDENCY_SCAN_RESULT, key) as {threadId: string | null; body: string} | undefined;
 if (!row) return null;
 let value: unknown;
 try { value = JSON.parse(row.body); } catch { invalidDependencyScanState(); }
 const parsed = dependencyScanResultSchema.safeParse(value);
 if (!parsed.success || parsed.data.scopeKey !== key || (row.threadId !== null && row.threadId !== threadId)) invalidDependencyScanState();
 return parsed.data;
}
function storedScanResultForReplacement(store: Store, key: string, threadId: string | null): DependencyScanResult | null {
 try { return storedScanResult(store, key, threadId); }
 catch (error) {
  if (error instanceof HarnessError && error.code === 'DEPENDENCY_SCAN_STORE_INVALID') return null;
  throw error;
 }
}

export interface DependencyScanBinding {
 root: string;
 /** Serialized workspace owner scope (workspaceOwnerScope output). */
 owner: {projectId: string; threadId: string | null; workingCopyId: string | null; binding: unknown};
}
export interface DependencyScanDeps {
 /** Resolve the sealed scan inputs for a prepared operation: binding root + owner scope. */
 inventory?: typeof inventoryDependencies;
 transport?: OsvTransport;
 /** Optional GitHub source; absent or throwing records unavailable, never fails the local check. */
 dependabotAlerts?: (projectId: string, threadId?: string, expectedOrigin?: {owner: string; repo: string}) => Promise<RemoteAlertEvidence[]>;
 now?: () => string;
}

interface ScanArgs {
 version: 1;
 owner: {projectId: string; threadId: string | null};
 scopeKey: string;
 sources: {github: boolean};
 basis: {inputDigest: string; coverage: DependencyCoverageItem[]; eligibleTupleCount: number; truncated: boolean; githubOrigin?: {owner: string; repo: string}};
 root: string;
 occurrences: DependencyOccurrence[];
 capturedAt: string;
}

export class DependencyScanService {
 private readonly cancels = new Map<string, AbortController>();
 constructor(private readonly store: Store, private readonly deps: DependencyScanDeps = {}) {}

 /** Cancel a prepared or running scan: marks the op cancelled and aborts its in-flight requests. */
 cancel(operationId: string, threadId: string): Operation {
  const op = storedExecutionOperation(this.store, operationId);
  if (!op || op.threadId !== threadId || op.kind !== DEPENDENCY_SCAN_KIND) throw new HarnessError('NOT_FOUND', 'Dependency check not found');
  if (op.status !== 'prepared' && op.status !== 'running') return op;
  const next: Operation = {...op, status: 'cancelled', approved: false};
  this.store.internal('dependencyScan.cancelled', threadId, () => this.store.put('operation', op.id, threadId, next));
  this.cancels.get(op.id)?.abort();
  return next;
 }

 private assertEnabled(): void {
  if (!capabilityEnabled('workspace.dependencyCheckV1')) throw new HarnessError('CAPABILITY_DENIED', 'Dependency check is disabled.');
 }

 capability(githubOrigin?: {owner: string; repo: string} | null) {
  if (!capabilityEnabled('workspace.dependencyCheckV1')) return {available: false as const};
  return {available: true as const, sources: {osv: true as const, github: this.deps.dependabotAlerts !== undefined && githubOrigin != null}};
 }

 /** Read-only local enumeration; builds the approval-sealed operation record. */
 async prepare(input: {projectId: string; threadId: string; binding: DependencyScanBinding; sources: {github?: boolean}; githubOrigin?: {owner: string; repo: string}}): Promise<Operation> {
  this.assertEnabled();
  const scope = input.binding.owner, scopeKey = dependencyScopeKey(scope);
  const inventory = this.deps.inventory ?? inventoryDependencies;
  const snapshot = await inventory(input.binding.root, {scopeKey});
  const basis = {
   inputDigest: snapshot.inputDigest,
   coverage: snapshot.coverage.slice(0, 256),
   eligibleTupleCount: snapshot.occurrences.length,
   truncated: snapshot.coverage.some(item => item.status === 'excluded' && ['candidate-cap', 'occurrence-cap', 'directory-entry-cap'].includes(item.reason ?? '')),
   ...(input.sources.github && input.githubOrigin ? {githubOrigin: input.githubOrigin} : {}),
  };
  const args: ScanArgs = {
   version: 1,
   owner: {projectId: input.projectId, threadId: input.threadId},
   scopeKey,
   sources: {github: input.sources.github === true && input.githubOrigin != null},
   basis,
   root: input.binding.root,
   occurrences: snapshot.occurrences,
   capturedAt: snapshot.capturedAt,
  };
  const total = snapshot.occurrences.length;
  const githubNote = args.sources.github ? ' and the repository Dependabot alerts' : '';
  return {
   id: randomUUID(), threadId: input.threadId, revision: 1, kind: DEPENDENCY_SCAN_KIND,
   args: args as unknown as Record<string, unknown>, resourceIds: [], preconditions: {inputDigest: snapshot.inputDigest},
   description: `Check ${total} pinned ${total === 1 ? 'dependency' : 'dependencies'} from this working copy against the public OSV advisory database${githubNote}. Only package name, ecosystem and version tuples leave this machine.`,
   status: 'prepared', approved: false, createdAt: this.deps.now?.() ?? new Date().toISOString(),
  } as Operation;
 }

 /** Dispatch-side execution: revalidate flag/owner/basis, query, normalize, store. */
 readonly execute: HostOperationExecutor = async (operation, context) => {
  this.assertEnabled();
  const cancel = new AbortController();
  this.cancels.set(operation.id, cancel);
  const signal = AbortSignal.any([context.signal, cancel.signal]);
  try { return await this.executeScan(operation, signal, context.owner); }
  finally { this.cancels.delete(operation.id); }
 };

 private async executeScan(operation: Readonly<Operation>, signal: AbortSignal, owner: unknown) {
  if (operation.kind !== DEPENDENCY_SCAN_KIND) throw new HarnessError('UNKNOWN_OPERATION', 'Not a dependency scan operation');
  const args = operation.args as unknown as ScanArgs;
  if (args.version !== 1 || typeof args.scopeKey !== 'string' || typeof args.root !== 'string' || !Array.isArray(args.occurrences))
   throw new HarnessError('INVALID_OPERATION', 'Malformed dependency scan arguments');
  const stored = () => {
   const op = storedExecutionOperation(this.store, operation.id);
   if (!op || op.threadId !== operation.threadId || op.kind !== DEPENDENCY_SCAN_KIND || op.revision !== operation.revision || op.status !== 'running' || !op.approved || sha256(JSON.stringify(op.args)) !== sha256(JSON.stringify(args)))
    throw new HarnessError('STALE_REVISION', 'The approved dependency check changed or was cancelled');
   return op;
  };
  const assertCurrent = () => {
   if (signal.aborted) throw new HarnessError('CANCELLED', 'Dependency check cancelled');
   const current = owner as {projectId?: string | null; threadId?: string | null} | undefined;
   if (current && (current.projectId !== args.owner.projectId || current.threadId !== args.owner.threadId))
    throw new HarnessError('AUTHORITY_DENIED', 'The dependency check owner changed');
   stored();
  };
  const finish = async (result: Omit<DependencyScanResult, 'scanId'> & {scanId: string}) => {
   assertCurrent();
   const parsed = dependencyScanResultSchema.parse(result);
   const existing = storedScanResultForReplacement(this.store, args.scopeKey, operation.threadId);
   if (existing && existing.checkedAt >= parsed.checkedAt && existing.scanId !== parsed.scanId) return parsed; // late result rejected
   this.store.internal('dependencyScan.accepted', operation.threadId, () => this.store.put(DEPENDENCY_SCAN_RESULT, args.scopeKey, operation.threadId, parsed));
   return parsed;
  };

  assertCurrent();
  const inventory = this.deps.inventory ?? inventoryDependencies;
  const snapshot = await inventory(args.root, {scopeKey: args.scopeKey});
  if (snapshot.inputDigest !== operation.preconditions.inputDigest)
   throw new HarnessError('STALE_REVISION', 'Lockfiles changed since this check was approved; run it again');

  assertCurrent();
  const transport = this.deps.transport ?? osvTransport;
  const scan = await queryOsv(args.occurrences, {signal, transport});
  const normalized = normalizeFindings(args.occurrences, scan);
  const coverage = [...args.basis.coverage];
  for (const note of [...(scan.coverage ?? []), ...normalized.coverage]) {
   const relPath = args.occurrences.find(occ => note.includes(occ.occurrenceId))?.lockPath;
   if (relPath) coverage.push({relativePath: relPath, format: 'unknown', status: 'excluded', reason: note.slice(0, 64)});
  }

  let remoteAlerts: DependencyScanResult['remoteAlerts'] = [], remoteAlertState: DependencyScanResult['remoteAlertState'] = 'not_requested';
  if (args.sources.github && this.deps.dependabotAlerts) {
   remoteAlertState = 'unavailable';
   try {
    const alerts = await this.deps.dependabotAlerts(args.owner.projectId, args.owner.threadId ?? undefined, args.basis.githubOrigin);
    remoteAlerts = matchRemoteAlerts(alerts, args.occurrences, normalized.findings);
    remoteAlertState = 'available';
   } catch { /* optional source failure is visible but never invalidates the local check */ }
  }
  assertCurrent();
  const finalSnapshot = await inventory(args.root, {scopeKey: args.scopeKey});
  if (finalSnapshot.inputDigest !== operation.preconditions.inputDigest)
   throw new HarnessError('STALE_REVISION', 'Lockfiles changed while this check was running; run it again');
  assertCurrent();
  const severities: Record<string, number> = {critical: 0, high: 1, medium: 2, low: 3, unknown: 4};
  const findings: DependencyFinding[] = [...normalized.findings].sort((a, b) =>
   (severities[a.severity] ?? 9) - (severities[b.severity] ?? 9)
   || a.occurrence.name.localeCompare(b.occurrence.name)
   || a.occurrence.installedVersion.localeCompare(b.occurrence.installedVersion)
   || a.occurrence.lockPath.localeCompare(b.occurrence.lockPath)
   || (a.advisoryIds[0] ?? '').localeCompare(b.advisoryIds[0] ?? '')).slice(0, 500);
  const incompleteLocalEvidence = args.basis.truncated || args.basis.coverage.some(item =>
   (item.format !== 'unknown' && item.status !== 'scanned')
   || (item.status === 'excluded' && ['candidate-cap', 'occurrence-cap', 'directory-entry-cap'].includes(item.reason ?? '')));
  const incompleteProviderEvidence = (scan.coverage?.length ?? 0) > 0 || normalized.coverage.some(note => !/^advisory-.+: withdrawn$/.test(note));
  const status = scan.status === 'unavailable' ? 'unavailable' : scan.status === 'complete' && !incompleteLocalEvidence && !incompleteProviderEvidence ? 'complete' : 'partial';
  return finish({
   scanId: operation.id, status, checkedAt: this.deps.now?.() ?? new Date().toISOString(),
   scopeKey: args.scopeKey, inputDigest: operation.preconditions.inputDigest!, fresh: true,
   coverage: coverage.slice(0, 256), queriedCount: scan.outcomes.length,
   findings, remoteAlerts, remoteAlertState,
  });
 };

 /** Same-scope bounded read for the route and the dependency_check_read tool. */
 async read(scope: {projectId: string; threadId: string | null; workingCopyId: string | null; binding: unknown}, input: {scanId?: string; cursor?: string} = {}): Promise<DependencyScanResult> {
  return readFreshScanResult(this.store, dependencyScopeKey(scope), scope.threadId, input, this.deps.inventory);
 }

 /** Mark the stored result stale (called when a new prepare observes a different basis). */
 markStale(scope: {projectId: string; threadId: string | null; workingCopyId: string | null; binding: unknown}, inputDigest: string): void {
  const key = dependencyScopeKey(scope), result = storedScanResultForReplacement(this.store, key, scope.threadId);
  if (result && result.inputDigest !== inputDigest && result.fresh)
   this.store.internal('dependencyScan.stale', scope.threadId, () => this.store.put(DEPENDENCY_SCAN_RESULT, key, scope.threadId, {...result, fresh: false, status: 'stale'}));
 }
}

/** Bounded read with freshness validation, shared by the route, the dependency_check_read tool
 *  and the legacy capability host. */
export async function readFreshScanResult(store: Store, key: string, threadId: string | null, input: {scanId?: string; cursor?: string} = {}, inventory?: (root: string, options: {scopeKey: string}) => Promise<{inputDigest: string}>): Promise<DependencyScanResult> {
  let result = storedScanResult(store, key, threadId);
  if (!result || (input.scanId !== undefined && result.scanId !== input.scanId))
   throw new HarnessError('STALE_REVISION', 'No current dependency check result for this scope; run a new check');
  if (result.fresh) {
   const scan = inventory ?? inventoryDependencies;
   for (let attempt = 0; attempt < 2 && result.fresh; attempt++) {
    const op = storedExecutionOperation(store, result.scanId);
    const root = (op?.args as {root?: unknown} | undefined)?.root;
    if (typeof root !== 'string') break;
    const generation = result, snapshot = await scan(root, {scopeKey: key});
    const current = storedScanResult(store, key, threadId);
    if (!current || (input.scanId !== undefined && current.scanId !== input.scanId))
     throw new HarnessError('STALE_REVISION', 'No current dependency check result for this scope; run a new check');
    result = current;
    if (!current.fresh) break;
    if (current.scanId !== generation.scanId || current.checkedAt !== generation.checkedAt || current.inputDigest !== generation.inputDigest) {
     if (attempt === 0) continue;
     throw new HarnessError('STALE_REVISION', 'Dependency check result changed during freshness validation; read it again');
    }
    if (snapshot.inputDigest !== current.inputDigest) {
     const stale = {...current, fresh: false, status: 'stale' as const};
     store.internal('dependencyScan.stale', threadId, () => {
      const latest = storedScanResult(store, key, threadId);
      if (latest?.scanId === current.scanId && latest.checkedAt === current.checkedAt && latest.inputDigest === current.inputDigest && latest.fresh)
       store.put(DEPENDENCY_SCAN_RESULT, key, threadId, stale);
     });
     result = storedScanResult(store, key, threadId) ?? stale;
    }
    break;
   }
  }
  const start = input.cursor === undefined ? 0 : Number.parseInt(input.cursor, 10);
  if (!Number.isInteger(start) || start < 0) throw new HarnessError('INVALID_INPUT', 'Invalid result cursor');
  const page = result.findings.slice(start, start + RESULT_PAGE);
  return {...result, findings: page, nextCursor: start + RESULT_PAGE < result.findings.length ? String(start + RESULT_PAGE) : undefined};
}
