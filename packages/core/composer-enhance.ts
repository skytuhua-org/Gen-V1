import {randomUUID} from 'node:crypto';
import {HarnessError,type RuntimeAdapter,type RunContext,type RuntimeEvent,type RuntimeUsage} from '../contracts/index.ts';
import {modelOnlyTransportSessionId} from '../runtime/model-only.ts';

export const ENHANCE_LIMITS={draftBytes:8*1024,projectBytes:8*1024,frameBytes:40*1024,outputBytes:24*1024,timeoutMs:15000} as const;
export type EnhanceTarget={kind:'thread';threadId:string;modelId?:string}|{kind:'new';modelId:string};
export interface EnhanceRequest {draft:string;target:EnhanceTarget}
export interface EnhanceResult {draft:string;usedProjectContext:boolean;usage?:Partial<RuntimeUsage>}
export interface ProjectNote {filename:string;text:string}
/** Admission result resolved server-side. assertCurrent rechecks the exact
 * owner state at capture, dispatch and settlement boundaries. */
export interface EnhanceBasis {modelId:string;accountId:string|null;assertCurrent():void;capture(signal:AbortSignal):Promise<ProjectNote[]|undefined>}
interface Owner {context:RunContext;control:AbortController;basis?:EnhanceBasis;capturing?:Promise<ProjectNote[]|undefined>;usedProjectContext:boolean;creating?:Promise<RuntimeAdapter>;startup?:Promise<void>;closed:boolean;timedOut:boolean;closing?:Promise<void>;failure?:HarnessError;text:string;usage:Partial<RuntimeUsage>;result:Promise<EnhanceResult>;resolve(value:EnhanceResult):void;reject(error:unknown):void;timer:ReturnType<typeof setTimeout>}
const same=(left:RunContext,right:RunContext)=>left.threadId===right.threadId&&left.runId===right.runId&&left.epoch===right.epoch;
export const ENHANCE_INVALID_DRAFT='Enhancement requires a nonblank draft of at most 8 KiB.';
export function assertEnhanceDraft(draft:string):void{if(typeof draft!=='string'||!draft.trim()||Buffer.byteLength(draft)>ENHANCE_LIMITS.draftBytes)throw new HarnessError('ENHANCE_INVALID_DRAFT',ENHANCE_INVALID_DRAFT);}

