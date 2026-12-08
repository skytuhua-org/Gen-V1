import {useCallback, useId, useRef, useState} from 'react';
import {useDisposal, usePolling, type PollingTaskState} from '../usePolling.ts';
import {ArrowDown, ArrowUp, Ban, Eye, Pencil, Play, Square} from 'lucide-react';
import {Select} from '../../../../packages/ui-shell/Select';
import {Modal} from '../../../../packages/ui-shell/Modal';
import {
  getAgentWork, getAgentWorkInputs, getAgentWorkMessages, getAgentWorkOutput, getAgentWorkPlan,
  createAgentWork, prepareAgentChildAllocation, sendAgentInput, stopAgentWork, resumeAgentWork, cancelAgentInput, editAgentInput, reorderAgentInputs, postAgentMessage, openManagedChildWorkspace, reviewManagedChildWorkspace, deleteManagedChildWorkspace,
  type AgentWorkList, type AgentInputRow, type AgentMessageRow, type PlanProgress, type AgentWorkRow,
} from '../agent-work-api.ts';

const agentWorkRoleOrder = ['PLAN_READ', 'RESEARCH_READ', 'CODE_WORKTREE', 'QA'] as const;
const agentWorkRoleLabels: Record<typeof agentWorkRoleOrder[number], string> = {PLAN_READ: 'Plan read', RESEARCH_READ: 'Research read', CODE_WORKTREE: 'Code worktree', QA: 'QA'};

/** M09 agent work surface: typed child work list with role/owner/worktree/
 * state/budget/evidence freshness, Send now vs After current input modes,
 * real delivery status (never optimistic), task tree progress and the
 * task-scoped message board. Parent stop/archive revokes dispatch. */
