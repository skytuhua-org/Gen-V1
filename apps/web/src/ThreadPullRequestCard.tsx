// Thread pull request card (1235 T07): after a successful publish the composer
// dock shows the linked PR with live check status. Placement follows the T01
// discovery answer — no host-authored typed thread card exists, so the card
// lives in the composer dock above the task actions. Structure and behaviour
// only; visual design belongs to the front-end team (T09).
import {useCallback,useEffect,useRef,useState} from 'react';
import {ExternalLink,GitPullRequest,RefreshCw} from 'lucide-react';
import {openWebLink} from './open-web-link.ts';
import {executePublish,inspectPublishOperation,readPublishOperation} from './publish-api.ts';
import {authenticated,read} from './api.ts';
import {checkRows,checkSummary,type CheckRow} from './WorkspaceSurfaceBody.tsx';
import type {PublishOperationV1} from '../../../packages/contracts/workspace-publish.ts';
import './thread-pr-card.css';

const POLL_INTERVAL_MS=30*1000,POLL_WINDOW_MS=30*60*1000;

interface PullRequestDetails{item:{number:number;title:string;isDraft?:boolean;headRefOid:string;statusCheckRollup:unknown[]}}

export function ThreadPullRequestCard({projectId,threadId,active=true,onOpenPanel}:{projectId:string;threadId:string;active?:boolean;onOpenPanel?:()=>void}){
 const[operation,setOperation]=useState<PublishOperationV1|null>(null);
 const[checks,setChecks]=useState<CheckRow[]|null>(null);
 const[title,setTitle]=useState(''),[draft,setDraft]=useState(false);
 const[error,setError]=useState(''),[refreshing,setRefreshing]=useState(false),[recovering,setRecovering]=useState(false);
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

 const loadChecks=useCallback(async(number:number,signal?:AbortSignal,fresh?:boolean)=>{
  const response=await authenticated(()=>fetch('/api/projects/'+encodeURIComponent(projectId)+'/pull-requests/'+number+'?threadId='+encodeURIComponent(threadId)+(fresh?'&refresh=1':''),{credentials:'same-origin',cache:'no-store',signal}));
  const details=await read<PullRequestDetails>(response);
  return details;
 },[projectId,threadId]);

 // Load the durable publish operation once per thread; the card reappears after
 // reload because the record is server-side, not journal state.
 useEffect(()=>{
  if(!active)return;
  const controller=new AbortController();
  setOperation(null);setChecks(null);setError('');
  void readPublishOperation(projectId,threadId,controller.signal).then(async record=>{
   if(!record||controller.signal.aborted)return;
   if(mounted.current)setOperation(record);
   if(!record.result)return;
   try{
    const details=await loadChecks(record.result.number,controller.signal);
    if(controller.signal.aborted||!mounted.current)return;
    setTitle(details.item.title);setDraft(details.item.isDraft===true);
    setChecks(checkRows(details.item.statusCheckRollup));
   }catch(cause){if(mounted.current&&!controller.signal.aborted)setError(cause instanceof Error?cause.message:String(cause));}
  }).catch(()=>{/* No publish operation for this thread — the card stays hidden. */});
  return()=>controller.abort();
 },[active,projectId,threadId,loadChecks]);

 const number=operation?.result?.number;
 const refresh=useCallback(async(manual:boolean)=>{
  if(!number)return;
  if(manual)setRefreshing(true);
  try{
   const details=await loadChecks(number,undefined,manual);
   if(!mounted.current)return;
   setTitle(details.item.title);setDraft(details.item.isDraft===true);
   setChecks(checkRows(details.item.statusCheckRollup));
   setError('');
  }catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:String(cause));}
  finally{if(manual&&mounted.current)setRefreshing(false);}
 },[number,loadChecks]);

 // R7: while visible, auto-refresh every 30 s for up to 30 min after the
 // publish operation was created, then stop; never poll while the window is
 // hidden. Manual refresh remains available after the window closes.
 useEffect(()=>{
  if(!active||!operation?.result)return;
  const deadline=new Date(operation.createdAt).getTime()+POLL_WINDOW_MS;
  const tick=()=>{
   if(document.hidden)return;
   if(Date.now()>deadline)return;
   void refresh(false);
  };
  const timer=setInterval(tick,POLL_INTERVAL_MS);
  return()=>clearInterval(timer);
 },[active,operation,refresh]);

 // T08 recovery: an unfinished operation renders the recovery shell. Inspection
 // is the only path out of uncertain; continue re-approves the stored request
 // and is never available while any step is uncertain (R9).
 const stepOrder:readonly (keyof PublishOperationV1['steps'])[]=['commit','push','pr','link'];
 const stepNames:Record<keyof PublishOperationV1['steps'],string>={commit:'commit',push:'push',pr:'draft pull request',link:'link'};
 const steps=operation?.steps;
 const uncertainStep=steps?stepOrder.find(name=>steps[name].state==='uncertain'):undefined;
 const stoppedAt=steps?uncertainStep??stepOrder.find(name=>steps[name].state==='not-started'||steps[name].state==='not-applied'):undefined;
 // Recovery is keyed on unfinished step state, not on result absence: the
 // result is written before the final link write, so a crash in between still
 // owes inspection and continuation for the link step. Completion is exactly
 // the confirmed link — a not-applied commit is terminal-fine for clean-tree
 // publishes and must not read as incomplete.
 const unfinished=steps!==undefined&&steps.link.state!=='confirmed';
 const canContinue=operation&&steps!==undefined&&unfinished&&!stepOrder.some(name=>steps[name].state==='uncertain')&&!recovering;
 const checkWhatHappened=async()=>{
  setRecovering(true);
  try{
   const resolved=await inspectPublishOperation(projectId,threadId);
   if(mounted.current&&resolved)setOperation(resolved);
   if(mounted.current)setError('');
  }catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:String(cause));}
  finally{if(mounted.current)setRecovering(false);}
 };
 const continuePublish=async()=>{
  if(!operation)return;
  setRecovering(true);
  try{
   const updated=await executePublish(projectId,operation.request);
   if(mounted.current){setOperation(updated);setError('');}
  }catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:String(cause));}
  finally{if(mounted.current)setRecovering(false);}
 };
 if(operation&&unfinished)return <section className="thread-pr-card" aria-label="Interrupted publish">
  <div className="thread-pr-card-heading">
   <GitPullRequest size={15} aria-hidden="true"/>
   <strong>Publish did not finish</strong>
  </div>
  <p className="thread-pr-card-recovery" role="status">Publishing stopped at {stoppedAt?stepNames[stoppedAt]:'an unknown step'}.</p>
  {operation.result&&<p className="thread-pr-card-checks"><a className="quiet" href={operation.result.url} onClick={event=>{event.preventDefault();void openWebLink(operation.result!.url).catch(()=>{});}}>View pull request #{operation.result.number} on GitHub<ExternalLink size={12} aria-hidden="true"/></a></p>}
  {error&&<p className="thread-pr-card-error" role="status">{error}</p>}
  <div className="thread-pr-card-actions">
   {uncertainStep&&<button type="button" className="quiet" disabled={recovering} onClick={()=>void checkWhatHappened()} aria-busy={recovering||undefined}>Check what happened</button>}
   {canContinue&&stoppedAt?<button type="button" className="quiet" disabled={recovering} onClick={()=>void continuePublish()} aria-busy={recovering||undefined}>Continue from {stepNames[stoppedAt]}</button>:null}
  </div>
 </section>;
 if(!operation?.result)return null;
 const result=operation.result;
 return <section className="thread-pr-card" aria-label="Published pull request">
  <div className="thread-pr-card-heading">
   <GitPullRequest size={15} aria-hidden="true"/>
   <strong>#{result.number}{title?' '+title:''}</strong>
   {draft&&<span className="thread-pr-card-draft">Draft</span>}
  </div>
  {checks!==null&&<p className="thread-pr-card-checks" aria-label="Check summary">{checks.length?checkSummary(checks):'No checks reported yet.'}</p>}
  {error&&<p className="thread-pr-card-error" role="status">{error}</p>}
  <div className="thread-pr-card-actions">
   <a className="quiet" href={result.url} onClick={event=>{event.preventDefault();void openWebLink(result.url).catch(()=>{});}}>View on GitHub<ExternalLink size={12} aria-hidden="true"/></a>
   <button type="button" className="quiet" disabled={refreshing} onClick={()=>void refresh(true)} aria-busy={refreshing||undefined}><RefreshCw size={12} aria-hidden="true"/>{refreshing?'Refreshing…':'Refresh checks'}</button>
   {onOpenPanel&&<button type="button" className="quiet" onClick={onOpenPanel}>Open in Pull request panel</button>}
  </div>
 </section>;
}
