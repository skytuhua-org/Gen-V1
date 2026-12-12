import {useCallback,useEffect,useRef,useState} from 'react';
import {z} from 'zod';
import {ApiError} from './api.ts';
import type {PublishDraftV1,PublishOperationV1,PublishStep} from '../../../packages/contracts/workspace-publish.ts';
import {executePublish,loadPublishDraft,readPublishOperation} from './publish-api.ts';
import {GitHubSignIn} from './GitHubSignIn.tsx';
import {journalRead,journalWrite} from './journal.ts';
import {Modal} from '../../../packages/ui-shell/Modal.tsx';
import './publish-review.css';

/** Edits survive reload through the same journal mechanism the pull-request
 * panel uses; a draft whose basis no longer matches the working copy is
 * discarded rather than silently reviewed against different bytes. */
const publishJournalSchema=z.object({
 version:z.literal(1),
 title:z.string().max(200),
 body:z.string().max(64000),
 commitMessage:z.string().max(4000),
 base:z.string().max(151),
 excluded:z.array(z.string().max(1024)).max(1000),
 basis:z.object({head:z.string(),revision:z.string()}),
});
type PublishJournal=z.infer<typeof publishJournalSchema>;

type RowState='pending'|'running'|'confirmed'|'not-applied'|'uncertain';
const rowStateText=(state:RowState)=>state==='confirmed'?'confirmed':state==='running'?'running':state==='pending'?'waiting':state==='not-applied'?'not applied':'uncertain';
const terminal=(operation:PublishOperationV1)=>operation.result!==undefined||Object.values(operation.steps).some(step=>step.state==='not-applied'||step.state==='uncertain');

// The spec's progress surface is three steps; the operation model splits the
// middle one into push and PR creation, so the row composites both: either
// uncertain makes the row uncertain, confirmation needs both, and a
// not-applied only shows when nothing in the pair was confirmed.
const composite=(push:PublishStep,pr:PublishStep):PublishStep['state']=>{
 if(push.state==='uncertain'||pr.state==='uncertain')return'uncertain';
 if(push.state==='confirmed'&&pr.state==='confirmed')return'confirmed';
 if(push.state==='not-applied'&&pr.state!=='confirmed')return'not-applied';
 if(pr.state==='not-applied'&&push.state!=='confirmed')return'not-applied';
 return'not-started';
};

type StepRow={key:string;label:string;state:RowState;detail:string;error?:string};
const stepRows=(operation:PublishOperationV1,executing:boolean):StepRow[]=>{
 const steps=operation.steps;
 const raw:[string,string,PublishStep['state'],PublishStep[]][]=[
  ['commit','Commit changes',steps.commit.state,[steps.commit]],
  ['push','Push and open draft PR',composite(steps.push,steps.pr),[steps.push,steps.pr]],
  ['link','Link pull request to thread',steps.link.state,[steps.link]],
 ];
 // The in-flight row is the first row still waiting; the marks are honest
 // only while executing, so a finished operation never shows a spinner.
 let assigned=false;
 const live=executing&&!terminal(operation);
 return raw.map(([key,label,state,backers])=>{
  let display:RowState=state==='confirmed'?'confirmed':state==='not-applied'?'not-applied':state==='uncertain'?'uncertain':'pending';
  if(display==='pending'&&live&&!assigned){display='running';assigned=true;}
  const first=backers.find(item=>item.state==='uncertain'||item.error);
  let detail='';
  if(key==='commit'&&steps.commit.state==='confirmed'&&steps.commit.head)detail=steps.commit.head.slice(0,7);
  if(key==='push'&&operation.result)detail='#'+operation.result.number;
  return {key,label,state:display,detail,error:first?.error?.message};
 });
};

const errorCopy=(code:string|undefined,fallback:string):string=>{
 switch(code){
  case'GITHUB_AUTH_REQUIRED':return'GitHub sign-in required.';
  case'GITHUB_REMOTE_REQUIRED':return'This repository has no GitHub remote.';
  case'PROJECT_READ_ONLY':return'This working copy is read-only.';
  case'REVISION_CHANGED':return'The working copy changed. Review it again.';
  case'ACTION_UNCERTAIN':case'UNCERTAIN':return'The result is unclear. Check what happened before retrying.';
  default:return fallback;
 }
};

