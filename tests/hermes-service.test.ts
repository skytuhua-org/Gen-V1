import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm,stat,writeFile,readFile} from 'node:fs/promises';
import { sha256Hex } from '../packages/core/hash.ts';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Service} from '../packages/core/service.ts';
import {Store} from '../packages/storage/store.ts';
import type {RunContext,RuntimeAdapter,RuntimeCallbacks,StartRun,Thread} from '../packages/contracts/index.ts';
import type {SkillDetail,SkillProposal} from '../packages/contracts/skills.ts';
import {accountResolver,beginAccountLogin} from '../packages/core/accounts.ts';
import {createHermesRuntime} from '../packages/runtime-hermes/index.ts';
import type {HermesClient} from '../packages/runtime-hermes/client.ts';
import {HermesSourceLibrary} from '../packages/runtime-hermes/library.ts';
import {__setCapabilityFlagForTests} from '../packages/core/capability-flags.ts';
import {CheckpointService,type StoredCheckpoint} from '../packages/workspace/checkpoints.ts';
import {workspaceOwnerScope} from '../packages/workspace/edit-journal.ts';
import {readRestorePlan,readRestoreResult} from '../apps/web/src/file-checkpoint-api.ts';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{__setCapabilityFlagForTests('workspace.provenanceV1',undefined);for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(useHermes=false){
 const directory=await mkdtemp(join(tmpdir(),'hermes-service-')),store=new Store(directory);let callbacks!:RuntimeCallbacks;const starts:StartRun[]=[];
 const runtime:RuntimeAdapter={configure:value=>{callbacks=value;},models:async()=>[{id:'openai/source-test',provider:'openai',name:'Scripted source transport'}],start:async input=>{starts.push(input);},followUp:async input=>{starts.push(input);},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{}};
 const sourceCalls=vi.fn(async(_method:string,_params?:Record<string,unknown>)=>({prompt:'ORIGINAL LEARN PROMPT'}));
 const controller={reviewBusy:false,sourceBusy:false,cancelBackground:vi.fn(async()=>{}),sourceRequest<T>(method:string,params?:Record<string,unknown>){return sourceCalls(method,params) as Promise<T>;}};
 const detail:SkillDetail={skill:{name:'source',description:'Source fixture',category:'general',revision:1,state:'active',enabled:true,protected:false,origin:'user',managed:false,author:'user',createdAt:'',updatedAt:'',lastUsedAt:null,useCount:0,patchCount:0},content:'source',files:[],versions:[],nextVersionOffset:null};
 const proposal:SkillProposal={id:'source',createdAt:'',status:'pending',actor:{kind:'user'},targets:[],operations:[]};
 const library={initialize:vi.fn(async()=>({migrated:0})),refresh:vi.fn(async()=>{}),command:vi.fn(async(command:{id:string})=>({commandId:command.id,eventSeq:store.sequence,result:{status:'applied',changes:[]}})),view:vi.fn(async()=>detail),proposal:vi.fn(async()=>proposal)};
 const sources:ReturnType<typeof stopSource>[]=[];
 const hermes=useHermes?createHermesRuntime({
  dataDir:directory,nativeCatalog:runtime,hostTools:[],accounts:accountResolver(store),onSourceEvent:event=>service.sourceEvent(event),
 },{createClient:options=>{const source=stopSource(options);sources.push(source);return source;}}):undefined;
 const sourceLibrary=hermes?new HermesSourceLibrary({store,source:{request:(method,params)=>hermes.sourceRequest(method,params)}}):library;
 const service=new Service(store,hermes??runtime,{source:{runtime:hermes??controller,library:sourceLibrary},approvedWriteHooks:true});
 cleanup.push(async()=>{try{await service.dispose();}finally{store.close();await rm(directory,{recursive:true,force:true,maxRetries:5});}});
 const send=(type:string,payload:Record<string,unknown>={},threadId?:string)=>service.command({id:crypto.randomUUID(),type,payload,threadId});
 return {service,store,controller,library,starts,send,sourceCalls,hermes,sources,get callbacks(){return callbacks;}};
}
function stopSource(options:ConstructorParameters<typeof HermesClient>[0]){
 const admitted:RunContext[]=[];
 const cancel=vi.fn(async()=>({accepted:true})),cancelBackground=vi.fn(async()=>({accepted:true}));
 const curate=vi.fn(async()=>({success:true}));
 const request=async<T>(method:string,params?:Record<string,unknown>):Promise<T>=>{
  if(method==='hello')return {protocolVersion:1,engineClass:'run_agent.AIAgent',sourceCommit:'c627ec84664d43e0b18b95d9d86d8963747d56c7'} as T;
  if(method==='agent.start'){admitted.push(params!.ctx as RunContext);return {accepted:true} as T;}
  if(method==='agent.cancel')return await cancel() as T;
  if(method==='agent.cancelBackground')return await cancelBackground() as T;
  if(method==='skills.snapshot')return {catalog:{skills:[],archived:[],usage:{}},inspections:{},proposals:[]} as T;
  if(method==='skills.curate')return await curate() as T;
  return {} as T;
 };
 const event=(name:string,ctx=admitted.at(-1)!)=>options.onEvent?.({event:name,ctx:{...ctx,phase:'foreground'},data:{}});
 return {admitted,cancel,cancelBackground,curate,request,event,fail:()=>options.onFailure?.(Error('Synthetic source worker failure')),dispose:vi.fn(async()=>{})};
}
async function hermesRun(x:Awaited<ReturnType<typeof fixture>>,thread?:Thread){
 thread??=(await x.send('thread.create')).result as Thread;
 await x.send('message.send',{content:'Run the synthetic source',modelId:'openai/source-test'},thread.id);
 await vi.waitFor(()=>expect(x.sources.at(-1)?.admitted.at(-1)?.threadId).toBe(thread.id));
 const source=x.sources.at(-1)!,{threadId,runId,epoch}=source.admitted.at(-1)!;
 return {thread,source,ctx:{threadId,runId,epoch}};
}
it('retries the held Hermes owner through Stop after foreground settlement',async()=>{
 const x=await fixture(true),{thread,source,ctx}=await hermesRun(x),hermes=x.hermes!;
 source.event('foreground_settled');
 source.event('review_started');
 expect(x.service.thread(thread.id)).toMatchObject({runId:null,epoch:ctx.epoch});
 source.dispose.mockRejectedValueOnce(Error('Synthetic first source disposal failure'));
 source.fail();
 await vi.waitFor(()=>expect(source.dispose).toHaveBeenCalledOnce());
 expect(hermes.reviewBusy).toBe(true);
 expect(x.store.all('accountUse')).toHaveLength(1);
 await expect(x.send('run.stop',{},thread.id)).resolves.toMatchObject({result:{stopped:true,nativeOwner:ctx}});
 expect(source.dispose).toHaveBeenCalledTimes(2);
 expect(x.store.all('accountUse')).toHaveLength(0);
 expect(hermes.reviewBusy).toBe(false);
 expect(x.store.snapshot().learning).toMatchObject({status:'idle',lastReview:{sourceRunId:ctx.runId,status:'cancelled',cleanupConfirmed:true}});
});
it('acknowledges the exact failed Stop receipt after the Hermes owner confirms cleanup',async()=>{
 const x=await fixture(true),{thread,source,ctx}=await hermesRun(x),hermes=x.hermes!;
 const command={id:'hermes-stop-replay',type:'run.stop',threadId:thread.id,payload:{}};
 source.cancel.mockRejectedValueOnce(Error('Synthetic missing cancel acknowledgement'));
 source.dispose.mockRejectedValueOnce(Error('Synthetic first source disposal failure'));
 await expect(x.service.command(command)).rejects.toThrow('Hermes owned cleanup could not be confirmed');
 const receipt=x.store.receipt(command);
 expect(receipt).toMatchObject({result:{stopped:true,nativeOwner:ctx}});
 expect(x.store.all('accountUse')).toHaveLength(1);
 expect(()=>beginAccountLogin(x.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));
 await hermes.cancel(ctx);
 expect(source.dispose).toHaveBeenCalledTimes(2);
 expect(x.store.all('accountUse')).toHaveLength(0);
 await expect(x.service.command(command)).resolves.toEqual(receipt);
});
it('does not retry another thread’s held Hermes review when stopping an unrelated thread',async()=>{
 const x=await fixture(true),{source,thread}=await hermesRun(x);
 const other=(await x.send('thread.create')).result as Thread;
 source.event('foreground_settled');
 source.dispose.mockRejectedValueOnce(Error('Synthetic first source disposal failure'));
 source.fail();
 await vi.waitFor(()=>expect(source.dispose).toHaveBeenCalledOnce());
 await expect(x.send('run.stop',{},other.id)).resolves.toMatchObject({result:{stopped:true}});
 expect(source.cancelBackground).not.toHaveBeenCalled();
 expect(source.dispose).toHaveBeenCalledOnce();
 expect(x.store.all('accountUse')).toHaveLength(1);
 expect(()=>beginAccountLogin(x.store,'openai',null)).toThrow(expect.objectContaining({code:'ACCOUNT_BUSY'}));
 await x.send('run.stop',{},thread.id);
 expect(source.dispose).toHaveBeenCalledTimes(2);
 expect(x.store.all('accountUse')).toHaveLength(0);
});
it('stops only the owning thread’s explicit Hermes consolidation and waits for cleanup',async()=>{
 const x=await fixture(true),{source,thread,ctx}=await hermesRun(x);
 const other=(await x.send('thread.create')).result as Thread;
 source.event('foreground_settled');
 source.event('settled');
 await vi.waitFor(()=>expect(x.hermes!.reviewBusy).toBe(false));
 const previousStop={id:'stop-before-consolidation',type:'run.stop',threadId:thread.id,payload:{}};
 const previousReceipt=await x.service.command(previousStop),projectionEpoch=x.service.thread(thread.id).epoch;
 let finish!: (result:{success:boolean})=>void;
 source.curate.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const curating=x.send('learning.curate',{consolidate:true});
 void curating.catch(()=>{});
 const completed=vi.fn();
 let stop:ReturnType<typeof x.send>|undefined;
 try{
  await vi.waitFor(()=>expect(source.curate).toHaveBeenCalledOnce());
  expect(x.store.all('accountUse')).toHaveLength(1);
  await expect(x.service.command(previousStop)).resolves.toEqual(previousReceipt);
  await x.send('run.stop',{},other.id);
  expect(source.cancel).not.toHaveBeenCalled();
  expect(source.cancelBackground).not.toHaveBeenCalled();
  stop=x.send('run.stop',{},thread.id).then(receipt=>{completed();return receipt;});
  void stop.catch(()=>{});
  await new Promise<void>(resolve=>setImmediate(resolve));
  expect(source.cancel).toHaveBeenCalledOnce();
  await vi.waitFor(()=>expect(source.cancelBackground).toHaveBeenCalledOnce());
  expect(completed).not.toHaveBeenCalled();
  expect(x.store.all('accountUse')).toHaveLength(1);
  finish({success:true});
  const receipt=await stop;
  expect(receipt.result).toMatchObject({stopped:true,nativeOwner:{threadId:thread.id,epoch:ctx.epoch}});
  expect((receipt.result as {nativeOwner:RunContext}).nativeOwner.runId).not.toBe(ctx.runId);
  expect(x.service.thread(thread.id).epoch).toBe(projectionEpoch+1);
  expect(x.store.all('accountUse')).toHaveLength(0);
 }finally{finish?.({success:true});await Promise.allSettled([curating,stop]);}
});
it('initializes the canonical source library and routes explicit UI writes to it',async()=>{
 const x=await fixture();await x.service.recover();expect(x.library.initialize).toHaveBeenCalledOnce();expect(x.store.snapshot().learning?.supported).toBe(true);
 await x.send('skill.manage',{operations:[]});expect(x.library.command).toHaveBeenCalledWith(expect.objectContaining({type:'skill.manage'}));
 expect(await x.service.skillDetail('example')).toMatchObject({content:'source'});expect(await x.service.skillProposal('proposal')).toMatchObject({id:'source'});
});
async function preparedWrite(withProject=true,workspaceId:string|null='workspace'){
 const x=await fixture(),project=await mkdtemp(join(tmpdir(),'approved-write-project-'));cleanup.push(()=>rm(project,{recursive:true,force:true}));
 const path=join(project,'App.tsx'),info=await stat(project,{bigint:true}),identity={dev:String(info.dev),ino:String(info.ino)};await writeFile(path,'before');const thread=(await x.send('thread.create')).result as Thread;
 if(withProject)x.store.internal('fixture.project',thread.id,()=>{x.store.put('thread',thread.id,thread.id,{...thread,projectId:'project',...(workspaceId?{workspaceId}:{})});x.store.put('workspaceProjectRoot','project',null,{path:project,identity});x.store.put('workspaceProject','project',null,{id:'project',authority:{kind:'local'}});x.store.put('workspaceBinding','workspace',thread.id,{id:'workspace',threadId:thread.id,projectId:'project',path:project});});
 await x.send('message.send',{content:'Edit the granted file',modelId:'openai/source-test'},thread.id);await vi.waitFor(()=>expect(x.starts).toHaveLength(1));const run=x.starts[0];
 x.callbacks.onEvent({...run,type:'session',sessionPath:join(x.store.dataDir,'hermes','sessions','owned.json')});
 const grant=(await x.send('resource.grant',{kind:'file',path,writable:true},thread.id)).result as {id:string};
 const op=await x.service.tool({name:'file_replace_prepare',args:{resourceId:grant.id,content:'after',expectedSha256:sha256Hex('before')}},run) as {id:string;revision:number};
 return {...x,path,thread,run,op};
}
it.runIf(process.platform==='win32').each(['workspace',null])('keeps the old file before an approved edit and puts it back (working copy=%s)',async workspaceId=>{
 const x=await preparedWrite(true,workspaceId),{path,thread,op}=x,root=join(path,'..');
 await x.send('operation.approve',{operationId:op.id,revision:op.revision},thread.id);await x.service.dispatchOperation(op.id);
 expect(await readFile(path,'utf8')).toBe('after');
 const checkpoints=new CheckpointService(x.store),[saved]=x.store.all<StoredCheckpoint>('workspaceCheckpoint',thread.id);
 expect(saved).toMatchObject({label:'Before editing App.tsx',provenance:{kind:'guarded_write',operationId:op.id},files:[{path:'App.tsx',digest:sha256Hex('before')}]});
 expect(saved!.scope).toEqual(workspaceOwnerScope('project',thread.id,x.store.get<{id:string;path:string}>('workspaceBinding',workspaceId??'')??undefined));
 const plan=await checkpoints.planRestore(saved!.scope,{checkpointId:saved!.id,root,selectedPaths:['App.tsx'],approvalId:'approval'});
 expect(readRestorePlan(plan)).toMatchObject({planId:plan.id,selectedPaths:['App.tsx']});
 expect(readRestoreResult(await checkpoints.applyRestore(saved!.scope,{planId:plan.id,approvalId:'approval',root}))).toMatchObject({state:'APPLIED',restored:['App.tsx']});
 expect(await readFile(path,'utf8')).toBe('before');
});
it('fails closed on malformed operation approval evidence',async()=>{
 const x=await preparedWrite(),stored=x.store.get<Record<string,unknown>>('operation',x.op.id)!;
 x.store.internal('fixture.corrupt-operation',x.thread.id,()=>x.store.put('operation',x.op.id,x.thread.id,{...stored,revision:null}));
 await expect(x.send('operation.approve',{operationId:x.op.id,revision:x.op.revision},x.thread.id)).rejects.toMatchObject({code:'EXECUTION_CONTEXT_STORE_INVALID'});
});
it('fails closed on malformed workspace evidence before preimage capture',async()=>{
 __setCapabilityFlagForTests('workspace.provenanceV1',true);
 const x=await preparedWrite(),binding=x.store.get<Record<string,unknown>>('workspaceBinding','workspace')!;
 x.store.internal('fixture.corrupt-binding',x.thread.id,()=>x.store.put('workspaceBinding','workspace',x.thread.id,{...binding,path:null}));
 const operation=x.store.get('operation',x.op.id)!,service=x.service as unknown as {captureEditPreimage(operation:unknown,evidence:{path:string;bytes:Uint8Array;sha256:string}):Promise<void>};
 await expect(service.captureEditPreimage(operation,{path:x.path,bytes:Buffer.from('before'),sha256:sha256Hex('before')})).rejects.toMatchObject({code:'WORKSPACE_CUSTODY_STORE_INVALID'});
});
it('carries an actual approved replacement privately to the next idle source turn, never prepare or steering',async()=>{
 __setCapabilityFlagForTests('workspace.provenanceV1',true);
 const x=await preparedWrite(),{path,thread,run,op}=x;
 expect(await readFile(path,'utf8')).toBe('before');expect(x.store.all('outbox',thread.id)).toHaveLength(1);
 await x.send('operation.approve',{operationId:op.id,revision:op.revision},thread.id);await x.service.dispatchOperation(op.id);
 expect(await readFile(path,'utf8')).toBe('after');expect(x.store.get('operation',op.id)).toMatchObject({status:'succeeded',result:{bytes:5}});
 const receipts=x.store.all<{path:string;beforeDigest:string|null;afterDigest:string;beforeIdentity:{dev:string;ino:string}|null;boundedBlobRefs:unknown[]}>('workspaceEditReceipt',thread.id);
 expect(receipts).toHaveLength(1);expect(receipts[0]).toMatchObject({path:'App.tsx',beforeDigest:sha256Hex('before'),afterDigest:sha256Hex('after')});
 expect(receipts[0]!.beforeIdentity).toEqual({dev:expect.any(String),ino:expect.any(String)});expect(receipts[0]!.boundedBlobRefs.length).toBeGreaterThanOrEqual(2);
 // Negative causal settlement: every start-triggering input (send, dispatchOperation) is test-controlled and already awaited, so draining past a macrotask boundary is the exact settle point - a wrongly minted start would already be causally visible.
 await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));expect(x.starts).toHaveLength(1);
 await x.send('message.send',{content:'Ordinary steering still works',modelId:'openai/source-test'},thread.id);await vi.waitFor(()=>expect(x.starts).toHaveLength(2));expect(x.starts[1].runId).toBe(run.runId);expect(x.starts[1].completedWrites).toBeUndefined();
 const ids=x.starts.flatMap(input=>input.inputIds??[input.inputId]);x.callbacks.onEvent({...run,type:'input.processing',inputIds:ids});x.callbacks.onEvent({...run,type:'assistant.message',content:'Ready',inputIds:ids});x.callbacks.onEvent({...run,type:'settled'});
 await vi.waitFor(()=>expect(x.starts).toHaveLength(3));expect(x.starts[2].runId).not.toBe(run.runId);expect(x.starts[2].completedWrites).toMatchObject([{operationId:op.id,revision:op.revision,path,bytes:5,sha256:sha256Hex('after'),origin:{runId:run.runId,epoch:run.epoch},delivery:{runId:x.starts[2].runId,epoch:x.starts[2].epoch}}]);
 expect(x.starts[2].prompt).not.toContain(path);expect(op).not.toHaveProperty('writeOrigin');
 x.callbacks.onEvent({...x.starts[2],type:'write.hook',diagnostic:{operationId:op.id,revision:op.revision,inputId:'operation-result:'+op.id,status:'failed',message:'Synthetic detector failure'}});
 expect(x.store.get('operation',op.id)).toMatchObject({status:'succeeded'});expect(x.store.get('data',op.id)).toMatchObject({value:{postEditHook:{status:'failed'}}});
 // A duplicate late acknowledgement cannot overwrite a settled diagnostic.
 x.callbacks.onEvent({...x.starts[2],type:'write.hook',diagnostic:{operationId:op.id,revision:op.revision,inputId:'operation-result:'+op.id,status:'applied',message:'late'}});
 expect(x.store.get('data',op.id)).toMatchObject({value:{postEditHook:{status:'failed'}}});
});
it('does not pin mutated or oversized preimage and postimage evidence',async()=>{
 __setCapabilityFlagForTests('workspace.provenanceV1',true);
 const mutated=await preparedWrite(),before=sha256Hex('before'),operation=mutated.store.get('operation',mutated.op.id)!,service=mutated.service as unknown as {captureEditPreimage(operation:unknown,evidence:{path:string;bytes:Uint8Array;sha256:string}):Promise<void>;recordEditReceipt(operation:unknown,evidence:{path:string;sha256:string;bytes:number}):void;m08PreimageDigests:Map<string,{identity:unknown}>};
 await writeFile(mutated.path,'changed-before-capture');
 await service.captureEditPreimage(operation,{path:mutated.path,bytes:Buffer.from('before'),sha256:before});
 expect(service.m08PreimageDigests.get(mutated.op.id)?.identity).toBeNull();

 const oversized=await preparedWrite(),oversizedOp=oversized.store.get('operation',oversized.op.id)!,oversizedService=oversized.service as unknown as typeof service;
 await oversizedService.captureEditPreimage(oversizedOp,{path:oversized.path,bytes:Buffer.from('before'),sha256:before});
 expect(oversizedService.m08PreimageDigests.get(oversized.op.id)?.identity).toEqual({dev:expect.any(String),ino:expect.any(String)});
 await writeFile(oversized.path,Buffer.alloc(8*1024*1024+1,1));
 oversizedService.recordEditReceipt(oversizedOp,{path:oversized.path,sha256:sha256Hex('after'),bytes:5});
 const receipt=oversized.store.all<{boundedBlobRefs:unknown[]}>('workspaceEditReceipt',oversized.thread.id).at(-1)!;
 expect(receipt.boundedBlobRefs).toHaveLength(1);
});
it('bounds hook admission while preserving every successful write and ordinary receipt',async()=>{
 const x=await preparedWrite(),operations=[x.op],resourceId=x.store.get<{resourceIds:string[]}>('operation',x.op.id)!.resourceIds[0];let content='before';
 for(let index=0;index<33;index++){
  const next=index===0?'after':'after '+index;
  const op=index===0?x.op:await x.service.tool({name:'file_replace_prepare',args:{resourceId,content:next,expectedSha256:sha256Hex(content)}},x.run) as {id:string;revision:number};
  if(index)operations.push(op);await x.send('operation.approve',{operationId:op.id,revision:op.revision},x.thread.id);await x.service.dispatchOperation(op.id);content=next;
 }
 expect(await readFile(x.path,'utf8')).toBe(content);expect(x.starts).toHaveLength(1);
 x.callbacks.onEvent({...x.run,type:'input.processing',inputIds:x.run.inputIds});x.callbacks.onEvent({...x.run,type:'assistant.message',content:'done',inputIds:x.run.inputIds});x.callbacks.onEvent({...x.run,type:'settled'});
 await vi.waitFor(()=>expect(x.starts).toHaveLength(2));expect(x.starts[1].completedWrites).toHaveLength(32);expect(x.starts[1].inputIds).toHaveLength(33);
 for(const op of operations)expect(x.store.get('operation',op.id)).toMatchObject({status:'succeeded'});
 const overflow=operations.at(-1)!;expect(x.store.get('outbox','operation-result:'+overflow.id)).toMatchObject({hookClaimed:true,hookDiagnostic:{status:'failed',message:expect.stringContaining('batch limit')}});
 expect(x.service.thread(x.thread.id).status).toBe('working');
},300000); // Thirty-three actual approved replacements exercise the admission bound; serialized cold Windows native guards dominate runtime under full-suite load.
it.each(['stop','rebind','revision','recovery'])('does not reauthorize an approved write hook after %s',async change=>{
 const x=await preparedWrite(),{thread,run,op}=x;
 await x.send('operation.approve',{operationId:op.id,revision:op.revision},thread.id);await x.service.dispatchOperation(op.id);
 if(change==='stop')await x.send('run.stop',{},thread.id);
 else if(change==='recovery')await x.service.recover();
 else x.store.internal('fixture.change',thread.id,()=>{
   if(change==='rebind')x.store.put('thread',thread.id,thread.id,{...x.service.thread(thread.id),workspaceId:'another'});
   else {const old=x.store.get<{revision:number}>('operation',op.id)!;x.store.put('operation',op.id,thread.id,{...old,revision:2});}
 });
 if(change==='stop'||change==='recovery')await x.send('run.resume',{modelId:run.modelId},thread.id);
 else {x.callbacks.onEvent({...run,type:'input.processing',inputIds:run.inputIds});x.callbacks.onEvent({...run,type:'assistant.message',content:'ready',inputIds:run.inputIds});x.callbacks.onEvent({...run,type:'settled'});}
 await vi.waitFor(()=>expect(x.starts.length).toBeGreaterThan(1));expect(x.starts.at(-1)?.completedWrites).toBeUndefined();
 expect(x.store.get('operation',op.id)).toMatchObject({status:'succeeded'});expect(x.store.get('outbox','operation-result:'+op.id)).toMatchObject({hookDiagnostic:{status:'stale'}});
});
it('never supplies completed-write custody for unapproved or failed effects',async()=>{
 const x=await preparedWrite();await expect(x.service.dispatchOperation(x.op.id)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});expect(x.store.get('outbox','operation-result:'+x.op.id)).toBeNull();
 await writeFile(x.path,'changed by user');await x.send('operation.approve',{operationId:x.op.id,revision:x.op.revision},x.thread.id);await vi.waitFor(()=>expect(x.store.get('operation',x.op.id)).toMatchObject({status:'failed'}),{timeout:15000});
 expect(x.store.get('operation',x.op.id)).toMatchObject({status:'failed'});expect(x.store.get('outbox','operation-result:'+x.op.id)).not.toHaveProperty('completedWrite');
},30000);
it('retains an unknown callback claim across stop/resume without replaying its write',async()=>{
 const x=await preparedWrite(),{thread,run,op}=x;await x.send('operation.approve',{operationId:op.id,revision:op.revision},thread.id);await x.service.dispatchOperation(op.id);
 x.callbacks.onEvent({...run,type:'input.processing',inputIds:run.inputIds});x.callbacks.onEvent({...run,type:'assistant.message',content:'done',inputIds:run.inputIds});x.callbacks.onEvent({...run,type:'settled'});await vi.waitFor(()=>expect(x.starts).toHaveLength(2));
 expect(x.store.get('outbox','operation-result:'+op.id)).toMatchObject({hookClaimed:true,hookDiagnostic:{status:'unknown'}});
 await x.send('run.stop',{},thread.id);await x.send('run.resume',{modelId:run.modelId},thread.id);await vi.waitFor(()=>expect(x.starts).toHaveLength(3));expect(x.starts[2].completedWrites).toBeUndefined();
 expect(await readFile(x.path,'utf8')).toBe('after');expect(x.store.get('operation',op.id)).toMatchObject({status:'succeeded'});
});
it.each(['legacy','no_project'])('does not infer missing %s write authority from current selection',async kind=>{
 const x=await preparedWrite(kind!=='no_project');
 if(kind==='legacy')x.store.internal('fixture.old_operation',x.thread.id,()=>x.store.put('operationWriteOrigin',x.op.id,x.thread.id,null));
 await x.send('operation.approve',{operationId:x.op.id,revision:x.op.revision},x.thread.id);await x.service.dispatchOperation(x.op.id);
 expect(x.store.get('operation',x.op.id)).toMatchObject({status:'succeeded'});expect(x.store.get('data',x.op.id)).toMatchObject({value:{postEditHook:{status:kind==='legacy'?'scope_unavailable':'no_project'}}});
 expect(x.starts.every(input=>!input.completedWrites)).toBe(true);
});
it('uses the original learn prompt without injecting a second custom skill catalog',async()=>{
 const x=await fixture();await x.service.recover();const thread=(await x.send('thread.create')).result as Thread;
 await x.send('message.send',{content:'/learn verify releases',modelId:'openai/source-test'},thread.id);await vi.waitFor(()=>expect(x.starts).toHaveLength(1));
 expect(x.sourceCalls).toHaveBeenCalledWith('learn.prompt',{request:'verify releases'});expect(x.starts[0].prompt).toContain('ORIGINAL LEARN PROMPT');expect(x.starts[0].prompt).not.toContain('Current procedure catalog changed');
});
it('projects source review events after foreground UI settlement and cancels source reviews explicitly',async()=>{
 const x=await fixture();await x.service.recover();const thread=(await x.send('thread.create')).result as Thread;
 await x.send('message.send',{content:'A focused source turn',modelId:'openai/source-test'},thread.id);await vi.waitFor(()=>expect(x.starts).toHaveLength(1));const run=x.starts[0];
 x.callbacks.onEvent({...run,type:'input.processing',inputIds:run.inputIds});x.callbacks.onEvent({...run,type:'assistant.message',messageId:'source-message',content:'Source answer',inputIds:run.inputIds});x.callbacks.onEvent({...run,type:'settled'});
 x.service.sourceEvent({event:'review_started',ctx:{threadId:run.threadId,runId:run.runId,epoch:run.epoch},data:{}});expect(x.store.snapshot().learning?.status).toBe('reviewing');
 x.controller.reviewBusy=true;await x.send('learning.cancel');expect(x.controller.cancelBackground).toHaveBeenCalledOnce();
 x.service.sourceEvent({event:'library',data:{}});await vi.waitFor(()=>expect(x.library.refresh).toHaveBeenCalledOnce());
});
it('requires source foreground settlement before acknowledging a new learning policy',async()=>{
 const x=await fixture();await x.service.recover();x.controller.sourceBusy=true;
 await expect(x.send('settings.update',{preferences:{learningApproval:true}})).rejects.toMatchObject({code:'HERMES_POLICY_BUSY'});
 await expect(x.send('settings.update',{preferences:{learningEnabled:false}})).rejects.toMatchObject({code:'HERMES_POLICY_BUSY'});
 await expect(x.send('settings.update',{theme:'light'})).resolves.toMatchObject({result:{theme:'light'}});
});
it('expands a learn follow-up and delivers it without interrupting the active run',async()=>{
 const x=await fixture();await x.service.recover();const thread=(await x.send('thread.create')).result as Thread;
 await x.send('message.send',{content:'Start a source turn',modelId:'openai/source-test'},thread.id);await vi.waitFor(()=>expect(x.starts).toHaveLength(1));const runId=x.service.thread(thread.id).runId;
 await x.send('message.send',{content:'/learn the current workflow',modelId:'openai/source-test'},thread.id);await vi.waitFor(()=>expect(x.starts).toHaveLength(2));
 expect(x.starts[1].runId).toBe(runId);expect(x.starts[1].prompt).toContain('ORIGINAL LEARN PROMPT');expect(x.service.thread(thread.id).status).toBe('working');
});
