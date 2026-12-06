import {useCallback,useEffect,useRef,useState} from 'react';
import {z} from 'zod';
import {ApiError} from './api.ts';
import type {PublishDraftV1,PublishOperationV1} from '../../../packages/contracts/workspace-publish.ts';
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

const stepLabels:readonly [keyof PublishOperationV1['steps'],string][]=[
 ['commit','Commit'],['push','Push'],['pr','Draft pull request'],['link','Link'],
];
const stepText=(state:string)=>state==='confirmed'?'confirmed':state==='not-started'?'waiting':state==='not-applied'?'not applied':'uncertain — inspect before retrying';
const terminal=(operation:PublishOperationV1)=>operation.result!==undefined||Object.values(operation.steps).some(step=>step.state==='not-applied'||step.state==='uncertain');

type Phase=
 {kind:'loading'}|
 {kind:'editing';draft:PublishDraftV1}|
 {kind:'auth-required'}|
 {kind:'unavailable';message:string}|
 {kind:'executing';operation:PublishOperationV1}|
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
   setPhase({kind:'unavailable',message:reason instanceof Error?reason.message:'The publish review could not be read.'});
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
    if(operation)setPhase(terminal(operation)?{kind:'finished',operation}:{kind:'executing',operation});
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
  try{
   const operation=await executePublish(projectId,{
    id:crypto.randomUUID(),
    threadId,
    head:draft.head,
    revision:draft.revision,
    selectedPaths:selected,
    commitMessage:commitMessage.trim()||draft.commitMessage,
    title:title.trim()||draft.title,
    body,
    base:base.trim()||draft.base,
   });
   setPhase(terminal(operation)?{kind:'finished',operation}:{kind:'executing',operation});
  }catch(reason){
   if(reason instanceof ApiError&&reason.code==='GITHUB_AUTH_REQUIRED'){setPhase({kind:'auth-required'});return;}
   if(reason instanceof ApiError&&reason.code==='REVISION_CHANGED'){setRevisionStale(true);return;}
   setError(reason instanceof Error?reason.message:'The publish could not be started.');
  }
 };

 const close=()=>{
  if(phase.kind==='executing'&&!terminal(phase.operation))return;
  onClose();
 };

 const dialogLabel='Publish review';
 return <Modal open title={dialogLabel} onClose={close} closeDisabled={phase.kind==='executing'} className="publish-review">
   {phase.kind==='loading'&&<p role="status" className="muted">Reading the working copy…</p>}
   {phase.kind==='unavailable'&&<p role="status" className="error-text">{phase.message}</p>}
   {phase.kind==='auth-required'&&<div role="status"><p className="muted">Sign in to GitHub to publish this thread.</p><GitHubSignIn onAuthenticated={()=>void load()}/></div>}
   {phase.kind==='editing'&&<PublishForm
    draft={phase.draft}
    title={title} body={body} commitMessage={commitMessage} base={base}
    excluded={excluded}
    error={error} revisionStale={revisionStale}
    onEdit={edit} onToggle={toggle} onApprove={()=>void approve()} onReload={()=>void load()}
   />}
   {(phase.kind==='executing'||phase.kind==='finished')&&<div className="publish-review-progress">
    <ul className="publish-review-steps" role="status" aria-label="Publish progress">
     {stepLabels.map(([key,label])=>{
      const step=phase.operation.steps[key];
      return <li key={key} data-state={step.state}><span className="publish-step-name">{label}</span><span className="publish-step-state">{stepText(step.state)}</span>{step.error&&<span className="publish-step-error">{step.error.message}</span>}</li>;
     })}
    </ul>
    {phase.operation.result&&<p className="publish-review-result">Draft pull request <a href={phase.operation.result.url} target="_blank" rel="noreferrer">#{phase.operation.result.number}</a> created on {phase.operation.result.repo}.</p>}
    {phase.kind==='finished'&&!phase.operation.result&&<p role="status" className="error-text">The publish did not complete. Inspect the operation before retrying; completed steps are not retried.</p>}
    {phase.kind==='finished'&&<button type="button" className="primary" onClick={onClose}>Close</button>}
   </div>}
 </Modal>;
}

function PublishForm({draft,title,body,commitMessage,base,excluded,error,revisionStale,onEdit,onToggle,onApprove,onReload}:{
 draft:PublishDraftV1;title:string;body:string;commitMessage:string;base:string;
 excluded:ReadonlySet<string>;error:string;revisionStale:boolean;
 onEdit:(field:'title'|'body'|'commitMessage'|'base',value:string)=>void;
 onToggle:(path:string)=>void;onApprove:()=>void;onReload:()=>void;
}){
 const included=draft.files.filter(file=>!excluded.has(file.path));
 return <div className="publish-review-form">
  <p className="muted">Branch <code>{draft.branch}</code> at <code>{draft.head.slice(0,10)}</code>{draft.baseNote?' — '+draft.baseNote:''}</p>
  {revisionStale&&<p role="status" className="error-text">The working copy changed since this review. <button type="button" className="publish-review-inline" onClick={onReload}>Reload the review</button></p>}
  {error&&<p role="status" className="error-text">{error}</p>}
  <section aria-label="Changed files">
   <h3>Changed files</h3>
   {draft.files.length===0&&<p className="muted">No working-copy changes; publishing creates the pull request from the existing branch head.</p>}
   <ul className="publish-file-list">
    {draft.files.map(file=>{
     const counts=file.untracked?'untracked':file.added===null||file.removed===null?'binary':'+'+file.added+'/−'+file.removed;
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
  <label className="field">Commit message
   <textarea value={commitMessage} rows={3} maxLength={4000} onChange={event=>onEdit('commitMessage',event.target.value)}/>
  </label>
  <label className="field">Base branch
   <input value={base} maxLength={151} onChange={event=>onEdit('base',event.target.value)}/>
  </label>
  <label className="field">Pull request title
   <input value={title} maxLength={200} onChange={event=>onEdit('title',event.target.value)}/>
  </label>
  <label className="field">Pull request body
   <textarea value={body} rows={8} maxLength={64000} onChange={event=>onEdit('body',event.target.value)}/>
  </label>
  <footer className="dialog-actions">
   <button type="button" className="primary" disabled={(included.length===0&&draft.files.length>0)||excluded.size>0} onClick={onApprove}>Commit, push and open draft PR</button>
  </footer>
 </div>;
}