export function AgentWorkPanel({threadId}: {threadId: string}) {
  const [list, setList] = useState<AgentWorkList | null>(null);
  const [inputs, setInputs] = useState<AgentInputRow[]>([]);
  const [messages, setMessages] = useState<AgentMessageRow[]>([]);
  const [plan, setPlan] = useState<PlanProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<Awaited<ReturnType<typeof getAgentWorkOutput>> | null>(null);
  const [drafts, setDrafts] = useState<Record<string, {text: string}>>({});
  const [pendingInputs, setPendingInputs] = useState<ReadonlySet<string>>(() => new Set());
  const [editingInput, setEditingInput] = useState<{inputId: string; text: string} | null>(null);
  const [post, setPost] = useState({recipientThreadId: '', topic: '', text: ''});
  const [posting, setPosting] = useState(false);
  const [open, setOpen] = useState(false);
  const [create, setCreate] = useState({role: 'PLAN_READ' as AgentWorkRow['role'], prompt: '', tokens: '', minutes: ''});
  const [createIds, setCreateIds] = useState<{payloadKey: string; commandId: string; workId: string; childThreadId: string; allocationOperationId?: string} | null>(null);
  const [selectedGrants, setSelectedGrants] = useState<ReadonlySet<string>>(() => new Set());
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [childAction, setChildAction] = useState<Record<string, string>>({});
  const [confirmingChildDelete, setConfirmingChildDelete] = useState<string | null>(null);
  const busy = useRef(false);
  const evidenceRequest = useRef(0);
  const lifecycle = useDisposal();
  const unavailableTitleId = useId();
  const refresh = useCallback(async (polling: PollingTaskState = lifecycle) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const next = await getAgentWork(threadId);
      const nextPlan = await getAgentWorkPlan(threadId);
      const nextMessages = await getAgentWorkMessages(threadId);
      // Every active child's queue is shown — inputs to any child get real
      // delivery status and cancellation controls.
      const targets = next.works.filter(work => work.state === 'RUNNING' || work.state === 'QUEUED').map(work => work.owner.threadId);
      const nextInputs = (await Promise.all(targets.map(owner => getAgentWorkInputs(threadId, owner)))).flatMap(batch => batch.inputs);
      if (polling.disposed || lifecycle.disposed) return;
      setList(next); setPlan(nextPlan); setMessages(nextMessages.messages); setInputs(nextInputs); setError(null);
      setCreate(current => {
        if (next.roles[current.role]?.available) return current;
        const firstAvailable = agentWorkRoleOrder.find(role => next.roles[role]?.available);
        return firstAvailable ? {...current, role: firstAvailable} : current;
      });
    } catch (e) { if (!polling.disposed && !lifecycle.disposed) setError(e instanceof Error ? e.message : 'Agent work unavailable'); throw e; }
    finally { busy.current = false; }
  }, [threadId, lifecycle]);
  usePolling(refresh, 4000);
  const progress = plan?.extension ? plan.progress : undefined;
  const progressLabel = progress ? `${progress.total ? Math.round(progress.completed / progress.total * 100) : 0}% known complete · ${progress.total ? Math.round(progress.unknown / progress.total * 100) : 0}% unknown` : undefined;

  const openEvidence = (workId: string) => {
    const request = ++evidenceRequest.current;
    void getAgentWorkOutput(threadId, workId)
      .then(next => {if (request === evidenceRequest.current) setOutput(next);})
      .catch(e => {if (request === evidenceRequest.current) setError(e instanceof Error ? e.message : 'Evidence unavailable');});
  };
  const closeEvidence = () => {
    evidenceRequest.current++;
    setOutput(null);
  };

  const send = (work: AgentWorkRow, kind: 'STEER' | 'FOLLOW_UP') => {
    const {workId} = work;
    const submitted = drafts[workId];
    const text = submitted?.text.trim();
    if (!text || pendingInputs.has(workId)) return;
    setPendingInputs(current => new Set(current).add(workId));
    void sendAgentInput(threadId, {workId, kind, text})
      .then(() => {
        // An acknowledgement owns only the draft it submitted, even if a later edit has the same text.
        setDrafts(current => current[workId] === submitted ? {...current, [workId]: {text: ''}} : current);
        return refresh();
      })
      .catch(e => setError(e instanceof Error ? e.message : 'Send failed'))
      .finally(() => setPendingInputs(current => {
        const next = new Set(current);
        next.delete(workId);
        return next;
      }));
  };
  const saveInputEdit = (input: AgentInputRow) => {
    if (!editingInput || editingInput.inputId !== input.inputId || !editingInput.text.trim()) return;
    void editAgentInput(threadId, input.targetOwner.threadId, input.inputId, editingInput.text.trim(), input.revision)
      .then(() => { setEditingInput(null); return refresh(); })
      .catch(e => setError(e instanceof Error ? e.message : 'Edit failed'));
  };
  const moveInput = (input: AgentInputRow, delta: -1 | 1) => {
    const queue = inputs
      .filter(item => item.targetOwner.threadId === input.targetOwner.threadId && item.delivery === 'ACCEPTED')
      .sort((a, b) => a.order - b.order);
    const index = queue.findIndex(item => item.inputId === input.inputId);
    const other = queue[index + delta];
    if (index < 0 || !other) return;
    const ordered = queue.map(item => item.inputId);
    [ordered[index], ordered[index + delta]] = [ordered[index + delta], ordered[index]];
    void reorderAgentInputs(threadId, input.targetOwner.threadId, ordered)
      .then(() => refresh())
      .catch(e => setError(e instanceof Error ? e.message : 'Reorder failed'));
  };

  const submitCreate = () => {
    if (!list || creating) return;
    const prompt = create.prompt.trim();
    const tokens = create.tokens.trim() ? Number(create.tokens) : null;
    const ms = create.minutes.trim() ? Number(create.minutes) * 60_000 : null;
    const validTokens = tokens === null || Number.isInteger(tokens) && tokens > 0;
    const validMs = ms === null || Number.isInteger(ms) && ms > 0;
    if (!prompt || !validTokens || !validMs || tokens === null && ms === null) {
      setCreateError('Enter a prompt and at least one positive whole token budget or positive minute budget.');
      return;
    }
    setCreateError(null);
    const grantSubset = list.resources.filter(grant => selectedGrants.has(grant.id)).map(grant => grant.id);
    const payloadKey = JSON.stringify([create.role, prompt, tokens, ms, grantSubset]);
    const ids = createIds?.payloadKey === payloadKey ? createIds : {payloadKey, commandId: crypto.randomUUID(), workId: crypto.randomUUID(), childThreadId: crypto.randomUUID()};
    setCreateIds(ids);
    setCreating(true);
    if (create.role === 'CODE_WORKTREE' && !ids.allocationOperationId) {
      void prepareAgentChildAllocation(threadId, {workId: ids.workId, childThreadId: ids.childThreadId})
        .then(result => {
          setCreateIds(current => current?.payloadKey === payloadKey ? {...current, allocationOperationId: (result.result as {operationId: string}).operationId} : current);
          setCreateError('Review and approve the exact managed worktree allocation operation, then admit this work again.');
        })
        .catch(e => setCreateError(e instanceof Error ? e.message : 'Allocation approval preparation failed'))
        .finally(() => setCreating(false));
      return;
    }
    void createAgentWork(threadId, {
      role: create.role, prompt, grantSubset,
      budget: {tokens, ms}, workId: ids.workId, childThreadId: ids.childThreadId,
      ...(ids.allocationOperationId ? {allocationOperationId: ids.allocationOperationId} : {}),
    }, ids.commandId)
      .then(() => {
        setCreate(current => current.prompt === prompt ? {...current, prompt: ''} : current);
        setCreateIds(null);
        return refresh();
      })
      .catch(e => setCreateError(e instanceof Error ? e.message : 'Create failed'))
      .finally(() => setCreating(false));
  };
  const submitPost = () => {
    if (posting || !post.recipientThreadId || !post.topic || !post.text) return;
    const submitted = post;
    setPosting(true);
    void postAgentMessage(threadId, submitted)
      .then(() => {
        setPost(current => current === submitted ? {recipientThreadId: '', topic: '', text: ''} : current);
        return refresh();
      })
      .catch(e => setError(e instanceof Error ? e.message : 'Post failed'))
      .finally(() => setPosting(false));
  };
  const stateLabel = (work: AgentWorkRow) => {
    if (work.outputStatus === 'missing' || work.outputStatus === 'changed')
      return work.verification === 'VERIFIED' ? `verified: reported output ${work.outputStatus}` : `reported output ${work.outputStatus} (not verified)`;
    if (work.verification === 'VERIFIED') return 'verified: host evidence accepted';
    if (work.verification === 'REPORTED_BLOCKED') return 'reported blocked (not verified)';
    if (work.verification === 'REPORTED_INCOMPLETE') return 'reported incomplete (not verified)';
    if (work.verification === 'REPORTED_UNVERIFIED') return work.reportedOutcome === 'COMPLETED' ? 'reported complete (not verified)' : 'reported outcome unavailable (not verified)';
    return work.state.replaceAll('_', ' ');
  };
  const evidenceLabel = (work: AgentWorkRow) => {
    if (work.outputStatus === 'missing') return 'reported output missing';
    if (work.outputStatus === 'changed') return 'reported output changed';
    return work.evidence.refs ? `${work.evidence.stale}/${work.evidence.refs} refs stale` : 'no evidence yet';
  };
  const runChildAction = (work: AgentWorkRow, action: 'open' | 'review' | 'delete') => {
    const write = (text: string) => setChildAction(current => ({...current, [work.workId]: text}));
    const fail = (error: unknown) => write(error instanceof Error ? error.message : 'Managed worktree action failed');
    if (action === 'open') void openManagedChildWorkspace(threadId, work.workId).then(result => { const value = result.result as {path?: string; branch?: string}; write(`Open: ${value.path ?? 'unknown path'} · ${value.branch ?? 'unknown branch'}`); }).catch(fail);
    if (action === 'review') void reviewManagedChildWorkspace(threadId, work.workId).then(result => { const value = result.result as {dirty?: boolean; changeCount?: number; allocation?: {state?: string; revision?: number}}; write(`Review: ${value.dirty ? 'dirty' : 'clean'} · ${value.changeCount ?? 0} changes · ${value.allocation?.state ?? 'unknown'} · revision ${value.allocation?.revision ?? 'unknown'}`); void refresh(); }).catch(fail);
    if (action === 'delete') {
      if (confirmingChildDelete !== work.workId) { setConfirmingChildDelete(work.workId); write('Confirm deletion explicitly. This removes the retained worktree and branch.'); return; }
      const revision = work.workspace.allocationRevision;
      if (revision === null || revision === undefined) { write('Review the retained worktree before deletion.'); return; }
      void deleteManagedChildWorkspace(threadId, work.workId, revision).then(() => { setConfirmingChildDelete(null); write('Retained worktree deleted.'); void refresh(); }).catch(fail);
    }
  };
  const workspaceLabel = (work: AgentWorkRow) => {
    const workspace = work.workspace;
    if (!workspace) return `${work.worktree ?? 'unbound repository'} · unbound branch · unbound worktree · owner ${work.owner.threadId}`;
    const branch = workspace.branch ?? 'unbound branch';
    const worktree = workspace.worktreeId ?? 'unbound worktree';
    const retention = workspace.retained ? ' · retained worktree' : '';
    return `${workspace.repository} · ${branch} · ${worktree} · owner ${workspace.ownerThreadId}${retention}`;
  };
  const roleRows = agentWorkRoleOrder.map(role => {
    const state = list?.roles[role], reason = state?.reason?.trim();
    return {role, label: agentWorkRoleLabels[role], available: state?.available === true, reason};
  });
  const availableRoles = roleRows.filter(row => row.available).map(row => row.role);
  const noAvailableRoles = Boolean(list) && availableRoles.length === 0;
  const measurement = (tokens: number | null | undefined, ms: number | null | undefined) => [
    tokens === null || tokens === undefined ? null : `${tokens} ${tokens === 1 ? 'token' : 'tokens'}`,
    ms === null || ms === undefined ? null : `${ms} ms`,
  ].filter(Boolean).join(' / ');
  const budgetSentence = (reserved: string, charged: string, remaining: string) => {
    const clauses = [reserved && `${reserved} reserved`, charged && `${charged} charged`].filter(Boolean);
    return `Global budget: ${[...clauses, `remaining ${remaining}`].join(' · ')}`;
  };
  const amount = (value: number | null, unit: string) => value === null ? null : `${value}${unit}`;
  const budgetLabel = (work: AgentWorkRow) => {
    const reserved = [amount(work.budget.tokens, 'tok'), amount(work.budget.ms, 'ms')].filter(Boolean).join('/');
    const priorEpochs = Math.max(0, work.owner.epoch - 1);
    const priorAmount = [
      work.budget.tokens === null ? null : amount(work.budget.tokens * priorEpochs, 'tok'),
      work.budget.ms === null ? null : amount(work.budget.ms * priorEpochs, 'ms'),
    ].filter(Boolean).join('/');
    const chargedPrior = priorEpochs === 0 ? '' : ` · prior epochs charged ${priorAmount}`;
    return work.state === 'QUEUED' || work.state === 'RUNNING' || work.state === 'WAITING_HUMAN' ? `${reserved} reserved · used/remaining unknown${chargedPrior}` : `${reserved} conservatively charged · no reservation remaining${chargedPrior}`;
  };
  const ledgerLabel = list ? measurement(list.budget.reservedTokens, list.budget.reservedMs) : '';
  const chargedLabel = list ? measurement(list.budget.spentTokens, list.budget.spentMs) : '';
  const remainingLabel = list ? measurement(
    list.budget.limits.tokens === null ? null : Math.max(0, list.budget.limits.tokens - list.budget.reservedTokens - list.budget.spentTokens),
    list.budget.limits.ms === null ? null : Math.max(0, list.budget.limits.ms - list.budget.reservedMs - list.budget.spentMs),
  ) || 'uncapped' : '';
  const globalBudgetLabel = list ? budgetSentence(ledgerLabel, chargedLabel, remainingLabel) : '';
  const availabilityList = <ul className="agents-work-role-list">
    {roleRows.map(row => <li key={row.role}>{row.label} — {row.available ? 'available' : row.reason ? `unavailable: ${row.reason}` : 'unavailable'}</li>)}
  </ul>;
  return <div className="agents-work" role="group" aria-label="Agent work">
    <button type="button" className="agents-disclosure" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>Agent work · {list ? list.works.length : '…'}</button>
    <Modal open={open} title={`Agent work · ${list ? list.works.length : '…'}`} onClose={() => setOpen(false)} className="agents-work-modal">
    <div className="agents-work-body">
      {!list && !error && <p className="agents-work-meta">Loading agent work…</p>}
      {list && !noAvailableRoles && <div className="agents-work-meta agents-work-availability">{availabilityList}<p>{globalBudgetLabel}</p></div>}
      {progress && <div className="agents-work-progress">
        <progress aria-label="Task progress" aria-valuetext={progressLabel} max={progress.total || 1} value={progress.completed}/><span>{progressLabel}</span>
        <PlanTree plan={plan!}/>
      </div>}
      {list && list.works.length === 0 && <p className="agents-empty">No admitted agent work yet.</p>}
      {list && noAvailableRoles && <section className="agents-work-unavailable" role="note" aria-labelledby={unavailableTitleId}>
        <h3 id={unavailableTitleId}>Agent work unavailable</h3>
        <p>No work can be admitted because every role is unavailable.</p>
        {availabilityList}
        <p>{globalBudgetLabel}</p>
      </section>}
      {list && availableRoles.length > 0 && <details className="agents-work-create">
        <summary>Admit agent work</summary>
        <div className="agents-work-create-fields">
          <label className="agents-work-field"><span>Role</span><Select aria-label="Role" value={create.role} onValueChange={value => setCreate(current => ({...current, role: value as AgentWorkRow['role']}))}
            options={availableRoles.map(role => ({value: role, label: agentWorkRoleLabels[role]}))}/></label>
          <div className="agents-work-budgets">
            <label className="agents-work-field"><span>Token budget</span><input placeholder="Tokens" inputMode="numeric" value={create.tokens} onChange={e => setCreate(current => ({...current, tokens: e.target.value}))}/></label>
            <label className="agents-work-field"><span>Minute budget</span><input placeholder="Minutes" inputMode="numeric" value={create.minutes} onChange={e => setCreate(current => ({...current, minutes: e.target.value}))}/></label>
          </div>
        </div>
        <label className="agents-work-field"><span>Prompt</span><textarea placeholder="Task for the child…" rows={4} value={create.prompt} onChange={e => setCreate(current => ({...current, prompt: e.target.value}))}/></label>
        {list.resources.length > 0 && <div className="agents-work-grants" role="group" aria-label="Resource access">
          {list.resources.map(grant => <label key={grant.id} className="agents-work-meta"><input type="checkbox" checked={selectedGrants.has(grant.id)} onChange={event => setSelectedGrants(current => {
            const next = new Set(current);
            if (event.target.checked) { if (next.size < 16) next.add(grant.id); } else next.delete(grant.id);
            return next;
          })}/>{grant.label}{grant.writable ? ' (writable parent grant)' : ''}</label>)}
        </div>}
        <p className="agents-work-meta">No resources are shared unless selected here; at most 16 fit one admission. Retrying keeps the same admission identity.</p>
        {createError && <p className="agents-error" role="alert">{createError}</p>}
        <button type="button" disabled={creating || !create.prompt.trim() || !(list.roles[create.role]?.available)} onClick={submitCreate}>{creating ? 'Admitting…' : 'Admit work'}</button>
      </details>}
      {list?.works.map(work => <article key={work.workId} className="agents-work-row" data-state={work.state}>
        <header>
          <strong>{work.role}</strong>
          <span className="agents-work-meta" title={`${workspaceLabel(work)}${work.workspace?.path ? ` · ${work.workspace.path}` : ''}`}>{workspaceLabel(work)}</span>
          <span className="agents-work-state" data-state={work.state} data-verification={work.verification}>{stateLabel(work)}{work.blockedReason ? `: ${work.blockedReason}` : ''}</span>
          <span className="agents-work-meta">{budgetLabel(work)} · {evidenceLabel(work)}</span>
          <button type="button" className="agents-icon" aria-label={`Open evidence for ${work.workId}`} onClick={() => openEvidence(work.workId)}><Eye size={14}/></button>
          {(work.state === 'RUNNING' || work.state === 'QUEUED') && <button type="button" className="agents-icon" aria-label={`Stop ${work.workId}`} onClick={() => { void stopAgentWork(threadId, work.workId).then(() => refresh()).catch(e => setError(e instanceof Error ? e.message : 'Stop failed')); }}><Square size={13}/></button>}
          {work.state === 'INTERRUPTED' && <button type="button" className="agents-icon" aria-label={`Resume ${work.workId}`} onClick={() => { void resumeAgentWork(threadId, work.workId).then(() => refresh()).catch(e => setError(e instanceof Error ? e.message : 'Resume failed')); }}><Play size={13}/></button>}
          {work.workspace?.retained && work.workspace.allocationState !== 'RELEASED' && <span className="agents-work-lifecycle">
            <button type="button" onClick={() => runChildAction(work, 'open')}>Open</button>
            <button type="button" onClick={() => runChildAction(work, 'review')}>Review</button>
            <button type="button" className={confirmingChildDelete === work.workId ? 'danger' : ''} onClick={() => runChildAction(work, 'delete')}>{confirmingChildDelete === work.workId ? 'Confirm delete' : 'Delete'}</button>
          </span>}
        </header>
        {childAction[work.workId] && <p className="agents-work-meta" role="status">{childAction[work.workId]}</p>}
        <div className="agents-work-send">
          <input aria-label={`Message work ${work.workId}`} placeholder="Steer or queue a follow-up…" value={drafts[work.workId]?.text ?? ''} onChange={e => {const text = e.target.value; setDrafts(d => ({...d, [work.workId]: {text}}));}} disabled={work.state !== 'RUNNING' && work.state !== 'QUEUED'}/>
          <button type="button" disabled={pendingInputs.has(work.workId) || work.state !== 'RUNNING' || !work.steerSupported} title={work.steerSupported ? 'Delivered to the running child immediately' : 'This work does not support live steering'} onClick={() => send(work, 'STEER')}>Steer now</button>
          <button type="button" disabled={pendingInputs.has(work.workId) || (work.state !== 'RUNNING' && work.state !== 'QUEUED')} onClick={() => send(work, 'FOLLOW_UP')}>Queue next</button>
        </div>
      </article>)}
      {inputs.length > 0 && <div className="agents-work-queue" aria-label="Queued inputs">
        {inputs.map(input => <div key={input.inputId} className="agents-work-input" data-delivery={input.delivery}>
          <span className="agents-work-meta">#{input.order}</span><span className="agents-input-kind">{input.kind}</span>
          {editingInput?.inputId === input.inputId ? <>
            <input aria-label={`Edit input ${input.inputId}`} value={editingInput.text} onChange={event => setEditingInput({inputId: input.inputId, text: event.target.value})}/>
            <button type="button" onClick={() => saveInputEdit(input)}>Save</button>
            <button type="button" onClick={() => setEditingInput(null)}>Keep original</button>
          </> : <span className="agents-input-text">{input.text}</span>}
          <span className="agents-input-delivery">{input.delivery.replaceAll('_', ' ').toLowerCase()}{input.delivery === 'UNKNOWN' ? ', awaiting native receipt reconciliation' : ''}{input.error ? `: ${input.error}` : ''}</span>
          {input.editable && editingInput?.inputId !== input.inputId && <>
            <button type="button" className="agents-icon" aria-label="Move input earlier" onClick={() => moveInput(input, -1)}><ArrowUp size={13}/></button>
            <button type="button" className="agents-icon" aria-label="Move input later" onClick={() => moveInput(input, 1)}><ArrowDown size={13}/></button>
            <button type="button" className="agents-icon" aria-label="Edit input" onClick={() => setEditingInput({inputId: input.inputId, text: input.text ?? ''})}><Pencil size={13}/></button>
            <button type="button" className="agents-icon" aria-label="Cancel input" onClick={() => { void cancelAgentInput(threadId, input.targetOwner.threadId, input.inputId).then(() => refresh()).catch(e => setError(e instanceof Error ? e.message : 'Cancel failed')); }}><Ban size={13}/></button>
          </>}
        </div>)}
      </div>}
      {output && <section className="agents-work-output" aria-label="Work output evidence">
        <div className="agents-work-output-header"><strong>Evidence for {output.workId}</strong><button type="button" className="agents-disclosure" onClick={closeEvidence}>Close evidence</button></div>
        <p className="agents-work-meta">
          {output.outputStatus === 'missing' || output.outputStatus === 'changed' ?
            output.verification === 'VERIFIED' ? `Verified: reported output ${output.outputStatus} after acceptance.` : `Reported output ${output.outputStatus} (not verified).` :
            output.verification === 'VERIFIED' ? 'Verified: host evidence accepted.' :
            output.verification === 'REPORTED_BLOCKED' ? 'Reported blocked (not verified).' :
            output.verification === 'REPORTED_INCOMPLETE' ? 'Reported incomplete (not verified).' :
            output.verification === 'REPORTED_UNVERIFIED' ? output.reportedOutcome === 'COMPLETED' ? 'Reported complete (not verified).' : 'Reported outcome unavailable (not verified).' : 'No completed output reported.'}
        </p>
        {output.outputStatus !== 'current' && output.outputStatus !== 'none' && <p className="agents-error" role="alert">The durable reported output is {output.outputStatus}; raw output and evidence are unavailable rather than verified.</p>}
        {output.evidence.length > 0 ? <ul aria-label="Evidence references" className="agents-work-evidence-list">
          {output.evidence.map(item => <li key={`${item.id}:${item.revision}`} data-status={item.status}>
            <strong>{item.id}</strong><span>{item.status.replaceAll('-', ' ')}</span>
            <span className="agents-work-meta">claimed r{item.revision}{item.currentRevision === null ? ' · no durable revision' : ` · current r${item.currentRevision}`}</span>
            {item.outcome && <span className="agents-work-meta">outcome {item.outcome}</span>}
            {item.requirementIds.length > 0 && <span className="agents-work-meta">requirements {item.requirementIds.join(', ')}</span>}
            <p className="agents-work-meta">{item.reason ?? 'Current trusted evidence reference. Verification remains a separate host decision.'}</p>
          </li>)}
        </ul> : <p className="agents-work-meta">No usable evidence references are attached to this report.</p>}
        <pre>{JSON.stringify(output.output, null, 2).slice(0, 4000)}</pre>
      </section>}
      {list && (messages.length > 0 || list.works.length) ? <details className="agents-work-board">
        <summary>Message board · {messages.length}</summary>
        {messages.map(message => <div key={message.messageId} className="agents-board-row">
          <span className="agents-work-meta">{message.senderTitle} → {message.recipientTitle}</span>
          <strong>{message.topic}</strong><span className="agents-input-text">{message.text ?? '[artifact]'}</span>
          <span className="agents-input-delivery">{message.receipt.status.toLowerCase()}</span>
        </div>)}
        {list.works.length > 0 && <div className="agents-board-post">
          <Select aria-label="Recipient" value={post.recipientThreadId} onValueChange={value => setPost(p => ({...p, recipientThreadId: value}))}
            options={[{value: '', label: 'Choose recipient…', disabled: true}, ...list.works.map(work => ({value: work.owner.threadId, label: `${work.role} ${work.owner.threadId.slice(0, 8)}`}))]}/>
          <input aria-label="Topic" placeholder="Topic" value={post.topic} onChange={e => setPost(p => ({...p, topic: e.target.value}))}/>
          <input aria-label="Message" placeholder="Message…" value={post.text} onChange={e => setPost(p => ({...p, text: e.target.value}))}/>
          <button type="button" disabled={posting || !post.recipientThreadId || !post.topic || !post.text} onClick={submitPost}>Post</button>
        </div>}
      </details> : null}
      {error && <p className="agents-error" role="alert">{error}</p>}
    </div>
    </Modal>
  </div>;
}

