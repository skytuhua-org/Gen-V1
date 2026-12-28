import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { sha256Hex } from '../packages/core/hash.ts';
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../packages/core/service.ts";
import { recordingRuntime } from "./fixtures/synthetic-runtime.ts";
import { Store } from "../packages/storage/store.ts";
import type { RuntimeAdapter, RuntimeCallbacks, RunContext, StartRun, ArtifactRecord, Message, Thread } from "../packages/contracts/index.ts";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup()});
async function setup() {
 const base=mkdtempSync(join(tmpdir(),"harness-service-")); const store=new Store(join(base,"state"));
 let callbacks:RuntimeCallbacks; let run:StartRun;
 const runtime:RuntimeAdapter={configure:c=>{callbacks=c},models:async()=>[{id:"test/model",provider:"test",name:"Test model"}],start:async r=>{run=r},followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{}};
 const service=new Service(store,runtime); await service.recover();
 cleanups.push(async()=>{await service.dispose();store.close();rmSync(base,{recursive:true,force:true})});
 const send=(type:string,payload:Record<string,unknown>={},threadId?:string,id=crypto.randomUUID())=>service.command({id,type,payload,threadId});
 const first=await send("thread.create",{title:"A"}); const threadId=(first.result as Thread).id;
 return {service,store,base,send,threadId,events:()=>callbacks!,run:()=>run!,ctx:()=>({threadId,runId:run.runId,epoch:run.epoch}) as RunContext};
}
const spec={root:"main",elements:{main:{type:"Text",props:{text:"Evidence"}}}};
const settledRun=async()=>{
 const x=await setup();
 await x.send('message.send',{content:'Inspect',modelId:'test/model'},x.threadId);
 const initial=x.run();
 x.events().onEvent({...initial,type:'session',sessionPath:'/session.json'});
 x.events().onEvent({...initial,type:'usage',usage:{contextTokens:604100,contextWindow:800000}});
 const inputIds=initial.inputIds??[initial.inputId];
 x.events().onEvent({...initial,type:'input.processing',inputIds});
 x.events().onEvent({...initial,type:'assistant.message',messageId:crypto.randomUUID(),content:'done',inputIds});
 x.events().onEvent({...initial,type:'settled',aborted:false});
 return x;
};
const compactable=async()=>{
 const x=await settledRun();
 const receipt=await x.send('run.compact',{},x.threadId);
 return {x,ctx:receipt.result as RunContext};
};
describe("thread and UI integrity",()=>{
 it('stores one-line thread titles without changing the first message',async()=>{
  const x=await setup();
  const task=(await x.send('thread.create')).result as Thread;
  const content='line one of a draft\nline two/zz\tline   three';
  await x.send('message.send',{content,modelId:'test/model'},task.id);
  expect(x.store.get<Thread>('thread',task.id)?.title).toBe('line one of a draft line two/zz line three');
  expect(x.store.all<{role:string;content:string}>('message',task.id).find(message=>message.role==='user')?.content).toBe(content);

  const explicit=(await x.send('thread.create',{title:'  Workspace\r\n  & settings  '})).result as Thread;
  expect(explicit.title).toBe('Workspace & settings');
  const renamed=(await x.send('thread.rename',{title:' Review\t  notes '},explicit.id)).result as Thread;
  // Negative causal settlement: the rename is awaited and any asynchronous updatedAt side effect would be in-process microtask work, so draining past a macrotask boundary is the exact settle point before capturing the baseline.
  await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
  const beforeRename=explicit.updatedAt;
  expect(renamed.title).toBe('Review notes');
  // The field counts characters, so the server does too.
  expect(((await x.send('thread.rename',{title:'清理磁盘空间'.repeat(23)},explicit.id)).result as Thread).title).toHaveLength(138);
  await expect(x.send('thread.rename',{title:'a'.repeat(141)},explicit.id)).rejects.toThrow(/140 characters/);
  expect(renamed.updatedAt).toBe(beforeRename);
  expect(x.store.get<Thread>('thread',explicit.id)?.updatedAt).toBe(beforeRename);
 });
 it('never silently discards selected skill references before send admission is connected',async()=>{
  const x=await setup(),before=x.store.all('message',x.threadId);
  const skill={version:1,scope:{kind:'personal'},sourceId:'personal:test',skillId:'skill',locator:'a'.repeat(64),revision:'b'.repeat(64),digest:'c'.repeat(64),sourceBinding:'d'.repeat(64)};
  await expect(x.send('message.send',{content:'Use the selected procedure',modelId:'test/model',skills:[skill]},x.threadId)).rejects.toMatchObject({code:'SKILL_ADMISSION_UNAVAILABLE'});
  expect(x.store.all('message',x.threadId)).toEqual(before);expect(x.run()).toBeUndefined();
 });
 it('rejects an async decision schema before publishing a pending request',async()=>{
  const x=await setup();await x.send('message.send',{content:'Ask',modelId:'test/model'},x.threadId);
  await expect(x.service.tool({name:'ui_request_input',args:{title:'Choose',prompt:'Choose a value',responseSchema:{$async:true,type:'string',const:'allow'}}},x.ctx())).rejects.toMatchObject({code:'INVALID_SCHEMA'});
  expect(x.store.all('request',x.threadId)).toEqual([]);
 });
 it('retains a recovered async request without accepting its invalid response',async()=>{
  const x=await setup();await x.send('message.send',{content:'Ask',modelId:'test/model'},x.threadId);
  const request=await x.service.tool({name:'ui_request_input',args:{title:'Choose',prompt:'Choose a value',responseSchema:{type:'string',const:'allow'}}},x.ctx()) as {requestId:string;revision:number};
  x.store.internal('fixture.legacy-schema',x.threadId,()=>{const saved=x.store.get<Record<string,unknown>>('request',request.requestId)!;x.store.put('request',request.requestId,x.threadId,{...saved,responseSchema:{$async:true,type:'string',const:'allow'}});});
  await expect(x.send('request.respond',{requestId:request.requestId,revision:request.revision,response:'deny'},x.threadId)).rejects.toMatchObject({code:'INVALID_SCHEMA'});
  expect(x.store.get('request',request.requestId)).toMatchObject({status:'pending',revision:request.revision});
 });
 it('updates settings without materializing unrelated workspace content',async()=>{
  const x=await setup(),snapshot=vi.spyOn(x.store,'snapshot').mockImplementation(()=>{throw new Error('Unrelated workspace must not be read');});
  try {
   await x.send('settings.update',{theme:'light',modelId:'test/model',preferences:{chatWidth:'comfortable'}});
   expect(x.store.get('settings','global')).toMatchObject({theme:'light',modelId:'test/model',preferences:{chatWidth:'comfortable'}});
   await expect(x.send('settings.update',{preferences:{unsupported:true}})).rejects.toMatchObject({code:'INVALID_INPUT'});
   expect(snapshot).not.toHaveBeenCalled();
  } finally {snapshot.mockRestore();}
 });
 it('rejects malformed personal instruction updates without deleting saved text',async()=>{
  const x=await setup();
  const saved=(await x.send('instructions.personal.update',{text:'rules',baseDigest:null})).result as {digest:string;text:string};
  for(const malformed of [{baseDigest:saved.digest},{text:42,baseDigest:saved.digest}])
   await expect(x.send('instructions.personal.update',malformed)).rejects.toMatchObject({code:'INVALID_INPUT'});
  const {readPersonalInstructions}=await import('../packages/core/personal-instructions.ts');
  expect((await readPersonalInstructions(x.store.dataDir)).text).toBe('rules');
 });
 it("stores retry receipts only for UI tool calls with an explicit reusable command ID",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  const count=()=>Number((x.store.db.prepare("SELECT count(*) AS n FROM receipts").get() as {n:number}).n),before=count();
  await x.service.tool({name:"ui_present",args:{title:"Fresh surface",spec}},x.ctx());expect(count()).toBe(before);
  const call={name:"ui_present",args:{commandId:"repeatable-ui",title:"Retryable surface",spec}};
  const first=await x.service.tool(call,x.ctx());expect(await x.service.tool(call,x.ctx())).toEqual(first);expect(count()).toBe(before+1);
  await expect(x.service.tool({...call,args:{...call.args,title:"Changed"}},x.ctx())).rejects.toMatchObject({code:"DUPLICATE_COMMAND"});
 });
 it("admits three main threads and rejects a fourth without acknowledging its draft",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  const ids:string[]=[];for(const title of ['B','C','D'])ids.push(((await x.send('thread.create',{title})).result as Thread).id);
  for(const id of ids.slice(0,2))await x.send('message.send',{content:'Other',modelId:'test/model'},id);
  const id=ids[2];
  await expect(x.send("message.send",{content:"Other",modelId:"test/model"},id)).rejects.toMatchObject({code:"RUN_BUSY"});
  expect(x.store.all("message",id)).toHaveLength(0);
 });

 it('rejects user sends and run mutations against read-only delegate threads',async()=>{
  const x=await setup(),parent=x.store.get<Thread>('thread',x.threadId)!;x.store.internal('fixture.delegate',parent.id,()=>x.store.put('thread','delegate','delegate',{...parent,id:'delegate',kind:'delegate',parentThreadId:parent.id,jobId:'job'}));
  for(const type of ['message.send','run.resume','run.stop','run.compact','resource.grant','thread.mode'])await expect(x.send(type,{content:'forged',modelId:'test/model'},'delegate')).rejects.toMatchObject({code:'DELEGATE_READ_ONLY'});
  expect(x.store.all('outbox','delegate')).toEqual([]);
 });
 it.each([
  [{aborted:false},'completed'],
  [{aborted:false,willRetry:true},'completed'],
  [{aborted:true},'cancelled'],
  [{aborted:false,errorMessage:'compaction failed'},'failed'],
  [{aborted:false,willRetry:true,errorMessage:'compaction failed'},'failed'],
 ] as const)('projects a typed %s compaction outcome without persisting it in usage',async(endFields,status)=>{
  const x=await settledRun();
  expect(x.service.thread(x.threadId)).toMatchObject({status:'ready',runId:null,sessionPath:'/session.json'});
  const receipt=await x.send('run.compact',{},x.threadId),ctx=receipt.result as RunContext;
  x.events().onEvent({...ctx,type:'compaction.start'});
  x.events().onEvent({...ctx,type:'compaction.end',...endFields,usage:{contextTokens:76700}});
  const end=x.store.eventsAfter(0).filter(event=>event.type==='runtime.compaction.end').at(-1)!;
  const result=(end.payload as {result:{usage:{contextTokens?:number;compaction?:unknown};compaction?:Record<string,unknown>}}).result;
  expect(result.compaction).toMatchObject({version:1,status,reason:'manual',runId:ctx.runId,threadId:x.threadId,beforeContextTokens:604100,afterContextTokens:76700});
  expect(typeof result.compaction?.completedAt).toBe('string');
  expect(result.usage.contextTokens).toBe(76700);
  expect(result.usage.compaction).toBeUndefined();
 });
 it('projects a cancelled outcome when Stop preempts the runtime compaction end',async()=>{
  const {x,ctx}=await compactable();
  x.events().onEvent({...ctx,type:'compaction.start'});
  await x.send('run.stop',{},x.threadId);
  const ends=x.store.eventsAfter(0).filter(event=>event.type==='runtime.compaction.end');
  expect(ends).toHaveLength(1);
  const result=(ends[0].payload as {result:{compaction?:Record<string,unknown>;usage:{contextTokens?:number}}}).result;
  expect(result.compaction).toMatchObject({version:1,status:'cancelled',reason:'manual',runId:ctx.runId,threadId:x.threadId,beforeContextTokens:604100,afterContextTokens:null});
  expect(result.usage.contextTokens).toBe(604100);
 });
 it('projects a failed outcome when compaction fails before the runtime end event',async()=>{
  const {x,ctx}=await compactable();
  x.events().onEvent({...ctx,type:'compaction.start'});
  x.events().onEvent({...ctx,type:'error',message:'compaction exploded'});
  const ends=x.store.eventsAfter(0).filter(event=>event.type==='runtime.compaction.end');
  expect(ends).toHaveLength(1);
  const result=(ends[0].payload as {result:{compaction?:Record<string,unknown>}}).result;
  expect(result.compaction).toMatchObject({version:1,status:'failed',reason:'manual',runId:ctx.runId,threadId:x.threadId,beforeContextTokens:604100,afterContextTokens:null});
 });
 it('does not duplicate a runtime-reported compaction failure when the error follows',async()=>{
  const {x,ctx}=await compactable();
  x.events().onEvent({...ctx,type:'compaction.start'});
  x.events().onEvent({...ctx,type:'compaction.end',aborted:false,errorMessage:'compaction failed',usage:{contextTokens:76700}});
  x.events().onEvent({...ctx,type:'error',message:'compaction failed'});
  const ends=x.store.eventsAfter(0).filter(event=>event.type==='runtime.compaction.end');
  expect(ends).toHaveLength(1);
  const result=(ends[0].payload as {result:{compaction?:Record<string,unknown>}}).result;
  expect(result.compaction).toMatchObject({version:1,status:'failed',runId:ctx.runId,beforeContextTokens:604100,afterContextTokens:76700});
 });
 it("rejects late presentation after Stop while leaving committed UI intact",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  await x.service.tool({name:"ui_present",args:{commandId:"present",title:"Evidence",spec}},x.ctx());
  await x.send("run.stop",{},x.threadId);
  await expect(x.service.tool({name:"ui_present",args:{commandId:"late",title:"Late",spec}},x.ctx())).rejects.toMatchObject({code:"CANCELLED_RUN"});
  expect(x.store.all<ArtifactRecord>("artifact",x.threadId)[0].title).toBe("Evidence");
 });
 it("keeps pending decisions reachable after an artifact is archived and blocks mutations",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  const presented=await x.service.tool({name:"ui_present",args:{commandId:"present",title:"Evidence",spec}},x.ctx()) as {artifactId:string};
  await x.service.tool({name:"ui_request_input",args:{commandId:"ask",artifactId:presented.artifactId,title:"Choose",prompt:"Which?",responseSchema:{type:"object",properties:{choice:{type:"string"}},required:["choice"]}}},x.ctx());
  await x.send("artifact.archive",{artifactId:presented.artifactId},x.threadId);
  expect(x.store.snapshot().requests[0].status).toBe("pending");
  expect(x.service.hasGate(x.threadId)).toBe(true);
 });
 it("rejects incompatible updates under edit protection and preserves values",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  const p=await x.service.tool({name:"ui_present",args:{commandId:"present",title:"Evidence",spec}},x.ctx()) as {artifactId:string};
  const artifact=x.store.get<ArtifactRecord>("artifact",p.artifactId)!;
  await x.send("edit.begin",{stateId:artifact.stateId,fields:["note"],clientId:"client"},x.threadId);
  await expect(x.service.tool({name:"ui_present",args:{commandId:"replace",artifactId:artifact.id,baseRevision:1,title:"Changed",spec:{root:"x",elements:{x:{type:"Text",props:{text:"Changed"}}}}}},x.ctx())).rejects.toMatchObject({code:"USER_EDIT_CONFLICT"});
  const saved=await x.send("state.save",{stateId:artifact.stateId,baseRevision:0,values:{note:"Keep this"},clientId:"client",clientSequence:1},x.threadId);
  expect(saved.result).toMatchObject({values:{note:"Keep this"}});
 });
 it("rejects cross-thread bindings and invalid specs without a new revision",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  await expect(x.service.tool({name:"ui_present",args:{commandId:"bad",spec:{root:"no",elements:{}}}},x.ctx())).rejects.toMatchObject({code:"INVALID_SPEC"});
  expect(x.store.all("artifact")).toHaveLength(0);
 });
 it("rejects missing value-relative binding paths while retaining the last usable artifact",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  const data=x.service.publishData(x.threadId,{title:"Relationship",value:{nodes:[],edges:[]},sources:[]},"source:test");
  const first=await x.service.tool({name:"ui_present",args:{spec,bindings:{graph:{mode:"snapshot",ref:{id:data.id,revision:1,pointer:"/value"}}}}},x.ctx()) as {artifactId:string};
  await expect(x.service.tool({name:"ui_present",args:{artifactId:first.artifactId,baseRevision:1,spec,bindings:{graph:{mode:"snapshot",ref:{id:data.id,revision:1,pointer:"/value/value"}}}}},x.ctx())).rejects.toMatchObject({code:"INVALID_DATA_REF",message:expect.stringContaining("relative to data.value")});
  expect(x.store.get<ArtifactRecord>("artifact",first.artifactId)?.revision).toBe(1);
 });
 it("preserves an admitted presentation and rejects a foreign document without replacing it",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  const first=await x.service.tool({name:"ui_present",args:{title:"Source",spec,presentation:{width:"compact",frame:"canvas"}}},x.ctx()) as {artifactId:string};
  expect(x.store.get<ArtifactRecord>("artifact",first.artifactId)).toMatchObject({presentation:{width:"compact",frame:"canvas"}});
  x.store.internal("fixture",null,()=>{x.store.put("resource","foreign","another-thread",{id:"foreign",threadId:"another-thread",path:"C:\\foreign.pdf",kind:"file",label:"Foreign",writable:false,createdAt:new Date().toISOString()});return null;});
  await expect(x.service.tool({name:"ui_present",args:{artifactId:first.artifactId,baseRevision:1,spec:{root:"doc",elements:{doc:{type:"Document",props:{resourceId:"foreign"}}}}}},x.ctx())).rejects.toMatchObject({code:"CAPABILITY_DENIED"});
  expect(x.store.get<ArtifactRecord>("artifact",first.artifactId)?.revision).toBe(1);
  await expect(x.service.tool({name:"ui_present",args:{artifactId:first.artifactId,baseRevision:1,spec,presentation:{width:"fullscreen",frame:"card"}}},x.ctx())).rejects.toMatchObject({code:"INVALID_SPEC"});
  await x.service.tool({name:"ui_present",args:{artifactId:first.artifactId,baseRevision:1,spec}},x.ctx());
  expect(x.store.get<ArtifactRecord>("artifact",first.artifactId)).toMatchObject({revision:2,presentation:{width:"compact",frame:"canvas"}});
 });
 it("supports selected files without a project and denies its own storage",async()=>{
  const x=await setup();const file=join(x.base,"source.txt");writeFileSync(file,"Source");
  const grant=await x.send("resource.grant",{path:file,kind:"file"},x.threadId) as {result:{id:string}};
  expect(await x.service.resolveResource(x.threadId,grant.result.id)).toBe(file);
  await expect(x.send("resource.grant",{path:join(x.base,"state","harness.sqlite"),kind:"database"},x.threadId)).rejects.toMatchObject({code:"CAPABILITY_DENIED"});
 });
 it("reopens retired job and history records without reading their payloads or replaying commands",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"harness-legacy-")), seed=new Store(dir);
  const kinds=[
   'backgroundWork','backgroundOutput','backgroundAdvisory','backgroundExitReceipt','backgroundIdleOptIn',
   'backgroundOccurrence','backgroundOccurrenceBackfill','backgroundWakeup','backgroundAdmission','humanStep','humanAnswerReceipt',
   'intakeConfig','intakeRecord','intakeApprovalClaim','intakeDelivery','sessionBranch','sessionCapture',
   'importedConversation','importIndex','importReceipt','importStaging',
  ];
  const commands=['background.command.start','intake.approve','session.branch','historyImport.commit','operation.foregroundTransfer']
   .map(type=>({id:crypto.randomUUID(),type,threadId:'legacy',payload:{}}));
  const records=kinds.map(kind=>({kind,body:kind==='backgroundWakeup'?'{malformed':'{ "legacy": true }'}));
  try{
   const insert=seed.db.prepare("INSERT INTO entities(kind,id,thread_id,body) VALUES(?,'legacy-row','legacy',?)");
   for(const {kind,body} of records)insert.run(kind,body);
   for(const command of commands)seed.command(command,()=>({legacy:true}));
  }finally{seed.close();}
  const store=new Store(dir), {runtime,starts,followUps}=recordingRuntime(), service=new Service(store,runtime);
  cleanups.push(async()=>{await service.dispose();store.close();rmSync(dir,{recursive:true,force:true})});
  await service.recover();
  expect(service.powerActivity().tasks).toBe(0);
  for(const command of commands)await expect(service.command(command)).rejects.toMatchObject({code:"UNKNOWN_COMMAND"});
  expect(store.db.prepare("SELECT kind,body FROM entities WHERE id='legacy-row' AND thread_id='legacy' ORDER BY rowid").all()).toEqual(records);
  expect(starts).toEqual([]);
  expect(followUps).toEqual([]);
 });
 it("restores interrupted tasks without model calls or auto resume",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  await x.service.recover();
  expect(x.store.get<Thread>("thread",x.threadId)?.status).toBe("interrupted");
  expect(x.store.snapshot().activeThreadId).toBeNull();
 });
 it("records a completed effect arriving after Stop without reviving its run",async()=>{
  const x=await setup(), filename=join(x.base,"source.txt");writeFileSync(filename,"before");
  const hash=sha256Hex("before");
  const grant=await x.send("resource.grant",{path:filename,kind:"file",writable:true},x.threadId) as {result:{id:string}};
  await x.send("message.send",{content:"Prepare",modelId:"test/model"},x.threadId);
  const op=await x.service.tool({name:"file_replace_prepare",args:{resourceId:grant.result.id,expectedSha256:hash,content:"after",changeSummary:"Replace before with after in source.txt"}},x.ctx()) as {id:string;revision:number};
  let terminal!:(status:string)=>void;const completed=new Promise<string>(resolve=>{terminal=resolve});
  const unsubscribe=x.store.subscribe(event=>{if(event.type==="data.published"&&x.store.all<{provenance:string}>("data").some(d=>d.provenance.includes("operation:"+op.id)))void x.send("run.stop",{},x.threadId);if(event.type==='operation.succeeded'||event.type==='operation.failed'){const status=x.store.get<{status:string}>('operation',op.id)?.status;if(status&&status!=='running'&&status!=='prepared')terminal(status);}});
  await x.send("operation.approve",{operationId:op.id,revision:op.revision},x.threadId);
  // Wait for the committed result, not a one-second polling budget for a cold
  // Windows helper. The test asserts Stop/receipt ordering rather than latency.
  expect(await completed).toBe('succeeded');unsubscribe();
  expect(readFileSync(filename,"utf8")).toBe("after");expect(x.store.get<Thread>("thread",x.threadId)?.status).toBe("stopped");
  const writeReceipt=x.store.get<{content:string}>("outbox","operation-result:"+op.id);
  expect(writeReceipt?.content).toContain("Replacement path:");
  expect(writeReceipt?.content).toContain("Prepared change summary (untrusted model-authored text): \"Replace before with after in source.txt\"");
  expect(await x.service.resolveResource(x.threadId,grant.result.id)).toBe(filename);
 });
 it("a generated operation button leads to native approval and cannot approve by its label",async()=>{
  const x=await setup(), filename=join(x.base,"source.txt");writeFileSync(filename,"before");
  const grant=await x.send("resource.grant",{path:filename,kind:"file",writable:true},x.threadId) as {result:{id:string}};
  await x.send("message.send",{content:"Prepare",modelId:"test/model"},x.threadId);
  const op=await x.service.tool({name:"file_replace_prepare",args:{resourceId:grant.result.id,expectedSha256:sha256Hex("before"),content:"after"}},x.ctx()) as {id:string};
  const shown=await x.service.tool({name:"ui_present",args:{commandId:"button",spec:{root:"b",elements:{b:{type:"Button",props:{label:"Continue",actionId:"continue"}}}},actions:{continue:{kind:"operation",operationId:op.id}}}},x.ctx()) as {artifactId:string;revision:number};
  const receipt=await x.send("action.submit",{artifactId:shown.artifactId,revision:shown.revision,actionId:"continue",payload:{}},x.threadId);
  expect(receipt.result).toMatchObject({approvalRequired:true});expect(x.store.get<{approved:boolean}>("operation",op.id)?.approved).toBe(false);expect(readFileSync(filename,"utf8")).toBe("before");
 });
 it("starts a new run for a message sent after Stop, with the waiting ones first and the read one left in the session",async()=>{
  const x=await setup(),say=(content:string)=>x.send("message.send",{content,modelId:"test/model"},x.threadId),run=()=>x.store.get<Thread>("thread",x.threadId)!;
  await say("First");const first=x.run();
  x.events().onEvent({...first,type:"session",sessionPath:"/session.json"});x.events().onEvent({...first,type:"input.processing",inputIds:[first.inputId]});
  await say("Second");await say("Third");await x.send("run.stop",{},x.threadId);
  await say("Fourth");await vi.waitFor(()=>expect(x.run().runId).not.toBe(first.runId));
  const texts=x.run().inputIds!.map(id=>x.store.get<{content:string}>("outbox",id)!.content);
  expect(texts).toEqual(["Second","Third","Fourth"]);expect(x.run()).toMatchObject({sessionPath:"/session.json"});
  expect(x.store.get<{status:string}>("outbox",first.inputId)?.status).toBe("handled");expect(run()).toMatchObject({status:"working",runId:x.run().runId});
 });
 it("sends a message again that was stopped before the agent read it",async()=>{
  const x=await setup();await x.send("message.send",{content:"First",modelId:"test/model"},x.threadId);const first=x.run();
  await x.send("run.stop",{},x.threadId);await x.send("message.send",{content:"Second",modelId:"test/model"},x.threadId);
  await vi.waitFor(()=>expect(x.run().runId).not.toBe(first.runId));expect(x.run().inputIds).toHaveLength(2);expect(x.run().inputIds![0]).toBe(first.inputId);
 });
 it.each(["message.send","run.resume"])("still answers another chat once when its question was read before Stop and %s followed",async type=>{
  const x=await setup(),asker=((await x.send("thread.create",{title:"Asker"})).result as Thread).id,id=crypto.randomUUID(),replies=()=>x.store.all<Message>("message",asker).filter(item=>item.from?.reply);
  x.store.internal("fixture.reply",x.threadId,()=>x.store.put("threadReply",id,x.threadId,{threadId:asker}));
  await x.send("message.send",{content:"Which port?",modelId:"test/model"},x.threadId,id);const first=x.run();
  x.events().onEvent({...first,type:"session",sessionPath:"/session.json"});x.events().onEvent({...first,type:"input.processing",inputIds:[id]});
  await x.send("run.stop",{},x.threadId);await x.send(type,type==="message.send"?{content:"Go on",modelId:"test/model"}:{},x.threadId);
  await vi.waitFor(()=>expect(x.run().runId).not.toBe(first.runId));const next=x.run();
  expect(next.inputIds![0]).toBe(id);if(type==="message.send")expect(next.prompt).toContain("Continue the unfinished handling of previously delivered input "+id);
  x.events().onEvent({...next,type:"input.processing",inputIds:next.inputIds});x.events().onEvent({...next,type:"assistant.message",messageId:crypto.randomUUID(),content:"Port 3000",inputIds:next.inputIds});x.events().onEvent({...next,type:"settled",aborted:false});
  expect(replies().map(item=>item.content)).toEqual(["Port 3000"]);expect(x.store.get("threadReply",id)).toBeNull();
 });
 it("starts a new run for a message sent after the model reached its limit",async()=>{
  const x=await setup();await x.send("message.send",{content:"First",modelId:"test/model"},x.threadId);const first=x.run();
  x.events().onEvent({...first,type:"session",sessionPath:"/session.json"});x.events().onEvent({...first,type:"input.processing",inputIds:[first.inputId]});
  x.events().onEvent({...first,type:"error",message:"usage limit reached"});expect(x.store.get<Thread>("thread",x.threadId)?.status).toBe("interrupted");
  await vi.waitFor(()=>x.send("message.send",{content:"Second",modelId:"test/model"},x.threadId));
  await vi.waitFor(()=>expect(x.run().runId).not.toBe(first.runId));expect(x.run().inputIds).toHaveLength(1);expect(x.store.get<Thread>("thread",x.threadId)).toMatchObject({status:"working",error:null});
 });
 it("accepts a decision atomically once and parks the response after Stop",async()=>{
  const x=await setup();await x.send("message.send",{content:"Ask",modelId:"test/model"},x.threadId);
  const request=await x.service.tool({name:"ui_request_input",args:{commandId:"ask",title:"Choice",prompt:"Choose",responseSchema:{type:"object",required:["choice"],properties:{choice:{type:"string"}}}}},x.ctx()) as {requestId:string;revision:number};
  await x.send("run.stop",{},x.threadId);
  await x.send("request.respond",{requestId:request.requestId,revision:request.revision,response:{choice:"A"}},x.threadId);
  await expect(x.send("request.respond",{requestId:request.requestId,revision:request.revision,response:{choice:"A"}},x.threadId)).rejects.toMatchObject({code:"STALE_REQUEST"});
  expect(x.store.get<Thread>("thread",x.threadId)?.status).toBe("stopped");expect(x.store.all<{status:string}>("outbox",x.threadId).filter(i=>i.status==="persisted")).toHaveLength(1);
 });
 it("patches stable specs and retains pinned data versions while live data advances",async()=>{
  const x=await setup();await x.send("message.send",{content:"Inspect",modelId:"test/model"},x.threadId);
  const data=x.service.publishData(x.threadId,{text:"Old"},"source:test");
  const p=await x.service.tool({name:"ui_present",args:{commandId:"first",title:"Evidence",spec,bindings:{evidence:{mode:"snapshot",ref:{id:data.id,revision:1}}}}},x.ctx()) as {artifactId:string};
  await x.service.tool({name:"ui_present",args:{commandId:"patch",artifactId:p.artifactId,baseRevision:1,patches:[{op:"replace",path:"/elements/main/props/text",value:"Updated"}]}},x.ctx());
  expect(x.store.get<ArtifactRecord>('artifact',p.artifactId)?.title).toBe('Evidence');
  x.store.internal("data.changed",x.threadId,()=>x.store.put("data",data.id,x.threadId,{...data,revision:2,value:{text:"New"}}));
  expect(x.store.snapshot().data.filter(d=>d.id===data.id).map(d=>d.revision).sort()).toEqual([1,2]);
  expect(x.store.get<ArtifactRecord>("artifact",p.artifactId)?.spec?.elements.main.props.text).toBe("Updated");
 });
 it("keeps hostile upload IDs inside attachment storage and bounds duplicate comparison",async()=>{
  const x=await setup(),bytes=Buffer.from("same upload"),folder=join(x.store.dataDir,"attachments",x.threadId);mkdirSync(folder,{recursive:true});
  const attempt=async(id:string,existing:Buffer)=>{
   const path=join(folder,sha256Hex(id)+"-note.txt");writeFileSync(path,existing);
   return {path,outcome:await x.send("resource.upload",{name:"note.txt",base64:bytes.toString("base64")},x.threadId,id as ReturnType<typeof crypto.randomUUID>).then(result=>result.result as {path:string},error=>error as Error)};
  };
  const same=await attempt("../hostile-upload",bytes);expect(same.outcome).toMatchObject({path:same.path});expect(same.path).not.toContain("hostile-upload");
  expect((await attempt("../oversized-upload",Buffer.alloc(20*1024*1024+1,1))).outcome).toMatchObject({code:"DUPLICATE_COMMAND"});
  expect((await attempt("../different-upload",Buffer.from("different"))).outcome).toMatchObject({code:"DUPLICATE_COMMAND"});
 });
 it("reuses exact upload bytes idempotently and rejects same-id byte drift",async()=>{
  const x=await setup(),bytes=Buffer.from("repeatable upload"),id="22222222-2222-4222-8222-222222222222" as ReturnType<typeof crypto.randomUUID>;
  const payload={name:"note.txt",base64:bytes.toString("base64")};
  const first=await x.send("resource.upload",payload,x.threadId,id),second=await x.send("resource.upload",payload,x.threadId,id);
  expect(second).toEqual(first);
  const path=(first.result as {path:string}).path;expect(readFileSync(path)).toEqual(bytes);
  await expect(x.send("resource.upload",{name:"note.txt",base64:Buffer.from("different").toString("base64")},x.threadId,id)).rejects.toMatchObject({code:"DUPLICATE_COMMAND"});
  expect(readFileSync(path)).toEqual(bytes);
 });
 it("removes only newly published uploads when durable command recording fails",async()=>{
  const x=await setup(),bytes=Buffer.from("atomic upload"),id="11111111-1111-4111-8111-111111111111" as ReturnType<typeof crypto.randomUUID>;
  const folder=join(x.store.dataDir,"attachments",x.threadId),path=join(folder,sha256Hex(id)+"-note.txt");
  const original=x.store.command.bind(x.store),spy=vi.spyOn(x.store,"command").mockImplementation((command,apply)=>{
   if(command.type==="resource.upload")throw new Error("forced store failure");
   return original(command,apply);
  });
  try {
   await expect(x.send("resource.upload",{name:"note.txt",base64:bytes.toString("base64")},x.threadId,id)).rejects.toThrow("forced store failure");
   expect(existsSync(path)).toBe(false);
   mkdirSync(folder,{recursive:true});writeFileSync(path,bytes);
   await expect(x.send("resource.upload",{name:"note.txt",base64:bytes.toString("base64")},x.threadId,id)).rejects.toThrow("forced store failure");
   expect(readFileSync(path)).toEqual(bytes);
  } finally {spy.mockRestore();}
 });
 it("pins replacement grants only to exact bounded postimage evidence",async()=>{
  const x=await setup(),file=join(x.base,"replace-target.txt");writeFileSync(file,"after");
  const grant=(await x.send("resource.grant",{path:file,kind:"file",writable:true},x.threadId)).result as {id:string};
  const service=x.service as unknown as {replacementGrant(operation:unknown,result:unknown):Promise<{identity?:unknown}|null>},op={kind:"file.replace",threadId:x.threadId,args:{resourceId:grant.id}},result={sha256:sha256Hex("after")};
  expect(await service.replacementGrant(op,result)).toMatchObject({identity:{dev:expect.any(String),ino:expect.any(String)}});
  writeFileSync(file,"changed");expect(await service.replacementGrant(op,result)).toBeNull();
  writeFileSync(file,Buffer.alloc(8*1024*1024+1,1));expect(await service.replacementGrant(op,{sha256:sha256Hex(readFileSync(file))})).toBeNull();
 });
});
