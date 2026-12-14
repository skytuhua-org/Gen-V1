import {useId,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {SecretCheckSheet,type SecretCheckScan} from './SecretCheckSheet.tsx';
import {useComposerInsert} from './composer-insert.ts';
import type {SecretScanResult} from './secret-scan-api.ts';
import {displayThreadTitle} from './thread-title';
import {useCiFixEnabled,useCiFailureReport,CiCheckLogDisclosure,CiFixSection} from './CiFailurePanel';
import {GitPullRequest,Check,Copy,Download,Loader2} from 'lucide-react';
import {requestPatch,decodePatch,patchFilename,savePatchBytes,skippedSummary} from './patch-export.ts';
import {isRunActive,type Snapshot} from '../../../packages/contracts/index.ts';
import type {PanelBinding,WorkspacePanelKind} from '../../../packages/contracts/workspace.ts';
import {workspaceActionEnvelopeSchema,workspaceActionPayloadSchemas,createdPullRequestResultSchema} from '../../../packages/contracts/workspace-action-outcomes';
import {projectPullRequestListResponseSchema} from '../../../packages/contracts/workspace';
import type {FileReviewIdentity,GitFile,GitStatus} from '../../../packages/workspace/tools.ts';
import {type ViewedRowState,type ViewedView,markViewed,mutateViewed,parseViewedRecord,reconcileViewed,mergeReconciledViewed,sameViewedEntries,unmarkViewed,viewedKey} from './changes-viewed-state.ts';
import {Modal} from '../../../packages/ui-shell/Modal';
import {toast} from '../../../packages/ui-shell/Toast';
import {ApiError,authenticated,csrfToken,getJson,read} from './api.ts';
import {UsageSummary,WorkspaceLauncher,GrantedFiles,RecordedDiffPanel,OutputPanel} from './WorkspacePanelBodies.tsx';
import {getPreferences,type UiPreferences} from '../../../packages/contracts/preferences.ts';
import type {TimeFormat} from './time-format';
import {Artifact} from './Artifact.tsx';
import {SurfaceBoundary} from './SurfaceBoundary';
import {PlanStatus} from './PlanStatus.tsx';
import {TaskMemory} from './TaskMemory.tsx';
import {z} from 'zod';
import {Sha256Hex,Sha256HexCaseInsensitive} from '../../../packages/contracts/hashing.ts';
import {journalRead,journalReadRecord,journalWrite,journalSubscribe,journalFlush,journalGeneration,journalCompareAndSwap} from './journal.ts';
import {useDesktopCloseGuard} from './desktop-context.tsx';
import {GitHubSignIn} from './GitHubSignIn.tsx';
import {RemoteSync} from './RemoteSync.tsx';
import {FileCheckpoints} from './FileCheckpoints';
import {splitDiffLines} from './diff-line-kind';
import {GitHistory} from './GitHistory';
import {createHttpCheckpointAdapter,disabledCheckpointAdapter,type CheckpointOwner} from './file-checkpoint-api';
import type {TerminalExcerptComposer} from './TerminalBody';
import {TerminalBody} from './TerminalBody.tsx';
import './workspace-tools.css';
import {ProjectFiles} from './files/ProjectFiles';
import type {FileRevealRequest} from './files/file-reveal';
import {StashPanel} from './StashPanel.tsx';
import {CodeIntelligencePanel} from './CodeIntelligencePanel';
import {ConnectFolderNotice,canConnectFolder} from './ConnectFolderNotice';
import {panelLabels} from './WorkspaceControls';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

const get=<T,>(url:string,signal?:AbortSignal)=>getJson<T>(url, signal);
const post=<T,>(url:string,body:unknown,isCurrent?:()=>boolean)=>authenticated(()=>{if(isCurrent&&!isCurrent())throw new ApiError('CAPABILITY_DENIED','The owning workspace changed.');return fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body)});}).then(read<T>);
const message=(error:unknown)=>errorMessage(error, 'The project tool could not complete this request.');
function useProjectRequest<T>(url:string,active:boolean,schema?:z.ZodType<T>){
 const[value,setValue]=useState<T|null>(null),[error,setError]=useState(''),[errorCode,setErrorCode]=useState(''),requestedAt=useRef(0),generation=useRef(0),pending=useRef<AbortController|null>(null),activeLoad=useRef<(()=>Promise<void>)|null>(null);
 const load=useCallback(async():Promise<void>=>{if(activeLoad.current!==load)return;const captured=++generation.current,started=Date.now();pending.current?.abort();const controller=new AbortController();pending.current=controller;setError('');setErrorCode('');try{const raw=await get<unknown>(url,controller.signal);let next:T;if(schema){const parsed=schema.safeParse(raw);if(!parsed.success)throw Error('The project response is invalid.');next=parsed.data;}else next=raw as T;if(captured===generation.current){requestedAt.current=started;setValue(next);}}catch(error){if(captured===generation.current&&!controller.signal.aborted){setError(message(error));setErrorCode(error instanceof ApiError?error.code:'');}}finally{if(pending.current===controller)pending.current=null;}},[url,schema]);
 activeLoad.current=load;
 useEffect(()=>{activeLoad.current=load;setValue(null);requestedAt.current=0;if(active)void load();return()=>{activeLoad.current=null;generation.current++;pending.current?.abort();pending.current=null;requestedAt.current=0;};},[load,active]);return{value,error,errorCode,load,setError,requestedAt};
}
function FilesBody({base,query,active,fallback,preferences,reveal,onRevealHandled,onOpenTerminalIn}:{base:string;query:URLSearchParams;active:boolean;fallback:ReactNode;preferences:UiPreferences;reveal?:FileRevealRequest|null;onRevealHandled?:(id:number)=>void;onOpenTerminalIn?:(dir:{path:string;proof:string})=>Promise<void>}){
 const owner=base+'?'+query.toString();
 return <ProjectFiles key={owner} base={base} query={query.toString()} active={active} fallback={fallback} preferences={preferences} reveal={reveal} onRevealHandled={onRevealHandled} onOpenTerminalIn={onOpenTerminalIn}/>;
}
export function porcelainStatus(index:string,worktree:string):string{
 const codes=(index??'')+(worktree??'');
 if(codes==='AA'||codes==='DD')return 'Unmerged';
 for(const [letter,word] of [['U','Unmerged'],['R','Renamed'],['C','Copied'],['D','Deleted'],['A','Added'],['T','Type changed'],['M','Modified'],['?','Untracked']] as const)if(codes.includes(letter))return word;
 return 'Modified';
}
export function viewedSaveStillCurrent(captured:{owner:string;view:ViewedView;fingerprint:string},current:{owner:string|undefined;view:ViewedView;identity:FileReviewIdentity|undefined}):boolean{
 return current.owner===captured.owner&&current.view===captured.view&&!!current.identity&&!('unavailable'in current.identity)&&current.identity.fingerprint===captured.fingerprint;
}
const selectiveHunkSchema=z.strictObject({path:z.string(),index:z.number().int().nonnegative(),digest:Sha256Hex});
const selectiveOmissionSchema=z.strictObject({path:z.string(),reason:z.enum(['preview-cap','binary-or-oversized','unreadable','encoding'])});
const selectivePreviewSchema=z.strictObject({repositoryIdentity:z.string(),managedWorktreeId:z.string(),branch:z.string(),expectedHead:z.string().regex(/^[a-f0-9]{40}$/),candidates:z.array(selectiveHunkSchema.extend({patch:z.string(),attribution:z.enum(['proven','process-window','unattributed']),requiresExplicitSelection:z.boolean()})).max(2000),omissions:z.array(selectiveOmissionSchema).max(50),omittedCount:z.number().int().nonnegative(),omissionReasons:z.strictObject({'preview-cap':z.number().int().nonnegative(),'binary-or-oversized':z.number().int().nonnegative(),unreadable:z.number().int().nonnegative(),encoding:z.number().int().nonnegative()})});
type SelectivePreview=z.infer<typeof selectivePreviewSchema>;
const attributionLabel={proven:'Proven agent edit','process-window':'Process window only','unattributed':'Unattributed'} as const;
const omissionLabel={'preview-cap':'over the 200-file preview cap','binary-or-oversized':'binary or oversized',unreadable:'unreadable',encoding:'not exact UTF-8'} as const;
function SelectiveCommitPanel({base,threadId,owner,active,onCommitted,onError}:{base:string;threadId?:string;owner:CheckpointOwner;active:boolean;onCommitted:()=>Promise<void>;onError:(message:string)=>void}){
 const[preview,setPreview]=useState<SelectivePreview|null>(null),[selected,setSelected]=useState<Set<string>>(new Set()),[messageText,setMessageText]=useState(''),[busy,setBusy]=useState(false),[error,setLocalError]=useState(''),[approvalId,setApprovalId]=useState('');
 const fail=(cause:unknown)=>{const text=message(cause);setLocalError(text);onError(text);};
 const load=async()=>{if(busy)return;setBusy(true);setLocalError('');try{const value=selectivePreviewSchema.parse(await post(base+'/selective/preview',{owner,...(threadId?{threadId}:{})}));setPreview(value);setSelected(new Set());setApprovalId('');}catch(cause){fail(cause);setPreview(null);}finally{setBusy(false);}};
 const key=(hunk:SelectivePreview['candidates'][number])=>hunk.path+':'+hunk.index+':'+hunk.digest;
 const chosen=()=>preview?preview.candidates.filter(hunk=>selected.has(key(hunk))).map(({path,index,digest})=>({path,index,digest})):[];
 const toggle=(hunk:SelectivePreview['candidates'][number],checked:boolean)=>{setApprovalId('');setSelected(previous=>{const next=new Set(previous);const id=key(hunk);if(checked)next.add(id);else next.delete(id);return next;});};
 const approve=async()=>{if(!preview||busy)return;setBusy(true);setLocalError('');try{const selection=chosen();if(!selection.length)throw Error('Select at least one hunk.');if(!messageText.trim())throw Error('Enter a commit message.');const result=await post<{approvalId:string}>(base+'/selective/approve',{owner,threadId,expectedHead:preview.expectedHead,branch:preview.branch,selectedHunks:selection,message:messageText});setApprovalId(result.approvalId);}catch(cause){fail(cause);setApprovalId('');}finally{setBusy(false);}};
 const commit=async()=>{if(!preview||!approvalId||busy)return;setBusy(true);setLocalError('');try{const selection=chosen();if(!selection.length)throw Error('Select at least one hunk.');await post(base+'/selective/commit',{owner,threadId,expectedHead:preview.expectedHead,selectedHunks:selection,message:messageText,approvalId});setPreview(null);setSelected(new Set());setMessageText('');setApprovalId('');await onCommitted();}catch(cause){fail(cause);}finally{setBusy(false);}};
 if(!threadId)return null;
 if(!active)return null;
 if(!preview)return <div className="selective-commit-panel"><button type="button" disabled={busy} onClick={()=>void load()}>{busy?'Preparing review…':'Review selective commit'}</button>{error&&<p role="status" className="error-text">{error}</p>}</div>;
 return <section className="selective-commit-panel" aria-label="Selective commit review">
  <div className="panel-toolbar"><strong>Selective commit</strong><small>{preview.branch} · {preview.expectedHead.slice(0,10)}</small><button type="button" disabled={busy} onClick={()=>void load()}>Refresh preview</button><button type="button" disabled={busy} onClick={()=>setPreview(null)}>Close</button></div>
  <p className="panel-note">Only hunks you select enter this commit. Unrelated staged and working-tree changes stay untouched. Branch or revision changes invalidate this review.</p>
  {preview.omittedCount>0&&<p role="status" className="panel-note selective-omission-warning">{preview.omittedCount} change{preview.omittedCount===1?'':'s'} cannot be reviewed or committed here ({(Object.keys(omissionLabel) as (keyof typeof omissionLabel)[]).filter(reason=>preview.omissionReasons[reason]>0).map(reason=>`${preview.omissionReasons[reason]} ${omissionLabel[reason]}`).join(';')}). They are not approved by this selection and remain available in the working copy.</p>}
  {preview.candidates.length===0?<p className="panel-note">No committable hunks are available.</p>:<ul className="live-change-list selective-hunk-list">{preview.candidates.map(hunk=>{const id=key(hunk);return <li key={id}><label><input type="checkbox" checked={selected.has(id)} disabled={busy} onChange={event=>toggle(hunk,event.target.checked)}/><span>{hunk.path} · hunk {hunk.index+1}</span></label><small className="live-change-status" data-attribution={hunk.attribution}>{attributionLabel[hunk.attribution]}{hunk.requiresExplicitSelection?' · explicit selection required':''}</small><details><summary>Exact hunk</summary><pre className="live-diff">{hunk.patch}</pre></details></li>;})}</ul>}
  <label>Commit message<input value={messageText} maxLength={4000} disabled={busy} onChange={event=>{setApprovalId('');setMessageText(event.target.value);}} placeholder="Describe only the selected changes"/></label>
  <div className="panel-toolbar"><button type="button" disabled={busy||!selected.size||!messageText.trim()||!!approvalId} onClick={()=>void approve()}>{approvalId?'Exact selection approved':'Approve exact selection'}</button><button type="button" disabled={busy||!approvalId} onClick={()=>void commit()}>{busy?'Committing…':'Commit approved hunks'}</button></div>
  {approvalId&&<p className="panel-note">Approval {approvalId.slice(0,8)} is bound to branch {preview.branch}, head {preview.expectedHead.slice(0,10)}, the current index, {selected.size} selected hunk{selected.size===1?'':'s'} and this exact message. Editing any of them requires a new approval.</p>}
  {error&&<p role="status" className="error-text">{error}</p>}
 </section>;
}
function DiffBody({base,query,active,fallback,checkpointOwner,selectiveEnabled=false,runActive,checkpointsAvailable}:{base:string;query:URLSearchParams;active:boolean;fallback:ReactNode;checkpointOwner?:CheckpointOwner;selectiveEnabled?:boolean;runActive?:boolean;checkpointsAvailable?:boolean}){
 const{value,error,errorCode,load,setError,requestedAt}=useProjectRequest<GitStatus>(base+'/git?'+query,active),[staged,setStaged]=useState(false),[pending,setPending]=useState(false),[syncTick,setSyncTick]=useState(0),[announcement,setAnnouncement]=useState('');
 const[patchBusy,setPatchBusy]=useState<string|null>(null),[copied,setCopied]=useState<string|null>(null);
 const patchRef=useRef<{controller:AbortController;timer:ReturnType<typeof setTimeout>|null}|null>(null),copiedTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 useEffect(()=>()=>{patchRef.current?.controller.abort();if(patchRef.current?.timer)clearTimeout(patchRef.current.timer);if(copiedTimer.current)clearTimeout(copiedTimer.current);},[]);
 // A different view or revision voids in-flight exports.
 useEffect(()=>{patchRef.current?.controller.abort();patchRef.current=null;setPatchBusy(null);},[staged,value?.revision]);
 const viewSelection=useRef<ViewedView>('unstaged');
 const emptyDiff='No tracked changes in this view.';
 const diff=staged?value?.stagedDiff:value?.diff;
 const lines=useMemo(()=>diff?.trim()?splitDiffLines(diff):[],[diff]);
 const staleViewSnapshot=useRef<GitStatus|null>(null);
 const changeStage=(next:boolean)=>{
  staleViewSnapshot.current=value;
  viewSelection.current=next?'staged':'unstaged';
  setChecklist(current=>({...current,state:'loading',newlyReopened:new Set()}));
  setStaged(next);
  void load();
  if(!value)return;
  const first=(next?value.stagedDiff:value.diff)?.trim().split(/\r?\n/,1)[0]?.slice(0,160);
  setAnnouncement(`${next?'Staged diff':'Unstaged diff'}. ${first||emptyDiff}`);
 };
 const stashTrigger=useRef<HTMLButtonElement>(null),[stashOpen,setStashOpen]=useState(false),canStash=value?.gitWrite===true&&runActive!==true&&!pending&&(value?.files.length??0)>0,[stashRefresh,setStashRefresh]=useState(0);
 const[unviewedOnly,setUnviewedOnly]=useState(false),[saving,setSaving]=useState<ReadonlySet<string>>(new Set()),[viewedError,setViewedError]=useState(''),[announce,setAnnounce]=useState('');
 const viewedBaseId=useId();
 const view:ViewedView=viewSelection.current;
 interface ViewedChecklist{state:'loading'|'ready'|'error'|'none';states:Map<string,ViewedRowState>;viewed:number;total:number;newlyReopened?:ReadonlySet<string>}
 const[checklist,setChecklist]=useState<ViewedChecklist>({state:'none',states:new Map(),viewed:0,total:0});
 const members=useMemo(()=>{const map=new Map<string,FileReviewIdentity|undefined>();for(const file of value?.files??[]){const identity=file.untracked?undefined:view==='staged'?file.review?.staged:file.review?.unstaged;if(identity!==undefined)map.set(file.path,identity);}return map;},[value,view]);
 const owner=value?.review?.owner,generation=useRef(0),ownerRef=useRef(owner),membersRef=useRef(members),focusedPath=useRef<string|null>(null),listRef=useRef<HTMLUListElement>(null),filterRef=useRef<HTMLButtonElement>(null),orderRef=useRef<string[]>([]);
 ownerRef.current=owner;membersRef.current=members;
 useEffect(()=>{
  const captured=++generation.current;
  if(!active||!value){setChecklist({state:'none',states:new Map(),viewed:0,total:0});return;}
  if(!owner){setChecklist({state:'none',states:new Map(),viewed:0,total:members.size});return;}
  if(staleViewSnapshot.current===value){setChecklist(current=>({...current,state:'loading',total:members.size}));return;}
  staleViewSnapshot.current=null;
  setChecklist(current=>({...current,state:'loading',total:members.size,newlyReopened:new Set()}));
  const key=viewedKey(owner,view);
  let cancelled=false;
  const hydrate=async()=>{
   try{
    const snapshotRequestedAt=requestedAt.current,record=await journalReadRecord(key),stored=parseViewedRecord(record?.value),{record:next,states}=reconcileViewed(stored,members,snapshotRequestedAt,record?.updatedAt??0);
    if(cancelled||generation.current!==captured)return;
    if(!sameViewedEntries(next.entries,stored.entries)&&!await mutateViewed(key,current=>mergeReconciledViewed(stored,next,current)))throw new Error('Viewed status could not be saved.');
    if(cancelled||generation.current!==captured)return;
    const reopened=[...states.values()].filter(state=>state==='changed').length;
    setChecklist(current=>{const newlyReopened=new Set(current.newlyReopened);for(const [path,state] of states){if(state==='changed'&&current.states.has(path)&&current.states.get(path)!=='changed')newlyReopened.add(path);if(state!=='changed')newlyReopened.delete(path);}return {state:'ready',states,viewed:[...states.values()].filter(state=>state==='viewed').length,total:members.size,newlyReopened};});
    if(reopened)setAnnounce(reopened===1?'1 file changed since viewed.':`${reopened} files changed since viewed.`);
   }catch{if(!cancelled&&generation.current===captured)setChecklist(current=>({...current,state:'error',total:members.size}));}
  };
  const unsubscribe=journalSubscribe(key,()=>{void hydrate();});
  void hydrate();
  return()=>{cancelled=true;unsubscribe();};
 },[value,view,owner,members,active]);
 const setMark=async(path:string,mark:boolean)=>{
  const identity=members.get(path);
  if(!owner||!identity||'unavailable'in identity||saving.has(path))return;
  const current=()=>viewedSaveStillCurrent({owner,view,fingerprint:identity.fingerprint},{owner:ownerRef.current,view:viewSelection.current,identity:membersRef.current.get(path)});
  setSaving(current=>new Set(current).add(path));setViewedError('');
  try{
   const committed=await mutateViewed(viewedKey(owner,view),record=>mark?markViewed(record,path,identity.fingerprint,requestedAt.current):unmarkViewed(record,path));
   if(!committed)throw new Error('conflict');
   if(!current())return;
   setChecklist(current=>{const states=new Map(current.states);states.set(path,mark?'viewed':'unviewed');const next={...current,states,viewed:[...states.values()].filter(state=>state==='viewed').length};setAnnounce(`${next.viewed} of ${next.total} viewed.`);return next;});
  }catch{
   if(current()){setViewedError('Viewed status could not be saved. Retry.');setAnnounce('Viewed status could not be saved.');}
  }finally{setSaving(current=>{const next=new Set(current);next.delete(path);return next;});}
 };
 const retry=useCallback(()=>{generation.current++;setChecklist(current=>({...current,state:'loading'}));void load();},[load]);
 const apply=async(type:string,path:string)=>{if(!value||value.gitWrite!==true||pending)return;setPending(true);try{await post(base+'/actions',{id:crypto.randomUUID(),type,payload:{paths:[path],revision:value.revision,expectedHead:value.head},...(query.get('threadId')?{threadId:query.get('threadId')}:{})});await load();}catch(error){setError(message(error));}finally{setPending(false);}};
 const[discarding,setDiscarding]=useState<GitFile|null>(null),[discardPending,setDiscardPending]=useState(false),[discardError,setDiscardError]=useState(''),[leaving,setLeaving]=useState(''),cancelRef=useRef<HTMLButtonElement|null>(null);
 const discardText=(file:GitFile)=>{
  if(file.oldPath)return{body:`Undo the rename: restore ${file.oldPath} and move ${file.path} to the Recycle Bin.`,confirm:'Move to Recycle Bin'};
  if(file.untracked||file.index==='A')return{body:'Move this new file to the Recycle Bin.',confirm:'Move to Recycle Bin'};
  return{body:`Restore this file to the last commit (${value?.head.slice(0,7)??''}). ${checkpointsAvailable?'A checkpoint of the current file is saved first; restore it from History.':"Your edits to it can't be undone."}`,confirm:'Discard changes'};
 };
 const discard=async(file:GitFile)=>{
  if(!value||discardPending)return;
  setDiscardPending(true);setDiscardError('');
  try{
   await post(base+'/actions',{id:crypto.randomUUID(),type:'discard',payload:{paths:[file.path],revision:value.revision,expectedHead:value.head},...(query.get('threadId')?{threadId:query.get('threadId')}:{})});
   setLeaving(file.path);setDiscarding(null);
   toast(file.untracked||file.index==='A'||file.oldPath?`Moved ${file.path} to the Recycle Bin.`:`Discarded changes to ${file.path}.`);
   await load();setLeaving('');
  }catch(error){
   if(error instanceof ApiError&&error.code==='REVISION_CHANGED'){setDiscarding(null);setError(message(error));void load();}
   else setDiscardError(message(error));
  }finally{setDiscardPending(false);}
 };
 const inSelectedView=(file:GitFile)=>file.untracked?view==='unstaged':view==='staged'?file.staged:file.worktree!==' '&&file.worktree!=='?';
 const rows=(value?.files??[]).filter(inSelectedView).map(file=>({file,identity:members.get(file.path),state:checklist.states.get(file.path)??'unviewed'as ViewedRowState}));
 const visible=unviewedOnly?rows.filter(row=>!row.file.untracked&&row.state!=='viewed'):rows;
 const emptyPatchReason=!value?'Loading changes…':rows.length===0?'No changes in this view.':null;
 const runPatch=async(purpose:'copy'|'save',path?:string)=>{
  if(!value||patchBusy)return;
  const key=purpose+':'+(path??''),controller=new AbortController(),entry={controller,timer:null as ReturnType<typeof setTimeout>|null};
  patchRef.current=entry;
  // Delay the busy affordance so quick exports don't flicker.
  entry.timer=setTimeout(()=>setPatchBusy(key),150);
  try{
   const patch=await requestPatch(base,{scope:staged?'staged':'worktree',purpose,revision:value.revision,path,threadId:query.get('threadId')??undefined},controller.signal);
   const bytes=await decodePatch(patch),summary=skippedSummary(patch.skipped);
   if(controller.signal.aborted)return;
   if(purpose==='copy'){
    if(!patch.bytes){toast('No changes in this view.',{tone:'error'});return;}
    await navigator.clipboard.writeText(new TextDecoder().decode(bytes));
    setCopied(key);if(copiedTimer.current)clearTimeout(copiedTimer.current);copiedTimer.current=setTimeout(()=>setCopied(null),1600);
    toast((path?'File patch copied to the clipboard.':'Patch copied to the clipboard.')+(summary?' '+summary:''));
   }else{
    const name=patchFilename(undefined,value.branch,value.head,patch.scope,path);
    if(await savePatchBytes(name,patch,bytes,query.get('threadId')??undefined)==='saved')toast('Patch saved as '+name+(summary?' '+summary:''));
   }
  }catch(cause){
   if(controller.signal.aborted)return;
   if(cause instanceof ApiError&&cause.code==='STALE_REVISION'){toast('The changes list is stale. Refreshed — copy again.',{tone:'error'});void load();return;}
   toast(message(cause),{tone:'error'});
  }finally{if(patchRef.current===entry){patchRef.current=null;setPatchBusy(null);}if(entry.timer)clearTimeout(entry.timer);}
 };
 const patchIcon=(key:string)=>(copied===key?<Check size={14} aria-hidden="true" className="live-patch-copied"/>:patchBusy===key?<Loader2 size={14} aria-hidden="true" className="live-patch-spin"/>:null);

 const visiblePaths=visible.map(row=>row.file.path);
 useLayoutEffect(()=>{
  const previous=orderRef.current;orderRef.current=visiblePaths;const path=focusedPath.current;
  if(!path||document.activeElement!==document.body)return;
  const index=previous.indexOf(path),ordered=visiblePaths.slice(index).concat(visiblePaths.slice(0,index).reverse());
  for(const candidate of ordered){const element=listRef.current?.querySelector<HTMLInputElement>(`[data-viewed-path="${CSS.escape(candidate)}"]`);if(element&&!element.disabled){element.focus();return;}}
  filterRef.current?.focus();
 });
 if(errorCode==='PROJECT_NOT_CONNECTED')return fallback;
 const legacy=(value as (GitStatus&{mode?:string})|null)?.mode==='legacy';
 return <div className="live-review"><div className="panel-toolbar"><strong>Changes</strong><span className="review-branch" title={value?.branch}>{value?.branch}</span><span className="live-patch-actions"><button type="button" disabled={!!emptyPatchReason||patchBusy!==null} title={emptyPatchReason??'Copy the whole view as a patch'} onClick={()=>void runPatch('copy')}>{patchIcon('copy:')??<Copy size={14} aria-hidden="true"/>}<span className="patch-label">Copy patch</span></button><button type="button" disabled={!!emptyPatchReason||patchBusy!==null} title={emptyPatchReason??'Save the whole view as a .patch file'} onClick={()=>void runPatch('save')}>{patchIcon('save:')??<Download size={14} aria-hidden="true"/>}<span className="patch-label">Save .patch…</span></button></span>{value?.gitWrite===true&&<RemoteSync base={base} query={query} active={active} tick={syncTick} onChanged={load}/>}<button title="Refresh the changed-file list" onClick={()=>{void load();setSyncTick(tick=>tick+1);setStashRefresh(tick=>tick+1);}}>Refresh</button><button ref={stashTrigger} aria-haspopup="dialog" disabled={!canStash} title={runActive===true?'Wait for the active run to finish before stashing.':value?.gitWrite!==true?'Stashing needs an application-managed writable working copy.':(value?.files.length??0)===0?'No changes to stash.':undefined} onClick={()=>setStashOpen(true)}>Stash…</button><label><input type="checkbox" aria-label="Show staged changes" checked={staged} onChange={event=>changeStage(event.target.checked)}/>Staged</label><button ref={filterRef} aria-pressed={unviewedOnly} disabled={!owner} title={owner?'Only show files still to review':'Viewed tracking unavailable on this comparison.'} onClick={()=>setUnviewedOnly(current=>!current)}>Unviewed</button></div><p className="sr-only live-diff-announcement" role="status">{announcement}</p>{error&&<><p role="status" className="error-text">{error}</p>{errorCode==='CAPABILITY_DENIED'&&<p className="panel-note file-access-guidance">This folder can't be opened safely here. Connect a different folder for this project and try again.</p>}</>}{viewedError&&<p role="status" className="error-text">{viewedError}</p>}{legacy&&<p className="panel-note">Original working copy · tracked changes only. Git actions are available in an agent’s isolated working copy.</p>}{value&&<><small className="review-revision" title={value.revision}>Reviewing {value.head.slice(0,10)} · {value.files.length===0?'no changed files':value.files.length===1?'1 changed file':value.files.length+' changed files'}</small>{owner&&(checklist.state==='loading'?<small className="viewed-progress">Loading viewed status…</small>:checklist.state==='error'?<small className="viewed-progress">Viewed status unavailable <button className="viewed-retry" onClick={retry}>Retry viewed status</button></small>:<small className="viewed-progress">{checklist.viewed} of {checklist.total} viewed</small>)}<p role="status" aria-live="polite" aria-atomic="true" className="viewed-announce">{announce}</p><ul className="live-change-list" ref={listRef} aria-busy={saving.size>0}>{visible.map(({file,identity,state},rowIndex)=>{const reason=file.untracked?'Untracked · not included in viewed tracking':identity&&'unavailable'in identity?identity.unavailable:owner&&!identity?'Review identity is unavailable.':'';const checkable=!!owner&&checklist.state!=='error'&&!file.untracked&&!!identity&&!('unavailable'in identity);return <li key={file.path} className={state==='changed'&&checklist.newlyReopened?.has(file.path)?'viewed-reopened':undefined} data-leaving={leaving===file.path||undefined}><label className="viewed-check"><input type="checkbox" data-viewed-path={file.path} disabled={!checkable||saving.has(file.path)||checklist.state==='loading'} checked={state==='viewed'} aria-label={state==='viewed'?'Mark '+file.path+' as unviewed':'Mark '+file.path+' as viewed'} aria-describedby={reason?viewedBaseId+'-reason-'+rowIndex:undefined} onFocus={()=>{focusedPath.current=file.path;}} onChange={event=>void setMark(file.path,event.target.checked)}/><span>Viewed</span></label><span className="viewed-path">{file.oldPath?file.oldPath+' → ':''}{file.path}</span><small className="live-change-status" title={`${file.index}${file.worktree}`}>{file.binary?'Binary':porcelainStatus(file.index,file.worktree)}</small>{!file.binary&&(file.added!=null||file.removed!=null)&&<small className="live-change-count">{file.added!=null?`+${file.added}`:''}{file.added!=null&&file.removed!=null?' ':''}{file.removed!=null?`−${file.removed}`:''}</small>}{saving.has(file.path)&&<small className="viewed-saving">Saving…</small>}{state==='changed'&&<small className="viewed-reopen">Changed since viewed</small>}{reason&&<small id={viewedBaseId+'-reason-'+rowIndex} className="viewed-reason">{reason}</small>}<span className="live-row-patch"><button type="button" className="icon-button" aria-label={'Copy patch for '+file.path} title="Copy patch" disabled={patchBusy!==null} onClick={()=>void runPatch('copy',file.path)}>{copied==='copy:'+file.path?<Check size={13} aria-hidden="true" className="live-patch-copied"/>:patchBusy==='copy:'+file.path?<Loader2 size={13} aria-hidden="true" className="live-patch-spin"/>:<Copy size={13} aria-hidden="true"/>}</button><button type="button" className="icon-button" aria-label={'Save patch for '+file.path} title="Save patch" disabled={patchBusy!==null} onClick={()=>void runPatch('save',file.path)}>{patchBusy==='save:'+file.path?<Loader2 size={13} aria-hidden="true" className="live-patch-spin"/>:<Download size={13} aria-hidden="true"/>}</button></span><button disabled={pending||value.gitWrite!==true} title={value.gitWrite===false?'Git writes are disabled for this project':undefined} onClick={()=>void apply(file.staged?'unstage':'stage',file.path)}>{file.staged?'Unstage':'Stage'}</button><button type="button" className="live-discard" aria-haspopup="dialog" aria-label={`Discard changes to ${file.path}`} title={runActive?'Stop the run to discard files.':undefined} disabled={pending||value.gitWrite!==true||runActive} onClick={()=>{setDiscarding(file);setDiscardError('');}}>Discard…</button></li>;})}</ul>{unviewedOnly&&visible.length===0&&<p className="panel-note">{checklist.total?'All tracked changes in this view are viewed.':'No tracked changes in this view.'} <button onClick={()=>setUnviewedOnly(false)}>Show all</button></p>}<StashPanel base={base} query={query} active={active} status={value} runActive={runActive===true} reload={load} refreshSignal={stashRefresh} trigger={stashTrigger} open={stashOpen} setOpen={setStashOpen}/>{lines.length?<pre className="live-diff unified-diff" aria-label={staged?'Staged diff':'Unstaged diff'}>{lines.map(({text,kind},index)=><span key={index} data-kind={kind==='context'?undefined:kind}>{text||' '}{'\n'}</span>)}</pre>:<p className="file-checkpoints-note">{emptyDiff}</p>}{selectiveEnabled&&checkpointOwner&&value.gitWrite===true&&<SelectiveCommitPanel base={base} threadId={query.get('threadId')??undefined} owner={checkpointOwner} active={active} onCommitted={load} onError={text=>setError(text)}/>}<CodeIntelligencePanel base={base} query={query} active={active}/></>}
 <Modal open={discarding!==null} title="Discard changes" className="discard-dialog" initialFocusRef={cancelRef} onClose={()=>{if(!discardPending){setDiscarding(null);setDiscardError('');}}}>
  {discarding&&<><code className="discard-path">{discarding.path}</code><p>{discardText(discarding).body}</p>{discardError&&<p role="alert" className="error-text">{discardError}</p>}<div className="dialog-actions" aria-busy={discardPending||undefined}><button type="button" ref={cancelRef} disabled={discardPending} onClick={()=>{if(!discardPending)setDiscarding(null);}}>Cancel</button><button type="button" className="live-discard" disabled={discardPending} onClick={()=>void discard(discarding)}>{discardPending?'Discarding…':discardText(discarding).confirm}</button></div></>}
 </Modal></div>;
}
function ChangesBody({base,query,active,recorded,preferences,onConnect,connectable=true,runActive}:{base:string;query:URLSearchParams;active:boolean;recorded:ReactNode;fallback:ReactNode;preferences:UiPreferences;onConnect?:()=>void;connectable?:boolean;runActive?:boolean}){
 // Enable History only with a host adapter and the context's exact workingCopy.id.
 const threadId=query.get('threadId')??undefined;
 const{value,error}=useProjectRequest<{available:boolean;restore:boolean;selective?:boolean;owner?:CheckpointOwner}>(base+'/checkpoints/capability?'+query,active);
 const owner=value?.available?value.owner:undefined;
 const checkpointSupport=owner?'available':value||error?'unavailable':'loading';
 const restoreEnabled=value?.restore===true;
 const adapter=useMemo(()=>checkpointSupport==='available'?createHttpCheckpointAdapter(base,threadId,restoreEnabled):disabledCheckpointAdapter,[checkpointSupport,base,threadId,restoreEnabled]);
 const history=<GitHistory key={base+'?'+query} base={base} query={query} preferences={preferences} onConnect={onConnect} connectable={connectable}/>;
 const currentFallback=<div className="file-checkpoints-history-empty"><strong>Changes unavailable</strong><ConnectFolderNotice onConnect={onConnect} connectable={connectable}/></div>;
 const historyState=checkpointSupport==='unavailable'?'unavailable':checkpointSupport==='loading'?'loading':undefined;
 return <FileCheckpoints preferences={preferences} owner={owner} adapter={adapter} historyState={historyState} checkpointSupport={checkpointSupport} current={<DiffBody base={base} query={query} active={active} fallback={currentFallback} checkpointOwner={owner} selectiveEnabled={value?.selective===true} runActive={runActive} checkpointsAvailable={value?.available===true}/>} recorded={recorded} history={history}/>;
}
export type ReviewRequest = {id:number;repo:string;number:number;threadId:string;projectId:string;panelId:string};
export function WorkspaceSurfaceBody({kind,binding,snapshot,refresh,active=true,preferences,onSelectThread,onOpenTool,onConnect,panelId,excerptComposer,reviewRequest,onReviewHandled,fileReveal,onFileRevealHandled,onOpenTerminalInDirectory}:{fileReveal?:FileRevealRequest|null;onFileRevealHandled?:(id:number)=>void;reviewRequest?:ReviewRequest;onReviewHandled?:(id:number)=>void;excerptComposer?:TerminalExcerptComposer;kind:WorkspacePanelKind;binding:PanelBinding;snapshot:Snapshot;refresh:()=>Promise<void>;active?:boolean;preferences?:UiPreferences;panelId?:string;onSelectThread?:(id:string)=>void|Promise<void>;onOpenTool?:(kind:WorkspacePanelKind)=>void|Promise<void>;onConnect?:()=>void;onOpenTerminalInDirectory?:(projectId:string,threadId:string|undefined,dir:{path:string;proof:string})=>Promise<void>}){
 const threadId=binding.threadId??snapshot.activeThreadId??undefined,thread=snapshot.threads.find(item=>item.id===threadId),projectId=binding.projectId??thread?.projectId,connectable=canConnectFolder(thread);
 if(binding.authority.kind!=='local')return <p className="panel-note">This panel requires its owning plug-in adapter.</p>;
 const prefs=preferences??getPreferences(snapshot.settings);
 if(kind==='plan')return <PlanStatus snapshot={snapshot} threadId={threadId}/>;
 if(kind==='notes')return binding.threadId&&snapshot.threads.some(item=>item.id===binding.threadId)?<TaskMemory key={binding.threadId} snapshot={snapshot} threadId={binding.threadId}/>:<p className="panel-note">Choose the owning conversation to use these notes.</p>;
 if(kind==='usage')return <UsageSummary usage={threadId?snapshot.usage[threadId]:undefined}/>;
 if(kind==='artifact')return <ArtifactSurface binding={binding} snapshot={snapshot} refresh={refresh} active={active}/>;
 if(kind==='output')return <OutputPanel snapshot={snapshot} threadId={threadId} preferences={prefs}/>;
 if(kind==='workspace')return <WorkspaceLauncher onOpenTool={onOpenTool}/>;
 if(kind==='navigation')return <NavigationSurface snapshot={snapshot} selectedId={threadId} select={onSelectThread}/>;
 const files=<GrantedFiles snapshot={snapshot} threadId={threadId} preferredResourceId={binding.resourceId}/>,recordedDiff=<RecordedDiffPanel snapshot={snapshot} threadId={threadId} preferences={prefs} active={active}/>,prerequisite=<div className="surface-prerequisite"><ConnectFolderNotice onConnect={onConnect} connectable={connectable}/></div>,filesFallback=<><ConnectFolderNotice onConnect={onConnect} connectable={connectable}/>{files}</>;
 if(!projectId&&kind==='files')return files;
 if(!projectId&&kind==='diff')return recordedDiff;
 if(!projectId&&(kind==='pull-request'||kind==='linked-pull-requests'))return <>{kind==='linked-pull-requests'?<div className="linked-pr-empty-state"><GitPullRequest size={20} aria-hidden="true"/><strong>Connect GitHub</strong><p>Sign in to see pull requests linked to this project.</p><GitHubSignIn active={active} timeFormat={prefs.timeFormat}/></div>:<GitHubSignIn active={active} timeFormat={prefs.timeFormat}/>}<div className="surface-prerequisite"><ConnectFolderNotice onConnect={onConnect} connectable={connectable}/></div></>;
 if(!projectId)return <p className="panel-note">Connect a project to use {panelLabels[kind].toLowerCase()}.</p>;
 const base='/api/projects/'+encodeURIComponent(projectId),query=new URLSearchParams(threadId?{threadId}:{});
 if(kind==='files')return <FilesBody base={base} query={query} active={active} fallback={filesFallback} preferences={prefs} reveal={fileReveal&&fileReveal.panelId===(panelId??'sidebar')?fileReveal:null} onRevealHandled={onFileRevealHandled} onOpenTerminalIn={onOpenTerminalInDirectory?(dir)=>onOpenTerminalInDirectory(projectId,threadId,dir):undefined}/>;
 if(kind==='diff')return <ChangesBody key={base+'?'+query} base={base} query={query} active={active} recorded={recordedDiff} fallback={prerequisite} preferences={prefs} onConnect={onConnect} connectable={connectable} runActive={isRunActive(thread)}/>;
 if(kind==='terminal')return <TerminalBody key={projectId+':'+threadId+':'+binding.terminalId} projectId={projectId} threadId={threadId} terminalId={binding.terminalId} active={active} excerptComposer={excerptComposer} openAnother={onOpenTool?()=>onOpenTool('terminal'):undefined} onConnect={onConnect} connectable={connectable} attachOnly={binding.terminalAttachOnly===true}/>;
 if(kind==='pull-request'||kind==='linked-pull-requests'){const journalKey='pr-panel:'+JSON.stringify(['local',projectId,threadId??null,kind,panelId??'sidebar']);return <PullRequestsBody key={journalKey} journalKey={journalKey} base={base} projectId={projectId} query={query} active={active} threadId={threadId} linked={kind==='linked-pull-requests'} reviewRequest={kind==='linked-pull-requests'&&reviewRequest&&reviewRequest.threadId===threadId&&reviewRequest.projectId===projectId&&reviewRequest.panelId===(panelId??'sidebar')?reviewRequest:undefined} onReviewHandled={onReviewHandled} onConnect={onConnect} connectable={connectable} timeFormat={prefs.timeFormat}/>;}
 return <p className="panel-note">Select this surface from the workspace.</p>;
}
function ArtifactSurface({binding,snapshot,refresh,active}:{binding:PanelBinding;snapshot:Snapshot;refresh:()=>Promise<void>;active:boolean}){
 const[systemDark,setSystemDark]=useState(()=>matchMedia('(prefers-color-scheme: dark)').matches);
 useEffect(()=>{const query=matchMedia('(prefers-color-scheme: dark)'),change=()=>setSystemDark(query.matches);query.addEventListener('change',change);return()=>query.removeEventListener('change',change);},[]);
 const artifact=snapshot.artifacts.find(item=>item.id===binding.artifactId&&item.threadId===binding.threadId&&item.lifecycle==='active');
 if(!artifact)return <p className="panel-note">This artifact is no longer available in its owning conversation.</p>;
 const theme=snapshot.settings.theme==='system'?(systemDark?'dark':'light'):snapshot.settings.theme;
 return <SurfaceBoundary resetKey={`${artifact.id}:${artifact.revision}`} label="artifact"><Artifact embedded artifact={artifact} snapshot={snapshot} theme={theme} refresh={refresh} active={active}/></SurfaceBoundary>;
}
function NavigationSurface({snapshot,selectedId,select}:{snapshot:Snapshot;selectedId?:string;select?: (id:string)=>void|Promise<void>}){
 const[error,setError]=useState('');return <nav className="live-navigation" aria-label="Conversation navigation">{error&&<p role="status" className="error-text">{error}</p>}{snapshot.threads.filter(thread=>thread.kind!=='delegate').toSorted((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(thread=><button key={thread.id} disabled={!select} aria-current={thread.id===selectedId?'page':undefined} onClick={()=>{if(select)void Promise.resolve(select(thread.id)).catch(reason=>setError(message(reason)));}}><small>{thread.projectName||'Personal'} · {thread.status}</small><strong>{displayThreadTitle(thread)}</strong></button>)}</nav>;
}
const gitHead=z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),gitRevision=Sha256HexCaseInsensitive;
const prActionSchema=workspaceActionEnvelopeSchema.extend({type:z.enum(['create-pr','review-pr'])});
const prPendingSchema=z.object({owner:z.string().max(2048),command:prActionSchema}).refine(value=>workspaceActionPayloadSchemas[value.command.type].safeParse(value.command.payload).success);
const prJournalSchema=z.object({version:z.literal(1),draft:z.boolean(),title:z.string().max(200),body:z.string().max(64000),baseBranch:z.string().max(151),push:z.boolean(),link:z.string().max(32),basis:z.object({head:gitHead,revision:gitRevision,branch:z.string().max(200),files:z.number().int().nonnegative()}).nullable(),selected:z.number().int().positive().nullable(),comments:z.record(z.string().regex(/^[1-9]\d*$/),z.object({head:gitHead,revision:gitRevision,body:z.string().max(64000)})),pending:prPendingSchema.optional()});
type PRJournal=z.infer<typeof prJournalSchema>;
const emptyPRJournal:PRJournal={version:1,draft:false,title:'',body:'',baseBranch:'main',push:false,link:'',basis:null,selected:null,comments:{}};
interface PRDetails {item:{number:number;title:string;headRefOid:string;state:string;files:{path:string;additions:number;deletions:number}[];statusCheckRollup:unknown[]};head:string;revision:string;canReview:boolean;checkObservation?:{headOid:string;observedAt:string;state:string;checks:{name:string;status:string}[];stale:boolean;attempt:number;nextEligibleAt:string}}
const checkLabel:Record<string,string>={SUCCESS:'Passed',FAILURE:'Failed',TIMED_OUT:'Timed out',CANCELLED:'Cancelled',SKIPPED:'Skipped',NEUTRAL:'Neutral',ACTION_REQUIRED:'Needs action',IN_PROGRESS:'Running',QUEUED:'Queued',WAITING:'Waiting',PENDING:'Pending'};
const titleCase=(value:string)=>value?value.charAt(0)+value.slice(1).toLowerCase().replace(/_/g,' '):value;
export type CheckRow={name:string;state:'pass'|'fail'|'pending'|'skipped';label:string;detailsUrl?:string};
export const checkRows=(rollup:unknown):CheckRow[]=>Array.isArray(rollup)?rollup.map(check=>{const entry=check as {name?:string;workflowName?:string;context?:string;status?:string;conclusion?:string;state?:string;detailsUrl?:string;targetUrl?:string};const context=!entry.status&&entry.state?entry.state.toUpperCase():'';const state:CheckRow['state']=entry.status==='COMPLETED'?(entry.conclusion==='SUCCESS'?'pass':entry.conclusion==='NEUTRAL'||entry.conclusion==='SKIPPED'?'skipped':'fail'):entry.status?'pending':context?(context==='SUCCESS'?'pass':context==='FAILURE'||context==='ERROR'?'fail':'pending'):'pending';return {name:entry.name??entry.workflowName??entry.context??'Check',state,label:entry.status?entry.status==='COMPLETED'?checkLabel[entry.conclusion??'']??entry.conclusion??'Completed':checkLabel[entry.status??'']??entry.status??'Pending':context?titleCase(context):'Pending',detailsUrl:entry.detailsUrl??entry.targetUrl};}):[];
export const checkSummary=(checks:CheckRow[])=>([['fail','failed'],['pending','running'],['pass','passed'],['skipped','skipped']] as const).flatMap(([state,word])=>{const count=checks.filter(check=>check.state===state).length;return count?[`${count} ${word}`]:[];}).join(' · ');
export const validateLinkNumber=(raw:string):number|null=>{const trimmed=raw.trim();if(!/^\d{1,10}$/.test(trimmed))return null;const n=Number(trimmed);return n>=1&&n<=2147483647?n:null;};
export function PullRequestsBody({base,projectId,query,active,threadId,journalKey,linked,reviewRequest,onReviewHandled,onConnect,connectable=true,timeFormat}:{base:string;projectId?:string;query:URLSearchParams;active:boolean;threadId?:string;journalKey:string;linked:boolean;reviewRequest?:ReviewRequest;onReviewHandled?:(id:number)=>void;onConnect?:()=>void;connectable?:boolean;timeFormat:TimeFormat}){
 const listQuery=new URLSearchParams(query);if(linked)listQuery.set('linked','1');
 const{value,error,errorCode,load,setError}=useProjectRequest(base+'/pull-requests?'+listQuery,active,projectPullRequestListResponseSchema),git=useProjectRequest<GitStatus>(base+'/git?'+query,active);
 const[secretScanRefusal,setSecretScanRefusal]=useState<{scan:SecretCheckScan;payload:Record<string,unknown>}|null>(null),composerInsert=useComposerInsert(threadId);
 const runCreatePr=async(payload:Record<string,unknown>)=>{try{await action('create-pr',payload);await refresh();}catch(cause){
  const details=(cause as {details?:{scanId?:string|null;result?:SecretScanResult}})?.details,code=(cause as {code?:string})?.code;
  if((code==='SECRET_DETECTED'||code==='SECRET_SCAN_FAILED')&&details?.result&&payload.push===true){setSecretScanRefusal({scan:{scanId:details.scanId??null,result:details.result},payload});return;}
  throw cause;}};

 const[saved,setSaved]=useState<PRJournal>(emptyPRJournal),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[details,setDetails]=useState<PRDetails|null>(null),[detailReload,setDetailReload]=useState(0),[recovery,setRecovery]=useState(0),[,setDraftFocusSettled]=useState(0);
 const[linkError,setLinkError]=useState(''),[linkConfirmed,setLinkConfirmed]=useState<number|null>(null);
 const latest=useRef(saved),hydrated=useRef(false),mounted=useRef(true),pendingAction=useRef(false),refreshRequested=useRef(false);
 const reasonId=useId();
 const owner=JSON.stringify([base,threadId??null]);
 const accept=useCallback((raw:unknown)=>{const result=prJournalSchema.safeParse(raw);if(!result.success||result.data.pending&&(result.data.pending.owner!==owner||result.data.pending.command.threadId!==threadId)){hydrated.current=false;setReady(false);setError('The saved pull request draft could not be read in this workspace. Keep this panel open and retry before editing.');return false;}latest.current=result.data;setSaved(result.data);return true;},[setError,owner,threadId]);
 useEffect(()=>{let current=true;mounted.current=true;const unsubscribe=journalSubscribe(journalKey,accept);void journalRead(journalKey).then(raw=>{if(!current)return;const valid=accept(raw??emptyPRJournal);hydrated.current=valid;setReady(valid);}).catch(reason=>{if(current)setError('Pull request draft recovery failed: '+message(reason));});return()=>{current=false;mounted.current=false;hydrated.current=false;unsubscribe();};},[journalKey,accept,setError,recovery]);
 const update=(patch:Partial<PRJournal>)=>{if(!hydrated.current)return;const parsed=prJournalSchema.safeParse({...latest.current,...patch});if(!parsed.success){setError('The draft contains an unsupported value or text that is too long.');return;}const next=parsed.data;latest.current=next;setSaved(next);void journalWrite(journalKey,next).catch(reason=>{if(mounted.current)setError(message(reason));});};
 useDesktopCloseGuard('pr-editor:'+journalKey,async()=>{if(!hydrated.current)throw Error('Recover the pull request draft before moving this panel.');if(pendingAction.current)throw Error('Wait for the pull request action to finish before moving this panel.');await journalFlush();if(pendingAction.current)throw Error('Wait for the pull request action to finish before moving this panel.');});
 useEffect(()=>{if(!active||!ready||!reviewRequest||!value||value.repo.toLowerCase()!==reviewRequest.repo.toLowerCase())return;update({selected:reviewRequest.number});onReviewHandled?.(reviewRequest.id);},[active,ready,reviewRequest,value,onReviewHandled]);
 const queryKey=query.toString();
 useEffect(()=>{setDetails(null);if(!active||!ready||reviewRequest||saved.selected===null)return;const manualRefresh=refreshRequested.current;refreshRequested.current=false;const controller=new AbortController();void get<PRDetails>(base+'/pull-requests/'+saved.selected+'?'+queryKey+(manualRefresh?'&refresh=1':''),controller.signal).then(next=>{if(!controller.signal.aborted)setDetails(next);}).catch(reason=>{if(!controller.signal.aborted)setError(message(reason));});return()=>controller.abort();},[base,queryKey,active,ready,saved.selected,detailReload,setError,reviewRequest]);
 useEffect(()=>{if(linkConfirmed===null)return;const timer=setTimeout(()=>setLinkConfirmed(null),5000);return()=>clearTimeout(timer);},[linkConfirmed]);
 const finishPending=async(intent:z.infer<typeof prPendingSchema>,accepted:boolean)=>{
  const current=latest.current;if(!mounted.current||current.pending?.command.id!==intent.command.id)return;
  const generation=journalGeneration(journalKey),next={...current,pending:undefined},{type,payload}=intent.command;
  if(accepted&&type==='create-pr'&&current.basis?.head===payload.head&&current.basis.revision===payload.revision&&current.title===payload.title&&current.body===(payload.body??'')&&current.baseBranch===(payload.base??'main')&&current.push===(payload.push===true))next.draft=false;
  if(accepted&&type==='review-pr'){const key=String(payload.number),comment=current.comments[key];if(comment&&comment.head===payload.head&&comment.revision===payload.revision&&comment.body===payload.body)next.comments={...current.comments,[key]:{...comment,body:''}};}
  if(!await journalCompareAndSwap(journalKey,generation,next))throw Error('The draft changed while its result was being recovered. Retry the original request.');
 };
 const sendPending=async(intent:z.infer<typeof prPendingSchema>)=>{
  if(intent.owner!==owner||intent.command.threadId!==threadId)throw Error('This request belongs to another workspace. Reopen its original panel to recover it.');
  const current=()=>mounted.current&&hydrated.current&&latest.current.pending?.owner===owner&&latest.current.pending.command.id===intent.command.id;
  try{
   await journalFlush();const receipt=await post<{commandId:string;result:unknown}>(base+'/actions',intent.command,current);
   if(receipt?.commandId!==intent.command.id)throw Error('The original request was not acknowledged. Retry it before sending another.');
   if(intent.command.type==='create-pr'){const result=createdPullRequestResultSchema.parse(receipt.result),payload=intent.command.payload;if(result.head!==payload.head||result.revision!==payload.revision||payload.repo!==undefined&&result.repo!==payload.repo)throw Error('The created pull request did not match the original request.');}
   else z.object({operationId:z.literal(intent.command.id),operation:z.literal('review-pr'),state:z.literal('confirmed')}).parse(receipt.result);
   if(current())await finishPending(intent,true);
  }catch(reason){
   if(!current())return;
   const details=reason instanceof ApiError?reason.details as {state?:unknown;operationId?:unknown}|undefined:undefined;
   if(details?.state==='not-applied'&&details.operationId===intent.command.id)await finishPending(intent,false);
   throw reason;
  }
 };
 const action=async(type:string,payload:Record<string,unknown>={})=>{
  if(latest.current.pending)throw Error('Recover the previous pull request action before starting another.');
  if(type!=='create-pr'&&type!=='review-pr')return post<unknown>(base+'/actions',{id:crypto.randomUUID(),type,payload,...(threadId?{threadId}:{})});
  const command=prActionSchema.parse({id:crypto.randomUUID(),type,payload:{...payload,repo:value?.repo},...(threadId?{threadId}:{})});workspaceActionPayloadSchemas[type].parse(command.payload);
  const intent={owner,command};if(!await journalCompareAndSwap(journalKey,journalGeneration(journalKey),{...latest.current,pending:intent}))throw Error('The saved draft changed before this request started. Review it and try again.');
  await sendPending(intent);
 };
 const perform=async(work:()=>Promise<void>)=>{if(pendingAction.current)return;pendingAction.current=true;setBusy(true);setError('');try{await work();}catch(reason){if(mounted.current)setError(message(reason));}finally{pendingAction.current=false;if(mounted.current)setBusy(false);}};
 // Pull-request form focus ownership (issue #3976): activation nonces keep
 // stale completions from stealing focus, and no transition may strand focus
 // on document.body.
 const draftTrigger=useRef<HTMLButtonElement|null>(null),draftTitleInput=useRef<HTMLInputElement|null>(null),draftSubmit=useRef<HTMLButtonElement|null>(null);
 const draftNonce=useRef(0),draftFocusPending=useRef<{nonce:number;triggerFocused:boolean;settled:boolean}|null>(null),draftSubmitFocusPending=useRef<'submit'|'trigger'|null>(null);
 useLayoutEffect(()=>{
  const pending=draftFocusPending.current;
  if(!pending||pending.nonce!==draftNonce.current||!pending.settled||busy)return;
  if(!latest.current.draft){
   draftFocusPending.current=null;
   if(!pending.triggerFocused)return;
   const active=document.activeElement;
   // A user who deliberately moved focus elsewhere during preparation keeps it.
   if(active&&active!==document.body&&active!==draftTrigger.current)return;
   draftTrigger.current?.focus({preventScroll:true});
   return;
  }
  if(!saved.draft||!draftTitleInput.current)return;
  draftFocusPending.current=null;
  const active=document.activeElement;
  // A user who deliberately moved focus elsewhere during preparation keeps it.
  if(active&&active!==document.body&&active!==draftTrigger.current)return;
  const form=rootOf(draftTrigger.current)?.querySelector<HTMLElement>('.pr-draft-form');
  form?.scrollIntoView({block:'nearest'});
  draftTitleInput.current.focus({preventScroll:true});
 });
 useLayoutEffect(()=>{
  const target=draftSubmitFocusPending.current;
  if(!target||busy)return;
  if(secretScanRefusal){draftSubmitFocusPending.current=null;return;}
  if(target==='trigger'){
   if(saved.draft)return;
   draftSubmitFocusPending.current=null;
   draftTrigger.current?.focus({preventScroll:true});
   return;
  }
  if(!saved.draft||Boolean(latest.current.pending)){draftSubmitFocusPending.current=null;return;}
  if(Boolean(saved.pending))return;
  draftSubmitFocusPending.current=null;
  const now=document.activeElement;
  if((!now||now===document.body)&&draftSubmit.current&&!draftSubmit.current.disabled)draftSubmit.current.focus({preventScroll:true});
 });
 const rootOf=(el:HTMLElement|null)=>el?.closest('.live-pull-requests')??null;
 const refresh=async()=>{refreshRequested.current=true;await Promise.all([load(),git.load()]);if(mounted.current)setDetailReload(value=>value+1);};
 const verify=async(expected:{head:string;revision:string})=>{const current=await get<GitStatus>(base+'/git?'+query);if(!mounted.current)throw Error('This panel moved before the action started. Review it in its current window.');if(current.gitWrite!==true)throw Error('GitHub writes require an application-managed writable working copy.');if(current.head!==expected.head||current.revision!==expected.revision)throw Error('The reviewed working copy changed. Refresh and review the current revision.');return current;};
 const currentDetails=!reviewRequest&&details?.item.number===saved.selected?details:null,canWrite=git.value?.gitWrite===true;
 const ciFix=useCiFixEnabled(active),ciFailures=useCiFailureReport(base,query,currentDetails?.item.number??null);
 const review=currentDetails?(saved.comments[String(currentDetails.item.number)]??{head:currentDetails.item.headRefOid,revision:currentDetails.revision,body:''}):null;
 const reviewMatches=!!currentDetails&&!!review&&review.head===currentDetails.item.headRefOid&&review.head===currentDetails.head&&review.revision===currentDetails.revision;
 const prStale=!!currentDetails&&currentDetails.head!==currentDetails.item.headRefOid,checks=currentDetails?checkRows(currentDetails.item.statusCheckRollup):[],observation=currentDetails?.checkObservation,observationStale=!!observation&&(observation.stale||observation.headOid!==currentDetails?.item.headRefOid);
 const createMatches=!!saved.basis&&!!git.value&&saved.basis.head===git.value.head&&saved.basis.revision===git.value.revision&&saved.basis.files===0&&git.value.files.length===0;
 const select=(number:number)=>{if(!hydrated.current)return;if(reviewRequest)onReviewHandled?.(reviewRequest.id);const same=latest.current.selected===number;update({selected:number});if(same)setDetailReload(value=>value+1);};
 if(errorCode==='PROJECT_NOT_CONNECTED'||git.errorCode==='PROJECT_NOT_CONNECTED')return <><GitHubSignIn active={active} onAuthenticated={refresh} timeFormat={timeFormat}/><div className="surface-prerequisite"><ConnectFolderNotice onConnect={onConnect} connectable={connectable}/></div></>;
 const draftDisabled=busy||!ready||!canWrite||Boolean(saved.pending),draftReason=!canWrite?'Sign in to GitHub to draft PRs':saved.pending?'Confirm the previous request before drafting.':busy||!ready?'Pull requests are still loading.':undefined;
 const linkDisabled=busy||!ready||!saved.link||Boolean(saved.pending),linkReason=saved.pending?'Confirm the previous request before linking.':busy||!ready?'Pull requests are still loading.':!saved.link?'Enter a pull request number to link.':undefined;
 return <div className="live-pull-requests"><div className="panel-toolbar"><strong>{linked?'Linked pull requests':'Pull requests'}</strong><button disabled={busy} onClick={()=>void refresh()}>Refresh</button><button disabled={draftDisabled} title={draftDisabled?draftReason:undefined} aria-describedby={draftDisabled&&draftReason?reasonId+'-draft':undefined} onClick={event=>{const nonce=++draftNonce.current,triggerFocused=document.activeElement===event.currentTarget;draftFocusPending.current={nonce,triggerFocused,settled:false};void perform(async()=>{const status=await get<GitStatus>(base+'/git?'+query);if(!mounted.current)return;if(status.gitWrite!==true)throw Error('GitHub writes require an application-managed writable working copy.');update({draft:true,basis:{head:status.head,revision:status.revision,branch:status.branch,files:status.files.length}});}).then(()=>{if(nonce!==draftNonce.current)return;const pending=draftFocusPending.current;if(pending?.nonce===nonce){draftFocusPending.current={...pending,settled:true};setDraftFocusSettled(nonce);}});}} ref={draftTrigger}>New draft PR</button>{draftDisabled&&draftReason&&<span id={reasonId+'-draft'} className="sr-only">{draftReason}</span>}</div>
  {linked?<p className="panel-note">Pull requests linked to this conversation for review.</p>:<p className="panel-note">All open pull requests in this project’s repository.</p>}
  {reviewRequest&&value&&value.repo.toLowerCase()!==reviewRequest.repo.toLowerCase()&&<p role="status" className="error-text">The requested pull request belongs to a different repository.</p>}{(error||git.error)&&<p className="error-text" role="status">{error||git.error}</p>}{!ready&&<p className="panel-note">Recovering the saved pull request draft. Editing is disabled until recovery succeeds. <button onClick={()=>setRecovery(value=>value+1)}>Retry draft recovery</button></p>}{value&&<p className="panel-note">{value.repo}</p>}{git.value&&!canWrite&&<p className="panel-note">This copy is read-only. You can view and link pull requests here, but not create or review them.</p>}
  {saved.pending&&<p className="panel-note" role="status">The previous request has not been confirmed. Recover its result before sending another. <button disabled={busy||!ready} onClick={()=>void perform(async()=>{await sendPending(saved.pending!);await refresh();})}>Retry original PR action</button></p>}
  <GitHubSignIn active={active} onAuthenticated={refresh} timeFormat={timeFormat}/>
  <form className="pr-link-form" onSubmit={event=>{event.preventDefault();if(!hydrated.current||!latest.current.link)return;const n=validateLinkNumber(latest.current.link);if(n===null){setLinkError('Enter a pull request number, for example 12.');return;}setLinkError('');const captured=latest.current,generation=journalGeneration(journalKey);void perform(async()=>{await action('link-pr',{number:n});await journalCompareAndSwap(journalKey,generation,{...captured,link:''});await load();if(mounted.current)setLinkConfirmed(n);});}}><label>Link a pull request by number<input type="number" min="1" required placeholder="e.g. 12" disabled={!ready} aria-invalid={linkError?true:undefined} aria-describedby={[linkDisabled&&linkReason?reasonId+"-link":null,linkError?"pr-link-error":null].filter(Boolean).join(" ")||undefined} value={saved.link} onChange={event=>{update({link:event.target.value});if(linkError&&validateLinkNumber(event.target.value)!==null)setLinkError('');}} onBlur={event=>{if(event.currentTarget.validity.badInput||(saved.link.trim()&&validateLinkNumber(saved.link)===null))setLinkError('Enter a pull request number, for example 12.');}}/></label><button disabled={linkDisabled} title={linkDisabled?linkReason:undefined} aria-describedby={linkDisabled&&linkReason?reasonId+'-link':undefined}>Link</button>{linkDisabled&&linkReason&&<span id={reasonId+'-link'} className="sr-only">{linkReason}</span>}</form>
  {linkError&&<p id="pr-link-error" className="error-text" role="alert">{linkError}</p>}{linkConfirmed!==null&&<p className="panel-note" role="status">{`Linked pull request #${linkConfirmed}.`}</p>}
  {value&&(value.items.length?<ul className="live-change-list">{value.items.map(item=><li key={item.number} data-selected={saved.selected===item.number?'true':undefined}><button disabled={!ready} aria-current={saved.selected===item.number?'true':undefined} onClick={()=>select(item.number)}>#{item.number} {item.title}</button><small className="pr-state" data-state={linked?'saved':item.state.toLowerCase()}>{linked?'Saved link':titleCase(item.state)}</small><a href={item.url} target="_blank" rel="noreferrer" aria-label={`Open #${item.number} on GitHub`}>View on GitHub</a></li>)}</ul>:<p className="panel-note">{linked?'No pull requests are linked to this conversation yet. Link one below.':'No open pull requests.'}</p>)}
  {saved.draft&&saved.basis&&<form className="pr-draft-form" onSubmit={event=>{event.preventDefault();if(!ready||!canWrite||!createMatches)return;const captured=latest.current;void perform(async()=>{const status=await verify(captured.basis!);if(status.files.length)throw Error('Commit the reviewed changes before creating the pull request.');await runCreatePr({title:captured.title,body:captured.body,base:captured.baseBranch,push:captured.push,head:captured.basis!.head,revision:captured.basis!.revision});}).then(()=>{draftSubmitFocusPending.current=latest.current.draft?'submit':'trigger';setDraftFocusSettled(value=>value+1);});}}><strong>Create draft pull request</strong><p className="panel-note">{saved.basis.branch} · {saved.basis.head.slice(0,10)}{saved.basis.files?' · Commit current changes first':''}</p>{!createMatches&&<p className="panel-note">This draft keeps its reviewed revision. Open New draft PR to review the current working copy before submitting.</p>}<label>Title<input ref={draftTitleInput} required maxLength={200} disabled={!ready} value={saved.title} onChange={event=>update({title:event.target.value})}/></label><label>Base branch<input required maxLength={151} disabled={!ready} value={saved.baseBranch} onChange={event=>update({baseBranch:event.target.value})}/></label><label>Description<textarea maxLength={64000} disabled={!ready} value={saved.body} onChange={event=>update({body:event.target.value})}/></label><label><input type="checkbox" checked={saved.push} disabled={!ready||!canWrite} onChange={event=>update({push:event.target.checked})}/>Push this reviewed branch to GitHub</label><div><button ref={draftSubmit} disabled={busy||!ready||!canWrite||!createMatches||Boolean(saved.pending)}>Create draft PR</button><button type="button" onClick={()=>{update({draft:false});draftNonce.current+=1;draftFocusPending.current=null;draftSubmitFocusPending.current='trigger';setDraftFocusSettled(value=>value+1);}}>Cancel</button></div></form>}
  {currentDetails&&review&&<section className="pr-review"><header className="pr-review-head"><strong>#{currentDetails.item.number} {currentDetails.item.title}</strong><small title={`Latest commit ${currentDetails.item.headRefOid}`}><span className="pr-state" data-state={currentDetails.item.state.toLowerCase()}>{titleCase(currentDetails.item.state)}</span>{currentDetails.item.files.length>0&&` · ${currentDetails.item.files.length} file${currentDetails.item.files.length===1?'':'s'} changed`}</small></header>{currentDetails.item.files.length>0&&<ul className="pr-review-files">{currentDetails.item.files.map(file=><li key={file.path}><span>{file.path}</span><small><span className="pr-add">+{file.additions}</span> <span className="pr-del">−{file.deletions}</span></small></li>)}</ul>}<div className="pr-checks" aria-label="Checks">
   <div className="pr-checks-head"><strong>Checks</strong>{checks.length>0&&<small>{checkSummary(checks)}</small>}{observation&&<small title={`Observed head ${observation.headOid}`}>{observationStale?'Stale source observation':'Source observation'} · {new Date(observation.observedAt).toLocaleString()} · tested {observation.headOid.slice(0,10)}{observation.attempt?` · retry ${observation.attempt}`:''}{observationStale?` · next provider retry ${new Date(observation.nextEligibleAt).toLocaleTimeString()}`:''}</small>}{ciFix&&<CiFixSection hasFailed={checks.some(check=>check.state==='fail')} threadId={threadId} prStale={prStale} staleText={checks.length>0?'These checks ran on the pull request’s latest version. Your local copy is on a different version, so your files may not match what was checked.':'Your local copy is on a different version of this pull request.'} failures={ciFailures}/>}</div>{prStale&&<p className="pr-checks-stale" title={`Pull request: ${currentDetails.item.headRefOid}
Your copy: ${currentDetails.head}`}>{checks.length>0?'These checks ran on the pull request’s latest version. Your local copy is on a different version, so your files may not match what was checked.':'Your local copy is on a different version of this pull request.'}</p>}
   {checks.length>0?<ul className="pr-check-list">{checks.map((check,index)=><li key={index} data-state={check.state}><span>{check.name}</span><small>{check.label}</small>{ciFix&&<CiCheckLogDisclosure checkName={check.name} checkState={check.state} detailsUrl={check.detailsUrl} repo={value?.repo??''} failures={ciFailures}/>}</li>)}</ul>:<p className="panel-note">No checks have reported for this pull request’s latest version yet.</p>}
  </div><div className="pr-compose"><strong>Your review</strong>{prStale?<p className="pr-compose-note">To send a review, switch your local copy to this pull request’s latest version, then press Refresh.</p>:!currentDetails.canReview?<p className="pr-compose-note">To send a review, open an editable local copy at this pull request’s latest version.</p>:!reviewMatches?<p className="pr-compose-note">This comment was started on an earlier version of the pull request. <button disabled={!canWrite||busy} onClick={()=>update({comments:{...saved.comments,[currentDetails.item.number]:{...review,head:currentDetails.item.headRefOid,revision:currentDetails.revision}}})}>Move it to the latest version</button></p>:!canWrite&&<p className="pr-compose-note">This copy is read-only, so reviews can’t be sent from here.</p>}<label>Review comment<textarea maxLength={64000} disabled={!ready} value={review.body} onChange={event=>update({comments:{...latest.current.comments,[currentDetails.item.number]:{...review,body:event.target.value}}})}/></label><div className="panel-toolbar">{(['COMMENT','APPROVE','REQUEST_CHANGES'] as const).map(event=><button key={event} disabled={busy||!ready||!canWrite||!currentDetails.canReview||!reviewMatches||Boolean(saved.pending)} onClick={()=>{if(!ready||!canWrite||!currentDetails.canReview||!reviewMatches)return;const comment={...review};void perform(async()=>{await verify(comment);await action('review-pr',{number:currentDetails.item.number,event,body:comment.body,head:comment.head,revision:comment.revision});await refresh();});}}>{event==='COMMENT'?'Comment':event==='APPROVE'?'Approve':'Request changes'}</button>)}</div></div></section>}
{secretScanRefusal&&projectId&&<SecretCheckSheet
   open={true}
   onClose={()=>setSecretScanRefusal(null)}
   projectId={projectId}
   threadId={threadId??''}
   scope="push"
   action="push"
   initialScan={secretScanRefusal.scan}
   preflightInput={{head:String(secretScanRefusal.payload.head??'')}}
   onRetry={async secretApprovalId=>{await runCreatePr({...secretScanRefusal.payload,...(secretApprovalId?{secretApprovalId}:{})});setSecretScanRefusal(null);}}
   onAskAgent={composerInsert&&threadId&&composerInsert?text=>composerInsert.insert(text):undefined}
  />}
  </div>;
}
