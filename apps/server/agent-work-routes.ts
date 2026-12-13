import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {HarnessError, type Thread} from '../../packages/contracts/index.ts';
import type {AgentWorkRole, AgentWorkV1} from '../../packages/contracts/agent-work.ts';
import {PLANNING_PROVENANCE} from '../../packages/contracts/planning.ts';
import {managedChildWorkspaceBindingV1Schema} from '../../packages/contracts/managed-child-workspace.ts';
import type {Service} from '../../packages/core/service.ts';
import type {Store} from '../../packages/storage/store.ts';
import {
  readServerAgentInputs,
  readServerDataRecord,
  readServerDataRecordsByIds,
  readServerResourceRows,
  readServerThread,
  readServerThreadsByIds,
  readServerWorkspaceBindingsByIds,
  readServerWorkspaceProjectsByIds,
} from './server-durable-state.ts';

const id = z.string().min(1).max(200).regex(/^[\w:.-]+$/);
const roles: AgentWorkRole[] = ['PLAN_READ', 'RESEARCH_READ', 'CODE_WORKTREE', 'QA'];
function invalidAgentWorkReadState(): never {
  throw new HarnessError('AGENT_WORK_READ_STORE_INVALID', 'Durable agent work read state is invalid.');
}
function checkedAgentWorkReadState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidAgentWorkReadState();
  return parsed.data as T;
}
function agentWorkReadJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidAgentWorkReadState(); }
}
function storedRouteAllocationsByWork(store: Store, parentThreadId: string) {
  const byWork = new Map<string, z.infer<typeof managedChildWorkspaceBindingV1Schema>>();
  for (const row of store.db.prepare('SELECT id, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all('managedChildWorkspace', parentThreadId) as {id: string; body: string}[]) {
    const allocation = checkedAgentWorkReadState(managedChildWorkspaceBindingV1Schema, agentWorkReadJson(row.body));
    if (!byWork.has(allocation.workId)) byWork.set(allocation.workId, allocation);
  }
  return byWork;
}

/** M09 read-model routes. Mutations go through /api/commands as agentWork.*
 * commands so they share the host's session, authority and dedupe plumbing.
 * Personal host only, beneath buildServer's existing gates. */
export function registerAgentWorkRoutes(app: FastifyInstance, service: Service) {
  const store = service.store;
  const taskThread = (taskId: string): Thread => {
    const thread = readServerThread(store, taskId);
    if (!thread || thread.kind === 'delegate') throw new HarnessError('NOT_FOUND', 'Task unavailable');
    return thread;
  };
  const outputState = (work: AgentWorkV1, preloadedOutputs?: ReadonlyMap<string, ReturnType<typeof readServerDataRecord>>) => {
    const output = work.outputRef
      ? preloadedOutputs !== undefined
        ? preloadedOutputs.get(work.outputRef.id) ?? null
        : readServerDataRecord(store, work.outputRef.id)
      : null;
    const current = output !== null && output.revision === work.outputRef?.revision;
    const value = current ? (output.value ?? {}) as {outcome?: unknown; evidenceRefs?: {id: string; revision: number}[]; requirementIds?: unknown} : null;
    const reportedOutcome = value?.outcome === 'COMPLETED' || value?.outcome === 'INCOMPLETE' || value?.outcome === 'BLOCKED' ? value.outcome : null;
    const verification = work.state === 'VERIFIED' ? 'VERIFIED'
      : work.state !== 'COMPLETED_REPORTED' ? 'NOT_REPORTED'
      : reportedOutcome === 'BLOCKED' ? 'REPORTED_BLOCKED'
      : reportedOutcome === 'INCOMPLETE' ? 'REPORTED_INCOMPLETE'
      : 'REPORTED_UNVERIFIED';
    return {
      output, current, value, reportedOutcome, verification,
      outputStatus: work.outputRef ? output === null ? 'missing' : current ? 'current' : 'changed' : 'none',
    };
  };
  /** Evidence freshness: declared refs resolved against current durable
   * revisions — stale refs are counted, never hidden. */
  const freshness = (
    state: ReturnType<typeof outputState>,
    evidenceRecords: ReadonlyMap<string, ReturnType<typeof readServerDataRecord>>,
  ) => {
    const refs = state.current ? state.value?.evidenceRefs ?? [] : [];
    const stale = refs.filter(ref => evidenceRecords.get(ref.id)?.revision !== ref.revision).length;
    return {refs: refs.length, stale, outputRevision: state.current ? state.output!.revision : null};
  };
  const evidenceDetails = (work: AgentWorkV1) => {
    const state = outputState(work);
    if (!state.current) return [];
    const declaredRequirements = Array.isArray(state.value?.requirementIds) ? state.value.requirementIds.filter((item): item is string => typeof item === 'string') : [];
    return (state.value?.evidenceRefs ?? []).map(ref => {
      const record = readServerDataRecord(store, ref.id);
      const value = (record?.value ?? null) as {outcome?: unknown; requirementId?: unknown; requirementIds?: unknown} | null;
      const bound = value?.requirementId ?? value?.requirementIds;
      const requirementIds = Array.isArray(bound) ? bound.filter((item): item is string => typeof item === 'string') : typeof bound === 'string' ? [bound] : [];
      let status = 'current', reason: string | null = null;
      if (!record) { status = 'missing'; reason = 'no durable evidence record exists at the claimed reference'; }
      else if (record.threadId !== work.parentOwner.threadId) { status = 'wrong-owner'; reason = 'evidence belongs outside the parent task'; }
      else if (record.revision !== ref.revision) { status = 'stale'; reason = `durable revision is ${record.revision}, not claimed revision ${ref.revision}`; }
      else if (record.provenance !== 'harness:verification') reason = `untrusted provenance ${record.provenance}`;
      else if (typeof value?.outcome === 'string' && value.outcome !== 'PASS') reason = `check outcome ${value.outcome}`;
      else if (requirementIds.some(id => !declaredRequirements.includes(id))) reason = 'evidence is bound to a requirement outside the reported output';
      return {
        id: ref.id, revision: ref.revision, currentRevision: record?.revision ?? null, status,
        provenance: record?.provenance ?? null, outcome: typeof value?.outcome === 'string' ? value.outcome : null,
        requirementIds, reason,
      };
    });
  };
  const workRows = (taskId: string, works: readonly AgentWorkV1[]) => {
    if (!works.length) return [];
    const grantsByWork = typeof service.agentWork.dispatchedGrantsForParent === 'function'
      ? service.agentWork.dispatchedGrantsForParent(taskId)
      : null;
    const allocationsByWork = storedRouteAllocationsByWork(store, taskId);
    const childThreads = readServerThreadsByIds(store, works.map(work => work.childOwner.threadId));
    const bindingIds: string[] = [];
    const projectIds: string[] = [];
    const outputIds: string[] = [];
    for (const work of works) {
      const childThread = childThreads.get(work.childOwner.threadId);
      if (childThread?.workspaceId) bindingIds.push(childThread.workspaceId);
      if (childThread?.projectId) projectIds.push(childThread.projectId);
      if (work.outputRef) outputIds.push(work.outputRef.id);
    }
    const bindingsById = readServerWorkspaceBindingsByIds(store, bindingIds);
    const projectsById = readServerWorkspaceProjectsByIds(store, projectIds);
    const outputsById = readServerDataRecordsByIds(store, outputIds);
    const outputsByWork = works.map(work => outputState(work, outputsById));
    const evidenceIds: string[] = [];
    for (const output of outputsByWork) {
      if (!output.current) continue;
      for (const ref of output.value?.evidenceRefs ?? []) evidenceIds.push(ref.id);
    }
    const evidenceById = readServerDataRecordsByIds(store, evidenceIds);
    return works.map((work, index) => {
      const grants = grantsByWork ? (grantsByWork.get(work.workId) ?? []) : (service.agentWork.dispatchedGrants(work.workId) ?? []);
      const output = outputsByWork[index]!;
      const childThread = childThreads.get(work.childOwner.threadId) ?? null;
      const storedBinding = childThread?.workspaceId ? bindingsById.get(childThread.workspaceId) ?? null : null;
      const binding = childThread && storedBinding && storedBinding.id === childThread.workspaceId
        && storedBinding.threadId === childThread.id && storedBinding.projectId === childThread.projectId
        ? storedBinding : null;
      const project = childThread?.projectId ? projectsById.get(childThread.projectId) ?? null : null;
      const allocation = allocationsByWork.get(work.workId) ?? null;
      const writable = grants.find(grant => grant.writable)?.path ?? null;
      return {
        workId: work.workId, role: work.role, state: work.state, failureReason: work.failureReason ?? null,
        reportedOutcome: output.reportedOutcome, verification: output.verification, outputStatus: output.outputStatus,
        owner: work.childOwner,
        worktree: writable,
        workspace: {
          repository: project?.name ?? childThread?.projectName ?? childThread?.projectId ?? 'unknown repository',
          repositoryId: childThread?.projectId ?? null,
          branch: binding?.branch ?? null,
          worktreeId: binding?.id ?? null,
          path: binding?.path ?? writable,
          ownerThreadId: work.childOwner.threadId,
          ownerKind: childThread?.kind ?? 'missing',
          retained: ['CANCELLED', 'INTERRUPTED', 'FAILED'].includes(work.state) && binding !== null,
          ...(allocation ? {allocationState: allocation.state, allocationRevision: allocation.revision} : {}),
        },
        grants: grants.map(grant => ({id: grant.id, label: grant.label, writable: grant.writable})),
        budget: work.budget, outputRef: work.outputRef, repairAttempts: work.repairAttempts,
        evidence: freshness(output, evidenceById),
        steerSupported: work.state === 'RUNNING' && service.agentWork.supportsLiveSteer(work.workId),
        blockedReason: work.state === 'WAITING_HUMAN' ? 'waiting on human' : work.failureReason ?? null,
        updatedAt: work.updatedAt, revision: work.revision,
      };
    });
  };
  app.get('/api/agent-work', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const {taskId} = z.strictObject({taskId: id}).parse(request.query);
    taskThread(taskId);
    const works = service.agentWork.listForParent(taskId);
    return {
      enabled: true,
      roles: Object.fromEntries(await Promise.all(roles.map(async role => [role, role === 'CODE_WORKTREE' && !(service.managedChildProofAvailable ? await service.managedChildProofAvailable() : false) ? {available: false, reason: 'managed child execution proof unavailable'} : service.agentWork.roleAvailability({threadId: taskId, runId: '', epoch: 0}, role)]))),
      works: workRows(taskId, works),
      budget: {...service.agentWork.budgetLedger(), limits: service.agentWork.budgetLimits()},
      resources: readServerResourceRows(store, taskId).map(grant => ({id: grant.id, label: grant.label, writable: grant.writable})),
    };
  });
  app.get('/api/agent-work/output', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const {taskId, workId} = z.strictObject({taskId: id, workId: id}).parse(request.query);
    taskThread(taskId);
    const work = service.agentWork.inspect(workId);
    if (!work || work.parentOwner.threadId !== taskId) throw new HarnessError('NOT_FOUND', 'Work unavailable');
    const state = outputState(work);
    return {workId, outputRef: work.outputRef, output: state.current ? state.output!.value : null,
      reportedOutcome: state.reportedOutcome, verification: state.verification, outputStatus: state.outputStatus,
      evidence: evidenceDetails(work), lateArtifacts: service.agentWork.lateArtifacts(workId).length};
  });
  app.get('/api/agent-work/inputs', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const {taskId, targetThreadId} = z.strictObject({taskId: id, targetThreadId: id}).parse(request.query);
    taskThread(taskId);
    // Queued entries plus the recent non-queued history so the UI shows the
    // actual delivery status — never an optimistic Delivered.
    const all = readServerAgentInputs(store, taskId)
      .filter(record => record.targetOwner.threadId === targetThreadId)
      .sort((a, b) => a.order - b.order || a.inputId.localeCompare(b.inputId))
      .slice(-24);
    const texts = typeof service.agentWork.inbox.textsForInputs === 'function'
      ? service.agentWork.inbox.textsForInputs(all)
      : null;
    return {inputs: all.map(record => ({
      inputId: record.inputId, targetOwner: {threadId: record.targetOwner.threadId}, kind: record.kind, order: record.order,
      delivery: record.delivery, ...(record.error ? {error: record.error} : {}),
      text: texts ? (texts.get(record.inputId) ?? null) : service.agentWork.inbox.text(record.inputId),
      editable: record.delivery === 'ACCEPTED', createdAt: record.createdAt, revision: record.revision,
    }))};
  });
  app.get('/api/agent-work/messages', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const {taskId} = z.strictObject({taskId: id}).parse(request.query);
    taskThread(taskId);
    const messages = service.agentWork.inbox.messages(taskId);
    const threads = readServerThreadsByIds(
      store,
      messages.flatMap(message => [message.senderOwner.threadId, message.recipientOwner.threadId]),
    );
    const title = (threadId: string) => threads.get(threadId)?.title ?? threadId;
    return {messages: messages.map(message => ({
      messageId: message.messageId, taskId: message.taskId,
      senderOwner: {threadId: message.senderOwner.threadId}, recipientOwner: {threadId: message.recipientOwner.threadId},
      senderTitle: title(message.senderOwner.threadId), recipientTitle: title(message.recipientOwner.threadId),
      topic: message.topic, text: message.text, receipt: message.receipt, createdAt: message.createdAt,
    }))};
  });
  app.get('/api/agent-work/plan', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const {taskId} = z.strictObject({taskId: id}).parse(request.query);
    taskThread(taskId);
    const planId = `plan:${taskId}`;
    const extension = service.planExtensions.get(planId);
    if (!extension) return {extension: false, planId};
    const record = readServerDataRecord(store, planId);
    if (!record || record.provenance !== PLANNING_PROVENANCE || record.revision !== extension.canonicalRevision)
      return {extension: false, planId};
    const body = (record.value ?? {}) as {steps?: {id: string; status: string}[]; agents?: {id: string; status: string}[]};
    // Reported status stays verbatim: 'completed' here is reported completion,
    // not accepted verification, and an unlisted node is unknown — not pending.
    // Canonical step statuses: pending|working|completed|blocked; job statuses:
    // queued|working|completed|needs_review|failed|cancelled|interrupted.
    // Incomplete-and-continuable work is pending; 'cancelled' removes the work's
    // outcome, so those units are unknown until the plan re-allocates them.
    const continuable = ['pending', 'working', 'queued', 'in_progress', 'blocked', 'failed', 'interrupted', 'needs_review'];
    const statuses: Record<string, 'completed' | 'pending' | 'unknown'> = Object.fromEntries(
      [...(body.steps ?? []), ...(body.agents ?? [])]
        .map(node => [node.id, node.status === 'completed' || node.status === 'unknown' ? node.status
          : continuable.includes(node.status) ? 'pending' : 'unknown'] as const),
    ) as Record<string, 'completed' | 'pending' | 'unknown'>;
    const reported = Object.fromEntries([...(body.steps ?? []), ...(body.agents ?? [])].map(node => [node.id, node.status] as const));
    return {extension: true, planId, weights: extension.weights, parentRelationships: extension.parentRelationships,
      reportedStatuses: reported,
      progress: service.planExtensions.progress(planId, statuses)};
  });
}
