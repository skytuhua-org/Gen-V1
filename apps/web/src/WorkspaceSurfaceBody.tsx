import {useId,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {SecretCheckSheet,type SecretCheckScan} from './SecretCheckSheet.tsx';
import {useComposerInsert} from './composer-insert.ts';
import type {SecretScanResult} from './secret-scan-api.ts';
import {displayThreadTitle} from './thread-title';
import {useCiFixEnabled,useCiFailureReport,CiCheckLogDisclosure,CiFixSection} from './CiFailurePanel';
import {ArrowDownToLine,ArrowUpFromLine,Archive,Check,ChevronLeft,Copy,Download,GitPullRequest,History,Loader2,MoreHorizontal,RefreshCw,RotateCcw,Trash2} from 'lucide-react';
import {requestPatch,decodePatch,patchFilename,savePatchBytes,skippedSummary} from './patch-export.ts';
import {isRunActive,type Snapshot} from '../../../packages/contracts/index.ts';
import type {PanelBinding,ProjectContext,WorkspacePanelKind} from '../../../packages/contracts/workspace.ts';
import {workspaceActionEnvelopeSchema,workspaceActionPayloadSchemas,createdPullRequestResultSchema} from '../../../packages/contracts/workspace-action-outcomes';
import {projectPullRequestListResponseSchema} from '../../../packages/contracts/workspace';
import type {GitFile,GitStatus} from '../../../packages/workspace/tools.ts';
import {ActionMenu,type ActionMenuItem} from '../../../packages/ui-shell/ActionMenu';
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
import {journalRead,journalWrite,journalSubscribe,journalFlush,journalGeneration,journalCompareAndSwap} from './journal.ts';
import {useDesktopCloseGuard} from './desktop-context.tsx';
import {GitHubSignIn} from './GitHubSignIn.tsx';
import {pullBlockedReason,useGitSync} from './RemoteSync.tsx';
import {CheckpointHistory,CheckpointHistoryUnavailable} from './FileCheckpoints';
import {splitDiffLines} from './diff-line-kind';
import {GitHistory} from './GitHistory';
import {createHttpCheckpointAdapter,disabledCheckpointAdapter,type CheckpointOwner} from './file-checkpoint-api';
import type {TerminalExcerptComposer} from './TerminalBody';
import {TerminalBody} from './TerminalBody.tsx';
import './workspace-tools.css';
import {ProjectFiles} from './files/ProjectFiles';
import type {FileRevealRequest} from './files/file-reveal';
import {StashPanel} from './StashPanel.tsx';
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
export function extractFileDiff(unified:string,path:string,oldPath?:string):string{
 if(!unified?.trim())return '';
 const chunks=unified.split(/(?=^diff --git )/m).filter(chunk=>chunk.trim().length>0);
 if(!chunks.some(chunk=>chunk.startsWith('diff --git ')))return unified;
 const candidates=[path,oldPath].filter((value):value is string=>Boolean(value));
 const matches=(chunk:string)=>{
  const lines=chunk.split(/\r?\n/);
  const header=lines[0]??'';
  for(const candidate of candidates){
   if(header.endsWith(` b/${candidate}`)||header.endsWith(` "b/${candidate}"`)||header.includes(` a/${candidate} `) || header.includes(`"a/${candidate}" `))return true;
  }
  for(const line of lines.slice(1,8)){
   for(const candidate of candidates){
    if(line===`+++ b/${candidate}`||line===`+++ "b/${candidate}"`||line===`--- a/${candidate}`||line===`--- "a/${candidate}"`)return true;
   }
  }
  return false;
 };
 return chunks.filter(matches).join('');
}
export interface DiffBodyProps {
 base:string;
 projectId:string;
 query:URLSearchParams;
 active:boolean;
 fallback:ReactNode;
 preferences:UiPreferences;
 runActive?:boolean;
 checkpointsAvailable?:boolean;
 onOpenHistory?:()=>void;
 onOpenCheckpoints?:()=>void;
 onOpenTool?:(kind:WorkspacePanelKind)=>void|Promise<void>;
}
export function DiffBody({base,projectId,query,active,fallback,preferences,runActive,checkpointsAvailable,onOpenHistory,onOpenCheckpoints,onOpenTool}:DiffBodyProps){
 const{value,error,errorCode,load,setError}=useProjectRequest<GitStatus>(base+'/git?'+query,active);
 const threadId=query.get('threadId')??undefined;
 const[pending,setPending]=useState(false),[syncTick,setSyncTick]=useState(0),[pushNote,setPushNote]=useState('');
 const[selectedPath,setSelectedPath]=useState<string|null>(null);
 const[commitMessage,setCommitMessage]=useState(''),[commitPending,setCommitPending]=useState(false),[commitError,setCommitError]=useState(''),[justCommitted,setJustCommitted]=useState(false);
 const[secretScanRefusal,setSecretScanRefusal]=useState<{scan:SecretCheckScan;payload:Record<string,unknown>}|null>(null);
 const composerInsert=useComposerInsert(threadId);
 const[moreOpen,setMoreOpen]=useState(false),moreTrigger=useRef<HTMLButtonElement>(null);
 const[stashOpen,setStashOpen]=useState(false),[stashRefresh,setStashRefresh]=useState(0);
 const[undoOpen,setUndoOpen]=useState(false),[undoState,setUndoState]=useState<{loading:boolean;info:ProjectContext['undo']|null;error:string}>({loading:false,info:null,error:''}),[undoPending,setUndoPending]=useState(false);
 const[patchBusy,setPatchBusy]=useState<string|null>(null);
 const patchRef=useRef<{controller:AbortController;timer:ReturnType<typeof setTimeout>|null}|null>(null);
 useEffect(()=>()=>{patchRef.current?.controller.abort();if(patchRef.current?.timer)clearTimeout(patchRef.current.timer);},[]);
 useEffect(()=>{patchRef.current?.controller.abort();patchRef.current=null;setPatchBusy(null);},[value?.revision]);
 const gitSync=useGitSync({base,query,active:active&&value?.gitWrite===true,tick:syncTick,onChanged:load});
 const files=value?.files??[];
 useEffect(()=>{
  if(!value)return;
  if(selectedPath&&files.some(file=>file.path===selectedPath))return;
  setSelectedPath(files[0]?.path??null);
 },[value,files,selectedPath]);
 const selectedFile=files.find(file=>file.path===selectedPath)??null;
 const selectedScope:'staged'|'worktree'=selectedFile?.staged&&!(selectedFile.worktree!==' '&&selectedFile.worktree!=='?')?'staged':'worktree';
 const selectedDiff=useMemo(()=>{
  if(!value||!selectedFile)return '';
  if(selectedFile.binary||selectedFile.untracked)return '';
  if(selectedFile.staged&&selectedFile.worktree===' ')return extractFileDiff(value.stagedDiff,selectedFile.path,selectedFile.oldPath);
  const unstaged=extractFileDiff(value.diff,selectedFile.path,selectedFile.oldPath);
  return unstaged||extractFileDiff(value.stagedDiff,selectedFile.path,selectedFile.oldPath);
 },[value,selectedFile]);
 const lines=useMemo(()=>selectedDiff.trim()?splitDiffLines(selectedDiff):[],[selectedDiff]);
 const canWrite=value?.gitWrite===true;
 const canStash=canWrite&&runActive!==true&&!pending&&files.length>0;
 const refreshAll=()=>{void load();setSyncTick(tick=>tick+1);setStashRefresh(tick=>tick+1);};
 const apply=async(type:string,path:string)=>{
  if(!value||!canWrite||pending)return;
  setPending(true);setError('');
  try{
   await post(base+'/actions',{id:crypto.randomUUID(),type,payload:{paths:[path],revision:value.revision,expectedHead:value.head},...(threadId?{threadId}:{})});
   await load();
  }catch(cause){setError(message(cause));}
  finally{setPending(false);}
 };
 const runCommit=async(payload:Record<string,unknown>,secretApprovalId?:string)=>{
  if(!value||!canWrite||commitPending)return;
  const fullPayload=secretApprovalId?{...payload,secretApprovalId}:payload;
  setCommitPending(true);setCommitError('');setPushNote('');
  try{
   await post(base+'/actions',{id:crypto.randomUUID(),type:'commit',payload:fullPayload,...(threadId?{threadId}:{})});
   setCommitMessage('');setSecretScanRefusal(null);setJustCommitted(true);
   toast('Committed changes.',{tone:'success'});
   await load();
   setSyncTick(tick=>tick+1);
  }catch(cause){
   const code=(cause as {code?:string})?.code,details=(cause as {details?:{scanId?:string|null;result?:SecretScanResult}})?.details;
   if((code==='SECRET_DETECTED'||code==='SECRET_SCAN_FAILED')&&details?.result){
    setSecretScanRefusal({scan:{scanId:details.scanId??null,result:details.result},payload});
    return;
   }
   const text=message(cause);
   setCommitError(text);
   if(secretApprovalId)throw cause;
  }finally{setCommitPending(false);}
 };
 const[discarding,setDiscarding]=useState<GitFile|null>(null),[discardPending,setDiscardPending]=useState(false),[discardError,setDiscardError]=useState(''),[leaving,setLeaving]=useState(''),cancelRef=useRef<HTMLButtonElement|null>(null);
 const discardText=(file:GitFile)=>{
  if(file.oldPath)return{body:`Undo the rename: restore ${file.oldPath} and move ${file.path} to the Recycle Bin.`,confirm:'Move to Recycle Bin'};
  if(file.untracked||file.index==='A')return{body:'Move this new file to the Recycle Bin.',confirm:'Move to Recycle Bin'};
  return{body:`Restore this file to the last commit (${value?.head.slice(0,7)??''}). ${checkpointsAvailable?'A checkpoint of the current file is saved first; restore it from Restore a checkpoint.':"Your edits to it can't be undone."}`,confirm:'Discard changes'};
 };
 const discard=async(file:GitFile)=>{
  if(!value||discardPending)return;
  setDiscardPending(true);setDiscardError('');
  try{
   await post(base+'/actions',{id:crypto.randomUUID(),type:'discard',payload:{paths:[file.path],revision:value.revision,expectedHead:value.head},...(threadId?{threadId}:{})});
   setLeaving(file.path);setDiscarding(null);
   toast(file.untracked||file.index==='A'||file.oldPath?`Moved ${file.path} to the Recycle Bin.`:`Discarded changes to ${file.path}.`);
   await load();setLeaving('');
  }catch(cause){
   if(cause instanceof ApiError&&cause.code==='REVISION_CHANGED'){setDiscarding(null);setError(message(cause));void load();}
   else setDiscardError(message(cause));
  }finally{setDiscardPending(false);}
 };
 const openUndo=async()=>{
  setUndoOpen(true);setUndoState({loading:true,info:null,error:''});
  try{
   const ctx=await get<ProjectContext>(base+'/context?'+query);
   setUndoState({loading:false,info:ctx.undo??{eligible:false,reason:'No commit can be undone.'},error:''});
  }catch(cause){setUndoState({loading:false,info:null,error:message(cause)});}
 };
 const confirmUndo=async()=>{
  const info=undoState.info;
  if(!value||!info?.eligible||!info.head||undoPending)return;
  setUndoPending(true);setUndoState(current=>({...current,error:''}));
  try{
   const receipt=await post<{result?:{undo?:{message?:unknown};message?:unknown}}>(base+'/actions',{id:crypto.randomUUID(),type:'undo',payload:{expectedHead:info.head,revision:value.revision},...(threadId?{threadId}:{})});
   const restored=receipt?.result?.undo?.message??receipt?.result?.message;
   setUndoOpen(false);
   if(typeof restored==='string'&&restored)setCommitMessage(restored);
   toast('Commit undone. Changes are staged.');
   await load();setSyncTick(tick=>tick+1);
  }catch(cause){setUndoState(current=>({...current,error:message(cause)}));}
  finally{setUndoPending(false);}
 };
 const runPatch=async(purpose:'copy'|'save')=>{
  if(!value||patchBusy)return;
  const targetPath=selectedFile?.path;
  const key=purpose+':'+(targetPath??''),controller=new AbortController(),entry={controller,timer:null as ReturnType<typeof setTimeout>|null};
  patchRef.current=entry;
  entry.timer=setTimeout(()=>setPatchBusy(key),150);
  try{
   const patch=await requestPatch(base,{scope:selectedScope,purpose,revision:value.revision,path:targetPath,threadId},controller.signal);
   const bytes=await decodePatch(patch),summary=skippedSummary(patch.skipped);
   if(controller.signal.aborted)return;
   if(purpose==='copy'){
    if(!patch.bytes){toast('No changes in this view.',{tone:'error'});return;}
    await navigator.clipboard.writeText(new TextDecoder().decode(bytes));
    toast((targetPath?'File patch copied to the clipboard.':'Patch copied to the clipboard.')+(summary?' '+summary:''));
   }else{
    const name=patchFilename(undefined,value.branch,value.head,patch.scope,targetPath);
    if(await savePatchBytes(name,patch,bytes,threadId)==='saved')toast('Patch saved as '+name+(summary?' '+summary:''));
   }
  }catch(cause){
   if(controller.signal.aborted)return;
   if(cause instanceof ApiError&&cause.code==='STALE_REVISION'){toast('The changes list is stale. Refreshed — try again.',{tone:'error'});void load();return;}
   toast(message(cause),{tone:'error'});
  }finally{if(patchRef.current===entry){patchRef.current=null;setPatchBusy(null);}if(entry.timer)clearTimeout(entry.timer);}
 };
 const menuItems:ActionMenuItem[]=[
  {id:'stage',label:selectedFile?.staged?'Unstage selected':'Stage selected',icon:<Check size={14} aria-hidden="true"/>,disabled:!selectedFile||!canWrite||pending,title:!selectedFile?'Select a file first':!canWrite?'Git writes are disabled for this project':undefined,onSelect:()=>{if(selectedFile)void apply(selectedFile.staged?'unstage':'stage',selectedFile.path);}},
  {id:'discard',label:'Discard',icon:<Trash2 size={14} aria-hidden="true"/>,disabled:!selectedFile||!canWrite||pending||runActive===true,title:!selectedFile?'Select a file first':runActive?'Stop the run to discard files.':!canWrite?'Git writes are disabled for this project':undefined,onSelect:()=>{if(selectedFile){setDiscarding(selectedFile);setDiscardError('');}}},
  {id:'stash',label:'Stash',icon:<Archive size={14} aria-hidden="true"/>,disabled:!canStash,title:runActive===true?'Wait for the active run to finish before stashing.':!canWrite?'Stashing needs an application-managed writable working copy.':files.length===0?'No changes to stash.':undefined,onSelect:()=>setStashOpen(true)},
  {id:'undo',label:'Undo last commit',icon:<RotateCcw size={14} aria-hidden="true"/>,disabled:!canWrite||pending||runActive===true,title:!canWrite?'Git writes are disabled for this project':runActive?'Wait for the run to finish.':undefined,onSelect:()=>void openUndo()},
  ...(onOpenHistory?[{id:'history',label:'History',icon:<History size={14} aria-hidden="true"/>,onSelect:onOpenHistory}]:[]),
  ...(onOpenCheckpoints?[{id:'checkpoints',label:'Restore a checkpoint',icon:<History size={14} aria-hidden="true"/>,onSelect:onOpenCheckpoints}]:[]),
  {id:'copy-patch',label:'Copy patch',icon:<Copy size={14} aria-hidden="true"/>,disabled:!value||files.length===0||patchBusy!==null,title:files.length===0?'No changes to export.':undefined,onSelect:()=>void runPatch('copy')},
  {id:'save-patch',label:'Save patch',icon:<Download size={14} aria-hidden="true"/>,disabled:!value||files.length===0||patchBusy!==null,title:files.length===0?'No changes to export.':undefined,onSelect:()=>void runPatch('save')},
 ];
 if(errorCode==='PROJECT_NOT_CONNECTED')return fallback;
 const legacy=(value as (GitStatus&{mode?:string})|null)?.mode==='legacy';
 const sync=gitSync.sync;
 const showAhead=Boolean(sync&&!sync.blockers.includes('READ_ONLY')&&(sync.state==='ahead'||sync.state==='diverged'||sync.state==='no-upstream'));
 const showBehind=Boolean(sync&&!sync.blockers.includes('READ_ONLY')&&(sync.state==='behind'||sync.state==='diverged'));
 const pullable=Boolean(sync&&sync.state==='behind'&&!sync.blockers.length);
 const pullReason=sync?pullBlockedReason(sync.blockers):'';
 const showSyncBar=Boolean(canWrite&&(justCommitted||showAhead||showBehind||gitSync.error));
 const handlePush=()=>{
  if(onOpenTool){void Promise.resolve(onOpenTool('pull-request')).catch(cause=>setPushNote(message(cause)));}
  else setPushNote('Push runs through the Pull request panel on this host.');
 };
 return <div className={`live-review diff-colors-${preferences.diffColors}`}>
  <div className="panel-toolbar">
   <strong>Changes</strong>
   {value?.branch&&<span className="review-branch" title={value.branch}>{value.branch}</span>}
   <button ref={moreTrigger} type="button" className="quiet changes-more-trigger" aria-haspopup="menu" aria-expanded={moreOpen} aria-label="More changes actions" onClick={()=>setMoreOpen(open=>!open)}><MoreHorizontal size={15} aria-hidden="true"/><span>More</span></button>
   <ActionMenu hideTrigger anchorRef={moreTrigger} label="More changes actions" open={moreOpen} onOpenChange={setMoreOpen} items={menuItems}/>
  </div>
  {error&&value&&<div className="changes-error-banner" role="alert"><p className="error-text">{error}</p><button type="button" onClick={refreshAll}>Retry</button></div>}
  {legacy&&<p className="panel-note">Original working copy · tracked changes only. Git actions are available in an agent’s isolated working copy.</p>}
  {!value&&!error&&<div className="panel-empty" role="status"><Loader2 size={18} className="spinning" aria-hidden="true"/><strong>Loading changes…</strong></div>}
  {!value&&error&&<div className="panel-empty" role="alert"><strong>Could not load changes</strong><p>{error}</p>{errorCode==='CAPABILITY_DENIED'&&<p className="panel-note file-access-guidance">This folder can't be opened safely here. Connect a different folder for this project and try again.</p>}<button type="button" onClick={refreshAll}>Retry</button></div>}
  {value&&<>
   {files.length===0?<div className="panel-empty"><strong>No changes yet</strong><p>Edits in this working copy appear here.</p><button type="button" onClick={refreshAll}><RefreshCw size={14} aria-hidden="true"/>Refresh</button></div>:<>
    <ul className="live-change-list" aria-label="Changed files">{files.map(file=>{
     const isSelected=selectedFile?.path===file.path;
     return <li key={file.path} data-selected={isSelected||undefined} data-leaving={leaving===file.path||undefined}>
      <button type="button" className="changes-file-row" aria-current={isSelected?'true':undefined} onClick={()=>setSelectedPath(file.path)}>
       <span className="changes-file-path">{file.oldPath?file.oldPath+' → ':''}{file.path}</span>
       {file.staged&&<small className="changes-staged-badge">Staged</small>}
       <small className="live-change-status" title={`${file.index}${file.worktree}`}>{file.binary?'Binary':porcelainStatus(file.index,file.worktree)}</small>
       {!file.binary&&(file.added!=null||file.removed!=null)&&<small className="live-change-count">{file.added!=null?<span className="changes-added">+{file.added}</span>:null}{file.added!=null&&file.removed!=null?' ':null}{file.removed!=null?<span className="changes-removed">−{file.removed}</span>:null}</small>}
      </button>
     </li>;
    })}</ul>
    {selectedFile&&<div className="changes-diff-view">
     <div className="changes-diff-head"><code>{selectedFile.path}</code>{selectedFile.staged&&selectedFile.worktree!==' '&&selectedFile.worktree!=='?'&&<small>Showing unstaged edits</small>}</div>
     {selectedFile.binary?<p className="file-checkpoints-note">Binary file — no text diff available.</p>:selectedFile.untracked?<p className="file-checkpoints-note">New untracked file. Stage it from More to include it in the commit.</p>:lines.length?<pre className="live-diff unified-diff" aria-label={`Diff for ${selectedFile.path}`}>{lines.map(({text,kind},index)=><span key={index} data-kind={kind==='context'?undefined:kind}>{text||' '}{'\n'}</span>)}</pre>:<p className="file-checkpoints-note">No text diff available for this file.</p>}
    </div>}
   </>}
   <StashPanel base={base} query={query} active={active} status={value} runActive={runActive===true} reload={load} refreshSignal={stashRefresh} trigger={moreTrigger} open={stashOpen} setOpen={setStashOpen}/>
   {canWrite&&<form className="changes-commit-form" onSubmit={event=>{event.preventDefault();if(!commitMessage.trim()||commitPending)return;void runCommit({message:commitMessage.trim(),expectedHead:value.head,revision:value.revision});}}>
    <label className="sr-only" htmlFor="changes-commit-message">Commit message</label>
    <textarea id="changes-commit-message" rows={2} maxLength={4000} disabled={commitPending} value={commitMessage} onChange={event=>{setCommitMessage(event.target.value);if(commitError)setCommitError('');}} placeholder="Commit message"/>
    <button type="submit" className="primary" aria-busy={commitPending||undefined} disabled={commitPending||!commitMessage.trim()}>{commitPending?'Committing…':'Commit'}</button>
    {commitError&&<p role="alert" className="error-text changes-commit-error">{commitError}</p>}
   </form>}
   {showSyncBar&&<div className="changes-sync-bar" role="status">
    <span className="changes-sync-summary">{sync?.state==='ahead'?`${sync.ahead??0} ahead`:sync?.state==='behind'?`${sync.behind??0} behind`:sync?.state==='diverged'?`${sync.ahead??0} ahead · ${sync.behind??0} behind`:sync?.state==='no-upstream'?'Not pushed yet':justCommitted?'Committed.':'Up to date.'}</span>
    <span className="changes-sync-actions">
     {showAhead&&<button type="button" className="secondary" onClick={handlePush}><ArrowUpFromLine size={14} aria-hidden="true"/>Push</button>}
     {showBehind&&<button type="button" className="secondary" disabled={gitSync.busy!==null||!pullable} title={pullable?undefined:pullReason} onClick={()=>void gitSync.action('pull')}><ArrowDownToLine size={14} aria-hidden="true"/>{gitSync.busy==='pull'?'Pulling…':sync?.behind?`Pull ${sync.behind}`:'Pull'}</button>}
    </span>
    {pushNote&&<p className="panel-note">{pushNote}</p>}
    {gitSync.error&&<p className="error-text">{gitSync.error}</p>}
   </div>}
  </>}
  <Modal open={discarding!==null} title="Discard changes" className="discard-dialog" initialFocusRef={cancelRef} onClose={()=>{if(!discardPending){setDiscarding(null);setDiscardError('');}}}>
   {discarding&&<><code className="discard-path">{discarding.path}</code><p>{discardText(discarding).body}</p>{discardError&&<p role="alert" className="error-text">{discardError}</p>}<div className="dialog-actions" aria-busy={discardPending||undefined}><button type="button" ref={cancelRef} disabled={discardPending} onClick={()=>{if(!discardPending)setDiscarding(null);}}>Cancel</button><button type="button" className="live-discard" disabled={discardPending} onClick={()=>void discard(discarding)}>{discardPending?'Discarding…':discardText(discarding).confirm}</button></div></>}
  </Modal>
  <Modal open={undoOpen} title="Undo last commit?" onClose={()=>{if(!undoPending)setUndoOpen(false);}}>
   <div className="project-undo-confirm">
    {undoState.loading&&<p role="status">Checking last commit…</p>}
    {!undoState.loading&&undoState.info&&<>
     {undoState.info.eligible?<>
      <p className="project-undo-subject"><span>{undoState.info.subject}</span>{undoState.info.head&&<code>{undoState.info.head.slice(0,8)}</code>}</p>
      <p>This moves the current branch back one commit. Its changes return to staging and its message is restored as a draft. Your files won't be discarded.</p>
     </>:<p>{undoState.info.reason||'The last commit cannot be undone right now.'}</p>}
    </>}
    {undoState.error&&<p role="alert" className="error-text">{undoState.error}</p>}
    <div className="dialog-actions"><button type="button" disabled={undoPending} onClick={()=>setUndoOpen(false)}>Cancel</button>{undoState.info?.eligible&&<button type="button" className="primary" aria-busy={undoPending||undefined} disabled={undoPending} onClick={()=>void confirmUndo()}>{undoPending?'Undoing…':'Undo last commit'}</button>}</div>
   </div>
  </Modal>
  {secretScanRefusal&&value&&<SecretCheckSheet
   open={true}
   onClose={()=>setSecretScanRefusal(null)}
   projectId={projectId}
   threadId={threadId??''}
   scope="commit"
   action="commit"
   initialScan={secretScanRefusal.scan}
   preflightInput={{revision:value.revision}}
   onRetry={async secretApprovalId=>{await runCommit(secretScanRefusal.payload,secretApprovalId);}}
   onAskAgent={composerInsert&&threadId?text=>composerInsert.insert(text):undefined}
   onShowChanges={location=>{if(location)setSelectedPath(location.path);setSecretScanRefusal(null);}}
  />}
 </div>;
}
export function ChangesBody({base,projectId,query,active,preferences,onConnect,connectable=true,runActive,onOpenTool}:{base:string;projectId:string;query:URLSearchParams;active:boolean;recorded?:ReactNode;fallback:ReactNode;preferences:UiPreferences;onConnect?:()=>void;connectable?:boolean;runActive?:boolean;onOpenTool?:(kind:WorkspacePanelKind)=>void|Promise<void>}){
 const threadId=query.get('threadId')??undefined;
 const[view,setView]=useState<'changes'|'history'|'checkpoints'>('changes');
 const{value,error}=useProjectRequest<{available:boolean;restore:boolean;owner?:CheckpointOwner}>(base+'/checkpoints/capability?'+query,active);
 const owner=value?.available?value.owner:undefined;
 const checkpointSupport=owner?'available':value||error?'unavailable':'loading';
 const restoreEnabled=value?.restore===true;
 const adapter=useMemo(()=>checkpointSupport==='available'?createHttpCheckpointAdapter(base,threadId,restoreEnabled):disabledCheckpointAdapter,[checkpointSupport,base,threadId,restoreEnabled]);
 const currentFallback=<div className="file-checkpoints-history-empty"><strong>Changes unavailable</strong><ConnectFolderNotice onConnect={onConnect} connectable={connectable}/></div>;
 if(view==='history')return <div className="file-checkpoints"><GitHistory key={base+'?'+query} base={base} query={query} preferences={preferences} onConnect={onConnect} connectable={connectable} onBack={()=>setView('changes')}/></div>;
 if(view==='checkpoints')return <div className="file-checkpoints">{owner?<CheckpointHistory owner={owner} adapter={adapter} preferences={preferences} onBack={()=>setView('changes')}/>:<><div className="file-checkpoints-toolbar"><button type="button" className="file-checkpoints-back" onClick={()=>setView('changes')}><ChevronLeft size={14} aria-hidden="true"/>Back</button></div><CheckpointHistoryUnavailable checkpointSupport={checkpointSupport} historyState={checkpointSupport==='unavailable'?'unavailable':checkpointSupport==='loading'?'loading':undefined}/></>}</div>;
 return <div className="file-checkpoints"><DiffBody base={base} projectId={projectId} query={query} active={active} fallback={currentFallback} preferences={preferences} runActive={runActive} checkpointsAvailable={value?.available===true} onOpenHistory={()=>setView('history')} onOpenCheckpoints={()=>setView('checkpoints')} onOpenTool={onOpenTool}/></div>;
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
 if(kind==='diff')return <ChangesBody key={base+'?'+query} base={base} projectId={projectId} query={query} active={active} recorded={recordedDiff} fallback={prerequisite} preferences={prefs} onConnect={onConnect} connectable={connectable} runActive={isRunActive(thread)} onOpenTool={onOpenTool}/>;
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
