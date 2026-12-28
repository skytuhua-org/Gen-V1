import {useLayoutEffect,useEffect,useId,useRef,useState} from 'react';
import {ArrowUp,Check,ChevronDown,CircleHelp,CircleStop,LoaderCircle,X} from 'lucide-react';
import type {InputRequest,Operation,Snapshot,Thread} from '../../../packages/contracts';
import {command} from './api';
import {journalCompareAndSwap,journalGeneration,journalRead,journalWrite} from './journal';
import {Markdown} from './Markdown';
import {display,schemaDefaults,SchemaFields} from './registry';
import {validateSchema} from './schema-validator';
import {PlanningQuestion,PlanningAnswerReceipt} from './PlanningQuestion';
import {ActionDetails,Dialog,messageOf,OperationExecutionPolicy} from './app-panels';
import {Select} from '../../../packages/ui-shell/Select';
import {OperationProjectTrust,OperationProjectTrustStatus,type ProjectTrustReadiness} from './OperationProjectTrust';
import {OperationExecutionReviewPanel} from './OperationExecutionReview';
import {operationView} from './operation-view';
import type {SharedAgentComposers} from './agents-workspace/composer';

export const visibleInputRequest = (item: InputRequest, threadId: string | undefined) => item.threadId === threadId && (item.status === 'pending' || item.status === 'accepted');
/** The answer as the person gave it, with the names of its fields. */
const answerText = (value: unknown, schema: Record<string, unknown> = {}): string => {
  if (Array.isArray(value)) return value.map(item => answerText(item)).join(', ');
  if (!value || typeof value !== 'object') return typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value ?? '');
  const fields = (schema.properties ?? {}) as Record<string, Record<string, unknown>>, entries = Object.entries(value as Record<string, unknown>);
  return entries.length === 1 ? answerText(entries[0]![1]) : entries.map(([name, item]) => `${typeof fields[name]?.title === 'string' ? fields[name].title : name}: ${answerText(item)}`).join(', ');
};
/** A question with one short list of answers needs no form: each answer is a button. */
function singleChoice(schema: Record<string, unknown>): { name?: string; options: unknown[] } | null {
  const properties = schema.properties as Record<string, { enum?: unknown }> | undefined, names = Object.keys(properties ?? {});
  if (properties && (names.length !== 1 || !(Array.isArray(schema.required) && schema.required.includes(names[0])))) return null;
  const options = properties ? properties[names[0]!]?.enum : schema.enum;
  return Array.isArray(options) && options.length > 0 && options.length <= 5 ? { ...(properties ? { name: names[0]! } : {}), options } : null;
}
export function InputDecision({ request, refresh, snapshot }: { request: InputRequest; refresh: () => Promise<void>; snapshot:Snapshot }) {
  const [submitted, setSubmitted] = useState<{ threadId: string; id: string; revision: number; response: unknown } | null>(null);
  const [ackRefreshError, setAckRefreshError] = useState(false);
  const generation = useRef(0), root = useRef<HTMLDivElement>(null), receiptHeading = useRef<HTMLHeadingElement>(null), wasPending = useRef(false);
  useEffect(() => () => { generation.current += 1; }, []);
  const defaults = schemaDefaults(request.responseSchema);
  const [values, setValues] = useState<Record<string, unknown>>(() => defaults && typeof defaults === 'object' ? defaults as Record<string, unknown> : {});
  const [text, setText] = useState<unknown>(() => defaults ?? '');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const objectSchema = request.responseSchema.type === 'object' || request.responseSchema.properties;
  const key = request.presentation?`request:${request.id}:planning`:`request:${request.id}:${request.revision}`;
  useEffect(() => {
    let active = true;
    void journalRead<{ schema: string; response: unknown } | null>(key).then(saved => {
      if (!active) return;
      if (saved?.schema === JSON.stringify(request.responseSchema)) { if (objectSchema) setValues(saved.response as Record<string, unknown>); else setText(saved.response); }
      setReady(true);
    }).catch(() => { if (active) { setReady(true); setError('Your earlier draft could not be loaded.'); } });
    return () => { active = false; };
  }, [key]);
  const update = (response: unknown) => {
    if (objectSchema) setValues(response as Record<string, unknown>); else setText(response);
    void journalWrite(key, { schema: JSON.stringify(request.responseSchema), response }).catch(() => setError('Your draft could not be saved. Answer before closing this thread.'));
  };
  const respond = async (withdraw = false, answer?: { value: unknown }) => {
    setBusy(true); setError('');
    const version = journalGeneration(key);
    try {
      const response = answer ? answer.value : objectSchema ? values : text;
      if (!withdraw && !validateSchema(request.responseSchema, response, false)) throw new Error('Fill in the required fields and try again.');
      const result = await command(withdraw ? 'request.withdraw' : 'request.respond', { requestId: request.id, revision: request.revision, ...(!withdraw ? { response } : {}) }, request.threadId);
      // Command acknowledged — the pending body is now inert. Record the exact
      // submitted value before any follow-up so a failed refresh cannot erase it.
      const submission = { generation: generation.current };
      if (!withdraw && generation.current === submission.generation) {
        const ack = (result?.result as { request?: InputRequest } | undefined)?.request;
        if (!ack || (ack.id === request.id && ack.threadId === request.threadId)) setSubmitted({ threadId: request.threadId, id: request.id, revision: ack?.revision ?? request.revision + 1, response });
        setAckRefreshError(false);
      }
      await journalCompareAndSwap(key, version, null);
      try { await refresh(); } catch { if (!withdraw && generation.current === submission.generation) setAckRefreshError(true); }
    } catch (error) { setError(messageOf(error)); } finally { setBusy(false); }
  };
  const detail=async(kind:'explain'|'examples'|'more-options',optionId?:string)=>{setError('');try{await command('request.detail',{requestId:request.id,revision:request.revision,kind,...(optionId?{optionId}:{})},request.threadId);await refresh();}catch(cause){setError(messageOf(cause));throw cause;}};
  const receiptShown = Boolean(request.presentation) && (request.status === 'accepted' || Boolean(submitted));
  useLayoutEffect(() => {
    const pending = Boolean(request.presentation) && request.status === 'pending' && !submitted;
    if (pending) wasPending.current = true;
    if (receiptShown && wasPending.current && root.current?.contains(document.activeElement)) receiptHeading.current?.focus({ preventScroll: true });
  }, [receiptShown, submitted, request.status, request.presentation]);
  if (!request.presentation && request.status === 'accepted') return <div className="decision is-done"><PlanningAnswerReceipt title={request.title} answer={answerText(request.response, request.responseSchema)} state="accepted" /></div>;
  if(request.presentation){
    const answerFor = (response: unknown) => {
      if (typeof response !== 'string' || !response) return null;
      const option = (request.presentation?.options ?? []).find(option => option.id === response);
      return option ? option.label : response;
    };
    if (request.status === 'accepted') {
      const answer = answerFor(request.response);
      return <div ref={root} className="decision is-done"><PlanningAnswerReceipt title={request.title} answer={answer || null} state="accepted" transition={wasPending.current} headingRef={receiptHeading} /></div>;
    }
    if (submitted && submitted.threadId === request.threadId && submitted.id === request.id) {
      return <div ref={root} className="decision is-done"><PlanningAnswerReceipt title={request.title} answer={answerFor(submitted.response)} state="submitted" transition headingRef={receiptHeading} />{ackRefreshError && <button className="quiet" type="button" onClick={() => { setAckRefreshError(false); void refresh().catch(() => setAckRefreshError(true)); }}>Refresh status</button>}</div>;
    }
    return <div ref={root} className="decision is-open"><PlanningQuestion key={JSON.stringify(request.responseSchema)} id={request.id} revision={request.revision} title={request.title} prompt={request.prompt} {...request.presentation} value={typeof text==='string'?text:''} onChange={update} resources={snapshot.resources.filter(item=>item.threadId===request.threadId)} onExplain={(optionId,kind)=>detail(kind,optionId)} onMoreOptions={()=>detail('more-options')} onSubmit={()=>respond()} onSkip={()=>respond(true)} busy={busy||!ready} error={error||request.detailRequests?.find(detail=>detail.status==="failed")?.error} pending={request.detailRequests?.find(item=>item.status==='pending')} /></div>;
  }
  const skip = <button type="button" className="quiet" disabled={busy || !ready} onClick={() => void respond(true)}>Skip</button>;
  const choice = singleChoice(request.responseSchema);
  const picked = choice?.name ? values[choice.name] : text;
  return <section className="decision is-open" aria-label={request.title}>
    <div className="decision-row">
      <span className="decision-icon" aria-hidden="true"><CircleHelp/></span>
      <div className="decision-title"><strong>{request.title}</strong>{request.prompt.trim() && request.prompt.trim() !== request.title.trim() && <Markdown text={request.prompt} />}</div>
      {choice && <div className="decision-actions">{skip}{choice.options.map((option, index) => <button key={index} type="button" className={option === picked ? 'primary' : 'secondary'} disabled={busy || !ready} onClick={() => void respond(false, { value: choice.name ? { [choice.name]: option } : option })}>{display(option)}</button>)}</div>}
    </div>
    {!choice && <form onSubmit={event => { event.preventDefault(); void respond(); }}><fieldset disabled={busy || !ready}>{objectSchema ? <SchemaFields schema={request.responseSchema} value={values} onChange={update} /> : <SchemaFields schema={{ type: 'object', properties: { response: { ...request.responseSchema, title: 'Response' } }, required: ['response'] }} value={{ response: text }} onChange={value => update(value.response)} />}</fieldset><div className="decision-actions">{skip}<button className="primary" disabled={busy || !ready}>{busy ? 'Submitting…' : 'Continue'}<ArrowUp size={14} /></button></div></form>}
    {error && <p role="status" className="error-text">{error}</p>}
  </section>;
}
export function OperationDecision({ operation, refresh, owner }: { operation: Operation; refresh: () => Promise<void>; owner?: Thread }) {
  const observationKey = JSON.stringify([operation.status, operation.approved, owner?.id, owner?.runId ?? null, owner?.epoch, owner?.status, owner?.accountId ?? null, owner?.modelId ?? null, owner?.projectId ?? null, owner?.workspaceId ?? null]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unresolved, setUnresolved] = useState(false);
  const [open, setOpen] = useState(false), detailsId = useId();
  const [projectTrust, setProjectTrust] = useState<ProjectTrustReadiness>();
  const trustKey = JSON.stringify([operation.threadId, operation.id, operation.revision, observationKey, owner?.mode, owner?.kind, owner?.sideParentId ?? null]);
  const trustReady = operation.kind !== 'repository.test' || projectTrust?.key === trustKey && projectTrust.allowed;
  const view = operationView(operation), caption = operation.status === 'succeeded' ? view.done : view.title;
  const approve = operation.status === 'prepared' && !operation.approved;
  const reconcile = operation.status === 'unknown';
  const execute = async (type: string, resolution?: 'failed' | 'cancelled') => { if (type === 'operation.approve' && !trustReady) return; setBusy(true); setError(''); try { const receipt = await command(type, { operationId: operation.id, revision: operation.revision, ...(resolution ? { resolution } : {}) }, operation.threadId), observed = receipt.result as { status?: string } | undefined; if (type === 'operation.reconcile' && !resolution) setUnresolved(observed?.status === 'unknown'); await refresh(); } catch (error) { setError(messageOf(error)); } finally { setBusy(false); } };
  if (operation.status === 'succeeded' || operation.status === 'failed' || operation.status === 'cancelled') {
    const status = operation.status === 'succeeded' ? 'Succeeded' : operation.status === 'failed' ? 'Failed' : 'Cancelled';
    return <section className="decision is-done operation-outcome" data-operation-id={operation.id} data-operation-status={operation.status} aria-label="Operation outcome"><details className="operation-receipt"><summary>
      {operation.status === 'succeeded' ? <Check size={14} aria-hidden="true" /> : operation.status === 'failed' ? <X size={14} aria-hidden="true" /> : <CircleStop size={14} aria-hidden="true" />}
      <span className={operation.status === 'succeeded' ? 'sr-only' : 'operation-outcome-status'}>{status}</span><span className="operation-outcome-caption">{caption}</span><ChevronDown size={14} className="operation-outcome-chevron" aria-hidden="true" />
    </summary><div className="operation-receipt-evidence"><p>{caption}</p><OperationExecutionPolicy kind={operation.kind}/><details><summary>Changes and preconditions</summary><pre>{JSON.stringify({ description: operation.description, kind: operation.kind, args: operation.args, resources: operation.resourceIds, preconditions: operation.preconditions }, null, 2)}</pre></details>{operation.result !== undefined && <details><summary>Executor result</summary><pre>{display(operation.result)}</pre></details>}{operation.error && <p className="error-text">{operation.error}</p>}<ActionDetails threadId={operation.threadId} invocationId={`operation:${operation.id}@${operation.revision}`} observationKey={observationKey} /><OperationExecutionReviewPanel operation={operation} owner={owner} lazy /></div></details></section>;
  }
  return <section className="decision is-open" data-operation-id={operation.id} aria-label={approve ? 'Operation approval' : 'Operation outcome'}>
    <div className="decision-row">
      <span className="decision-icon" aria-hidden="true">{operation.status === 'running' ? <LoaderCircle className="spinning"/> : view.icon}</span>
      <div className="decision-title">
        <button type="button" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}><strong>{caption}</strong><ChevronDown size={14} aria-hidden="true" /></button>
        {view.detail && <p className="decision-preview">{view.detail}</p>}
        {view.note && <p className="muted">{view.note}</p>}
        <OperationExecutionPolicy kind={operation.kind}/>
        {reconcile && <p className="muted">{unresolved ? 'The result is still unknown. Inspect again, or mark it failed or cancelled to continue.' : 'It is unclear whether this finished. Inspecting only looks; it never runs it again.'}</p>}
      </div>
      {approve || reconcile ? <div className="decision-actions">
        {approve && <button className="quiet" aria-label="Decline operation" disabled={busy} onClick={() => void execute('operation.reject')}>Decline</button>}
        {reconcile && unresolved && <><button className="quiet" disabled={busy} onClick={() => void execute('operation.reconcile', 'cancelled')}>Mark outcome cancelled</button><button className="quiet" disabled={busy} onClick={() => void execute('operation.reconcile', 'failed')}>Mark outcome failed</button></>}
        <button className={approve ? 'primary' : 'secondary'} aria-label={approve && !busy && view.action === 'Approve' ? 'Approve operation' : undefined} disabled={busy || approve && !trustReady} onClick={() => void execute(reconcile ? 'operation.reconcile' : 'operation.approve')}>{busy ? 'Checking…' : reconcile ? 'Inspect outcome' : view.action}</button>
      </div> : <span className="muted">{operation.status === 'running' ? 'Running' : 'Approved'}</span>}
    </div>
    {approve && operation.kind === 'repository.test' && <OperationProjectTrust key={trustKey} operation={operation} owner={owner} ownerKey={trustKey} onReady={setProjectTrust}/>}
    {operation.kind === 'repository.test' && (operation.status === 'running' || operation.status === 'prepared' && operation.approved) && <OperationProjectTrustStatus key={trustKey} operation={operation} owner={owner} ownerKey={trustKey}/>}
    {operation.error && <p className="error-text">{operation.error}</p>}
    {error && <p role="status" className="error-text">{error}</p>}
    <div className="operation-details" id={detailsId} hidden={!open}>
      <dl>{Object.entries(operation.args).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{Array.isArray(value) ? value.map(display).join('\n') : display(value)}</dd></div>)}</dl>
      <details><summary>Changes and preconditions</summary><pre>{JSON.stringify({ description: operation.description, kind: operation.kind, args: operation.args, resources: operation.resourceIds, preconditions: operation.preconditions }, null, 2)}</pre></details>
      {operation.result !== undefined && <details><summary>Executor result</summary><pre>{display(operation.result)}</pre></details>}
      <ActionDetails threadId={operation.threadId} invocationId={`operation:${operation.id}@${operation.revision}`} observationKey={observationKey} />
      <OperationExecutionReviewPanel operation={operation} owner={owner} refreshToken={projectTrust}/>
    </div>
  </section>;
}


