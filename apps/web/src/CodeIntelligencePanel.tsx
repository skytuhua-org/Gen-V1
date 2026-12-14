import {useCallback,useEffect,useRef,useState} from 'react';
import {z} from 'zod';
import {getJson,postJson} from './api';
import {
 codeIntelligenceCapabilitySchema,codeIntelligenceProblemsResponseSchema,editPreviewsResponseSchema,navigationResultSchema,
 renamePlanResponseSchema,renameRecoveryResultSchema,type CodeDiagnostic,type DiagnosticObservationV1,type EditPreviewV1,type RenamePlanV1,type RenameRecoveryResult,
} from '../../../packages/contracts/code-intelligence';
import type {Operation} from '../../../packages/contracts/index';

type Capability=z.infer<typeof codeIntelligenceCapabilitySchema>;
type ProblemRecord=z.infer<typeof codeIntelligenceProblemsResponseSchema>['problems'][number];
type RenameReview=z.infer<typeof renamePlanResponseSchema>['review'];
type NavigationResult=z.infer<typeof navigationResultSchema>;
const count=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const boundedId=z.string().min(1).max(256);
const operationEvidenceSchema=z.strictObject({
 id:boundedId,threadId:boundedId,revision:count,kind:z.string().min(1).max(200),description:z.string().max(4096),
 args:z.record(z.string(),z.unknown()),resourceIds:z.array(boundedId).max(100),preconditions:z.record(z.string(),z.string().max(1024)),
 status:z.enum(['prepared','running','succeeded','failed','cancelled','unknown']),approved:z.boolean(),result:z.unknown().optional(),error:z.string().max(4096).optional(),errorCode:z.string().max(200).optional(),createdAt:z.string().max(64),
 foregroundTransfer:z.strictObject({
  workId:boundedId,state:z.enum(['PENDING','CONTINUED','TERMINATED','SUPERSEDED','EXPIRED']),revision:count,offeredAt:z.string().max(64),decidedAt:z.string().max(64).optional(),deadlineMs:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  command:z.strictObject({executable:z.string().max(4096),argv:z.array(z.string().max(4096)).max(128),cwd:z.string().max(4096)}),
 }).optional(),
});
const invalid=()=>new Error('The code intelligence response is invalid.');
const checked=<S extends z.ZodTypeAny>(schema:S,value:unknown):z.output<S>=>{const parsed=schema.safeParse(value);if(!parsed.success)throw invalid();return parsed.data;};
const get=<S extends z.ZodTypeAny>(schema:S,url:string,signal?:AbortSignal)=>getJson<unknown>(url, signal).then(value=>checked(schema,value));
const post=<S extends z.ZodTypeAny>(schema:S,url:string,body:unknown)=>postJson<unknown>(url,body).then(value=>checked(schema,value));
const errorText=(error:unknown)=>error instanceof Error?error.message:'Code intelligence is unavailable.';
const stateLabel=(state:DiagnosticObservationV1['state'])=>state==='CURRENT'?'Current':state==='STALE'?'Stale':'Unavailable';
const previewNote=(state:EditPreviewV1['state'])=>state==='STREAMING_UNAPPLIED'?'Streaming arguments; approval is unavailable until complete arguments are validated.':state==='READY_UNAPPLIED'?'Approval requires validated final arguments and current preimages in the conversation.':state==='INVALID'?'Preview invalidated; rebuild a fresh preview before approval.':state==='CONFLICT'?'Target file changed after preview; prepare a fresh exact edit preview.':'Applied through a confirmed approved write.';
const diagLabel=(diagnostic:CodeDiagnostic)=>`${diagnostic.severity} · line ${diagnostic.range.start.line+1}, column ${diagnostic.range.start.character+1}`;

function DiagnosticRows({title,rows,empty}:{title:string;rows:{record:ProblemRecord;diagnostic:CodeDiagnostic}[];empty:string}){
 return <section className="code-intelligence-group" aria-label={title}><h4>{title}</h4>{rows.length===0?<p className="panel-note">{empty}</p>:<ul>{rows.map(({record,diagnostic},index)=><li key={record.id+':'+index}><button type="button" title={`${record.relativePath} · ${diagLabel(diagnostic)} · observed ${record.observation.observedAt}`}><span>{diagnostic.message}</span><small>{record.relativePath}:{diagnostic.range.start.line+1}:{diagnostic.range.start.character+1}</small></button></li>)}</ul>}</section>;
}

/** M07 supported Files/Changes reader. It shows only host-persisted,
 * revision-bound facts; unavailable or disabled capabilities stay explicit. */
