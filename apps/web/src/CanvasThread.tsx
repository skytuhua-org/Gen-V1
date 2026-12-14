import {useEffect,useRef,useState} from 'react';
import {AlertCircle} from 'lucide-react';
import type {CompactionOutcomeV1,ModelInfo,Snapshot,Thread} from '../../../packages/contracts';
import type {AccountAuthTarget} from '../../../packages/contracts/authentication';
import {ApiError,command,getModels} from './api';
import {onAccountCatalogChanged,mergeAccountModels} from './account-api';
import {journalCompareAndSwap,journalRead,journalSubscribe,journalWrite} from './journal';
import {SourceWorkbenchProvider,SourceMessage} from './SourceWorkbench';
import {useProjectContext} from './project-api';
import {Markdown} from './Markdown';
import {FileReferenceProvider,useFileReferenceContext} from './FileReference';
import type {FileReference} from './file-references';
import {CopyButton} from './CopyButton';
import {getPreferences} from '../../../packages/contracts/preferences';
import {threadStatus} from './ShellSidebar';
import {projectColor} from './project-colors';
import {modelChoiceKey,projectModelDefaultFor,resolveNewThreadModel,thinkingExplicitKey} from './project-model-defaults';
import {Composer,acceptedSendUpdateError,type ComposerModelResolution,type PrepareThread,type SendErrorPayload} from './Composer';
import {useDetachedSurface,usePendingSurface} from './desktop-context';
import type {SharedAgentComposers} from './agents-workspace/composer';
import {delegatedThread,hasPinnedAccount,threadParent} from './workspace-canvas-layout';
import {ConversationFind} from './ConversationFind';
import {SurfaceBoundary} from './SurfaceBoundary';
import {UserPromptDisclosure} from './UserPromptDisclosure';
import {MessageAttachments} from './MessageAttachments';
import {CiMessageChip} from './CiFailurePanel';
import {VerificationPanel} from './VerificationPanel';
import {DependencyCheckCard} from './DependencyCheckCard';
import {ControlConsentPanel} from './ControlConsentPanel';
import {ToolProgramPanel} from './ToolProgramPanel';
import {displayThreadTitle} from './thread-title';
import {messageOf} from './app-panels';
import {SideThreadComposer,stopConversation} from './ConversationPanels';