export function ResourcePicker({ threadId, close, refresh, opener }: { threadId: string | (() => Promise<string>); close: () => void; refresh: () => Promise<void>; opener: HTMLElement | null }) {
  useEffect(() => () => { requestAnimationFrame(() => { if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true }); }); }, [opener]);
  const [path, setPath] = useState('');
  const [kind, setKind] = useState('project');
  const [writable, setWritable] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <Dialog title="Add a resource" close={close}><p className="muted">Choose a file, folder or database. The agent can use only what you add.</p><form onSubmit={event => { event.preventDefault(); setBusy(true); void Promise.resolve(typeof threadId === 'string' ? threadId : threadId()).then(id => command('resource.grant', { path, kind, writable }, id)).then(async () => { await refresh(); close(); }).catch(error => setError(messageOf(error))).finally(() => setBusy(false)); }}><label className="field">Resource type<Select aria-label="Resource type" value={kind} onValueChange={setKind} options={[{value:"project",label:"Project folder"},{value:"file",label:"File"},{value:"database",label:"SQLite database"},{value:"export",label:"Export folder"}]}/></label><label className="field">Absolute local path<input autoFocus required value={path} onChange={event => setPath(event.target.value)} placeholder="C:\Users\you\Documents\project" /></label><label className="check-field"><input type="checkbox" checked={writable} onChange={event => setWritable(event.target.checked)} />Allow approved changes</label><p className="muted">You still approve every change.</p>{error && <p role="alert" className="error-text">{error}</p>}<footer className="dialog-actions"><button type="button" className="quiet" onClick={close}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Granting…' : 'Add resource'}</button></footer></form></Dialog>;
}


export async function stopConversation(thread: Thread, composers?: SharedAgentComposers): Promise<unknown> {
 return composers ? await composers.stop({kind: 'conversation', threadId: thread.id, modelId: thread.modelId ?? null, working: Boolean(thread.runId) || thread.status === 'working'}) : await command('run.stop', {}, thread.id);
}