/** M09-U03: weighted task tree. Each node shows its allocated units and its
 * verbatim reported status — absent from the report means unknown work, and a
 * reported "completed" is not accepted verification. */
function PlanTree({plan}: {plan: PlanProgress}) {
  const weights = plan.weights ?? [];
  const children = new Map<string, string[]>();
  for (const rel of plan.parentRelationships ?? []) children.set(rel.parentId, [...(children.get(rel.parentId) ?? []), rel.childId]);
  const childSet = new Set([...children.values()].flat());
  const units = new Map(weights.map(weight => [weight.nodeId, weight.units]));
  const roots = weights.map(weight => weight.nodeId).filter(id => !childSet.has(id));
  const render = (nodeId: string, depth: number) => {
    const status = plan.reportedStatuses?.[nodeId];
    return <li key={nodeId}><span className="agents-work-meta" style={{paddingLeft: depth * 12}}>{nodeId} · {units.get(nodeId) ?? 0} units · {status ?? 'unreported'}{status === 'completed' ? ' (reported)' : ''}</span>
      {(children.get(nodeId) ?? []).length > 0 && <ul>{children.get(nodeId)!.map(child => render(child, depth + 1))}</ul>}
    </li>;
  };
  if (roots.length === 0) return null;
  return <ul className="agents-plan-tree" aria-label="Task tree">{roots.map(root => render(root, 0))}</ul>;
}