type Phase=
 {kind:'loading'}|
 {kind:'editing';draft:PublishDraftV1}|
 {kind:'auth-required'}|
 {kind:'unavailable';message:string}|
 {kind:'executing';operation:PublishOperationV1;draft:PublishDraftV1}|
 {kind:'finished';operation:PublishOperationV1};

export function PublishReviewSheet({projectId,threadId,initialDraft,onClose,onPublished}:{
 projectId:string;threadId:string;initialDraft?:PublishDraftV1;onClose:()=>void;onPublished?:(operation:PublishOperationV1)=>void;
}){
 const journalKey='publish-review:'+JSON.stringify([projectId,threadId]);
 const [phase,setPhase]=useState<Phase>({kind:'loading'});
 const [title,setTitle]=useState(''),[body,setBody]=useState(''),[commitMessage,setCommitMessage]=useState(''),[base,setBase]=useState('');
 const [excluded,setExcluded]=useState<ReadonlySet<string>>(new Set());
 const [error,setError]=useState(''),[revisionStale,setRevisionStale]=useState(false);
 const hydrated=useRef(false),journalBasis=useRef<{head:string;revision:string}|null>(null),latest=useRef<PublishJournal|null>(null);

 const persist=useCallback((patch:Partial<PublishJournal>)=>{
  if(!hydrated.current||!journalBasis.current)return;
  const current=latest.current;
  const merged:PublishJournal={
   version:1,
   title:patch.title??current?.title??'',
   body:patch.body??current?.body??'',
   commitMessage:patch.commitMessage??current?.commitMessage??'',
   base:patch.base??current?.base??'',
   excluded:patch.excluded??current?.excluded??[],
   basis:journalBasis.current,
  };
  const parsed=publishJournalSchema.safeParse(merged);
  if(!parsed.success)return;
  latest.current=parsed.data;
  void journalWrite(journalKey,parsed.data).catch(()=>{});
 },[journalKey]);

 const hydrate=useCallback(async(draft:PublishDraftV1)=>{
  const saved=await journalRead(journalKey).catch(()=>undefined);
  const parsed=saved===undefined?undefined:publishJournalSchema.safeParse(saved);
  const reusable=parsed?.success&&parsed.data.basis.head===draft.head&&parsed.data.basis.revision===draft.revision?parsed.data:undefined;
  journalBasis.current={head:draft.head,revision:draft.revision};
  latest.current=null;hydrated.current=true;
  setTitle(reusable?.title??draft.title);
  setBody(reusable?.body??draft.body);
  setCommitMessage(reusable?.commitMessage??draft.commitMessage);
  setBase(reusable?.base??draft.base);
  setExcluded(new Set(reusable?.excluded??[]));
 },[journalKey]);

 const load=useCallback(async()=>{
  setPhase({kind:'loading'});setError('');setRevisionStale(false);
  try{
   const draft=await loadPublishDraft(projectId,threadId);
   await hydrate(draft);
   setPhase({kind:'editing',draft});
  }catch(reason){
   if(reason instanceof ApiError&&reason.code==='GITHUB_AUTH_REQUIRED'){setPhase({kind:'auth-required'});return;}
   const code=reason instanceof ApiError?reason.code:undefined;
   setPhase({kind:'unavailable',message:errorCopy(code,reason instanceof Error?reason.message:'The publish review could not be read.')});
  }
 },[projectId,threadId,hydrate]);

 useEffect(()=>{
  if(initialDraft){void hydrate(initialDraft).then(()=>setPhase({kind:'editing',draft:initialDraft}));return;}
  void load();
 },[load,initialDraft,hydrate]);

 // Poll the operation while steps are in flight; the host writes each step
 // durably, so a closed sheet loses nothing.
 useEffect(()=>{
  if(phase.kind!=='executing')return;
  if(terminal(phase.operation)){setPhase({kind:'finished',operation:phase.operation});return;}
  let active=true;
  const timer=setTimeout(()=>{
   void readPublishOperation(projectId,threadId).then(operation=>{
    if(!active)return;
    if(operation)setPhase(terminal(operation)?{kind:'finished',operation}:{kind:'executing',operation,draft:phase.draft});
   }).catch(()=>{});
  },1200);
  return()=>{active=false;clearTimeout(timer);};
 },[phase,projectId,threadId]);

 useEffect(()=>{
  if(phase.kind==='finished'&&phase.operation.result&&onPublished)onPublished(phase.operation);
 },[phase,onPublished]);

 const edit=(field:'title'|'body'|'commitMessage'|'base',value:string)=>{
  if(field==='title')setTitle(value);else if(field==='body')setBody(value);else if(field==='commitMessage')setCommitMessage(value);else setBase(value);
  persist({[field]:value});
 };
 const toggle=(path:string)=>{
  const next=new Set(excluded);
  if(next.has(path))next.delete(path);else next.add(path);
  setExcluded(next);
  persist({excluded:[...next]});
 };

 const approve=async()=>{
  if(phase.kind!=='editing')return;
  const draft=phase.draft;
  setError('');setRevisionStale(false);
  const selected=draft.files.map(file=>file.path);
  const request={
   id:crypto.randomUUID(),
   threadId,
   head:draft.head,
   revision:draft.revision,
   selectedPaths:selected,
   commitMessage:commitMessage.trim()||draft.commitMessage,
   title:title.trim()||draft.title,
   body,
   base:base.trim()||draft.base,
  };
  // The approval transition is optimistic by design: the step list replaces
  // the form before the server round-trip, so a double approval is impossible
  // by construction — there is no approve control left to fire.
  const optimistic:PublishOperationV1={
   id:request.id,owner:{projectId,threadId},createdAt:new Date().toISOString(),request,
   steps:{commit:{state:'not-started'},push:{state:'not-started'},pr:{state:'not-started'},link:{state:'not-started'}},
  };
  setPhase({kind:'executing',operation:optimistic,draft});
  try{
   const operation=await executePublish(projectId,request);
   setPhase(terminal(operation)?{kind:'finished',operation}:{kind:'executing',operation,draft});
  }catch(reason){
   if(reason instanceof ApiError&&reason.code==='GITHUB_AUTH_REQUIRED'){setPhase({kind:'auth-required'});return;}
   setPhase({kind:'editing',draft});
   if(reason instanceof ApiError&&reason.code==='REVISION_CHANGED'){setRevisionStale(true);return;}
   const code=reason instanceof ApiError?reason.code:undefined;
   setError(errorCopy(code,reason instanceof Error?reason.message:'The publish could not be started.'));
  }
 };

 const close=()=>{onClose();};

 const branch=phase.kind==='editing'||phase.kind==='executing'?phase.draft.branch:undefined;
 const baseBranch=phase.kind==='editing'||phase.kind==='executing'?phase.draft.base:undefined;
 return <Modal open title="Review and publish" onClose={close} className="publish-review">
  {branch&&baseBranch&&<p className="publish-review-subtitle"><code>{branch}</code>{' → '}<code>{baseBranch}</code></p>}
  {phase.kind==='loading'&&<p role="status" className="muted">Reading the working copy…</p>}
  {phase.kind==='unavailable'&&<p role="status" className="error-text">{phase.message}</p>}
  {phase.kind==='auth-required'&&<div role="status"><p className="muted">GitHub sign-in required.</p><GitHubSignIn onAuthenticated={()=>void load()}/></div>}
  {phase.kind==='editing'&&<PublishForm
   draft={phase.draft}
   title={title} body={body} commitMessage={commitMessage} base={base}
   excluded={excluded}
   error={error} revisionStale={revisionStale}
   onEdit={edit} onToggle={toggle} onApprove={()=>void approve()} onReload={()=>void load()} onCancel={close}
  />}
  {(phase.kind==='executing'||phase.kind==='finished')&&<div className="publish-review-progress">
   <ul className="publish-review-steps" role="status" aria-label="Publish progress">
    {stepRows(phase.operation,phase.kind==='executing').map(row=><li key={row.key} data-state={row.state} aria-label={row.label+' — '+rowStateText(row.state)}>
     <span className="publish-step-mark" aria-hidden="true"/>
     <span className="publish-step-name">{row.label}</span>
     {row.detail&&<span className="publish-step-detail">{row.detail}</span>}
     {row.error&&<span className="publish-step-error">{row.error}</span>}
    </li>)}
   </ul>
   {phase.kind==='finished'&&!phase.operation.result&&<p role="status" className="error-text">The publish did not complete. Inspect the operation before retrying; completed steps are not retried.</p>}
   <footer className="dialog-actions">
    <button type="button" className={phase.kind==='finished'?'primary':''} onClick={onClose}>Close</button>
   </footer>
  </div>}
 </Modal>;
}