/** Strict single-key {"draft":"..."}; no fences, extra keys or control text. */
export function parseEnhancement(text:string):string|null {
 try{const output:unknown=JSON.parse(text);
  if(!/^\s*\{\s*"draft"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*$/u.test(text)||!output||typeof output!=='object'||Array.isArray(output)||Object.keys(output).length!==1)return null;
  const value=(output as {draft:unknown}).draft;
  if(typeof value!=='string'||!value.trim()||Buffer.byteLength(value)>ENHANCE_LIMITS.draftBytes||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/u.test(value))return null;
  return value;
 }catch{return null;}
}

/** Count the complete frame; drop trailing notes before failing an unchanged draft. */
function enhancementFrame(draft:string,notes:readonly ProjectNote[]|undefined):{prompt:string;usedProjectContext:boolean} {
 const selected=[...(notes??[])];
 for(;;){
  const prompt='Quoted draft and project notes JSON:\n'+JSON.stringify({draft,projectNotes:selected});
  if(Buffer.byteLength(prompt)<=ENHANCE_LIMITS.frameBytes)return{prompt,usedProjectContext:selected.length>0};
  if(!selected.length)throw new HarnessError('ENHANCE_INVALID_DRAFT','The draft cannot fit within the enhancement input limit.');
  selected.pop();
 }
}
export function enhancePrompt(draft:string,notes:readonly ProjectNote[]|undefined):string{return enhancementFrame(draft,notes).prompt;}

/** One active rewrite per host; runtime disposal is the only slot release. */
export class ComposerEnhance {
 private owner?:Owner;
 private disposed=false;
 constructor(private hooks:{factory:()=>RuntimeAdapter|Promise<RuntimeAdapter>;basis:(input:EnhanceRequest)=>EnhanceBasis|Promise<EnhanceBasis>}){}
 get busy():boolean{return this.owner!==undefined;}
 request(input:EnhanceRequest,signal?:AbortSignal):Promise<EnhanceResult> {
  if(this.disposed||signal?.aborted)throw new HarnessError('ENHANCE_CANCELLED','The enhancement was cancelled.');
  assertEnhanceDraft(input.draft);
  // No queue: the slot is reserved synchronously before any admission await.
  if(this.owner)throw new HarnessError('ENHANCE_BUSY','Another enhancement is still running.');
  let resolve!:(value:EnhanceResult)=>void,reject!:(error:unknown)=>void;
  const result=new Promise<EnhanceResult>((yes,no)=>{resolve=yes;reject=no;});
  const owner:Owner={control:new AbortController(),context:{threadId:'enhance-'+randomUUID(),runId:randomUUID(),epoch:0},usedProjectContext:false,closed:false,timedOut:false,text:'',usage:{},result,resolve,reject,timer:setTimeout(()=>{owner.timedOut=true;const failure=new HarnessError('ENHANCE_TIMEOUT','Enhancement timed out.');owner.reject(failure);void this.close(owner,false,failure).catch(()=>{});},ENHANCE_LIMITS.timeoutMs)};
  owner.timer.unref?.();this.owner=owner;
  const abort=()=>void this.close(owner,false,new HarnessError('ENHANCE_CANCELLED','The enhancement was cancelled.')).catch(()=>{});
  signal?.addEventListener('abort',abort,{once:true});
  void this.run(owner,input).finally(()=>signal?.removeEventListener('abort',abort));
  return result;
 }
 private async run(owner:Owner,input:EnhanceRequest):Promise<void> {
  try{
   owner.basis=await this.hooks.basis(input);
   if(owner.closed)return;
   owner.capturing=Promise.resolve().then(()=>owner.closed?undefined:owner.basis!.capture(owner.control.signal));
   const notes=await owner.capturing;
   if(owner.closed)return;
   const frame=enhancementFrame(input.draft,notes);
   owner.usedProjectContext=frame.usedProjectContext;
   owner.basis.assertCurrent();
   // The isolated adapter exists only after full admission succeeded.
   owner.creating=Promise.resolve().then(()=>this.hooks.factory());
   const adapter=await owner.creating;
   if(owner.closed)return;
   adapter.configure({onEvent:event=>this.event(owner,event),onTool:async()=>{void this.close(owner,false,new HarnessError('ENHANCE_PROVIDER','Enhancement attempted a denied tool.')).catch(()=>{});throw new HarnessError('ENHANCE_TOOL_DENIED','Tools are unavailable to composer enhancement.');}});
   owner.startup=Promise.resolve().then(()=>{if(owner.closed)throw new HarnessError('CANCELLED_RUN','Enhancement context changed.');owner.basis!.assertCurrent();return adapter.start({...owner.context,modelId:owner.basis!.modelId,accountId:owner.basis!.accountId,sessionPath:null,transportSessionId:modelOnlyTransportSessionId('composer-enhance',[input.target.kind==='thread'?'thread':'new',input.target.kind==='thread'?input.target.threadId:null,owner.basis!.modelId,owner.basis!.accountId]),inputId:owner.context.runId,inputIds:[owner.context.runId],resources:[],prompt:frame.prompt});});
   await owner.startup;
  }catch(error){if(!owner.closed)await this.close(owner,false,error instanceof HarnessError?error:undefined).catch(()=>{});}
 }
 private event(owner:Owner,event:RuntimeEvent):void {
  if(owner.closed||this.owner!==owner||!same(owner.context,event))return;
  if(event.type==='usage'&&event.usage&&typeof event.usage==='object')for(const field of ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','cost'] as const){const value=(event.usage as Record<string,unknown>)[field];if(value===null||typeof value==='number'&&Number.isFinite(value)&&value>=0)owner.usage[field]=value;}
  if(event.type==='assistant.message'||event.type==='assistant.delta'){
   const value=event.type==='assistant.message'?event.content:event.delta;
   if(typeof value!=='string'){void this.close(owner,false).catch(()=>{});return;}
   owner.text=event.type==='assistant.message'?value:owner.text+value;
   if(Buffer.byteLength(owner.text)>ENHANCE_LIMITS.outputBytes)void this.close(owner,false,new HarnessError('ENHANCE_INVALID_OUTPUT','Enhancement output exceeded its limit.')).catch(()=>{});
  }
  if(event.type==='error')void this.close(owner,false,new HarnessError('ENHANCE_PROVIDER','The configured model failed the enhancement.')).catch(()=>{});
  if(event.type==='settled')void this.close(owner,!event.aborted).catch(()=>{});
 }
 private close(owner:Owner,success:boolean,failure?:HarnessError):Promise<void> {
  owner.closed=true;
  if(failure&&!owner.failure)owner.failure=failure;
  if(!success)owner.control.abort();
  if(owner.closing)return owner.closing;
  owner.closing=Promise.resolve().then(async()=>{
   // A deadline settles the caller immediately, while guarded capture and native cleanup retain the slot.
   if(owner.capturing)await Promise.allSettled([owner.capturing]);
   let cleanupFailed=false;
   try{const adapter=await owner.creating;if(adapter){if(!success)try{await adapter.cancel(owner.context);}catch{/* Disposal must still confirm teardown. */}try{await adapter.dispose();}catch{cleanupFailed=true;}}}
   catch(error){success=false;if(!owner.failure&&error instanceof HarnessError)owner.failure=error;}
   if(owner.startup){const [startup]=await Promise.allSettled([owner.startup]);if(startup.status==='rejected'){success=false;if(!owner.failure&&startup.reason instanceof HarnessError)owner.failure=startup.reason;}}
   // The caller deadline covers settlement and teardown; it never releases the native slot.
   clearTimeout(owner.timer);
   const draft=success&&!owner.timedOut&&!cleanupFailed?parseEnhancement(owner.text):null;
   if(draft===null){
    owner.reject(owner.failure??(owner.timedOut?new HarnessError('ENHANCE_TIMEOUT','Enhancement timed out.'):success?new HarnessError('ENHANCE_INVALID_OUTPUT','The model returned an unusable enhancement.'):new HarnessError('ENHANCE_PROVIDER','The configured model failed the enhancement.')));
   }else{
    try{owner.basis!.assertCurrent();owner.resolve({draft,usedProjectContext:owner.usedProjectContext,...(Object.keys(owner.usage).length?{usage:{...owner.usage}}:{})});}
    catch(error){owner.reject(error);}
   }
   if(!cleanupFailed&&this.owner===owner)this.owner=undefined;
   if(cleanupFailed)throw new HarnessError('ENHANCE_CLEANUP_FAILED','Enhancement cleanup did not finish. Account ownership remains held.');
  });
  return owner.closing;
 }
 async cancel():Promise<void>{if(this.owner)await this.close(this.owner,false,new HarnessError('ENHANCE_CANCELLED','The enhancement was cancelled.'));}
 async dispose():Promise<void>{this.disposed=true;await this.cancel();}
}
