import {useEffect,useId,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {SecretCheckSheet,type SecretCheckScan,type SecretCheckAction} from './SecretCheckSheet.tsx';
import {useComposerInsert} from './composer-insert.ts';
import type {SecretScanResult} from './secret-scan-api.ts';
import {Bot,CalendarClock,ChevronDown,ChevronRight,Code2,FileDiff,Folder,GitBranch,GitCommitHorizontal,ListChecks,MessageSquare,Plus,Server,SlidersHorizontal,Terminal,Undo2} from 'lucide-react';
import {Modal} from '../../../packages/ui-shell/Modal.tsx';
import type {ModelInfo,Snapshot} from '../../../packages/contracts/index.ts';

import type {ProjectContext,ProjectScriptSuggestion,ProjectScriptSuggestions} from '../../../packages/contracts/workspace.ts';
import {Select} from '../../../packages/ui-shell/Select';
import {contextCompanions} from './project-context-summary';
import {ConnectFolderNotice,canConnectFolder} from './ConnectFolderNotice';
import {LoadingState,PendingStatus} from './LoadingState';
import './project-context.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

const compactCount=new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1});

export interface ProjectContextCardProps {
 picker?:boolean;
 context?:ProjectContext|null;loading?:boolean;error?:string;threadTitle?:string;plan?:ReactNode;planOpen?:boolean;onTogglePlan?:()=>void;
 /** True when this thread's full plan is already visible elsewhere in the workspace. */
 fullPlanVisible?:boolean;
 onAction?:(type:string,payload?:Record<string,unknown>)=>Promise<unknown>;
 onSelectThread?:(threadId:string)=>void;onShowChanges?:()=>void;onConnect?:()=>void;
 /** True only when this owner has a reachable equivalent composer Changes action. */
 composerChangesAvailable?:boolean;
 connectable?:boolean;
 snapshot?:Snapshot;threadId?:string;onOpenDetailedPlan?:()=>void;
 automationItems?:{id:string;title:string;status:string;nextRunAt?:string}[];automationsAvailable?:boolean;
 /** Per-project default for new threads (#1481); `modelDefaultOpen` bumps expand the editor row. */
 modelDefault?:{modelId:string;thinkingLevel:string|null}|null;
 onSaveModelDefault?:(value:{modelId:string;thinkingLevel:string|null}|null)=>Promise<void>;
 loadDefaultCatalog?:(signal:AbortSignal)=>Promise<ModelInfo[]>;modelDefaultOpen?:number;
 /** Lazy package.json script suggestions; omit to hide the section entirely. */
 loadSuggestions?:(projectId:string,threadId?:string,signal?:AbortSignal)=>Promise<ProjectScriptSuggestions>;
}
/** Data and callbacks only: this card is safe to consume from either authority's shell. */
export function ProjectContextCard({picker=false,context,loading,error,threadTitle,plan,planOpen=false,onTogglePlan,fullPlanVisible=false,onAction,onSelectThread,onShowChanges,onConnect,snapshot,threadId,onOpenDetailedPlan,automationItems=[],automationsAvailable=false,composerChangesAvailable=false,connectable:connectableProp=true,modelDefault,onSaveModelDefault,loadDefaultCatalog,modelDefaultOpen,loadSuggestions}:ProjectContextCardProps){
 const planId=useId(),[expanded,setExpanded]=useState<'scripts'|'branch'|'commit'|'lineage'|'model'|null>(null),[busy,setBusy]=useState(false),[actionError,setActionError]=useState(''),[scriptName,setScriptName]=useState(''),[scriptCommand,setScriptCommand]=useState(''),[branch,setBranch]=useState(''),[commit,setCommit]=useState(''),[undoOpen,setUndoOpen]=useState(false),[notice,setNotice]=useState('');
 const [secretScanRefusal,setSecretScanRefusal]=useState<{scan:SecretCheckScan;payload:Record<string,unknown>;actionKind:SecretCheckAction;scope:'commit'|'push'}|null>(null);
 const composerInsert=useComposerInsert(threadId);
 const [modelDraft,setModelDraft]=useState({modelId:'',thinking:''}),[catalog,setCatalog]=useState<ModelInfo[]|undefined>(),[catalogError,setCatalogError]=useState(''),[modelSaved,setModelSaved]=useState('');
 useEffect(()=>{if(modelDefaultOpen)setExpanded('model');},[modelDefaultOpen]);
 useEffect(()=>{if(expanded==='model')setModelDraft({modelId:modelDefault?.modelId??'',thinking:modelDefault?.thinkingLevel??''});},[expanded,modelDefault]);
 useEffect(()=>{if(!loadDefaultCatalog)return;const control=new AbortController();loadDefaultCatalog(control.signal).then(list=>setCatalog(list)).catch(cause=>{if(!control.signal.aborted)setCatalogError(cause instanceof Error?cause.message:'Models could not be loaded.');});return()=>control.abort();},[loadDefaultCatalog]);
 const draftModel=(catalog??[]).find(model=>model.id===modelDraft.modelId),levels=draftModel?.thinkingLevels??[];
 const effortTitle=(value:string)=>value.replaceAll('_',' ').replaceAll('-',' ').replace(/\b\w/g,letter=>letter.toUpperCase());
 const modelDefaultName=(catalog??[]).find(model=>model.id===modelDefault?.modelId)?.name??modelDefault?.modelId;
 const modelSummary=modelDefault?(modelDefaultName??'')+(modelDefault.thinkingLevel?' · '+effortTitle(modelDefault.thinkingLevel):''):'Global default';
 const saveModelDefault=(value:{modelId:string;thinkingLevel:string|null}|null)=>{if(!onSaveModelDefault)return;setModelSaved('');void onSaveModelDefault(value).then(()=>setModelSaved('Saved.')).catch(cause=>setModelSaved(cause instanceof Error?cause.message:'The project default could not be saved.'));};
 const run=(type:string,payload:Record<string,unknown>={})=>{if(!onAction||busy)return;setBusy(true);setActionError('');setNotice('');void onAction(type,payload).then(()=>{setExpanded(null);setCommit('');}).catch(cause=>setActionError(errorMessage(cause, 'The project action could not finish.'))).finally(()=>setBusy(false));};
 const runCommit=(payload:Record<string,unknown>)=>{if(!onAction||busy)return;setBusy(true);setActionError('');setNotice('');void onAction('commit',payload).then(()=>{setExpanded(null);setCommit('');}).catch(cause=>{
  const code=(cause as {code?:string})?.code,details=(cause as {details?:{scanId?:string|null;result?:SecretScanResult}})?.details;
  if((code==='SECRET_DETECTED'||code==='SECRET_SCAN_FAILED')&&details?.result){setSecretScanRefusal({scan:{scanId:details.scanId??null,result:details.result},payload,actionKind:'commit',scope:'commit'});}
  else setActionError(errorMessage(cause, 'The project action could not finish.'));
 }).finally(()=>setBusy(false));};
 const undo=context?.undo,undoHead=undo?.head;
 // A changed tip means the reviewed commit is no longer current; the pending
 // confirmation must not carry over to a commit it did not name.
 useEffect(()=>{setUndoOpen(false);},[undoHead]);
 const confirmUndo=()=>{if(!onAction||busy||!undo?.eligible||!undo.head||!context?.revision)return;setBusy(true);setActionError('');setNotice('');void onAction('undo',{expectedHead:undo.head,revision:context.revision}).then(result=>{const restored=(result as {result?:{message?:unknown}}|undefined)?.result?.message;setUndoOpen(false);setExpanded('commit');if(typeof restored==='string'&&restored)setCommit(restored);setNotice('Commit undone. Changes are staged.');}).catch(cause=>{setUndoOpen(false);setActionError(errorMessage(cause, 'The project action could not finish.'));}).finally(()=>setBusy(false));};

 const toggle=(name:NonNullable<typeof expanded>)=>setExpanded(value=>value===name?null:name);
 const suggGeneration=useRef(0),scriptsToggle=useRef<HTMLButtonElement|null>(null),suggestionList=useRef<HTMLDivElement|null>(null);
 const [suggestions,setSuggestions]=useState<{phase:'idle'|'loading'|'ready'|'error';result?:ProjectScriptSuggestions}>({phase:'idle'}),[leaving,setLeaving]=useState<ReadonlySet<string>>(new Set()),[addedNote,setAddedNote]=useState('');
 const loadPkgScripts=()=>{if(!loadSuggestions||!context)return;const generation=++suggGeneration.current,controller=new AbortController();setSuggestions({phase:'loading'});setLeaving(new Set());
  loadSuggestions(context.project.id,threadId,controller.signal).then(result=>{if(generation!==suggGeneration.current)return;setSuggestions({phase:'ready',result});}).catch(()=>{if(generation===suggGeneration.current&&!controller.signal.aborted)setSuggestions({phase:'error'});});
  return controller;};
 // Lazy read: package.json is fetched only while the scripts panel is open.
 useEffect(()=>{if(expanded!=='scripts')return;const controller=loadPkgScripts();return()=>{suggGeneration.current++;controller?.abort();};},[expanded,context?.project.id,threadId,loadSuggestions]);
 const addSuggestion=(item:ProjectScriptSuggestion)=>{if(!onAction||busy)return;setBusy(true);setActionError('');
  void onAction('add-script',{name:item.name,command:item.command}).then(()=>{
   setAddedNote('Added '+item.name);setLeaving(previous=>new Set(previous).add(item.name));
   setTimeout(()=>{setSuggestions(previous=>previous.result?{...previous,result:{...previous.result,suggestions:previous.result.suggestions.filter(entry=>entry.name!==item.name)}}:previous);setLeaving(previous=>{const next=new Set(previous);next.delete(item.name);return next;});
    const next=suggestionList.current?.querySelector<HTMLElement>('.pkg-suggestion:not([data-leaving]) .pkg-add:not(:disabled)'),saved=Array.from(scriptsToggle.current?.closest('.project-context-card')?.querySelectorAll<HTMLElement>('.project-script-row')??[]).find(row=>row.textContent?.includes(item.name));(next??saved??scriptsToggle.current)?.focus();},200);
  }).catch(cause=>setActionError(errorMessage(cause, 'The project action could not finish.'))).finally(()=>setBusy(false));};
 const connected=Boolean(context&&(context.project.rootPath||context.capabilities.git||context.capabilities.terminal||context.editor.available));
 const thread=snapshot?.threads.find(item=>item.id===threadId),connectable=connectableProp&&canConnectFolder(thread);
 const total=(value:number)=>compactCount.format(value);
 const lineage=context?.lineage.toSorted((a,b)=>Number(b.status==='working')-Number(a.status==='working'))??[];
 const companions=snapshot?contextCompanions(snapshot,threadId):null,agents=companions?.agents??[],sideConversations=companions?.sideConversations??[],summary=companions?.plan;
 const history=lineage.filter(item=>!agents.some(agent=>agent.id===item.id)&&!sideConversations.some(side=>side.id===item.id));
 const Tools=picker?'div':'details';
 return <div className={`project-context-card${picker?' project-context-picker':''}`} aria-label="Project context">
  <LoadingState pending={Boolean(loading)&&!error} hasContent={Boolean(context)||Boolean(error)} label="Loading project…">
   <section className="project-context-section project-context-overview">
    <div className="project-context-machine"><Folder size={16}/><strong title={context?.project.rootPath}>{context?.project.name??threadTitle??'Project context'}</strong></div>
    {picker&&(context?.project.rootPath||context?.project.repository)&&<p className="project-context-path">{context.project.rootPath??context.project.repository}</p>}
    {!connected?<>{onConnect?<ConnectFolderNotice onConnect={onConnect} connectable={connectable}/>:<p className="project-context-note">No project connected.</p>}</>:context&&<>
     {context.branch&&<><div className={picker?'project-context-labeled-row':undefined}>{picker&&<span>Branch</span>}<button className="project-context-row" aria-busy={busy} disabled={busy||!context.capabilities.git||!onAction} aria-expanded={expanded==='branch'} onClick={()=>toggle('branch')}><GitBranch size={16}/><span title={context.branch}>{context.branch}</span><ChevronDown size={13}/></button></div>
      {expanded==='branch'&&<form className="project-context-detail" onSubmit={event=>{event.preventDefault();run('branch',{name:branch,expectedHead:context.head,revision:context.revision});}}><label>New branch<input value={branch} onChange={event=>setBranch(event.target.value)} required maxLength={200}/></label><button className="secondary" aria-busy={busy} disabled={busy||!branch.trim()}>Create branch</button></form>}</>}
     {(picker||!composerChangesAvailable)&&<button className="project-context-row" disabled={!onShowChanges} onClick={onShowChanges} title={context.changes.files===null?'Changes unavailable':context.changes.files+' changed files'}><FileDiff size={16}/><span>{picker?'Uncommitted changes':'Changes'}</span>
      {picker&&context.changes.files===0?<small>No changes</small>:context.changes.added===null&&context.changes.removed===null?<small>Unavailable</small>:<>{context.changes.added!==null&&<small className="project-added">+{total(context.changes.added)}</small>}{context.changes.removed!==null&&<small className="project-removed">−{total(context.changes.removed)}</small>}</>}
     </button>}
     {onSaveModelDefault&&<><button className="project-context-row" aria-expanded={expanded==='model'} onClick={()=>toggle('model')}><SlidersHorizontal size={16}/><span>New thread defaults</span><small className="project-context-row-summary" title={modelSummary}>{modelSummary}</small><ChevronDown size={13}/></button>
      {expanded==='model'&&<div className="project-context-detail" role="group" aria-label="Project model defaults">
       <label>Model<Select aria-label="Project default model" disabled={!catalog} value={modelDraft.modelId} options={[{value:'',label:'Global default'},...(catalog??[]).map(model=>({value:model.id,label:model.name}))]} onValueChange={id=>setModelDraft(draft=>{const supported=(catalog??[]).find(model=>model.id===id)?.thinkingLevels??[];return {...draft,modelId:id,thinking:supported.includes(draft.thinking)?draft.thinking:''};})}/></label>
       <label>Reasoning<Select aria-label="Project default reasoning" disabled={!levels.length} value={modelDraft.thinking} options={[{value:'',label:'Model default'},...levels.map(level=>({value:level,label:effortTitle(level)}))]} onValueChange={thinking=>setModelDraft(draft=>({...draft,thinking}))}/></label>
       <p className="project-context-note">New threads in this project start with this model unless you pick another model in that thread.</p>
       {catalogError&&<p className="project-context-note error-text">{catalogError}</p>}
       <button className="secondary" disabled={busy||!catalog||((modelDefault?.modelId??'')===modelDraft.modelId&&(modelDefault?.thinkingLevel??'')===modelDraft.thinking)} onClick={()=>saveModelDefault(modelDraft.modelId?{modelId:modelDraft.modelId,thinkingLevel:modelDraft.thinking||null}:null)}>Save</button>
       {modelDefault&&<button className="quiet" disabled={busy} onClick={()=>saveModelDefault(null)}>Use global default</button>}
       {modelSaved&&<p className="project-context-note" role="status">{modelSaved}</p>}
      </div>}</>}
    </>}
   </section>
   {summary?<section className="project-context-plan-summary" aria-label="Plan summary" data-plan-revision={summary.revision}>{picker&&<span className="project-context-row-label">Plan</span>}<div className="project-context-summary-title"><ListChecks size={15}/><strong>{summary.title}</strong></div>{picker&&<p>{summary.completed} of {summary.total} done</p>}{summary.total>0&&<><div className="project-context-summary-progress" role="progressbar" aria-label="Plan tasks completed" aria-valuemin={0} aria-valuemax={summary.total} aria-valuenow={summary.completed}><span style={{width:`${summary.completed/summary.total*100}%`}}/></div>{!picker&&<p>{summary.completed} of {summary.total} tasks complete</p>}</>}{!picker&&summary.currentStep&&!fullPlanVisible&&<p className={summary.blocked?'project-context-summary-blocked':''}>{summary.blocked?'Blocked: ':''}{summary.currentStep}</p>}{onOpenDetailedPlan&&!fullPlanVisible&&<button type="button" className="quiet" onClick={onOpenDetailedPlan}>Open full plan<ChevronRight size={13}/></button>}</section>:!picker&&Boolean(plan)&&<section className="project-context-plan"><button className="project-context-row" aria-expanded={planOpen} aria-controls={planId} onClick={onTogglePlan}><ListChecks size={16}/><span>Task plan</span>{planOpen?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</button><div id={planId} className="project-plan-expansion" data-open={planOpen} inert={!planOpen}><div>{plan}</div></div></section>}
   {context&&connected&&<Tools className="project-context-tools">{!picker&&<summary>Project tools<ChevronDown size={13}/></summary>}<div className="project-context-detail">
    <div className="project-context-machine"><Server size={15}/><strong title={context.machineName}>{context.machineName}</strong></div>
    {context.editor.available&&<button className="project-context-row" aria-busy={busy} disabled={busy||!onAction} onClick={()=>run('open-editor')}><Code2 size={16}/><span>Open in {context.editor.label}</span><ChevronRight size={13}/></button>}
    {context.capabilities.terminal&&<><button ref={scriptsToggle} className="project-context-row" aria-busy={busy} disabled={busy||!onAction} aria-expanded={expanded==='scripts'} onClick={()=>toggle('scripts')}><Plus size={15}/><span>Add script</span><ChevronDown size={13}/></button>
     {expanded==='scripts'&&<>{loadSuggestions&&suggestions.result?.status!=='missing'&&<div className="pkg-suggestions" data-phase={suggestions.phase}><PendingStatus pending={suggestions.phase==='loading'} label="Reading package.json…"/>{suggestions.phase==='error'&&<p className="project-context-note error-text" role="alert">Suggestions are unavailable. <button type="button" className="quiet" onClick={loadPkgScripts}>Retry</button></p>}{suggestions.phase==='ready'&&suggestions.result?.status==='unreadable'&&<p className="project-context-note" title={suggestions.result.reason}>package.json could not be read.</p>}{suggestions.phase==='ready'&&suggestions.result?.status==='ok'&&<div className="pkg-suggestion-group"><p className="pkg-suggestions-caption">From package.json <span className="pkg-runner" title={suggestions.result.runnerSource==='lockfile'?'Detected from lockfiles':suggestions.result.runnerSource==='packageManager'?'Detected from the packageManager field':'Default runner'}>{suggestions.result.runner}</span>{suggestions.result.multipleLockfiles&&<small title="Several lockfiles found">*</small>}</p><div className="pkg-suggestion-list" ref={suggestionList}>{suggestions.result.suggestions.map((item,index)=><div key={item.name} className="pkg-suggestion" data-leaving={leaving.has(item.name)||undefined} style={{'--i':Math.min(index,8)} as CSSProperties}><div className="pkg-suggestion-row"><Terminal size={14}/><span className="pkg-suggestion-name">{item.name}</span><code className="pkg-suggestion-command" title={item.body}>{item.command}</code><button type="button" className="secondary pkg-add" aria-label={`Add script ${item.name}, runs ${item.command}`} aria-busy={busy} disabled={busy||!onAction} onClick={()=>addSuggestion(item)}><Plus size={12}/> Add</button></div></div>)}</div>{suggestions.result.suggestions.length===0&&<p className="project-context-note">{suggestions.result.skipped>0?'No scripts to suggest.':'All package.json scripts are added.'}</p>}{suggestions.result.skipped>0&&<p className="project-context-note">{suggestions.result.skipped} script{suggestions.result.skipped===1?'':'s'} skipped.</p>}</div>}{addedNote&&<p role="status" className="project-context-note pkg-added-note">{addedNote}</p>}</div>}<form onSubmit={event=>{event.preventDefault();run('add-script',{name:scriptName,command:scriptCommand});}}><label>Script name<input value={scriptName} onChange={event=>setScriptName(event.target.value)} required maxLength={100}/></label><label>Command<input value={scriptCommand} onChange={event=>setScriptCommand(event.target.value)} required maxLength={4000}/></label><button className="secondary" aria-busy={busy} disabled={busy||!scriptName.trim()||!scriptCommand.trim()}>Add script</button></form></>}
     {context.scripts.map(script=><button key={script.id} className="project-context-row project-script-row" title={script.command} aria-busy={busy} disabled={busy||!onAction} onClick={()=>run('run-script',{scriptId:script.id})}><Terminal size={14}/><span>{script.name}</span><ChevronRight size={13}/></button>)}
     {context.scriptsTruncated?<p className="project-context-note">{context.scriptsTruncated} saved script(s) are not shown because project evidence is bounded.</p>:null}
    </>}
    {context.capabilities.git&&<><button className="project-context-row" aria-busy={busy} disabled={busy||!onAction} title={context.head??undefined} aria-expanded={expanded==='commit'} onClick={()=>toggle('commit')}><GitCommitHorizontal size={16}/><span>Commit</span><ChevronDown size={13}/></button>
     {expanded==='commit'&&<form onSubmit={event=>{event.preventDefault();runCommit({message:commit,expectedHead:context.head,revision:context.revision});}}><label>Commit message<textarea value={commit} onChange={event=>setCommit(event.target.value)} required maxLength={4000} rows={2}/></label><div className="project-commit-actions"><button className="secondary" aria-busy={busy} disabled={busy||!commit.trim()}>Commit changes</button>
      {undo&&<button type="button" className="secondary project-undo-button" aria-busy={busy} disabled={busy||!onAction||!undo.eligible} title={undo.eligible?undefined:undo.reason} onClick={()=>setUndoOpen(true)}><Undo2 size={13}/>Undo last commit</button>}</div>
      {undo&&!undo.eligible&&undo.reason&&<p className="project-context-note">{undo.reason}</p>}</form>}
    </>}
   </div></Tools>}
   {(agents.length>0||history.length>0)&&<details className="project-context-group"><summary><Bot size={15}/><span>Agents and history</span><small>{agents.length+history.length}</small><ChevronDown size={13}/></summary><div className="project-context-lineage">{agents.map(item=><button key={item.id} disabled={!onSelectThread} onClick={()=>onSelectThread?.(item.id)}><span>{item.title}</span><small data-agent-status={item.status}>{item.status==='working'?'Working':item.status==='awaiting_input'?'Needs input':item.status==='ready'?'Idle':item.status}</small></button>)}{history.map(item=><button key={item.id} disabled={!onSelectThread} onClick={()=>onSelectThread?.(item.id)} title={item.title+' · '+item.status}><span>{item.title}</span><small>{item.status==='working'?'Working':item.status==='awaiting_input'?'Needs input':item.status}</small></button>)}{context?.lineageTruncated?<p className="project-context-note">{context.lineageTruncated} conversation(s) are not shown because project evidence is bounded.</p>:null}</div></details>}
   {snapshot&&sideConversations.length>0&&<details className="project-context-group"><summary><MessageSquare size={15}/><span>Side conversations</span><small>{sideConversations.length}</small><ChevronDown size={13}/></summary><div className="project-context-lineage">{sideConversations.map(item=><button key={item.id} disabled={!onSelectThread} onClick={()=>onSelectThread?.(item.id)}><span>{item.title}</span><small>{item.status==='working'?'Working':item.status==='awaiting_input'?'Needs input':''}</small></button>)}</div></details>}
   {snapshot&&automationsAvailable&&automationItems.length>0&&<details className="project-context-group"><summary><CalendarClock size={15}/><span>Automations</span><small>{automationItems.length}</small><ChevronDown size={13}/></summary><ul className="project-context-automations">{automationItems.map(item=><li key={item.id}><span>{item.title}</span><small>{item.status}{item.nextRunAt&&<> · <time dateTime={item.nextRunAt}>{new Date(item.nextRunAt).toLocaleString()}</time></>}</small></li>)}</ul></details>}
  </LoadingState>
  <PendingStatus pending={busy} label="Updating project…"/>
  {notice&&<p role="status" className="project-context-note">{notice}</p>}
  {(error||context?.error||actionError)&&<p role="alert" className="project-context-note error-text">{actionError||error||context?.error}</p>}
  <Modal open={undoOpen} title="Undo last commit?" onClose={()=>setUndoOpen(false)}><div className="project-undo-confirm">
   <p className="project-undo-subject"><span>{undo?.subject}</span>{undo?.head&&<code>{undo.head.slice(0,8)}</code>}</p>
   <p>This moves the current branch back one commit. Its changes return to staging and its message is restored as a draft. Your files won't be discarded.{commit.trim()?' This replaces the current commit message draft.':''}</p>
   <div className="project-undo-actions"><button type="button" className="secondary" autoFocus onClick={()=>setUndoOpen(false)}>Cancel</button><button type="button" className="primary" aria-busy={busy} disabled={busy} onClick={confirmUndo}>{busy?'Undoing…':'Undo last commit'}</button></div>
  </div></Modal>
  {secretScanRefusal&&context?.project&&<SecretCheckSheet
   open={true}
   onClose={()=>setSecretScanRefusal(null)}
   projectId={context.project.id}
   threadId={threadId??''}
   scope={secretScanRefusal.scope}
   action={secretScanRefusal.actionKind}
   initialScan={secretScanRefusal.scan}
   preflightInput={{revision:context.revision??''}}
   onRetry={async secretApprovalId=>{await onAction?.('commit',{...secretScanRefusal.payload,...(secretApprovalId?{secretApprovalId}:{})});setSecretScanRefusal(null);setExpanded(null);setCommit('');}}
   onAskAgent={composerInsert&&threadId&&composerInsert?text=>composerInsert.insert(text):undefined}
   onShowChanges={onShowChanges}
  />}
 </div>;
}