export function CodeIntelligencePanel({base,query,active}:{base:string;query:URLSearchParams;active:boolean}){
 const[capability,setCapability]=useState<Capability|null>(null);
 const[problems,setProblems]=useState<ProblemRecord[]>([]);
 const[previews,setPreviews]=useState<EditPreviewV1[]>([]);
 const[error,setError]=useState('');
 const[actionError,setActionError]=useState('');
 const[recoveryId,setRecoveryId]=useState('');
 const[recovery,setRecovery]=useState<RenameRecoveryResult|null>(null);
 const[busy,setBusy]=useState(false);
 const[renamePath,setRenamePath]=useState('');
 const[renameLine,setRenameLine]=useState('0');
 const[renameCharacter,setRenameCharacter]=useState('0');
 const[renameNewName,setRenameNewName]=useState('');
 const[renamePlan,setRenamePlan]=useState<RenamePlanV1|null>(null);
 const[renameReview,setRenameReview]=useState<RenameReview>([]);
 const[preparedRename,setPreparedRename]=useState<Operation|null>(null);
 const[navigateKind,setNavigateKind]=useState<'definition'|'references'|'implementation'|'hover'>('definition');
 const[navigation,setNavigation]=useState<NavigationResult|null>(null);
 const suffix='?'+query.toString(),loadKey=base+suffix;
 const loadFence=useRef({key:'',generation:0,inFlight:false});
 const pollController=useRef<AbortController|null>(null);
 const load=useCallback(async(signal?:AbortSignal)=>{
  const fence=loadFence.current;
  if(fence.key!==loadKey){fence.key=loadKey;fence.generation++;fence.inFlight=false;}
  if(fence.inFlight)return;
  const generation=++fence.generation;fence.inFlight=true;
  const current=()=>loadFence.current.key===loadKey&&loadFence.current.generation===generation&&!signal?.aborted;
  try{
   const cap=await get(codeIntelligenceCapabilitySchema,base+'/intelligence/capability'+suffix,signal);
   if(!current())return;
   setCapability(cap);setError('');
   if(cap.intelligence){
    const [problemResult,previewResult]=await Promise.all([
     get(codeIntelligenceProblemsResponseSchema,base+'/intelligence/problems'+suffix,signal),
     get(editPreviewsResponseSchema,base+'/previews'+suffix,signal),
    ]);
    if(!current())return;
    setProblems(problemResult.problems);setPreviews(previewResult.previews);
   }else{setProblems([]);setPreviews([]);}
  }catch(cause){if(current())setError(errorText(cause));}
  finally{if(loadFence.current.key===loadKey&&loadFence.current.generation===generation)loadFence.current.inFlight=false;}
 },[base,suffix,loadKey]);
 useEffect(()=>{if(!active)return;const controller=new AbortController(),fence=loadFence.current;pollController.current=controller;void load(controller.signal);const timer=setInterval(()=>void load(controller.signal),5000);return()=>{if(pollController.current===controller)pollController.current=null;fence.inFlight=false;fence.generation++;controller.abort();clearInterval(timer);};},[active,load]);
 const refresh=()=>void load(pollController.current?.signal);
 if(!capability){
  if(!error)return null;
  return <section className="code-intelligence-panel" aria-label="Code intelligence"><header><h3>Code intelligence</h3><button type="button" onClick={refresh}>Refresh</button></header><p role="status" className="error-text">{error}</p></section>;
 }
 const introduced=problems.flatMap(record=>record.introduced.map(diagnostic=>({record,diagnostic})));
 const existing=problems.flatMap(record=>record.existing.map(diagnostic=>({record,diagnostic})));
 const stale=problems.filter(record=>record.observation.state==='STALE');
 const unavailable=problems.filter(record=>record.observation.state==='UNAVAILABLE');
 const serverMissing=Object.entries(capability.languageServers).filter(([,installed])=>!installed).map(([language])=>language);
 const recover=async()=>{
  if(!recoveryId.trim())return;setBusy(true);setActionError('');
  try{setRecovery(await post(renameRecoveryResultSchema,base+'/intelligence/rename',{threadId:query.get('threadId')??undefined,planId:recoveryId.trim(),command:'recover'}));}
  catch(cause){setActionError(errorText(cause));}finally{setBusy(false);}
 };
 const inspectJournal=async()=>{
  if(!recoveryId.trim())return;setBusy(true);setActionError('');
  try{setRecovery(await post(renameRecoveryResultSchema,base+'/intelligence/rename',{threadId:query.get('threadId')??undefined,planId:recoveryId.trim(),command:'inspect'}));}
  catch(cause){setActionError(errorText(cause));}finally{setBusy(false);}
 };
 const planRename=async()=>{
  setBusy(true);setActionError('');setRenamePlan(null);setRenameReview([]);setPreparedRename(null);
  try{
   const language=/\.py$/i.test(renamePath)?'python':/\.(js|jsx|mjs|cjs)$/i.test(renamePath)?'javascript':'typescript';
   const result=await post(renamePlanResponseSchema,base+'/intelligence/rename',{threadId:query.get('threadId')??undefined,language,path:renamePath.trim(),position:{line:Number(renameLine),character:Number(renameCharacter)},newName:renameNewName.trim(),command:'plan'});
   setRenamePlan(result.plan);setRenameReview(result.review);setRecoveryId(result.plan.planId);
  }catch(cause){setActionError(errorText(cause));}finally{setBusy(false);}
 };
 const navigate=async()=>{
  setBusy(true);setActionError('');setNavigation(null);
  try{
   const language=/\.py$/i.test(renamePath)?'python':/\.(js|jsx|mjs|cjs)$/i.test(renamePath)?'javascript':'typescript';
   setNavigation(await post(navigationResultSchema,base+'/intelligence/navigate',{threadId:query.get('threadId')??undefined,language,path:renamePath.trim(),position:{line:Number(renameLine),character:Number(renameCharacter)},kind:navigateKind}));
  }catch(cause){setActionError(errorText(cause));}finally{setBusy(false);}
 };
 const prepareRename=async()=>{
  if(!renamePlan)return;setBusy(true);setActionError('');
  try{setPreparedRename(await post(operationEvidenceSchema,base+'/intelligence/rename',{threadId:query.get('threadId')??undefined,plan:renamePlan,command:'prepare'}));}
  catch(cause){setActionError(errorText(cause));}finally{setBusy(false);}
 };
 return <section className="code-intelligence-panel" aria-label="Code intelligence">
  <header><h3>Code intelligence</h3><button type="button" onClick={refresh}>Refresh</button></header>
  {error&&<p role="status" className="error-text">{error}</p>}
  {actionError&&<p role="alert" className="error-text">{actionError}</p>}
  {serverMissing.length>0&&<p className="panel-note">Language server unavailable for {serverMissing.join(', ')}; diagnostics remain unsupported rather than using a fallback.</p>}
  {capability.executionBackend!=='available'&&<p className="panel-note">Approved execution backend unavailable ({capability.executionBackend}); live language-server and debugger execution are disabled.</p>}
  <section aria-label="Problems"><h4>Problems</h4>
   {unavailable.length>0&&<p className="panel-note">Baseline unavailable or diagnostics unavailable for {unavailable.length} file{unavailable.length===1?'':'s'}; existing errors are not labelled new.</p>}
   <DiagnosticRows title="Introduced" rows={introduced} empty="No introduced diagnostics are currently recorded."/>
   <DiagnosticRows title="Existing without baseline" rows={existing} empty="No existing baseline-unavailable diagnostics are currently recorded."/>
   <section className="code-intelligence-group" aria-label="Stale diagnostics"><h4>Stale</h4>{stale.length===0?<p className="panel-note">No stale diagnostics.</p>:<ul>{stale.map(record=><li key={record.id}><span>{record.relativePath}</span><small>{stateLabel(record.observation.state)} · revision {record.observation.documentVersion}</small></li>)}</ul>}</section>
  </section>
  <section aria-label="Edit previews"><h4>Edit previews</h4>{previews.length===0?<p className="panel-note">No streamed edit previews are open for this conversation.</p>:<ul>{previews.map(preview=><li key={preview.previewId} data-preview-state={preview.state}><strong>{preview.state.replaceAll('_',' ')}</strong>{(preview.state==='STREAMING_UNAPPLIED'||preview.state==='READY_UNAPPLIED')&&<span className="badge">Not applied</span>}<small>{preview.targetFiles.length} file{preview.targetFiles.length===1?'':'s'} · {previewNote(preview.state)}</small>{preview.state!=='STREAMING_UNAPPLIED'&&preview.targetFiles.length>0&&<ul aria-label="Preview targets">{preview.targetFiles.map(file=><li key={file.path}><code>{file.path}</code><small>{file.beforeDigest?`before ${file.beforeDigest.slice(0,12)}`:'preimage unavailable'} → proposed {file.proposedDigest.slice(0,12)}</small></li>)}</ul>}</li>)}</ul>}</section>
  <section aria-label="Rename"><h4>Rename</h4>
   {!capability.rename?<p className="panel-note">Rename is disabled by the host; no rename control is offered.</p>:<>
    <div className="rename-form">
     <label>File <input value={renamePath} onChange={event=>setRenamePath(event.target.value)} placeholder="src/example.ts"/></label>
     <label>Line <input inputMode="numeric" value={renameLine} onChange={event=>setRenameLine(event.target.value)}/></label>
     <label>Column <input inputMode="numeric" value={renameCharacter} onChange={event=>setRenameCharacter(event.target.value)}/></label>
     <label>New name <input value={renameNewName} onChange={event=>setRenameNewName(event.target.value)}/></label>
     <button type="button" disabled={busy||!renamePath.trim()||!renameNewName.trim()||serverMissing.includes(/\.py$/i.test(renamePath)?'python':/\.(js|jsx|mjs|cjs)$/i.test(renamePath)?'javascript':'typescript')} title={serverMissing.length?'The approved language server is unavailable':'Plan the rename without writing'} onClick={()=>void planRename()}>Review rename</button>
    </div>
    {renamePlan&&<section className="rename-review" aria-label="Rename review">
     <p className="panel-note">Review every file and exact before/after hunk. Preparing creates one ordinary operation approval; no write occurs unless that operation is approved.</p>
     {renameReview.map(file=><section key={file.path}><strong>{file.path}</strong><small>before {file.beforeDigest.slice(0,12)}</small>{file.hunks.map((hunk,index)=><pre key={index} aria-label={`Hunk ${index+1}`}>{'- '+(hunk.beforeText||'∅')+'\n+ '+(hunk.afterText||'∅')}</pre>)}</section>)}
     <button type="button" disabled={busy||!!preparedRename} onClick={()=>void prepareRename()}>{preparedRename?'Approval prepared':'Prepare one rename approval'}</button>
     {preparedRename&&<p className="panel-note">Approve operation {preparedRename.id} in the conversation to apply this exact plan. Changed preimages stop the write before the first edit.</p>}
    </section>}
   </>}
   <p className="panel-note">Journal inspection is read-only and remains available when rename admission is disabled. Recovery is effectful: it restores only files whose current bytes exactly match the recorded postimage and preserves external edits as conflicts.</p>
   <div className="code-intelligence-recovery"><label>Rename plan ID <input value={recoveryId} onChange={event=>{setRecoveryId(event.target.value);setRecovery(null);}} placeholder="Inspect or recover a reviewed plan ID"/></label><button type="button" disabled={busy||!recoveryId.trim()} onClick={()=>void inspectJournal()}>Inspect journal</button>{capability.rename&&<button type="button" disabled={busy||!recoveryId.trim()} onClick={()=>void recover()}>Run recovery</button>}</div>
   {recovery&&<ul aria-label="Rename journal result">{recovery.entries.map(entry=><li key={entry.path} data-disposition={entry.disposition}><span>{entry.path}</span><strong>{entry.disposition}</strong>{entry.detail&&<small>{entry.detail}</small>}</li>)}</ul>}
  </section>
  <section aria-label="Semantic navigation"><h4>Semantic navigation</h4>
   <div className="rename-form"><span>Kind {(['definition','references','implementation','hover'] as const).map(kind=><button key={kind} type="button" aria-pressed={navigateKind===kind} onClick={()=>setNavigateKind(kind)}>{kind}</button>)}</span><button type="button" disabled={busy||!renamePath.trim()||!capability.intelligence||serverMissing.includes(/\.py$/i.test(renamePath)?'python':/\.(js|jsx|mjs|cjs)$/i.test(renamePath)?'javascript':'typescript')} title={serverMissing.length?'The approved confined language server is unavailable':'Navigate without writing'} onClick={()=>void navigate()}>Navigate using the file and position above</button></div>
   {navigation&&(navigation.locations.length===0?<p className="panel-note">No granted-root locations were returned.</p>:<ul>{navigation.locations.map((location,index)=><li key={location.path+index}><span>{location.path}</span><small>line {location.range.start.line+1}, column {location.range.start.character+1}</small></li>)}</ul>)}
   {navigation?.truncated&&<p className="panel-note">Results were truncated at the bounded limit.</p>}
  </section>
  <section aria-label="Debugger"><h4>Debugger</h4>
   <div className="debug-command-groups"><div><strong>Inspect</strong><button type="button" disabled title={capability.debuggerBackend?'No paused approved session is selected':'Missing approved debugger backend or platform confinement proof'}>Threads</button><button type="button" disabled title={capability.debuggerBackend?'No paused approved session is selected':'Missing approved debugger backend or platform confinement proof'}>Variables</button></div><div><strong>Run / Continue / Step</strong><button type="button" disabled title="Effectful execution requires current approval and platform confinement proof">Run</button><button type="button" disabled title="Effectful execution requires current approval and platform confinement proof">Continue</button><button type="button" disabled title="Effectful execution requires current approval and platform confinement proof">Step</button></div></div>
   {!capability.debugger&&<p className="panel-note">Debugger is disabled by the host.</p>}{capability.debugger&&!capability.debuggerBackend&&<p className="panel-note">No proven debugger backend is installed; execution controls remain unavailable.</p>}
  </section>
 </section>;
}