function PublishForm({draft,title,body,commitMessage,base,excluded,error,revisionStale,onEdit,onToggle,onApprove,onReload,onCancel}:{
 draft:PublishDraftV1;title:string;body:string;commitMessage:string;base:string;
 excluded:ReadonlySet<string>;error:string;revisionStale:boolean;
 onEdit:(field:'title'|'body'|'commitMessage'|'base',value:string)=>void;
 onToggle:(path:string)=>void;onApprove:()=>void;onReload:()=>void;onCancel:()=>void;
}){
 const included=draft.files.filter(file=>!excluded.has(file.path));
 // The spec's focus target is the commit-message input; the form only exists
 // in the editing phase, so focusing on mount lands exactly there on open.
 const messageRef=useRef<HTMLInputElement>(null);
 useEffect(()=>{messageRef.current?.focus({preventScroll:true});},[]);
 return <div className="publish-review-form">
  {revisionStale&&<p role="status" className="error-text">The working copy changed. Review it again. <button type="button" className="publish-review-inline" onClick={onReload}>Reload the review</button></p>}
  {error&&<p role="status" className="error-text">{error}</p>}
  <section aria-label="Files to publish">
   <div className="publish-files-head"><h3>Files to publish</h3><span className="publish-files-count">{included.length} selected</span></div>
   {draft.files.length===0&&<p className="muted">Nothing to commit — the branch will be pushed as-is.</p>}
   <ul className="publish-file-list">
    {draft.files.map(file=>{
     const counts=file.untracked?'untracked':file.added===null||file.removed===null?'binary':'+'+file.added+' −'+file.removed;
     return <li key={file.path}>
      <label className="publish-file-row">
       <input type="checkbox" checked={!excluded.has(file.path)} onChange={()=>onToggle(file.path)} aria-label={'Include '+file.path}/>
       <span className="publish-file-path">{file.path}</span>
       <span className="publish-file-counts">{counts}</span>
      </label>
     </li>;
    })}
   </ul>
   {excluded.size>0&&<p role="status" className="publish-review-excluded">{excluded.size} file{excluded.size===1?'':'s'} excluded. The publish operation currently reviews the complete working copy exactly; approval stays unavailable while any file is excluded.</p>}
  </section>
  <label className="field">Commit message<input ref={messageRef} className="publish-mono" value={commitMessage} maxLength={4000} onChange={event=>onEdit('commitMessage',event.target.value)}/></label>
  <label className="field">Base branch<input className="publish-mono" value={base} maxLength={151} onChange={event=>onEdit('base',event.target.value)}/></label>
  {draft.baseNote&&<p className="muted publish-base-note">{draft.baseNote}</p>}
  <section aria-label="Pull request">
   <h3>Pull request</h3>
   <label className="field">Title<input value={title} maxLength={200} onChange={event=>onEdit('title',event.target.value)}/></label>
   <label className="field">Description<textarea value={body} rows={8} maxLength={64000} onChange={event=>onEdit('body',event.target.value)}/></label>
  </section>
  <footer className="dialog-actions">
   <button type="button" onClick={onCancel}>Cancel</button>
   <button type="button" className="primary" disabled={(included.length===0&&draft.files.length>0)||excluded.size>0} onClick={onApprove}>Commit, push and open draft PR</button>
  </footer>
 </div>;
}