export function CanvasThread({sharedComposers,thread,snapshot,visible,blocked,refresh,setup,openResource,inspectChanges,reportError,selectProject,liveMessages,compactionOutcome,onCompactionInspectorOpenChange,onFileReference}:{sharedComposers?:SharedAgentComposers;thread:Thread;snapshot:Snapshot;visible:boolean;blocked:boolean;refresh:()=>Promise<void>;setup:()=>void;openResource:(id:string,opener?:HTMLElement|null)=>void;inspectChanges:()=>void;liveMessages:ReadonlySet<string>;selectProject?:(id:string|undefined,opener?:HTMLElement|null,prepare?:PrepareThread)=>void;reportError:(error:string)=>void;compactionOutcome?:CompactionOutcomeV1;onCompactionInspectorOpenChange?:(threadId:string,open:boolean)=>void;onFileReference?:(ref:FileReference)=>void}){
 const findScope=useRef<HTMLDivElement>(null),findTranscript=useRef<HTMLDivElement>(null);
 const [models,setModels]=useState<ModelInfo[]>([]),[modelId,setModelId]=useState(thread.modelId??''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[history,setHistory]=useState(60),detached=useDetachedSurface({kind:'thread',threadId:thread.id}),pending=usePendingSurface({kind:'thread',threadId:thread.id});const readOnly=delegatedThread(thread),held=Boolean(detached||pending||blocked),request=useRef(0),sideSend=useRef<{submission:string;createId:string;sendId:string;threadId?:string;key?:string;generation?:string}|null>(null);
 const fileRefContext=useFileReferenceContext(thread.projectId&&!readOnly&&!threadParent(thread)&&onFileReference?{projectId:thread.projectId,threadId:thread.id}:null,(ref:FileReference)=>onFileReference?.(ref));
 const [canvasResolution,setCanvasResolution]=useState<ComposerModelResolution>({});
 const projectContext=useProjectContext(thread.projectId,thread.id,thread.workspaceId);
 const owner=`${thread.id}:${thread.accountId??'legacy'}:${thread.modelId??''}:${thread.projectId??''}`;
 // Stable key for the effect below: useProjectContext returns a fresh object
 // identity after every refetch, so depending on it directly re-ran the catalog
 // load dozens of times per conversation and tripped the server rate limiter.
 const projectContextKey=JSON.stringify([projectContext.context?.project.id??null,projectContext.context?.project.authority??null,projectContext.context?.project.name??null]);
 // The journal lookup is shared across every catalog reload for this thread:
 // re-reading it per load let repeated effect re-runs abort the slow reads
 // before resolution ever landed, leaving the composer without a model.
 const choiceJournal=useRef<{thread:string;promise:Promise<[string|undefined,string|undefined,string|undefined]>}|null>(null);
 // Catalog loads are shared per thread with a short reuse window: effect refires
 // otherwise fired a fresh /api/models request every time (45 in one CI trace),
 // tripping the server rate limiter. The fetch is deliberately not aborted with
 // the effect generation: aborting the shared in-flight read starved every
 // consumer, and staleness is already guarded by the generation checks below.
 const catalog=useRef<{key:string;time:number;promise:Promise<Awaited<ReturnType<typeof getModels>>>}|null>(null);
 // A failed send never renders its exception text: the transcript shows a
 // fixed-copy row whose Try again re-dispatches the retained payload; a
 // host-reported failure (thread.error) retries by resuming the run.
 const [sendError,setSendError]=useState<{payload:SendErrorPayload|null;attempts:number}|null>(null);
 useEffect(()=>{setSendError(null);},[thread.id]);
 const reportSendError=(payload:SendErrorPayload)=>{setSendError(current=>({payload,attempts:current?.payload?.content===payload.content?current.attempts:0}));};
 const retrySend=()=>{const failed=sendError;if(busy||failed===null&&!thread.error)return;const payload=failed?.payload??null;let accepted=false;setBusy(true);setError('');void (payload?payload.retry():command('run.resume',{modelId},thread.id)).then(async()=>{accepted=true;setSendError(null);await payload?.accepted();await refresh();}).catch(cause=>{console.error(cause);if(accepted)setError(payload?acceptedSendUpdateError:'The run was resumed, but the conversation could not finish updating.');else setSendError({payload,attempts:(failed?.attempts??0)+1});}).finally(()=>setBusy(false));};
 const projectDefaultsStamp=thread.projectId?JSON.stringify(getPreferences(snapshot.settings).projectModelDefaults):'';
 useEffect(()=>{
  if(readOnly||!visible)return;let controller:AbortController|undefined;
  const load=async(force=false,target?:AccountAuthTarget,attempt=0)=>{const generation=++request.current;controller?.abort();const control=new AbortController();controller=control;
   try{const key=`${thread.id}|${thread.modelId??''}|${thread.accountId??''}|${force?'1':'0'}|${target?`${target.accountId}/${target.providerId}`:''}`;if(force||catalog.current?.key!==key||Date.now()-catalog.current.time>5000){const promise=getModels(force,thread.id,control.signal,target,`${thread.accountId??''}/${thread.modelId??''}`);catalog.current={key,time:Date.now(),promise};promise.catch(()=>{if(catalog.current?.promise===promise)catalog.current=null;});}const value=await catalog.current.promise;if(generation!==request.current||control.signal.aborted)return;setModels(current=>mergeAccountModels(current,value.models,target));
    const bound=hasPinnedAccount(thread,snapshot);
    if(!target&&!bound){
     const preferences=getPreferences(snapshot.settings),authority=thread.projectId?projectContext.context?.project.authority:undefined;
     const entry=thread.projectId&&authority?projectModelDefaultFor(preferences,authority,thread.projectId):null;
     if(choiceJournal.current?.thread!==thread.id){const promise=Promise.all([journalRead<string>(modelChoiceKey(thread.id)),journalRead<string>('thinking:'+thread.id),journalRead<string>(thinkingExplicitKey(thread.id))]);choiceJournal.current={thread:thread.id,promise};promise.catch(()=>{if(choiceJournal.current?.promise===promise)choiceJournal.current=null;});}
     const [choice,thinking,explicitFlag]=await choiceJournal.current.promise;
     if(generation!==request.current||control.signal.aborted)return;
     const resolved=resolveNewThreadModel({bound:false,explicitModelId:(typeof choice==='string'&&choice)||thread.modelId||null,explicitThinking:explicitFlag!==undefined?thinking??null:null,project:entry,globalModelId:snapshot.settings.modelId,catalog:value.models});
     setCanvasResolution({source:resolved.source,reasoningDropped:resolved.reasoningDropped,thinkingLevel:resolved.thinkingLevel,droppedLevel:entry?.thinkingLevel??'',projectId:thread.projectId??null,projectName:thread.projectName??projectContext.context?.project.name??'',projectDefault:entry,projectColor:thread.projectId&&authority?projectColor(authority,thread.projectId,preferences.projectColors):undefined});
     setModelId(current=>resolved.modelId||(resolved.source==='project-unavailable'?'':value.models.some(model=>model.id===current)?current:value.models[0]?.id??''));
    }else{setCanvasResolution({source:bound?'bound':undefined});setModelId(current=>target?current:value.models.some(model=>model.id===current)?current:thread.modelId??value.models[0]?.id??'');}
    setError(value.error??'');}
   catch(cause){if(generation===request.current&&!control.signal.aborted){if(target&&!(cause instanceof ApiError&&cause.code==='RATE_LIMITED'))setModels(current=>mergeAccountModels(current,[],target));setError(messageOf(cause));
    // Retry transient catalog failures with backoff: the effect dependencies are
    // intentionally stable now, so without a retry a single failed fetch (server
    // restart, rate limit) would leave the composer without a model permanently.
    if(attempt<6)window.setTimeout(()=>{if(generation===request.current&&!control.signal.aborted)void load(force,target,attempt+1);},1000*2**attempt);}}
  };
  void load();const unsubscribe=onAccountCatalogChanged(async target=>{if((thread.accountId??null)===target.accountId&&thread.modelId?.split('/')[0]===target.providerId)await load(true,target);});const unsubscribeChoice=journalSubscribe(modelChoiceKey(thread.id),()=>{choiceJournal.current=null;});
  return()=>{unsubscribe();unsubscribeChoice();request.current++;controller?.abort();};
 },[owner,readOnly,visible,projectContextKey,projectDefaultsStamp]);
 const messages=snapshot.messages.filter(message=>message.threadId===thread.id),working=Boolean(thread.runId)||thread.status==='working';
 const lastAssistantId=working?[...messages].reverse().find(message=>message.role==='assistant')?.id:undefined;
 const run=async(action:()=>Promise<void>)=>{setBusy(true);try{await action();}finally{setBusy(false);}};
 return <SourceWorkbenchProvider snapshot={snapshot} active={visible&&!held&&!readOnly&&!threadParent(thread)} owner={{threadId:thread.id,projectId:thread.projectId??null,workspaceId:thread.workspaceId??null}} ownerEpoch={`${thread.epoch}:${thread.accountId??''}:${visible}:${held}`}><div ref={findScope} className={`canvas-thread${readOnly?' canvas-thread-delegate':''}`}><div className="canvas-thread-status">{readOnly?'Delegated agent':threadParent(thread)?'Side conversation':'Main conversation'} · {threadStatus(thread)}{detached&&<button className="quiet" onClick={()=>void window.harnessDesktop?.focus(detached.id)}>Focus native window</button>}</div><ConversationFind ownerKey={thread.id} transcript={findTranscript} scope={findScope} active={visible} empty={!messages.length} onLoadEarlier={messages.length>history?()=>setHistory(value=>value+60):undefined}/>{visible&&<SurfaceBoundary label="conversation" resetKey={thread.id}><div ref={findTranscript} className="canvas-thread-transcript" role="log" aria-label={`${displayThreadTitle(thread)} messages`}>{messages.length>history&&<button className="quiet" onClick={()=>setHistory(value=>value+60)}>Load earlier messages</button>}{messages.slice(-history).map(message=><div key={message.id} data-message-id={message.id} data-arrival={liveMessages.has(message.id)?'true':undefined} data-conversation-text className={`message message-${message.role}`}><span className="sr-only">{message.role}</span><CopyButton text={message.content} label="Copy message"/>{message.role==='assistant'?<SourceMessage id={message.id} threadId={message.threadId} text={message.content}>{fileRefContext?<FileReferenceProvider value={fileRefContext}><Markdown text={message.content} streaming={message.id===lastAssistantId}/></FileReferenceProvider>:<Markdown text={message.content}/>}</SourceMessage>:message.role==='user'?<><UserPromptDisclosure text={message.content}/><MessageAttachments attachments={message.attachments}/></>:<Markdown text={message.content}/>}{message.ciFailure&&<CiMessageChip failure={message.ciFailure}/>}</div>)}{!messages.length&&<p className="muted">No messages yet.</p>}{error&&<p role="alert" className="error-text">{error}</p>}{(sendError||thread.error)&&<div className="send-error-row" role="alert"><AlertCircle size={14} aria-hidden="true"/><span>{(sendError?.attempts??0)>0?'Still can’t send this message. ':'This message could not be sent. '}<button type="button" className="send-error-retry" disabled={busy||!modelId&&!(sendError?.payload?.modelId)} onClick={retrySend}>Try again.</button></span></div>}{!readOnly&&working&&<button className="quiet" disabled={busy} onClick={()=>void run(async()=>{await stopConversation(thread, sharedComposers);await refresh();}).catch(cause=>setError(messageOf(cause)))}>Stop</button>}{!readOnly&&['stopped','interrupted','failed'].includes(thread.status)&&<button className="secondary" disabled={busy||!modelId} onClick={()=>void run(async()=>{await command('run.resume',{modelId},thread.id);await refresh();}).catch(cause=>setError(messageOf(cause)))}>Resume</button>}</div></SurfaceBoundary>}{visible&&<><VerificationPanel threadId={thread.id}/><ToolProgramPanel threadId={thread.id} ownerKey={JSON.stringify([thread.id,thread.runId,thread.epoch,thread.accountId??null,thread.projectId??null,thread.workspaceId??null])}/></>}{visible&&<ControlConsentPanel threadId={thread.id}/>}{visible&&!readOnly&&thread.projectId&&<DependencyCheckCard key={thread.id} threadId={thread.id} projectId={thread.projectId}/>}{readOnly?<div className="canvas-thread-readonly">Read-only transcript.</div>:<div inert={held} style={{display:'contents'}}>{threadParent(thread)?<SideThreadComposer thread={thread} modelId={modelId} refresh={refresh} onSendError={reportSendError} spellcheck={getPreferences(snapshot.settings).composerSpellcheck}/>:<Composer restoredSurface sharedComposers={sharedComposers} selectProject={selectProject} key={thread.id} thread={thread} snapshot={snapshot} models={models} modelId={modelId} setModelId={id=>{setModelId(id);choiceJournal.current=null;void journalWrite(modelChoiceKey(thread.id),id).catch(()=>setError('The model choice could not be saved.'));}} modelResolution={canvasResolution} compactionOutcome={compactionOutcome} onCompactionInspectorOpenChange={onCompactionInspectorOpenChange} ensureThread={async prepare=>{await prepare(thread.id);return thread.id;}} busy={busy} runAction={run} refresh={refresh} setup={setup} openResource={openResource} inspectChanges={inspectChanges} reportError={reportError} onSendError={reportSendError} predictionBlocked={held||!visible} onSide={async content=>{if(!content.trim())return;const submission=`${content}${modelId}`;let flow=sideSend.current;if(flow?.submission!==submission)flow=sideSend.current={submission,createId:crypto.randomUUID(),sendId:crypto.randomUUID()};if(!flow.threadId){const receipt=await command('thread.create',{sideParentId:thread.id,title:content.slice(0,65)},undefined,flow.createId);const side=receipt.result as Thread,key=`side-draft:${thread.id}:${side.id}`,generation=await journalWrite(key,content);flow.threadId=side.id;flow.key=key;flow.generation=generation;await refresh();}await command('message.send',{content,modelId},flow.threadId,flow.sendId);await journalCompareAndSwap(flow.key!,flow.generation!,'');sideSend.current=null;await refresh();}}/>}</div>}</div></SourceWorkbenchProvider>;

}
